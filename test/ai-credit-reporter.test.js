const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AiCreditReporter, REPORT_INTERVAL, RETENTION_SECONDS } = require('../lib/ai-credit-reporter');

const licenseA = '11111111-1111-4111-8111-111111111111';
const licenseB = '22222222-2222-4222-8222-222222222222';
function session(id, device = 'test-device-key-hash-12345', suffix = 'signature') {
  return { licenseId: id, session: Buffer.from(JSON.stringify({ id, device })).toString('base64url') + '.' + suffix };
}
function fixture(t, options = {}) {
  let now = 2_000_000_000;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-credit-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const requests = [], errors = [];
  const client = { grant: { aiCreditsReporting: 1 }, session: session(licenseA),
    async request(route, body) { requests.push({ route, body, message: JSON.parse(body.message) }); return { ok: true, batchId: JSON.parse(body.message).batchId }; },
    usageFailed() { throw Error('Telemetry must not invalidate time accounting'); } };
  const device = { sign(message) { assert.ok(Buffer.byteLength(message) <= 65536); return 'test-signature'; } };
  const config = { client, device, directory, clock: () => now, onError: error => errors.push(error), ...options };
  const reporter = new AiCreditReporter(config);
  const record = (extra = {}) => ({ model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0,
    cacheWriteTokens: 0, completedAt: now, ...extra });
  return { directory, client, device, reporter, requests, errors, config, record, advance: seconds => { now += seconds; } };
}

test('reports every five minutes and persists only allowlisted counters', async t => {
  const f = fixture(t); f.reporter.record(f.reporter.capture(), { ...f.record(), prompt: 'private prompt', session: 'secret', apiKey: 'secret' });
  await f.reporter.settle(); await f.reporter.tick(); assert.equal(f.requests.length, 0);
  f.advance(REPORT_INTERVAL - 1); await f.reporter.tick(); assert.equal(f.requests.length, 0);
  f.advance(1); await f.reporter.tick(); assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].route, '/v1/credits'); assert.equal(f.requests[0].message.domain, 'tokenx-ai-credits-v1');
  assert.equal(f.requests[0].message.records.length, 1);
  const text = fs.readFileSync(path.join(f.directory, fs.readdirSync(f.directory)[0]), 'utf8');
  for (const secret of ['private prompt', 'secret', 'signature']) assert.ok(!text.includes(secret));
  assert.equal(f.reporter.diagnostics().pendingRequests, 0);
});

test('lost acknowledgement retries the same immutable batch, even after session renewal', async t => {
  const f = fixture(t), seen = [];
  f.client.request = async (route, body) => { seen.push(JSON.parse(body.message)); if (seen.length === 1) throw Error('network'); return { ok: true, batchId: JSON.parse(body.message).batchId }; };
  f.reporter.record(f.reporter.capture(), f.record()); await f.reporter.flush({ force: true });
  assert.equal(f.reporter.diagnostics().pendingRequests, 1);
  f.reporter.record(f.reporter.capture(), f.record({ outputTokens: 200 }));
  f.client.session = session(licenseA, 'test-device-key-hash-12345', 'renewed-signature');
  f.advance(15); await f.reporter.tick();
  assert.equal(seen[0].batchId, seen[1].batchId); assert.deepEqual(seen[0].records, seen[1].records);
  assert.notEqual(seen[0].session, seen[1].session);
  assert.equal(seen.length, 3); assert.notEqual(seen[1].batchId, seen[2].batchId);
});

test('process restart recovers an unacknowledged batch without regenerating its ID', async t => {
  const f = fixture(t); const seen = [];
  f.client.request = async (_, body) => { seen.push(JSON.parse(body.message)); throw Error('offline'); };
  f.reporter.record(f.reporter.capture(), f.record()); await f.reporter.flush({ force: true });
  const restarted = new AiCreditReporter(f.config);
  f.client.request = async (_, body) => { seen.push(JSON.parse(body.message)); return { ok: true, batchId: JSON.parse(body.message).batchId }; };
  await restarted.tick();
  assert.equal(seen.length, 2); assert.equal(seen[0].batchId, seen[1].batchId); assert.deepEqual(seen[0].records, seen[1].records);
  assert.equal(restarted.diagnostics().pendingRequests, 0);
});

test('late old-license completion is retained separately and never sent as a new user', async t => {
  const f = fixture(t), old = f.reporter.capture(); f.client.session = session(licenseB);
  f.reporter.record(old, f.record()); f.reporter.record(f.reporter.capture(), f.record({ outputTokens: 200 }));
  await f.reporter.flush({ force: true });
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].message.records[0].outputTokens, 200);
  assert.equal(JSON.parse(Buffer.from(f.requests[0].message.session.split('.')[0], 'base64url')).id, licenseB);
  f.client.session = session(licenseA); await f.reporter.flush({ force: true });
  assert.equal(f.requests.length, 2); assert.equal(f.requests[1].message.records[0].outputTokens, 100);
});

test('key rotation isolates old device queue even on the same license', async t => {
  const f = fixture(t), old = f.reporter.capture(); f.reporter.record(old, f.record());
  f.client.session = session(licenseA, 'second-device-key-hash-12345');
  await f.reporter.flush({ force: true }); assert.equal(f.requests.length, 0);
  f.client.session = session(licenseA); await f.reporter.flush({ force: true }); assert.equal(f.requests.length, 1);
});

test('final flush captures the secure session before disconnect clears it', async t => {
  const f = fixture(t); f.reporter.record(f.reporter.capture(), f.record());
  const closing = f.reporter.flush({ force: true }); f.client.session = null;
  await closing; assert.equal(f.requests.length, 1); assert.ok(f.requests[0].message.session.endsWith('.signature'));
});

test('older backend has no telemetry traffic and malformed sessions cannot route usage', async t => {
  const f = fixture(t); f.client.grant.aiCreditsReporting = undefined;
  assert.equal(f.reporter.capture(), null); await f.reporter.flush({ force: true }); assert.equal(f.requests.length, 0);
  f.client.grant.aiCreditsReporting = 1; f.client.session.session = 'malformed';
  assert.equal(f.reporter.capture(), null);
});

test('retention and record limits are bounded with explicit coverage-gap diagnostics', async t => {
  const f = fixture(t, { maxRecords: 3 });
  for (let i = 0; i < 5; i++) f.reporter.record(f.reporter.capture(), f.record());
  await f.reporter.settle(); assert.equal(f.reporter.diagnostics().pendingRequests, 3); assert.equal(f.reporter.diagnostics().droppedRequests, 2);
  f.advance(RETENTION_SECONDS + 1); await f.reporter.flush({ force: true });
  assert.equal(f.reporter.diagnostics().pendingRequests, 0); assert.equal(f.reporter.diagnostics().droppedRequests, 5);
  assert.equal(f.requests.length, 0);
});

test('batch limits and concurrent flush calls cannot send the same batch in parallel', async t => {
  const f = fixture(t);
  for (let i = 0; i < 121; i++) f.reporter.record(f.reporter.capture(), f.record());
  await Promise.all([f.reporter.flush({ force: true }), f.reporter.flush({ force: true }), f.reporter.flush({ force: true })]);
  assert.deepEqual(f.requests.map(r => r.message.records.length), [50, 50, 21]);
  assert.equal(new Set(f.requests.map(r => r.message.batchId)).size, 3);
});

test('failed telemetry backs off without touching authorization or time usage', async t => {
  const f = fixture(t); let calls = 0;
  f.client.request = async () => { calls++; throw Object.assign(Error('device_mismatch'), { code: 'device_mismatch' }); };
  f.reporter.record(f.reporter.capture(), f.record()); await f.reporter.flush({ force: true });
  await f.reporter.tick(); assert.equal(calls, 1); assert.equal(f.reporter.diagnostics().lastError, 'device_mismatch');
  assert.ok(f.client.session); assert.equal(f.reporter.diagnostics().pendingRequests, 1);
});

test('corrupt queue is preserved and not overwritten with new batch IDs', async t => {
  const f = fixture(t); f.reporter.record(f.reporter.capture(), f.record()); await f.reporter.settle();
  const filename = path.join(f.directory, fs.readdirSync(f.directory)[0]); fs.writeFileSync(filename, '{broken');
  const restarted = new AiCreditReporter(f.config); restarted.record(restarted.capture(), f.record()); await restarted.flush({ force: true });
  assert.equal(fs.readFileSync(filename, 'utf8'), '{broken'); assert.equal(f.requests.length, 0);
  assert.equal(restarted.diagnostics().lastError, 'credit_queue_invalid');
});

test('a rejected future timestamp cannot block valid reports behind its immutable batch', async t => {
  const f = fixture(t);
  let rejectedId;
  f.client.request = async (_, body) => {
    const message = JSON.parse(body.message); f.requests.push(message);
    if (!rejectedId) {
      rejectedId = message.batchId;
      // Simulate a normal request finishing while the malformed batch is sent.
      f.reporter.record(f.reporter.capture(), f.record());
      throw Object.assign(Error('credit_report_expired'), { code: 'credit_report_expired' });
    }
    assert.notEqual(message.batchId, rejectedId);
    return { ok: true, batchId: message.batchId };
  };
  f.reporter.record(f.reporter.capture(), f.record({ completedAt: 2_000_000_000 + 86400 }));
  await f.reporter.flush({ force: true });
  assert.equal(f.requests.length, 2);
  assert.equal(f.reporter.diagnostics().pendingRequests, 0);
  assert.equal(f.reporter.diagnostics().droppedRequests, 1);
  assert.equal(f.reporter.diagnostics().lastError, 'credit_queue_coverage_gap');
  const restarted = new AiCreditReporter(f.config);
  assert.equal(restarted.diagnostics().droppedRequests, 1);
  assert.equal(restarted.diagnostics().pendingRequests, 0);
});

test('an acknowledgement for another batch preserves the original batch for a safe retry', async t => {
  const f = fixture(t), seen = [];
  f.client.request = async (_, body) => {
    const message = JSON.parse(body.message); seen.push(message);
    return { ok: true, batchId: seen.length === 1 ? 'wrong-batch' : message.batchId };
  };
  f.reporter.record(f.reporter.capture(), f.record());
  await f.reporter.flush({ force: true });
  assert.equal(f.reporter.diagnostics().pendingRequests, 1);
  assert.equal(f.reporter.diagnostics().lastError, 'invalid_credit_response');
  f.advance(15); await f.reporter.tick();
  assert.equal(seen[0].batchId, seen[1].batchId);
  assert.equal(f.reporter.diagnostics().pendingRequests, 0);
});
