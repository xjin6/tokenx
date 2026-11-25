const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProxyDiagnostics } = require('../src/proxy-diagnostics');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-payload-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, directory: path.join(root, 'diagnostics') };
}
const event = { kind: 'upstream_response', source: 'upstream', path: '/v1/responses', model: 'gpt-6-astra',
  status: 413, requestBytes: 28000000, wireBytes: 28000000, elapsedMs: 42, attempt: 1 };

test('durable diagnostic records exclude bodies, keys, URLs, user identifiers and unapproved headers', async t => {
  const f = fixture(t), diagnostics = createProxyDiagnostics({ directory: f.directory, version: '2.3.2' });
  diagnostics.record({ ...event, requestId: diagnostics.id(), path: '/v1/responses?secret=PRIVATE_QUERY',
    body: 'PRIVATE_PROMPT', response: 'PRIVATE_REPLY', user: 'PRIVATE_USER', licenseId: 'PRIVATE_LICENSE',
    headers: { authorization: 'Bearer PRIVATE_TOKEN', 'set-cookie': 'PRIVATE_COOKIE', via: 'PRIVATE_VIA',
      server: 'nginx', 'cf-ray': '0123456789abcdef-HKG', 'x-request-id': 'abc12345-0000-0000-0000-123456789abc' } });
  diagnostics.record({ ...event, model: 'ghu_PRIVATE_MODEL', headers: { server: 'PRIVATE_SERVER', 'x-request-id': 'ghu_PRIVATE_ID' } });
  await diagnostics.idle();
  const filename = path.join(f.directory, 'proxy.jsonl'), text = fs.readFileSync(filename, 'utf8');
  assert.ok(!text.includes('PRIVATE_') && !text.includes('Bearer') && !text.includes('?secret'));
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].requestBytes, 28000000); assert.equal(rows[0].server, 'nginx');
  assert.equal(rows[0].cfRay, '0123456789abcdef-HKG'); assert.equal(rows[1].model, 'other');
  if (process.platform !== 'win32') assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  assert.equal(diagnostics.snapshot().writeFailures, 0);
});

test('rotation keeps two bounded logs and the in-memory history is bounded independently', async t => {
  const f = fixture(t), diagnostics = createProxyDiagnostics({ directory: f.directory, maxBytes: 1800 });
  for (let n = 0; n < 75; n++) { diagnostics.record({ ...event, attempt: n }); await diagnostics.idle(); }
  const names = fs.readdirSync(f.directory).sort();
  assert.deepEqual(names, ['proxy.jsonl', 'proxy.previous.jsonl']);
  for (const name of names) {
    const filename = path.join(f.directory, name);
    assert.ok(fs.statSync(filename).size <= 1800);
    fs.readFileSync(filename, 'utf8').trim().split('\n').forEach(line => assert.doesNotThrow(() => JSON.parse(line)));
  }
  assert.equal(diagnostics.snapshot().records.length, 60);
  assert.equal(diagnostics.snapshot().writeFailures, 0);
});

test('symlinked log destinations fail independently without touching the target or losing in-memory evidence', async t => {
  const f = fixture(t), external = path.join(f.root, 'user-owned.txt');
  fs.writeFileSync(external, 'preserve me'); fs.mkdirSync(f.directory);
  try { fs.symlinkSync(external, path.join(f.directory, 'proxy.jsonl')); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('Symlink creation unavailable'); return; } throw error; }
  const diagnostics = createProxyDiagnostics({ directory: f.directory });
  diagnostics.record(event); await diagnostics.idle();
  assert.equal(fs.readFileSync(external, 'utf8'), 'preserve me');
  assert.equal(diagnostics.snapshot().records.length, 1);
  assert.equal(diagnostics.snapshot().writeFailures, 1);
});

test('logging backlog is bounded and cannot delay a model response', async t => {
  const f = fixture(t), diagnostics = createProxyDiagnostics({ directory: f.directory });
  for (let n = 0; n < 200; n++) diagnostics.record(event);
  assert.equal(diagnostics.snapshot().records.length, 60);
  assert.equal(diagnostics.snapshot().dropped, 136);
  await diagnostics.idle();
  assert.equal(diagnostics.snapshot().writeFailures, 0);
});
