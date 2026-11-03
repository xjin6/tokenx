const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable, PassThrough, Readable } = require('node:stream');
const { createServiceTransport } = require('../src/service-transport');

const options = { hostname: 'fixture.invalid', method: 'POST', path: '/v1/activate' };
function fixture(overrides = {}) {
  const sockets = [], calls = [], routes = [];
  const socket = () => { const s = new PassThrough(); sockets.push(s); return s; };
  const send = createServiceTransport({
    directConnect: async (host, timeout) => { routes.push({ host, timeout }); return socket(); },
    proxyConnect: async () => { throw Error('Unexpected proxy discovery'); },
    request: (opts, receive) => {
      const chunks = [];
      return new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); }, final(done) {
        calls.push({ options: opts, body: Buffer.concat(chunks).toString() });
        const reply = Readable.from([Buffer.from('{"ok":true}')]); reply.statusCode = 200;
        receive(reply); done();
      } });
    },
    ...overrides,
  });
  return { send, sockets, calls, routes, socket };
}

test('verification uses an 8-second direct handshake and sends the proof once', async () => {
  const f = fixture();
  assert.deepEqual(await f.send(options, '{"proof":"fixture"}'), { status: 200, body: { ok: true } });
  assert.equal(f.routes[0].timeout, 8000);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].body, '{"proof":"fixture"}');
  assert.equal(f.calls[0].options.createConnection(), f.sockets[0]);
  assert.equal(f.sockets[0].destroyed, true);
});

test('only a failed handshake falls back to the configured proxy, before sending credentials', async () => {
  const socket = new PassThrough(); let proxyCalls = 0;
  const f = fixture({ directConnect: async () => { throw Error('unreachable'); },
    proxyConnect: async (host, timeout) => { proxyCalls++; assert.equal(host, options.hostname); assert.equal(timeout, 8000); return socket; } });
  await f.send(options, 'fixture');
  assert.equal(proxyCalls, 1); assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].options.createConnection(), socket);
});

test('HTTP errors and truncated responses never replay a single-use proof', async () => {
  for (const body of ['{"error":"license_disabled"}', '<html>gateway failure</html>']) {
    let sent = 0;
    const f = fixture({ request: (_, receive) => new Writable({ write(c, e, done) { done(); }, final(done) {
      sent++; const response = Readable.from([Buffer.from(body)]); response.statusCode = 503; receive(response); done();
    } }) });
    if (body[0] === '{') assert.equal((await f.send(options, 'fixture')).status, 503);
    else await assert.rejects(f.send(options, 'fixture'), /invalid_service_response/);
    assert.equal(sent, 1);
  }
});

test('a late handshake after timeout is destroyed without sending a proof or trying a proxy', async () => {
  let release, sent = 0, proxyCalls = 0;
  const socket = new PassThrough();
  const f = fixture({ timeoutMs: 5, directConnect: () => new Promise(resolve => { release = resolve; }),
    proxyConnect: async () => { proxyCalls++; }, request: () => { sent++; } });
  await assert.rejects(f.send(options, 'fixture'), /verification_timeout/);
  release(socket); await new Promise(setImmediate);
  assert.equal(socket.destroyed, true); assert.equal(sent, 0); assert.equal(proxyCalls, 0);
});

test('the total deadline covers a stalled response body and destroys all streams', async () => {
  const incoming = new PassThrough(); incoming.statusCode = 200;
  let outgoing;
  const f = fixture({ timeoutMs: 10, request: (_, receive) => {
    outgoing = new Writable({ write(c, e, done) { done(); }, final(done) { receive(incoming); incoming.write('{'); done(); } });
    return outgoing;
  } });
  await assert.rejects(f.send(options, 'fixture'), /verification_timeout/);
  assert.equal(incoming.destroyed, true); assert.equal(outgoing.destroyed, true); assert.equal(f.sockets[0].destroyed, true);
});

test('oversized verification responses are bounded', async () => {
  const f = fixture(); await assert.rejects(f.send(options, 'fixture', 2), /response_too_large/);
  assert.equal(f.sockets[0].destroyed, true);
});

test('Node uses the preselected socket rather than opening a second connection', async t => {
  // A local plaintext fixture socket stands in for an already verified tunnel.
  // No TLS validation settings or public endpoints are changed by this test.
  const http = require('node:http'), https = require('node:https'), net = require('node:net');
  let requests = 0;
  const server = http.createServer((req, res) => { requests++; req.resume(); res.end('{"ok":true}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const send = createServiceTransport({ timeoutMs: 1000, request: https.request,
    directConnect: () => new Promise((resolve, reject) => {
      const socket = net.connect(server.address().port, '127.0.0.1', () => resolve(socket)); socket.on('error', reject);
    }) });
  assert.equal((await send(options, 'fixture')).body.ok, true);
  assert.equal(requests, 1);
});
