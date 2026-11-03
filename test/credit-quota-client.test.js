const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LicenseClient } = require('../src/license-client');
const { UsageReporter } = require('../src/usage-reporter');
const { AiCreditReporter } = require('../src/ai-credit-reporter');
const { validQuota, olderQuota } = require('../src/credit-quota');

const CODE = 'TX-' + 'A'.repeat(40);
function fixture(t) {
  let mono = 100, wallOffset = 180, stored = null;
  const id = '11111111-1111-4111-8111-111111111111';
  const identity = { id, device: 'device-key-hash-fixture-123456', version: 1 };
  const session = Buffer.from(JSON.stringify(identity)).toString('base64url') + '.fixture';
  const state = { mode: 'credits', limit: 100, used: 20, version: 1, revision: 2, period: 1000, end: 2000, unpriced: 0 };
  const calls = [], batches = new Set();
  let nextFailure = null, loseAck = false, omitQuota = false;
  const now = () => 1000 + mono - 100;
  function quota(overrides = {}) {
    return { mode: state.mode, scope: state.mode === 'credits' ? 'lifetime' : state.mode === 'time' ? 'daily' : 'none', settingsVersion: state.version, revision: state.revision,
      periodStart: state.mode === 'credits' ? null : state.period, periodEnd: state.mode === 'credits' ? null : state.end,
      resetTime: state.mode === 'credits' ? null : '04:00', pendingResetTime: null, nextResetAt: state.mode === 'credits' ? null : state.end,
      creditLimit: state.mode === 'credits' ? state.limit : null, usedCredits: state.used,
      remainingCredits: state.mode === 'credits' ? Math.max(0, state.limit - state.used) : null,
      exhausted: state.mode === 'credits' && state.used >= state.limit,
      accountingBlocked: state.mode === 'credits' && state.unpriced > 0,
      unpricedRequests: state.unpriced, incompleteRequests: 0, validUntil: now() + 60, ...overrides };
  }
  function response(overrides = {}) {
    return { ok: true, usageProtocol: 2, serverTime: now(), ...(omitQuota ? {} : { quota: quota() }),
      usageLeaseExpiresAt: now() + 60, reportAfter: 50,
      usage: { tracked: true, usedSeconds: 10, totalSeconds: 100, limitSeconds: state.mode === 'time' ? 7200 : null,
        remainingSeconds: state.mode === 'time' ? 7190 : null, periodStart: state.period, periodEnd: state.end,
        nextResetAt: state.end, resetTime: '04:00', active: true, quotaExhausted: false }, ...overrides };
  }
  const device = { identity: () => ({ publicKey: { x: 'x', y: 'y' } }), sign: () => 'fixture-signature',
    readSession: () => stored, writeSession: value => { stored = value; }, deleteSession: () => { stored = null; } };
  const client = new LicenseClient({ serviceUrl: 'https://fixture.invalid', device, clock: () => now() + wallOffset, monotonicClock: () => mono,
    transport: async (url, body) => {
      calls.push({ url, body });
      if (nextFailure) { const error = nextFailure; nextFailure = null; return { status: 503, body: { error } }; }
      if (url.endsWith('/challenge')) {
        assert.equal(body.creditQuotaProtocol, 2);
        return { status: 200, body: { challengeId: 'id', message: JSON.stringify({ domain: 'tokenx-device-proof-v1', id: 'id', purpose: body.purpose, publicKey: device.identity().publicKey, creditQuotaProtocol: 2 }) } };
      }
      if (url.endsWith('/credits')) {
        const report = JSON.parse(body.message);
        if (!batches.has(report.batchId)) {
          batches.add(report.batchId);
          for (const record of report.records) {
            if (record.inputTokens === null) state.unpriced++;
            else state.used += record.inputTokens / 1000;
            state.revision++;
          }
        }
        if (loseAck) { loseAck = false; throw Error('Lost ACK'); }
        return { status: 200, body: { ok: true, batchId: report.batchId, serverTime: now(), quota: quota() } };
      }
      if (url.endsWith('/usage')) {
        const report = JSON.parse(body.message); assert.equal(report.creditQuotaProtocol, 2);
        if (report.model === 'unknown-model') return { status: 400, body: { error: 'model_pricing_unavailable' } };
        return { status: 200, body: response() };
      }
      return { status: 200, body: response({ licenseId: id, session, usageReporting: true, aiCreditsReporting: 1,
        copilotToken: 'fixture-upstream', tokenExpiresAt: now() + 3600, leaseExpiresAt: now() + 1200, renewAfter: now() + 900 }) };
    } });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-quota-client-'));
  t.after(() => fs.rmSync(directory, { force: true, recursive: true }));
  const reporter = new AiCreditReporter({ client, device, directory, clock: () => client.serverNow() });
  const usage = new UsageReporter({ client, device });
  const record = (overrides = {}) => ({ model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 1,
    cachedInputTokens: 0, cacheWriteTokens: 0, completedAt: Math.floor(now()), ...overrides });
  return { client, reporter, usage, state, calls, quota, response, record, now,
    advance: n => { mono += n; }, set wallOffset(v) { wallOffset = v; }, set fail(v) { nextFailure = v; },
    set loseAck(v) { loseAck = v; }, set omitQuota(v) { omitQuota = v; } };
}

test('credit access uses fresh server counters and never interpolates credits from idle time or wall clock jumps', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  assert.equal(f.client.isCreditLimited(), true); assert.equal(f.client.isAuthorized(), true);
  f.advance(20); f.wallOffset = 86400;
  assert.equal(f.client.quotaStatus().usedCredits, 20); assert.equal(f.client.quotaStatus().remainingCredits, 80);
  assert.equal(f.client.serverNow(), 1020);
  f.advance(41); assert.equal(f.client.isAuthorized(), false);
  await f.client.checkCreditAccess('gpt-6-astra'); assert.equal(f.client.isAuthorized(), true);
  assert.equal(f.client.quotaStatus().usedCredits, 20);
});

test('a transient background heartbeat failure retains only the existing credit lease and recovers automatically', async t => {
  const f = fixture(t); await f.client.activate(CODE); await f.usage.update(true);
  const deadline = f.client.creditDeadline;
  f.advance(50); f.fail = 'entry_upstream_timeout'; await f.usage.update(true);
  assert.equal(f.client.isAuthorized(), true); assert.equal(f.client.creditDeadline, deadline);
  f.advance(5); await f.usage.update(true);
  assert.equal(f.client.isAuthorized(), true); assert.ok(f.client.creditDeadline > deadline);
  const recovered = f.client.creditDeadline;
  f.client.usageFailed('verification_unavailable'); f.advance(61);
  assert.equal(f.client.creditDeadline, recovered); assert.equal(f.client.isAuthorized(), false);
  assert.equal(f.client.hasSession(), true, 'outages do not discard activation');
});

test('slow credit heartbeats schedule against the credit deadline', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  const transport=f.client.transport;
  f.client.transport=async(url,body)=>{const response=await transport(url,body);if(url.endsWith('/usage'))f.advance(14);return response;};
  await f.usage.update(true);
  for(let i=0;i<3;i++){
    assert.ok(f.usage.nextReport+14<f.client.creditDeadline);
    f.advance(f.usage.nextReport-f.client.monotonic());await f.usage.update(true);
    assert.equal(f.client.isAuthorized(),true);
  }
});

test('older quota ACKs and grants cannot revive credit balance or switch policy back', async t => {
  const f = fixture(t); await f.client.activate(CODE); const oldGrant = { ...f.client.grant };
  f.state.used = 100; f.state.revision++;
  f.client.applyQuota({ serverTime: f.now(), quota: f.quota() });
  assert.equal(f.client.pauseReason(), 'credit_limit_reached');
  f.client.commit(oldGrant, f.client.generation);
  assert.equal(f.client.quota.usedCredits, 100); assert.equal(f.client.isAuthorized(), false);
  f.state.mode = 'time'; f.state.version++;
  f.client.applyUsage(f.response(), { event: 'start' }); assert.equal(f.client.isCreditLimited(), false);
  f.client.commit(oldGrant, f.client.generation);
  assert.equal(f.client.quota.mode, 'time'); assert.equal(f.client.usage.limitSeconds, 7200); assert.equal(f.client.isAuthorized(), true);
});

test('day changes and renewed sessions do not refill credits; only a larger assigned allowance resumes access', async t => {
  const f = fixture(t); await f.client.activate(CODE); const session = f.client.session.session;
  await f.usage.update(true); f.state.used = 120; f.state.revision++;
  f.client.applyQuota({ serverTime: f.now(), quota: f.quota() });
  await assert.rejects(f.client.checkCreditAccess('gpt-6-astra'), /credit_limit_reached/);
  f.advance(86400); f.state.period += 86400; f.state.end += 86400;
  await f.client.renew(true); await f.usage.update(true);
  assert.equal(f.client.isAuthorized(), false); assert.equal(f.client.quota.usedCredits, 120);
  assert.equal(f.client.quota.remainingCredits, 0); assert.equal(f.client.quota.nextResetAt, null);
  assert.equal(f.client.session.session, session);
  const report=JSON.parse(f.calls.filter(c=>c.url.endsWith('/usage')).at(-1).body.message);
  assert.equal(report.event,'status','exhausted total credits poll for an administrator, not a new daily lease');
  f.client.disconnect();await f.client.activate(CODE);
  assert.equal(f.client.quota.usedCredits,120);assert.equal(f.client.isAuthorized(),false);
  f.state.limit = 200; f.state.version++; await f.client.checkCreditAccess('gpt-6-astra');
  assert.equal(f.client.quota.remainingCredits, 80); assert.equal(f.client.isAuthorized(), true);
});

test('network, invalid quota and unknown usage pause access; an unpriced model alone does not disable the account', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  await assert.rejects(f.client.checkCreditAccess('unknown-model'), /model_pricing_unavailable/);
  assert.equal(f.client.isAuthorized(), true); assert.equal(f.client.hasSession(), true);
  f.fail = 'verification_unavailable'; await assert.rejects(f.client.checkCreditAccess('gpt-6-astra'), /verification_unavailable/);
  assert.equal(f.client.isAuthorized(), false); assert.equal(f.client.hasSession(), true);
  await f.client.checkCreditAccess('gpt-6-astra'); assert.equal(f.client.isAuthorized(), true);
  f.omitQuota = true; await assert.rejects(f.client.checkCreditAccess('gpt-6-astra'), /invalid_quota_response/);
  assert.equal(f.client.isAuthorized(), false); f.omitQuota = false;
  f.state.unpriced = 1; f.state.revision++;
  await assert.rejects(f.client.checkCreditAccess('gpt-6-astra'), /credit_usage_unavailable/);
  assert.equal(f.client.hasSession(), true);
  f.advance(86400);f.state.period+=86400;f.state.end+=86400;await f.client.renew(true);
  await assert.rejects(f.client.checkCreditAccess('gpt-6-astra'), /credit_usage_unavailable/);
  assert.equal(f.client.quota.accountingBlocked,true,'a new day cannot erase missing historical charges');
});

test('credit-mode completion reports immediately and the next inference waits for its acknowledged balance', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  f.reporter.record(f.reporter.capture(), f.record({ inputTokens: 80000 }));
  await assert.rejects(f.reporter.beforeInference('gpt-6-astra'), /credit_limit_reached/);
  assert.equal(f.state.used, 100); assert.equal(f.client.quota.usedCredits, 100);
  assert.equal(f.reporter.diagnostics().pendingRequests, 0);
  assert.equal(f.calls.filter(c => c.url.endsWith('/credits')).length, 1);
});

test('a lost reporting acknowledgement retries the same batch before granting another credit request', async t => {
  const f = fixture(t); await f.client.activate(CODE); f.loseAck = true;
  f.reporter.record(f.reporter.capture(), f.record()); await f.reporter.beforeInference('gpt-6-astra');
  const reports = f.calls.filter(c => c.url.endsWith('/credits')).map(c => JSON.parse(c.body.message));
  assert.equal(reports.length, 2); assert.equal(reports[0].batchId, reports[1].batchId);
  assert.equal(f.state.used, 21); assert.equal(f.client.quota.usedCredits, 21); assert.equal(f.client.isAuthorized(), true);
});

test('missing response counters block credit access after reporting without changing time counters or activation', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  f.reporter.record(f.reporter.capture(), f.record({ inputTokens: null }));
  await assert.rejects(f.reporter.beforeInference('gpt-6-astra'), /credit_usage_unavailable/);
  assert.equal(f.client.quota.accountingBlocked, true); assert.equal(f.client.usage.usedSeconds, 10); assert.equal(f.client.hasSession(), true);
});

test('an old-license credit ACK cannot apply its quota to a newly activated session', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  let finish; const request = f.client.request.bind(f.client);
  f.client.request = async (route, body) => route === '/v1/credits'
    ? new Promise(resolve => { finish = () => resolve({ ok: true, batchId: JSON.parse(body.message).batchId, serverTime: f.now(), quota: f.quota({ usedCredits: 100, remainingCredits: 0, exhausted: true }) }); }) : request(route, body);
  f.reporter.record(f.reporter.capture(), f.record());
  while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
  f.client.generation++; f.client.quota = { ...f.quota(), usedCredits: 5, remainingCredits: 95 };
  finish(); await f.reporter.inflight;
  assert.equal(f.client.quota.usedCredits, 5);
});

test('a local coverage gap survives day changes and reporter restart for the same total-credit allowance', async t => {
  const f = fixture(t); await f.client.activate(CODE);
  const state=f.reporter.stateFor(f.reporter.capture());
  f.reporter.noteDropped(state,[f.record()]);await f.reporter.settle();
  f.client.applyUsage(f.response(),{event:'heartbeat'});
  assert.equal(f.client.isAuthorized(),false);assert.equal(f.client.pauseReason(),'credit_usage_unavailable');
  await assert.rejects(f.reporter.beforeInference('gpt-6-astra'),/credit_usage_unavailable/);
  f.advance(86400);f.state.period+=86400;f.state.end+=86400;
  await f.client.renew(true);f.client.applyUsage(f.response(),{event:'heartbeat'});
  assert.equal(f.client.isAuthorized(),false);
  const restarted=new AiCreditReporter({client:f.client,device:f.client.device,directory:f.reporter.directory,clock:()=>f.client.serverNow()});
  assert.equal(restarted.diagnostics().droppedRequests,1);
  await assert.rejects(restarted.beforeInference('gpt-6-astra'),/credit_usage_unavailable/);
});

test('lifetime quota validation rejects daily-reset payloads and orders costs by cumulative revision', async t => {
  const f=fixture(t),q=f.quota();
  assert.equal(validQuota(q,f.now()),true);
  assert.equal(validQuota({...q,scope:'daily'},f.now()),false);
  for(const [field,value] of [['periodStart',1000],['periodEnd',2000],['nextResetAt',2000],['resetTime','04:00'],['pendingResetTime','05:00']])
    assert.equal(validQuota({...q,[field]:value},f.now()),false,field);
  assert.equal(olderQuota({...q,revision:q.revision-1},q),true);
  assert.equal(olderQuota({...q,revision:q.revision+1},q),false);
  assert.equal(olderQuota({...q,mode:'time',scope:'daily'},q),true);
});

test('exhausted total credits poll at the normal bounded interval rather than waking on the time reset', async t => {
  const f=fixture(t);await f.client.activate(CODE);await f.usage.update(true);
  f.state.used=100;f.state.revision++;
  f.client.applyQuota({serverTime:f.now(),quota:f.quota()});
  f.advance(50);await f.usage.update(true);
  const count=f.calls.filter(c=>c.url.endsWith('/usage')).length;
  f.advance(1);await f.usage.update(true);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/usage')).length,count);
  f.advance(49);await f.usage.update(true);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/usage')).length,count+1);
  assert.equal(JSON.parse(f.calls.filter(c=>c.url.endsWith('/usage')).at(-1).body.message).event,'status');
  assert.equal(f.client.quota.usedCredits,100);assert.equal(f.client.hasSession(),true);
});
