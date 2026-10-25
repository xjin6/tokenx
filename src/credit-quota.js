// The server owns policy and counters. This module only validates its snapshot
// and orders updates from overlapping grants, usage reports and credit ACKs.
function validQuota(q, serverTime) {
  if (!q || !['none', 'time', 'credits'].includes(q.mode) || !Number.isFinite(serverTime)) return false;
  if (![q.settingsVersion, q.revision, q.validUntil, q.unpricedRequests, q.incompleteRequests].every(Number.isSafeInteger)) return false;
  if (q.settingsVersion < 0 || q.revision < 0 || q.unpricedRequests < 0 || q.incompleteRequests < 0 || q.validUntil < serverTime) return false;
  if (q.scope !== ({ none: 'none', time: 'daily', credits: 'lifetime' })[q.mode]) return false;
  const noPeriod = [q.periodStart, q.periodEnd, q.nextResetAt, q.resetTime, q.pendingResetTime].every(value => value === null);
  if (q.mode === 'credits') {
    if (!noPeriod) return false;
  } else if (!noPeriod || q.mode === 'time') {
    if (![q.periodStart, q.periodEnd, q.nextResetAt].every(Number.isSafeInteger) || q.periodStart >= q.periodEnd || q.nextResetAt !== q.periodEnd) return false;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(q.resetTime) || q.pendingResetTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(q.pendingResetTime)) return false;
  }
  if (!Number.isFinite(q.usedCredits) || q.usedCredits < 0 || typeof q.exhausted !== 'boolean' || typeof q.accountingBlocked !== 'boolean') return false;
  if (q.mode === 'credits') {
    if (!Number.isFinite(q.creditLimit) || q.creditLimit <= 0 || !Number.isFinite(q.remainingCredits) || q.remainingCredits < 0 || q.remainingCredits > q.creditLimit) return false;
    if (Math.abs(q.remainingCredits - Math.max(0, q.creditLimit - q.usedCredits)) > 0.000002) return false;
  } else if (q.creditLimit !== null || q.remainingCredits !== null) return false;
  return true;
}

function olderQuota(next, current) {
  if (!current) return false;
  if (next.settingsVersion !== current.settingsVersion) return next.settingsVersion < current.settingsVersion;
  // A policy switch always increments settingsVersion. Total credits never
  // gain a new generation merely because the calendar or time reset changed.
  if (next.mode !== current.mode || next.scope !== current.scope) return true;
  if (next.scope !== 'lifetime' && next.periodStart !== current.periodStart) return next.periodStart < current.periodStart;
  return next.revision < current.revision;
}

module.exports = { validQuota, olderQuota };
