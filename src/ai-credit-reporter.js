const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { sanitizeRecord } = require('./ai-credit-usage');

const REPORT_INTERVAL = 300;
const RETENTION_SECONDS = 30 * 86400;
const MAX_RECORDS = 10_000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_RECORDS = 50;
const MAX_SIGNED_BYTES = 64 * 1024;
// These replies definitively reject the immutable payload. Replaying it can
// never repair a bad timestamp/counter, and must not starve newer observations.
const REJECTED_BATCH = new Set(['credit_report_expired', 'invalid_credit_report', 'credit_batch_conflict']);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');

// Session contents are used only in memory to route a batch to the same
// license AND key that made its requests. Neither the session nor key is saved.
function currentIdentity(client) {
  if (client.grant?.aiCreditsReporting !== 1 || typeof client.session?.session !== 'string') return null;
  try {
    const value = JSON.parse(Buffer.from(client.session.session.split('.')[0], 'base64url').toString());
    if (value.id !== client.session.licenseId || typeof value.device !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value.device)) return null;
    return { licenseId: value.id, deviceHash: value.device, session: client.session.session };
  } catch { return null; }
}

class AiCreditReporter {
  constructor({ client, device, directory = path.join(os.homedir(), '.tokenx', 'ai-usage'),
    clock = () => Date.now() / 1000, onError = () => {}, maxRecords = MAX_RECORDS, retentionSeconds = RETENTION_SECONDS } = {}) {
    this.client = client; this.device = device; this.directory = directory; this.clock = clock; this.onError = onError;
    this.maxRecords = maxRecords; this.retentionSeconds = retentionSeconds;
    this.states = new Map(); this.inflight = null; this.nextReport = 0; this.failures = 0;
    this.lastError = null; this.lastSuccessAt = null;
    this.client.creditReportingGuard = () => this.accessBlocked();
  }
  capture() {
    const identity = currentIdentity(this.client);
    if (!identity) return null;
    // Deliberately omit credentials from the object held by an inference stream.
    return { licenseId: identity.licenseId, deviceHash: identity.deviceHash };
  }
  stateFor(identity) {
    const key = hash(identity.licenseId + ':' + identity.deviceHash);
    if (this.states.has(key)) return this.states.get(key);
    const state = { key, licenseId: identity.licenseId, deviceHash: identity.deviceHash,
      active: [], batches: [], droppedRequests: 0, coverageGapAt: null, updatedAt: Math.floor(this.clock()),
      revision: 0, savedRevision: 0, writing: null, blocked: false };
    const file = path.join(this.directory, key + '.json');
    try {
      const size = fs.statSync(file).size;
      if (size > MAX_FILE_BYTES) throw Error('credit_queue_invalid');
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.version !== 1 || data.licenseId !== state.licenseId || data.deviceHash !== state.deviceHash ||
          !Array.isArray(data.active) || !Array.isArray(data.batches) || data.batches.length > this.maxRecords ||
          data.active.length > this.maxRecords || !Number.isSafeInteger(data.droppedRequests) || data.droppedRequests < 0) throw Error('credit_queue_invalid');
      const stored = record => {
        if (!record || !Number.isSafeInteger(record.completedAt)) throw Error('credit_queue_invalid');
        return sanitizeRecord(record, this.clock);
      };
      state.active = data.active.map(stored);
      state.batches = data.batches.map(batch => {
        if (!uuid(batch.batchId) || !Array.isArray(batch.records) || !batch.records.length || batch.records.length > MAX_BATCH_RECORDS) throw Error('credit_queue_invalid');
        return { batchId: batch.batchId, records: batch.records.map(stored) };
      });
      if (new Set(state.batches.map(batch => batch.batchId)).size !== state.batches.length) throw Error('credit_queue_invalid');
      state.droppedRequests = data.droppedRequests;
      state.coverageGapAt = Number.isSafeInteger(data.coverageGapAt) ? data.coverageGapAt
        : data.droppedRequests ? (Number.isSafeInteger(data.updatedAt) ? data.updatedAt : Math.floor(this.clock())) : null;
      this.prune(state);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Preserve an unreadable queue for diagnosis instead of overwriting it
        // or turning previously accepted but unacknowledged batches into new IDs.
        state.blocked = true; state.active = []; state.batches = []; this.error('credit_queue_invalid');
      }
    }
    this.states.set(key, state);
    return state;
  }
  error(code) {
    this.lastError = code;
    this.client.creditFailed?.('credit_usage_unavailable');
    try { this.onError(code); } catch {}
  }
  touch(state) { state.revision++; state.updatedAt = Math.floor(this.clock()); }
  count(state) { return state.active.length + state.batches.reduce((sum, batch) => sum + batch.records.length, 0); }
  prune(state) {
    const cutoff = Math.floor(this.clock()) - this.retentionSeconds;
    const droppedRecords = [];
    state.active = state.active.filter(record => { if (record.completedAt < cutoff) { droppedRecords.push(record); return false; } return true; });
    // An immutable batch cannot be split after its acknowledgement was lost.
    state.batches = state.batches.filter(batch => {
      if (batch.records.some(record => record.completedAt < cutoff)) { droppedRecords.push(...batch.records); return false; } return true;
    });
    while (this.count(state) > this.maxRecords && state.batches.length) droppedRecords.push(...state.batches.shift().records);
    if (this.count(state) > this.maxRecords) droppedRecords.push(...state.active.splice(0, this.count(state) - this.maxRecords));
    if (droppedRecords.length) this.noteDropped(state, droppedRecords);
  }
  noteDropped(state, records) {
    state.droppedRequests += records.length;
    const at = Math.min(Math.floor(this.clock()), Math.max(...records.map(record => record.completedAt)));
    state.coverageGapAt = Math.max(state.coverageGapAt ?? 0, at);
    this.touch(state); this.error('credit_queue_coverage_gap');
  }
  record(identity, record) {
    if (!identity || typeof identity.licenseId !== 'string' || typeof identity.deviceHash !== 'string') return;
    try {
      const state = this.stateFor(identity);
      if (state.blocked) return;
      state.active.push(sanitizeRecord(record, this.clock)); this.touch(state); this.prune(state);
      void this.persist(state);
      if (!this.nextReport) this.nextReport = this.clock() + REPORT_INTERVAL;
      // High throughput fills bounded batches sooner; each call still goes
      // through one serial sender and the same retry/backoff guard.
      if (state.active.length >= MAX_BATCH_RECORDS && !this.failures) this.nextReport = Math.min(this.nextReport, this.clock());
      const current = currentIdentity(this.client);
      if (this.client.isCreditLimited?.() && current?.licenseId === identity.licenseId && current.deviceHash === identity.deviceHash) {
        this.nextReport = this.clock(); void this.flush({ force: true });
      }
    } catch { this.error('credit_queue_unavailable'); }
  }
  serialized(state) {
    return JSON.stringify({ version: 1, licenseId: state.licenseId, deviceHash: state.deviceHash,
      active: state.active, batches: state.batches, droppedRequests: state.droppedRequests, coverageGapAt: state.coverageGapAt, updatedAt: state.updatedAt });
  }
  persist(state) {
    if (state.blocked) return Promise.resolve(false);
    if (state.writing) return state.writing;
    state.writing = (async () => {
      try {
        await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 });
        while (state.savedRevision !== state.revision) {
          const revision = state.revision, payload = this.serialized(state);
          if (Buffer.byteLength(payload) > MAX_FILE_BYTES) throw Error('credit_queue_too_large');
          const temporary = path.join(this.directory, state.key + '.' + randomUUID() + '.tmp');
          let handle;
          try {
            handle = await fs.promises.open(temporary, 'wx', 0o600);
            await handle.writeFile(payload); await handle.sync(); await handle.close(); handle = null;
            await fs.promises.rename(temporary, path.join(this.directory, state.key + '.json'));
            state.savedRevision = revision;
          } finally {
            if (handle) await handle.close().catch(() => {});
            await fs.promises.unlink(temporary).catch(() => {});
          }
        }
        return true;
      } catch { this.error('credit_queue_unavailable'); return false; }
    })().finally(() => { state.writing = null; });
    return state.writing;
  }
  diagnostics() {
    const identity = currentIdentity(this.client), state = identity ? this.stateFor(identity) : null;
    return { supported: !!identity, pendingRequests: state ? this.count(state) : 0,
      droppedRequests: state?.droppedRequests || 0, coverageGapAt: state?.coverageGapAt ?? null, queueBlocked: !!state?.blocked, lastError: this.lastError,
      lastSuccessAgoSeconds: this.lastSuccessAt === null ? null : Math.max(0, Math.floor(this.clock() - this.lastSuccessAt)) };
  }
  accessBlocked() {
    if (!this.client.isCreditLimited?.()) return false;
    const identity = currentIdentity(this.client);
    if (!identity) return true;
    const state = this.stateFor(identity);
    return state.blocked || this.count(state) > 0 || state.savedRevision !== state.revision
      || state.coverageGapAt !== null;
  }
  tick() { return this.flush(); }
  async beforeInference(model, service = 'codex') {
    if (!this.client.isCreditLimited?.()) {
      await this.client.checkServiceAccess?.(service, model);
      // A current service check can also switch from Time to Credits.
      if (!this.client.isCreditLimited?.()) return;
    }
    const identity = currentIdentity(this.client), generation = this.client.generation;
    const deny = () => { this.client.creditFailed?.('credit_usage_unavailable'); throw Object.assign(Error('credit_usage_unavailable'), { code: 'credit_usage_unavailable' }); };
    if (!identity) return deny();
    if (this.inflight) await this.inflight;
    await this.flush({ force: true });
    const current = currentIdentity(this.client);
    if (this.client.generation !== generation || current?.licenseId !== identity.licenseId || current?.deviceHash !== identity.deviceHash) throw Object.assign(Error('operation_cancelled'), { code: 'operation_cancelled' });
    if (!this.client.isCreditLimited?.()) return this.client.checkServiceAccess?.(service, model);
    const state = this.stateFor(identity);
    if (state.blocked || this.count(state) || !await this.persist(state)) return deny();
    // A total allowance has no reset boundary. A missing historical charge
    // cannot become free usage simply by waiting until the next day.
    if (state.coverageGapAt !== null) return deny();
    await this.client.checkCreditAccess(model, service);
    // A concurrent completion may have appeared while access was checked.
    // Drain it before forwarding another inference request.
    if (this.count(state)) {
      await this.flush({ force: true });
      if (this.count(state) || !this.client.isAuthorized()) return deny();
    }
  }
  flush({ force = false } = {}) {
    if (this.inflight) return this.inflight;
    const identity = currentIdentity(this.client);
    if (!identity || !force && this.nextReport > this.clock()) return Promise.resolve();
    const state = this.stateFor(identity);
    const generation = this.client.generation;
    if (state.blocked) return Promise.resolve();
    this.prune(state);
    this.nextReport = this.clock() + REPORT_INTERVAL;
    this.inflight = (async () => {
      try {
        // Drain a modest number of batches per tick. Inference never awaits this.
        for (let sent = 0; sent < 4; sent++) {
          if (!state.batches.length && state.active.length) {
            state.batches.push({ batchId: randomUUID(), records: state.active.splice(0, MAX_BATCH_RECORDS) }); this.touch(state);
          }
          const batch = state.batches[0];
          if (!batch) break;
          // Persist the chosen ID BEFORE any network send. A restart after a
          // lost ACK will resend the identical records under that same ID.
          if (!await this.persist(state)) throw Error('credit_queue_unavailable');
          const latest = currentIdentity(this.client);
          // A captured session permits the final disconnect flush; a renewed
          // session for the same key is preferable and never changes the batch.
          const credential = latest?.licenseId === identity.licenseId && latest.deviceHash === identity.deviceHash ? latest.session : identity.session;
          const message = JSON.stringify({ domain: 'tokenx-ai-credits-v1', session: credential,
            batchId: batch.batchId, records: batch.records });
          if (Buffer.byteLength(message) > MAX_SIGNED_BYTES) throw Error('credit_batch_too_large');
          const signature = this.device.sign(message);
          let result;
          try { result = await this.client.request('/v1/credits', { message, signature }); }
          catch (error) {
            if (!REJECTED_BATCH.has(error?.code)) throw error;
            // Never split/re-ID a batch whose acceptance might be uncertain.
            // Retire this whole rejected payload; keep a visible local gap.
            if (state.batches[0]?.batchId === batch.batchId) state.batches.shift();
            this.noteDropped(state, batch.records);
            if (!await this.persist(state)) throw Error('credit_queue_unavailable');
            this.failures = 0; this.error('credit_queue_coverage_gap');
            continue;
          }
          if (result.ok !== true || result.batchId !== batch.batchId) throw Error('invalid_credit_response');
          const stillCurrent = currentIdentity(this.client);
          if (this.client.generation === generation && stillCurrent?.licenseId === identity.licenseId && stillCurrent.deviceHash === identity.deviceHash) {
            this.client.applyQuota?.(result);
          }
          if (state.batches[0]?.batchId === batch.batchId) state.batches.shift();
          this.touch(state);
          if (!await this.persist(state)) throw Error('credit_queue_unavailable');
          this.failures = 0; this.lastError = state.droppedRequests ? 'credit_queue_coverage_gap' : null; this.lastSuccessAt = this.clock();
        }
        if (this.count(state)) this.nextReport = this.clock() + 15;
      } catch (error) {
        this.failures++;
        // Telemetry errors must not invalidate authorization or stop Codex.
        const code = /^[a-z_]{1,60}$/.test(error?.code || error?.message || '') ? (error.code || error.message) : 'credit_reporting_unavailable';
        this.error(code);
        this.nextReport = this.clock() + Math.min(300, 15 * 2 ** Math.min(this.failures - 1, 5));
      }
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
  async settle() { await Promise.all([...this.states.values()].map(state => this.persist(state))); }
}

module.exports = { AiCreditReporter, currentIdentity, REPORT_INTERVAL, RETENTION_SECONDS, MAX_RECORDS, MAX_BATCH_RECORDS, MAX_SIGNED_BYTES };
