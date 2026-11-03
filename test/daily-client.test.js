const test = require('node:test');
const assert = require('node:assert/strict');
const { LicenseClient } = require('../src/license-client');
const { UsageReporter } = require('../src/usage-reporter');
const CODE = 'TX-' + 'A'.repeat(40);

// A strict server contract double: elapsed time and persistent allowance live
// here, independently of every new client/reporter and the wall-clock offset.
function fixture({ limit = 120, resetAfter = 1000 } = {}) {
  let mono = 10, wallOffset = 180, stored = null, used = 0, active = null, tracked = false;
  let periodStart = 1000, periodEnd = 1000 + resetAfter, delay = 0, fail = null, loseAck = false;
  const reports = [], invalid = [], runs = new Map();
  const now = () => 1000 + mono - 10;
  function settle() {
    if (active) { used += Math.max(0, Math.min(now(), active.until) - active.since); active.since = now(); }
    if (now() >= periodEnd) { periodStart = periodEnd; periodEnd += 86400; used = 0; active = null; tracked = false; }
  }
  function snapshot() {
    settle();
    return { ok: true, usageProtocol: 2, serverTime: now(), usageLeaseExpiresAt: active && active.until > now() ? active.until : null, reportAfter: 50,
      usage: { tracked, limitSeconds: limit, usedSeconds: used, remainingSeconds: limit == null ? null : Math.max(0, limit - used), totalSeconds: used,
        resetTime: '00:00', nextResetAt: periodEnd, periodStart, periodEnd, quotaExhausted: limit != null && used >= limit, active: !!active && active.until > now(), timezone: 'Asia/Shanghai' } };
  }
  const device = { identity: () => ({ publicKey: { x: 'test-x', y: 'test-y' } }), sign: () => 'test-signature', readSession: () => stored, writeSession: value => { stored = value; }, deleteSession: () => { stored = null; } };
  const transport = async (url, body) => {
    if (fail) return { status: 503, body: { error: fail } };
    let result;
    if (url.endsWith('/challenge')) {
      assert.equal(body.usageProtocol, 2);
      return { status: 200, body: { challengeId: 'id', message: JSON.stringify({ domain: 'tokenx-device-proof-v1', purpose: body.purpose, id: 'id', publicKey: device.identity().publicKey, usageProtocol: 2 }) } };
    }
    if (url.endsWith('/usage')) {
      const report = JSON.parse(body.message); reports.push(report);
      assert.equal(report.domain, 'tokenx-usage-v2'); assert.equal('sentAt' in report, false);
      settle();
      if (report.event !== 'status') {
        const sequence = runs.get(report.runId);
        if (sequence == null && (report.event !== 'start' || report.sequence !== 1)) return { status: 409, body: { error: 'usage_run_closed' } };
        if (sequence == null || report.sequence > sequence) {
          if (report.event === 'start' && sequence != null) return { status: 409, body: { error: 'usage_run_closed' } };
          tracked = true; runs.set(report.runId, report.sequence);
          const seconds = report.event === 'stop' ? 0 : Math.min(60, limit == null ? 60 : Math.max(0, limit - used), periodEnd - now());
          active = seconds ? { since: now(), until: now() + seconds } : null;
        }
      }
      result = snapshot();
      if (loseAck) { loseAck = false; throw Error('lost acknowledgement'); }
    } else {
      result = { ...snapshot(), licenseId: 'license', session: 'bound-session', copilotToken: 'temporary-token', usageReporting: true, tokenExpiresAt: now() + 3600, leaseExpiresAt: now() + 1200, renewAfter: now() + 900 };
    }
    mono += delay; delay = 0;
    return { status: 200, body: result };
  };
  const make = () => {
    const client = new LicenseClient({ serviceUrl: 'https://test.invalid', device, transport, clock: () => now() + wallOffset, monotonicClock: () => mono, onInvalid: code => invalid.push(code) });
    return { client, reporter: new UsageReporter({ client, device }) };
  };
  return { ...make(), make, reports, invalid, snapshot, advance: seconds => { mono += seconds; },
    set wallOffset(value) { wallOffset = value; }, set delay(value) { delay = value; }, set fail(value) { fail = value; }, set loseAck(value) { loseAck = value; }, get stored() { return stored; } };
}

test('a three-minute-fast Windows clock and later wall-clock jumps do not change v2 accounting or access', async () => {
  const f = fixture(); await f.client.activate(CODE);
  assert.equal(f.client.hasAuthorization(), true); assert.equal(f.client.isAuthorized(), false);
  assert.equal(f.client.usageStatus().tracked, false);
  await assert.rejects(f.client.token(), /usage_unavailable/);
  await f.reporter.update(true); assert.equal(f.client.isAuthorized(), true);
  assert.equal(f.reporter.diagnostics().clockSkewSeconds, 180);
  f.advance(20); f.wallOffset = -86400;
  assert.equal(f.client.usageStatus().usedSeconds, 20); assert.equal(await f.client.token(), 'temporary-token');
  f.wallOffset = 86400 * 10; f.advance(40);
  assert.equal(f.client.isAuthorized(), false);
  await assert.rejects(f.client.token(), /usage_unavailable/);
  assert.equal(f.client.hasSession(), true);
});

test('response latency never extends a usage deadline and offline time beyond the lease is not displayed as use', async () => {
  const f = fixture(); await f.client.activate(CODE); f.delay = 7; await f.reporter.update(true);
  assert.equal(f.client.usageStatus().leaseRemainingSeconds, 53);
  f.advance(53); assert.equal(f.client.isAuthorized(), false);
  const known = f.client.usageStatus().usedSeconds;
  f.advance(300); assert.equal(f.client.usageStatus().usedSeconds, known);
  f.fail = 'verification_unavailable'; await f.reporter.update(true);
  assert.equal(f.client.usageStatus().syncError, 'verification_unavailable');
  assert.equal(f.client.hasSession(), true);
  assert.equal(JSON.stringify(f.reporter.diagnostics()).includes('bound-session'), false);
});

test('slow successful heartbeats renew before the existing deadline instead of adding latency each cycle', async () => {
  const f = fixture({ limit: 600 }); await f.client.activate(CODE);
  f.delay = 12; await f.reporter.update(true);
  for (let cycle = 0; cycle < 4; cycle++) {
    const deadline = f.client.usageDeadline;
    const wait = f.reporter.nextReport - f.client.monotonic();
    assert.ok(wait > 0);
    assert.ok(f.reporter.nextReport + 12 < deadline, 'next slow response must fit within the current lease');
    f.advance(wait); f.delay = 12; await f.reporter.update(true);
    assert.equal(f.client.isAuthorized(), true); assert.ok(f.client.usageDeadline > deadline);
  }
  assert.equal(f.reports.length, 5);
});

test('pause reports stop, immediately revokes the local lease, and resume/restart preserve server allowance', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true); f.advance(12);
  const stopping = f.reporter.update(false); assert.equal(f.client.isAuthorized(), false); await stopping;
  assert.equal(f.client.usageStatus().usedSeconds, 12); f.advance(100);
  assert.equal(f.client.usageStatus().usedSeconds, 12);
  await f.reporter.update(true); assert.equal(f.client.usageStatus().remainingSeconds, 108);
  f.advance(8); await f.reporter.stop();
  const restarted = f.make(); await restarted.client.restore(); await restarted.reporter.update(true);
  assert.equal(restarted.client.usageStatus().usedSeconds, 20);
  assert.equal(restarted.client.usageStatus().remainingSeconds, 100);
  assert.equal(restarted.client.isAuthorized(), true);
});

test('daily exhaustion keeps activation and resumes through the same run at the server reset', async () => {
  const f = fixture({ limit: 30, resetAfter: 80 }); await f.client.activate(CODE); await f.reporter.update(true);
  f.advance(30); assert.equal(f.client.isAuthorized(), false); assert.equal(f.client.pauseReason(), 'daily_limit_reached');
  await assert.rejects(f.client.token(), /daily_limit_reached/);
  f.advance(20); await f.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'status'); assert.equal(f.client.hasSession(), true); assert.ok(f.stored);
  f.advance(30); await f.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'heartbeat'); assert.equal(f.client.isAuthorized(), true);
  assert.equal(f.client.usageStatus().remainingSeconds, 30); assert.deepEqual(f.invalid, []);
});

test('an activation already exhausted can start a fresh run after reset without invalid sequence numbers', async () => {
  const f = fixture({ limit: 30, resetAfter: 80 }); await f.client.activate(CODE); await f.reporter.update(true); f.advance(30); await f.reporter.stop();
  const restarted = f.make(); await restarted.client.restore(); await restarted.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'status');
  f.advance(50); await restarted.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'start'); assert.equal(f.reports.at(-1).sequence, 1);
  assert.equal(restarted.client.isAuthorized(), true);
});

test('a lost start ACK retries the same signed message without extending the reserved interval', async () => {
  const f = fixture(); await f.client.activate(CODE); f.loseAck = true; await f.reporter.update(true);
  assert.equal(f.client.isAuthorized(), false); assert.equal(f.reports.length, 1);
  f.advance(5); await f.reporter.update(true);
  assert.deepEqual(f.reports[1], f.reports[0]); assert.equal(f.client.usageStatus().leaseRemainingSeconds, 55);
  assert.equal(f.client.isAuthorized(), true); assert.equal(f.client.usageStatus().usedSeconds, 5);
});

test('manual disable on the usage endpoint is terminal; ordinary sync errors leave unlimited access intact', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true); f.advance(50); f.fail = 'license_disabled';
  await f.reporter.update(true); assert.equal(f.client.hasSession(), false); assert.equal(f.stored, null); assert.deepEqual(f.invalid, ['license_disabled']);
  const unlimited = fixture({ limit: null }); await unlimited.client.activate(CODE); unlimited.fail = 'verification_unavailable'; await unlimited.reporter.update(true);
  assert.equal(unlimited.client.isAuthorized(), true); assert.equal(unlimited.client.usageStatus().tracked, false);
  assert.equal(await unlimited.client.token(), 'temporary-token');
});


function holdNextRenewal(client) {
  const transport = client.transport;
  let release, captured;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { captured = resolve; });
  client.transport = async (url, body) => {
    const response = await transport(url, body);
    if (url.endsWith('/renew')) {
      client.transport = transport;
      captured();
      await gate;
    }
    return response;
  };
  return { ready, release };
}

test('a delayed token renewal preserves a completed pause and its confirmed total', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true);
  const originalAuthorization = f.client.authorizationDeadline;
  f.advance(20);
  const held = holdNextRenewal(f.client), renewal = f.client.renew(); await held.ready;
  f.advance(5); await f.reporter.update(false);
  assert.equal(f.client.usageStatus().usedSeconds, 25);
  held.release(); await renewal; f.advance(10);
  assert.equal(f.client.usageStatus().usedSeconds, 25);
  assert.equal(f.client.usageStatus().active, false);
  assert.equal(f.client.usageDeadline, 0);
  assert.equal(f.client.isAuthorized(), false);
  assert.equal(f.client.hasAuthorization(), true);
  assert.ok(f.client.authorizationDeadline > originalAuthorization, 'the token renewal itself must still commit');
  assert.equal(f.snapshot().usage.usedSeconds, 25);
});

test('pause and renewal in the same clock tick retain the later paused state', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true);
  const held = holdNextRenewal(f.client), renewal = f.client.renew(); await held.ready;
  await f.reporter.update(false); held.release(); await renewal;
  f.advance(10);
  assert.equal(f.client.usageStatus().usedSeconds, 0);
  assert.equal(f.client.usageStatus().active, false);
  assert.equal(f.client.usageDeadline, 0);
});

test('a delayed token renewal cannot shorten a newer heartbeat usage lease or replace its snapshot', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true); f.advance(50);
  const held = holdNextRenewal(f.client), renewal = f.client.renew(); await held.ready;
  await f.reporter.update(true);
  const newerLease = f.client.usageDeadline, newerUsage = f.client.usageStatus();
  held.release(); await renewal;
  assert.equal(f.client.usageDeadline, newerLease);
  assert.deepEqual(f.client.usageStatus(), newerUsage);
  f.advance(15); assert.equal(f.client.isAuthorized(), true);
  assert.equal(f.client.usageStatus().usedSeconds, 65);
});


test('renewal and status during an unacknowledged stop preserve local pause until a new start', async () => {
  const f = fixture(); await f.client.activate(CODE); await f.reporter.update(true); f.advance(20);
  const transport = f.client.transport;
  let release, captured;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { captured = resolve; });
  f.client.transport = async (url, body) => {
    if (url.endsWith('/usage') && JSON.parse(body.message).event === 'stop') {
      captured(); await gate;
    }
    return transport(url, body);
  };
  const stopping = f.reporter.update(false); await ready;
  f.advance(5); await f.client.renew();
  let pausedCount = f.client.usageStatus().usedSeconds;
  assert.equal(f.client.usageStatus().active, false);
  assert.equal(f.client.isAuthorized(), false);
  f.advance(5); assert.equal(f.client.usageStatus().usedSeconds, pausedCount);
  const status = await f.client.request('/v1/usage', { message: JSON.stringify({ domain: 'tokenx-usage-v2', runId: 'status-run', sequence: 1, event: 'status' }), signature: 'test-signature' });
  f.client.applyUsage(status, { event: 'status' });
  pausedCount = f.client.usageStatus().usedSeconds;
  f.advance(5); assert.equal(f.client.usageStatus().usedSeconds, pausedCount);
  assert.equal(f.client.usageStatus().active, false);
  assert.equal(f.client.usageDeadline, 0);
  release(); await stopping;
  assert.equal(f.client.usageStatus().usedSeconds, 35);
  assert.equal(f.client.usageStatus().active, false);
  await f.reporter.update(true);
  assert.equal(f.client.isAuthorized(), true);
  f.advance(5); assert.equal(f.client.usageStatus().usedSeconds, 40);
});

test('an exhausted status poll just before reset resumes on the first tick after the boundary', async () => {
  const f = fixture({ limit: 30, resetAfter: 60 }); await f.client.activate(CODE); await f.reporter.update(true);
  f.advance(50); await f.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'status');
  f.advance(11); await f.reporter.update(true);
  assert.equal(f.reports.at(-1).event, 'heartbeat');
  assert.equal(f.client.isAuthorized(), true);
  assert.equal(f.client.usageStatus().remainingSeconds, 30);
});
