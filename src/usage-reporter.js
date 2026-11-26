const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');

const REPORT_INTERVAL = 300;
const STATUS_INTERVAL = 300;

// V2 authorizes short server-timed intervals. The clock is monotonic and no
// client wall-clock timestamp participates in proof or daily accounting.
class UsageReporter {
  constructor({ client, device, clock, onError = () => {} }) {
    this.client = client; this.device = device;
    this.clock = clock || client.monotonic?.bind(client) || (() => performance.now() / 1000);
    this.onError = onError; this.run = null; this.nextReport = 0; this.nextStatus = 0;
    this.sentAt = 0; this.queue = Promise.resolve(); this.failures = 0;
    this.lastError = null; this.lastEvent = null; this.lastSuccessAt = null;
    this.statusRun = null; this.enabled = false;
  }
  protocol() { return this.client.grant?.usageProtocol === 2 ? 2 : 1; }
  statusInterval() { return this.client.isCreditLimited?.() ? 50 : STATUS_INTERVAL; }
  diagnostics() {
    return { protocol: this.protocol(), clockSkewSeconds: this.client.clockSkewSeconds ?? null, lastError: this.lastError, lastEvent: this.lastEvent,
      lastSuccessAgoSeconds: this.lastSuccessAt == null ? null : Math.max(0, Math.floor(this.clock() - this.lastSuccessAt)),
      reporting: !!this.run?.started };
  }
  enqueue(run, event, { resumeOnAllowance = false } = {}) {
    const snapshot = { session: this.client.session?.session, licenseId: this.client.session?.licenseId,
      generation: this.client.generation, serviceProtocol: this.client.session?.serviceProtocol };
    const protocol = run.protocol;
    // V1 remains compatible with an older unlimited server. V2 never sends it.
    const sentAt = protocol === 1 ? (this.sentAt = Math.max(Math.floor(Date.now() / 1000), this.sentAt + 1)) : null;
    const work = async () => {
      if (!snapshot.session) return;
      // Retry an unacknowledged v2 report verbatim. The server's sequence
      // deduplication recovers a lost ACK without reserving a second interval.
      const message = protocol === 2 && run.pending && event !== 'stop' && event !== 'status'
        ? run.pending : JSON.stringify({ domain: 'tokenx-usage-v' + protocol, session: snapshot.session,
          runId: run.id, sequence: ++run.sequence, event, ...(protocol === 1 ? { sentAt } : {
            creditQuotaProtocol: 2, ...(snapshot.serviceProtocol ? { serviceProtocol: snapshot.serviceProtocol } : {}),
          }) });
      if (protocol === 2 && event !== 'status') run.pending = message;
      const actualEvent = JSON.parse(message).event;
      this.lastEvent = actualEvent;
      const requestStarted = this.clock();
      const result = await this.client.request('/v1/usage', { message, signature: this.device.sign(message) },
        { ...snapshot, serviceProtocol: JSON.parse(message).serviceProtocol });
      if (result.ok !== true) throw Object.assign(Error('invalid_usage_response'), { code: 'invalid_usage_response' });
      run.pending = null;
      if (actualEvent !== 'status') run.started = actualEvent !== 'stop';
      // A late closing report must not update a new license, a resumed run, or
      // an explicitly disconnected UI. The server still receives its stop.
      const sameSession = this.client.session?.licenseId === snapshot.licenseId && this.client.generation === snapshot.generation;
      if (protocol === 2 && sameSession && (actualEvent === 'status' || this.run === run || (!this.run && actualEvent === 'stop'))) {
        this.client.applyUsage(result, { event: actualEvent });
        // A status check cannot grant a new lease. Once added allowance is
        // confirmed, let the next enabled tick request it without another wait.
        if (actualEvent === 'status' && resumeOnAllowance && this.enabled && (this.client.isCreditLimited?.() ? !this.client.quotaBlocked() : this.client.usageStatus?.()?.remainingSeconds > 0)) this.nextReport = this.clock();
        if (this.client.quotaBlocked?.() && !this.client.isCreditLimited?.()) this.nextReport = Math.min(this.nextReport, Math.max(this.clock() + 1, this.client.usageResetDeadline));
        if (actualEvent !== 'status' && actualEvent !== 'stop') {
          const interval = Number.isFinite(result.reportAfter) ? Math.max(1, Math.min(300, result.reportAfter)) : 50;
          // reportAfter starts at the server snapshot, not response receipt.
          // Subtract latency and leave enough headroom for the next round trip.
          // Never extend a lease locally to conceal a network outage.
          const received = this.clock(), latency = Math.max(0, received - requestStarted);
          const deadline = this.client.isCreditLimited?.() ? this.client.creditDeadline : this.client.usageDeadline;
          const margin = Math.max(10, latency + 5);
          this.nextReport = Math.max(received + 1, Math.min(requestStarted + interval,
            Number.isFinite(deadline) && deadline > 0 ? deadline - margin : Infinity));
          // A recovered ACK may describe a reservation that expired while the
          // network was down. The deduplicated report grants no new time; ask
          // for the next sequence promptly once remaining allowance is known.
          const usage = this.client.usageStatus?.();
          if (usage?.limitSeconds != null && usage.remainingSeconds > 0 && usage.leaseRemainingSeconds <= 0) {
            this.nextReport = Math.min(this.nextReport, this.clock() + 1);
          }
          if (this.client.quotaBlocked?.() && !this.client.isCreditLimited?.()) this.nextReport = Math.min(this.nextReport, Math.max(this.clock() + 1, this.client.usageResetDeadline));
        }
      }
      this.failures = 0; this.lastError = null; this.lastSuccessAt = this.clock();
    };
    this.queue = this.queue.then(work).catch(error => {
      // An earlier device session's loss/denial cannot reschedule a new
      // session's heartbeats or propagate revocation through its callback.
      if (this.client.generation !== snapshot.generation || this.client.session?.licenseId !== snapshot.licenseId) return;
      const code = error.code || 'usage_unavailable';
      this.lastError = code; this.failures++;
      // A failed v2 start retains its run/sequence for a safe retry. V1 servers
      // have no lease ACK to recover, so preserve the old best-effort behavior.
      if ((protocol === 1 && !run.started || code === 'usage_run_closed') && this.run === run) this.run = null;
      const backoff = protocol === 2 ? Math.min(60, 5 * 2 ** Math.min(this.failures - 1, 4)) : REPORT_INTERVAL;
      this.nextReport = this.clock() + backoff; this.nextStatus = this.clock() + backoff;
      this.client.usageFailed?.(code);
      this.onError(code);
    });
    return this.queue;
  }
  newRun(licenseId) { return { id: randomUUID(), licenseId, sequence: 0, started: false, protocol: this.protocol(), pending: null }; }
  update(enabled) {
    this.enabled = !!enabled;
    const baseAuthorized = this.client.hasAuthorization ? this.client.hasAuthorization() : this.client.isAuthorized();
    const supported = this.client.grant?.usageReporting === true || this.protocol() === 2;
    const eligible = enabled && this.client.hasSession() && baseAuthorized && supported;
    const licenseId = this.client.session?.licenseId;
    if (this.run && (!eligible || this.run.licenseId !== licenseId)) {
      const previous = this.run; this.run = null; this.nextReport = 0;
      this.client.pauseUsage?.();
      if (licenseId === previous.licenseId) this.enqueue(previous, 'stop');
      this.nextStatus = this.clock() + this.statusInterval();
    }
    if (!eligible) {
      if (this.protocol() === 2 && this.client.hasSession() && supported && this.nextStatus <= this.clock()) {
        this.nextStatus = this.clock() + this.statusInterval();
        if (!this.statusRun || this.statusRun.licenseId !== licenseId) this.statusRun = this.newRun(licenseId);
        this.enqueue(this.statusRun, 'status');
      }
      return this.queue;
    }
    if (this.nextReport > this.clock()) return this.queue;
    const quotaBlocked = this.protocol() === 2 && this.client.quotaBlocked?.();
    // Credit budgets are total assigned amounts. Poll for an administrator's
    // increase; only time limits may resume at a daily reset boundary.
    const waitingForCredit = quotaBlocked && this.client.isCreditLimited?.();
    const waitingForReset = quotaBlocked && !waitingForCredit && this.client.usageResetDeadline > this.clock();
    this.nextReport = this.clock() + (this.protocol() === 2 ? 50 : REPORT_INTERVAL);
    if (waitingForReset || waitingForCredit) {
      if (waitingForReset) this.nextReport = Math.min(this.nextReport, this.client.usageResetDeadline);
      if (!this.statusRun || this.statusRun.licenseId !== licenseId) this.statusRun = this.newRun(licenseId);
      return this.enqueue(this.statusRun, 'status', { resumeOnAllowance: true });
    }
    if (!this.run) this.run = this.newRun(licenseId);
    return this.enqueue(this.run, this.run.started ? 'heartbeat' : 'start');
  }
  stop() {
    this.enabled = false;
    const run = this.run; this.run = null; this.nextReport = 0; this.nextStatus = this.clock() + this.statusInterval();
    this.client.pauseUsage?.();
    return run ? this.enqueue(run, 'stop') : this.queue;
  }
}

module.exports = { UsageReporter, REPORT_INTERVAL };
