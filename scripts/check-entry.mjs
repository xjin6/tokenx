// Explicit deployment self-check. Uses only a newly issued temporary license;
// device keys/session stay in memory and no model inference is requested.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { LicenseClient } = require('../src/license-client');
const origin = process.env.TOKENX_ENTRY_TEST_ORIGIN || 'https://auth.tokenx.dns.army';
assert.ok(['https://auth.tokenx.dns.army','https://tokenx-access-entry-u6iytjp7.edgeone.dev'].includes(origin));
const cookieFile = process.env.TOKENX_ENTRY_COOKIE_FILE;
let lastResult = null;
const admin = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.tokenx-admin/cloudflare-secrets.json'), 'utf8')).ADMIN_SECRET;

function call(method, route, payload, administrator = false, browserOrigin) {
  const config = [`url = ${JSON.stringify(origin + route)}`, `request = ${JSON.stringify(method)}`];
  if (administrator) config.push(`header = ${JSON.stringify('Authorization: Bearer ' + admin)}`);
  if (browserOrigin) config.push(`header = ${JSON.stringify('Origin: ' + browserOrigin)}`);
  if (payload !== undefined) config.push('header = "Content-Type: application/json"', `data = ${JSON.stringify(JSON.stringify(payload))}`);
  // Headers and bodies enter curl via stdin, not process arguments or logs.
  const r = spawnSync('curl', ['--silent', '--show-error', '--proxy', '', '--noproxy', '*',
    ...(cookieFile ? ['--cookie',cookieFile] : []),
    '--connect-timeout', '8', '--max-time', '30', '--config', '-', '--write-out', '\n%{http_code}'],
  { input: config.join('\n') + '\n', encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (r.status !== 0) throw new Error('entry_network_error');
  const cut = r.stdout.lastIndexOf('\n');
  let body;
  try { body = JSON.parse(r.stdout.slice(0, cut)); } catch { throw new Error('entry_non_json_response'); }
  const status=Number(r.stdout.slice(cut+1));
  lastResult={status,error:typeof body?.error==='string'&&/^[a-z_]+$/.test(body.error)?body.error:undefined};
  return { status, body };
}

function identity() {
  let stored = null;
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    identity: () => ({ publicKey: pair.publicKey.export({ format: 'jwk' }) }),
    sign: message => crypto.sign('sha256', Buffer.from(message), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    readSession: () => stored,
    writeSession: value => { stored = value; },
    deleteSession: () => { stored = null; },
  };
}

let temporaryId;
let failed = false;
let step = 'health and administrator authentication';
try {
  assert.equal(call('GET', '/health').body.configured, true);
  assert.equal(call('GET', '/admin/api/licenses').status, 401);
  assert.equal(call('GET', '/admin/api/licenses', undefined, true, 'https://untrusted.invalid').status, 403);
  assert.equal(call('GET', '/admin/api/licenses', undefined, true, origin).status, 200);
  step = 'temporary issuance';
  const issued = call('POST', '/admin/api/licenses', {
    note: 'TokenX entry self-check · temporary', count: 1, expiresAt: Math.floor(Date.now() / 1000) + 900,
  }, true, origin);
  assert.equal(issued.status, 201);
  const record = issued.body.codes[0];temporaryId = record.id;
  const device = identity();
  const transport = async (url, body) => {
    assert.equal(new URL(url).origin, origin);
    return call('POST', new URL(url).pathname, body);
  };
  const client = new LicenseClient({ serviceUrl: origin, device, transport });
  step = 'device activation';
  await client.activate(record.code);
  assert.equal(client.isAuthorized(), true);
  assert.equal(client.grant.usageReporting, true);
  step = 'second-device rejection';
  const secondDevice = new LicenseClient({ serviceUrl: origin, device: identity(), transport });
  await assert.rejects(secondDevice.activate(record.code), /device_mismatch/);
  await new Promise(resolve => setTimeout(resolve, 3200));
  step = 'renewal';
  await client.renew();
  const message = JSON.stringify({ domain: 'tokenx-usage-v1', session: client.session.session,
    runId: crypto.randomUUID(), sequence: 1, event: 'start', sentAt: Math.floor(Date.now() / 1000) });
  const report = { message, signature: device.sign(message) };
  step = 'usage reporting';
  assert.equal(call('POST', '/v1/usage', report).status, 200);
  assert.equal(call('POST', '/v1/usage', report).body.duplicate, true);
  step = 'revocation';
  assert.equal(call('POST', '/admin/api/licenses/' + temporaryId + '/disable', {}, true, origin).status, 200);
  assert.equal(call('POST', '/v1/usage', report).body.error, 'license_disabled');
  await assert.rejects(client.renew(), /license_disabled/);
  assert.equal(client.isAuthorized(), false);
  console.log('PASS: admin authentication, same-origin protection, activation, second-device rejection, renewal, usage deduplication and revocation through the new entry.');
} catch {
  failed = true;
  console.error('FAIL: entry self-check at '+step+'. Last sanitized response: '+JSON.stringify(lastResult));
} finally {
  if (temporaryId) {
    try {
      assert.equal(call('DELETE', '/admin/api/licenses/' + temporaryId, undefined, true, origin).status, 200);
      assert.equal(call('DELETE', '/admin/api/licenses/' + temporaryId, undefined, true, origin).status, 404);
      console.log('PASS: temporary self-check license and related usage were deleted.');
    } catch {
      failed = true;
      const p = path.resolve('output/edgeone-entry/cleanup-required.json');
      fs.writeFileSync(p, JSON.stringify({ temporaryId, note: 'TokenX entry self-check · temporary' }) + '\n', { mode: 0o600 });
      console.error('Temporary cleanup needs attention; identifier saved privately in output/edgeone-entry/cleanup-required.json.');
    }
  }
}
if (failed) process.exitCode = 1;
