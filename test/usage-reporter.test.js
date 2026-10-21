const test = require('node:test');
const assert = require('node:assert/strict');
const { UsageReporter } = require('../lib/usage-reporter');

function fixture() {
  let now = 1000;
  const requests = [], errors = [];
  const client = { session: { session: 'test-session', licenseId: 'test-license' },
    grant: { usageReporting: true }, hasSession() { return !!this.session; }, isAuthorized() { return true; },
    async request(url, payload) { requests.push({ url, ...JSON.parse(payload.message) }); return { ok: true }; } };
  const device = { sign(message) { assert.match(message, /tokenx-usage-v1/); return 'test-signature'; } };
  const reporter = new UsageReporter({ client, device, clock: () => now, onError: error => errors.push(error) });
  return { client, reporter, requests, errors, advance(seconds) { now += seconds; } };
}

test('reports enabled connection every five minutes, with stop and a distinct resumed run', async () => {
  const f = fixture();
  await f.reporter.update(false); assert.equal(f.requests.length, 0);
  await f.reporter.update(true); assert.equal(f.requests[0].event, 'start');
  f.advance(299); await f.reporter.update(true); assert.equal(f.requests.length, 1);
  f.advance(1); await f.reporter.update(true); assert.equal(f.requests[1].event, 'heartbeat');
  f.advance(45); await f.reporter.update(false); assert.equal(f.requests[2].event, 'stop');
  assert.deepEqual(f.requests.map(r => r.sequence), [1, 2, 3]);
  f.advance(600); await f.reporter.update(true);
  assert.equal(f.requests[3].event, 'start');assert.notEqual(f.requests[0].runId, f.requests[3].runId);
});

test('closing report captures credentials before disconnect and start failures back off', async () => {
  const f = fixture();await f.reporter.update(true);
  const stopping = f.reporter.stop(); f.client.session = null; await stopping;
  assert.equal(f.requests[1].event, 'stop');assert.equal(f.requests[1].session, 'test-session');
  const broken = fixture(); let calls = 0;
  broken.client.request = async () => { calls++;throw Error('network unavailable'); };
  await broken.reporter.update(true);await broken.reporter.update(true);
  assert.equal(calls, 1);assert.equal(broken.errors.length, 1);
  broken.advance(300);await broken.reporter.update(true);assert.equal(calls, 2);
});

test('older server capability and expired authorization do not report usage', async () => {
  const f = fixture(); f.client.grant.usageReporting = false;await f.reporter.update(true);
  assert.equal(f.requests.length, 0);
  f.client.grant.usageReporting = true;f.client.isAuthorized = () => false;
  await f.reporter.update(true);assert.equal(f.requests.length, 0);
});
