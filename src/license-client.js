const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { validQuota, olderQuota } = require('./credit-quota');
const TERMINAL = new Set(['invalid_code', 'license_disabled', 'license_expired', 'device_mismatch', 'authorization_changed', 'invalid_session', 'invalid_device_proof']);
const TRANSIENT = new Set(['verification_unavailable', 'verification_timeout', 'entry_upstream_unavailable', 'entry_upstream_timeout', 'entry_upstream_invalid_response', 'retry_later', 'source_switch_pending', 'upstream_busy', 'github_token_timeout', 'github_token_network_error']);
const REQUEST_STARTED = Symbol('requestStarted');
const REQUEST_USAGE_REVISION = Symbol('requestUsageRevision');
class LicenseError extends Error { constructor(code) { super(code); this.code = code; } }
class LicenseClient {
  constructor({ serviceUrl, previousServiceUrls = [], device, transport, onInvalid = () => {}, clock, monotonicClock, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    this.serviceUrl = serviceUrl; this.device = device; this.transport = transport; this.onInvalid = onInvalid;
    this.clock = clock || (() => Date.now() / 1000);
    this.monotonic = monotonicClock || clock || (() => performance.now() / 1000);
    this.wait = wait;
    // Only explicitly trusted, release-bundled former entry URLs may migrate.
    this.previousServiceUrls = new Set(Array.isArray(previousServiceUrls) ? previousServiceUrls.filter(url => typeof url === 'string') : []);
    this.session = null; this.grant = null; this.pending = null; this.generation = 0;
    this.nextRetry = 0; this.failures = 0; this.lastError = null;
    this.authorizationDeadline = 0; this.renewDeadline = 0;
    this.usage = null; this.usageDeadline = 0; this.usageResetDeadline = 0;
    this.usageObservedAt = 0; this.usageError = null; this.clockSkewSeconds = null;
    this.usageRevision = 0; this.usagePaused = true;
    this.licenseExpiresAt = undefined; this.licenseInfoObservedAt = -Infinity;
    this.quota = null; this.creditDeadline = 0; this.quotaObservedAt = -Infinity;
    this.creditError = null;
    this.serverClockAnchor = null;
    this.timePolicyVersion = null;
  }
  configured() { try { const u = new URL(this.serviceUrl); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && u.pathname === '/'; } catch { return false; } }
  hasSession() { return !!this.session; }
  hasAuthorization() { return !!this.grant && this.authorizationDeadline > this.monotonic() + 5; }
  isCreditLimited() { return this.quota?.mode === 'credits'; }
  isLimited() { return this.quota ? this.quota.mode !== 'none' : this.usage?.limitSeconds != null; }
  isAuthorized() {
    if (!this.hasAuthorization()) return false;
    if (this.isCreditLimited()) return this.creditDeadline > this.monotonic() && !this.creditError && !this.creditBlocked() && !this.creditReportingGuard?.();
    if (this.quota?.mode === 'none') return true;
    if (this.quota?.mode === 'time') return this.timePolicyVersion === this.quota.settingsVersion && this.usage?.limitSeconds != null && this.usageDeadline > this.monotonic();
    return this.usage?.limitSeconds == null || this.usageDeadline > this.monotonic();
  }
  creditBlocked() { return this.isCreditLimited() && (this.quota.exhausted || this.quota.remainingCredits === 0 || this.quota.accountingBlocked); }
  quotaBlocked() {
    if (this.isCreditLimited()) return this.creditBlocked();
    if (this.quota?.mode === 'none') return false;
    const usage = this.usageStatus(); return this.isLimited() && (usage?.quotaExhausted || usage?.remainingSeconds === 0);
  }
  pauseReason() {
    if (this.isCreditLimited()) {
      if (this.quota.accountingBlocked) return 'credit_usage_unavailable';
      if (this.quota.exhausted || this.quota.remainingCredits === 0) return 'credit_limit_reached';
      if (this.creditReportingGuard?.()) return 'credit_usage_unavailable';
      return this.lastError || this.creditError || this.usageError || 'credit_verification_unavailable';
    }
    return this.quotaBlocked() ? 'daily_limit_reached' : (this.lastError || this.usageError || 'usage_unavailable');
  }
  deadline(at, response) {
    // Anchor at request START, so response latency never extends permission.
    const started = response[REQUEST_STARTED] ?? this.monotonic();
    return started + Math.max(0, at - response.serverTime);
  }
  observeServerTime(response) {
    if (!Number.isFinite(response.serverTime)) return;
    const started = response[REQUEST_STARTED] ?? this.monotonic();
    if (this.serverClockAnchor && started < this.serverClockAnchor.started) return;
    this.serverClockAnchor = { server: response.serverTime, observed: this.monotonic(), started };
  }
  serverNow() {
    const anchor = this.serverClockAnchor;
    return anchor ? anchor.server + Math.max(0, this.monotonic() - anchor.observed) : this.clock() - (this.clockSkewSeconds || 0);
  }
  async request(route, body) {
    if (!this.configured()) throw new LicenseError('service_not_configured');
    const started = this.monotonic(), usageRevision = this.usageRevision;
    let response;
    try { response = await this.transport(this.serviceUrl.replace(/\/$/, '') + route, body); }
    catch (error) {
      // Keep the known timeout code for status diagnostics, never raw network
      // errors or response bodies. Existing retry/lease rules stay unchanged.
      throw new LicenseError(error?.code === 'verification_timeout' ? 'verification_timeout' : 'verification_unavailable');
    }
    if (response.status !== 200 || !response.body?.ok && route !== '/v1/challenge') throw new LicenseError(response.body?.error || 'verification_unavailable');
    Object.defineProperty(response.body, REQUEST_STARTED, { value: started });
    Object.defineProperty(response.body, REQUEST_USAGE_REVISION, { value: usageRevision });
    return response.body;
  }
  async proof(purpose, { code, force = false } = {}) {
    const generation = this.generation;
    for (let attempt = 0; ; attempt++) {
      if (generation !== this.generation) throw new LicenseError('operation_cancelled');
      try { return await this.proofOnce(purpose, { code, force, generation }); }
      catch (error) {
        if (generation !== this.generation) throw new LicenseError('operation_cancelled');
        if (attempt || !TRANSIENT.has(error.code) && error.code !== 'challenge_expired') throw error;
        // A proof may already have been consumed when its response was lost.
        // Obtain a NEW challenge, respecting the server's 3-second throttle.
        // The authority caches upstream transport failures for 15 seconds.
        const delay = error.code.startsWith('github_token_') ? 15500 : 3200;
        await this.wait(delay + Math.floor(Math.random() * 300));
      }
    }
  }
  async proofOnce(purpose, { code, force, generation }) {
    const identity = this.device.identity(purpose === 'activate');
    const challenge = await this.request('/v1/challenge', { purpose, publicKey: identity.publicKey, ...(purpose === 'activate' ? { code } : { session: this.session.session }), force, usageProtocol: 2, creditQuotaProtocol: 2 });
    if (generation !== this.generation) throw new LicenseError('operation_cancelled');
    if (typeof challenge.message !== 'string' || challenge.message.length > 4096) throw new LicenseError('invalid_service_response');
    let message; try { message = JSON.parse(challenge.message); } catch { throw new LicenseError('invalid_service_response'); }
    if (message.domain !== 'tokenx-device-proof-v1' || message.purpose !== purpose || message.id !== challenge.challengeId || message.publicKey?.x !== identity.publicKey.x || message.publicKey?.y !== identity.publicKey.y) throw new LicenseError('invalid_service_response');
    const signature = this.device.sign(challenge.message);
    const grant = await this.request('/v1/' + purpose, { challengeId: challenge.challengeId, signature });
    if (generation !== this.generation) throw new LicenseError('operation_cancelled');
    const serverNow = grant.usageProtocol === 2 ? grant.serverTime : this.clock();
    if (typeof grant.session !== 'string' || typeof grant.copilotToken !== 'string' || typeof grant.licenseId !== 'string' || ![serverNow, grant.tokenExpiresAt, grant.leaseExpiresAt, grant.renewAfter].every(Number.isFinite) || Math.min(grant.tokenExpiresAt, grant.leaseExpiresAt) <= serverNow + 5) throw new LicenseError('invalid_service_response');
    return grant;
  }
  applyLicenseInfo(response) {
    // This is the subscription's expiry, not the short credential/usage lease.
    // A missing field from an earlier service must not imply no expiration.
    if (!Object.prototype.hasOwnProperty.call(response, 'licenseExpiresAt')) return;
    const expiry = response.licenseExpiresAt;
    if (expiry !== null && (!Number.isSafeInteger(expiry) || expiry < 0)) return;
    const observed = response[REQUEST_STARTED] ?? this.monotonic();
    if (observed < this.licenseInfoObservedAt) return;
    this.licenseExpiresAt = expiry; this.licenseInfoObservedAt = observed;
  }
  applyQuota(response) {
    const q = response.quota;
    if (q === undefined) {
      if (this.isCreditLimited()) throw new LicenseError('invalid_quota_response');
      return false; // An earlier service supports time limits only.
    }
    if (!validQuota(q, response.serverTime)) throw new LicenseError('invalid_quota_response');
    const observed = response[REQUEST_STARTED] ?? this.monotonic();
    if (olderQuota(q, this.quota)) return false;
    if (this.quota && q.settingsVersion === this.quota.settingsVersion && q.periodStart === this.quota.periodStart && q.revision === this.quota.revision && observed < this.quotaObservedAt) return false;
    this.quota = { ...q }; this.quotaObservedAt = observed;
    this.observeServerTime(response);
    this.creditDeadline = this.deadline(q.scope === 'lifetime' ? q.validUntil : Math.min(q.validUntil, q.periodEnd ?? Infinity), response);
    this.creditError = null;
    if (q.mode === 'credits') this.usageResetDeadline = 0;
    if (q.mode !== 'time' && this.usage) this.usage = { ...this.usage, limitSeconds: null, remainingSeconds: null, quotaExhausted: false };
    return true;
  }
  quotaStatus() {
    if (!this.quota) return null;
    return { ...this.quota, syncError: this.creditError,
      lastSyncedAgoSeconds: Math.max(0, Math.floor(this.monotonic() - this.quotaObservedAt)),
      verified: this.creditDeadline > this.monotonic() && !this.creditError };
  }
  creditFailed(code) {
    if (!this.isCreditLimited()) return;
    this.creditError = code || 'credit_usage_unavailable'; this.creditDeadline = 0;
  }
  async checkCreditAccess(model) {
    if (!this.isCreditLimited()) return;
    if (!this.session) throw new LicenseError('not_activated');
    const id = this.session.licenseId, generation = this.generation;
    const message = JSON.stringify({ domain: 'tokenx-usage-v2', session: this.session.session,
      runId: randomUUID(), sequence: 1, event: 'status', creditQuotaProtocol: 2, model });
    let result;
    try { result = await this.request('/v1/usage', { message, signature: this.device.sign(message) }); }
    catch (error) {
      if (this.generation !== generation || this.session?.licenseId !== id) throw new LicenseError('operation_cancelled');
      if (TERMINAL.has(error.code)) this.invalidate(error.code);
      else if (error.code !== 'model_pricing_unavailable') this.creditFailed(error.code);
      throw error;
    }
    if (this.generation !== generation || this.session?.licenseId !== id) throw new LicenseError('operation_cancelled');
    try { this.applyUsage(result, { event: 'status' }); }
    catch (error) { this.creditFailed(error.code || 'invalid_quota_response'); throw error; }
    if (!this.isAuthorized()) throw new LicenseError(this.pauseReason());
    return result;
  }
  applyUsage(response, { event = 'grant' } = {}) {
    const usage = response.usage;
    if (!usage || !Number.isFinite(response.serverTime) || ![usage.usedSeconds, usage.totalSeconds, usage.nextResetAt, usage.periodStart, usage.periodEnd].every(Number.isFinite) || (usage.limitSeconds !== null && (!Number.isFinite(usage.limitSeconds) || usage.limitSeconds <= 0)) || !/^\d{2}:\d{2}$/.test(usage.resetTime)) throw new LicenseError('invalid_usage_response');
    this.applyLicenseInfo(response);
    this.applyQuota(response);
    // An old grant/report cannot restore the prior policy after a newer quota
    // ACK. Time counters may still update when only credit revision is newer.
    if (response.quota && this.quota && (response.quota.settingsVersion < this.quota.settingsVersion || response.quota.mode !== this.quota.mode)) return this.usage;
    this.timePolicyVersion = this.quota?.settingsVersion ?? null;
    this.observeServerTime(response);
    this.usageRevision++;
    if (event === 'start' || event === 'heartbeat') this.usagePaused = false;
    else if (event === 'stop') this.usagePaused = true;
    this.usage = { tracked: usage.tracked === true, limitSeconds: usage.limitSeconds, usedSeconds: Math.max(0, usage.usedSeconds), remainingSeconds: usage.remainingSeconds, totalSeconds: Math.max(0, usage.totalSeconds), resetTime: usage.resetTime, nextResetAt: usage.nextResetAt, periodStart: usage.periodStart, periodEnd: usage.periodEnd, quotaExhausted: usage.quotaExhausted === true, active: usage.active === true && !this.usagePaused, timezone: 'Asia/Shanghai' };
    // UI elapsed time begins at response receipt; permission expires earlier.
    this.usageObservedAt = this.monotonic();
    this.clockSkewSeconds = Math.round(this.clock() - response.serverTime);
    this.usageResetDeadline = this.isCreditLimited() ? 0 : this.deadline(usage.nextResetAt, response);
    if (Number.isFinite(response.usageLeaseExpiresAt) && !this.usagePaused) {
      const quotaDeadline = usage.limitSeconds == null ? Infinity : response.serverTime + Math.max(0, usage.remainingSeconds || 0);
      this.usageDeadline = this.deadline(Math.min(response.usageLeaseExpiresAt, usage.nextResetAt, quotaDeadline), response);
    }
    else if (this.usagePaused || event !== 'status' || !usage.active) this.usageDeadline = 0;
    this.usageError = null;
    return this.usage;
  }
  usageStatus() {
    if (!this.usage) return null;
    if (this.quota?.mode === 'time' && this.timePolicyVersion !== this.quota.settingsVersion) {
      return { ...this.usage, active: false, policyPending: true, limitSeconds: null, remainingSeconds: null,
        syncError: 'usage_unavailable', leaseRemainingSeconds: 0, lastSyncedAgoSeconds: Math.max(0, Math.floor(this.monotonic() - this.usageObservedAt)) };
    }
    const elapsed = this.usage.active ? Math.max(0, Math.min(this.monotonic(), this.usageDeadline) - this.usageObservedAt) : 0;
    const usedSeconds = Math.floor(this.usage.usedSeconds + elapsed);
    const remainingSeconds = this.usage.limitSeconds == null ? null : Math.max(0, this.usage.limitSeconds - usedSeconds);
    return { ...this.usage, usedSeconds, remainingSeconds, totalSeconds: Math.floor(this.usage.totalSeconds + elapsed), quotaExhausted: this.usage.quotaExhausted || remainingSeconds === 0, active: this.usage.active && this.usageDeadline > this.monotonic(), syncError: this.usageError, lastSyncedAgoSeconds: Math.max(0, Math.floor(this.monotonic() - this.usageObservedAt)), leaseRemainingSeconds: Math.max(0, this.usageDeadline - this.monotonic()) };
  }
  pauseUsage() {
    this.usageRevision++; this.usagePaused = true;
    if (this.usage) this.usage = { ...this.usageStatus(), active: false };
    this.usageObservedAt = this.monotonic(); this.usageDeadline = 0;
  }
  usageFailed(code) {
    this.usageError = code || 'usage_unavailable';
    // A background network hiccup cannot revoke an already confirmed balance
    // before its existing deadline. Preflight and unsettled credit reports
    // remain fail-closed; this never extends the server's authorization.
    if (this.isCreditLimited() && !TRANSIENT.has(code)) this.creditFailed(code);
    if (TERMINAL.has(code)) this.invalidate(code);
  }
  invalidate(code) {
    this.lastError = code; this.grant = null; this.session = null; this.generation++;
    this.pauseUsage();
    this.licenseExpiresAt = undefined; this.licenseInfoObservedAt = -Infinity;
    this.quota = null; this.creditDeadline = 0; this.quotaObservedAt = -Infinity; this.creditError = null; this.timePolicyVersion = null;
    try { this.device.deleteSession(); } catch {}
    this.onInvalid(code);
  }
  commit(grant, generation) {
    if (generation !== this.generation) throw new LicenseError('operation_cancelled');
    if (this.session?.licenseId !== grant.licenseId) {
      this.licenseExpiresAt = undefined; this.licenseInfoObservedAt = -Infinity;
      this.quota = null; this.creditDeadline = 0; this.quotaObservedAt = -Infinity; this.creditError = null; this.timePolicyVersion = null;
    }
    this.applyLicenseInfo(grant);
    this.applyQuota(grant);
    if (grant.usageProtocol === 2) {
      // Token renewal and usage reports can complete in either order. A grant
      // requested before a pause or newer report may renew token permission,
      // but must never resurrect its old running state or replace newer totals.
      // An ordinal also protects changes within one monotonic clock tick.
      const sameLicense = this.session?.licenseId === grant.licenseId;
      if (!sameLicense) this.usagePaused = true;
      if (!sameLicense || grant[REQUEST_USAGE_REVISION] === undefined || grant[REQUEST_USAGE_REVISION] === this.usageRevision) this.applyUsage(grant);
      this.authorizationDeadline = this.deadline(Math.min(grant.leaseExpiresAt, grant.tokenExpiresAt), grant);
      this.renewDeadline = this.deadline(grant.renewAfter, grant);
    } else {
      this.usage = null; this.usageDeadline = 0;
      this.authorizationDeadline = this.monotonic() + Math.min(grant.leaseExpiresAt, grant.tokenExpiresAt) - this.clock();
      this.renewDeadline = this.monotonic() + grant.renewAfter - this.clock();
    }
    const session = { licenseId: grant.licenseId, session: grant.session, serviceUrl: this.serviceUrl };
    this.device.writeSession(session); this.session = session; this.grant = grant;
    this.failures = 0; this.nextRetry = 0; this.lastError = null; return grant.copilotToken;
  }
  async activate(code) {
    if (!/^TX-[0-9A-F\s-]{40,}$/i.test(String(code).trim())) throw new LicenseError('invalid_code');
    const generation = ++this.generation;
    return this.commit(await this.proof('activate', { code }), generation);
  }
  async restore() {
    if (!this.configured()) return false;
    this.session = this.device.readSession();
    if (!this.session) return false;
    if (this.session.serviceUrl !== this.serviceUrl && !this.previousServiceUrls.has(this.session.serviceUrl)) { this.session = null; return false; }
    try { this.device.identity(false); } catch (error) { this.session = null; this.lastError = error.code || 'device_store_unavailable'; throw error; }
    await this.renew(); return true;
  }
  async renew(force = false) {
    if (this.pending) return this.pending;
    if (!this.session) throw new LicenseError('not_activated');
    if (this.nextRetry > this.monotonic()) throw new LicenseError(this.lastError || 'verification_unavailable');
    const generation = this.generation;
    const work = (async () => {
      try { return this.commit(await this.proof('renew', { force }), generation); }
      catch (error) {
        if (generation !== this.generation) throw new LicenseError('operation_cancelled');
        this.lastError = error.code || 'verification_unavailable';
        if (TERMINAL.has(this.lastError)) this.invalidate(this.lastError);
        else { this.failures++; this.nextRetry = this.monotonic() + Math.min(60, 5 * 2 ** Math.min(this.failures - 1, 4)); }
        throw error;
      }
    })();
    this.pending = work; try { return await work; } finally { if (this.pending === work) this.pending = null; }
  }
  async token({ force = false } = {}) {
    if (force) this.grant = null;
    if (!force && this.hasAuthorization() && this.renewDeadline > this.monotonic()) {
      if (!this.isAuthorized()) throw new LicenseError(this.pauseReason());
      return this.grant.copilotToken;
    }
    let token;
    try { token = await this.renew(force); }
    catch (error) { if (!force && this.isAuthorized() && !TERMINAL.has(error.code)) return this.grant.copilotToken; throw error; }
    if (!this.isAuthorized()) throw new LicenseError(this.pauseReason());
    return token;
  }
  async tick() { if (this.session && this.nextRetry <= this.monotonic() && (!this.grant || this.renewDeadline <= this.monotonic())) await this.renew(); }
  disconnect() {
    this.device.deleteSession(); this.generation++; this.session = null; this.grant = null; this.nextRetry = 0; this.lastError = null;
    this.usage = null; this.usageDeadline = 0; this.usageError = null; this.usagePaused = true;
    this.licenseExpiresAt = undefined; this.licenseInfoObservedAt = -Infinity;
    this.quota = null; this.creditDeadline = 0; this.quotaObservedAt = -Infinity; this.creditError = null; this.timePolicyVersion = null;
  }
}
module.exports = { LicenseClient, LicenseError, TERMINAL };
