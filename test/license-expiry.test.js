const test = require('node:test');
const assert = require('node:assert/strict');
const { LicenseClient } = require('../src/license-client');

function fixture() {
  let clock = 1000;
  const pending = [];
  const client = new LicenseClient({ serviceUrl: 'https://fixture.invalid',
    device: { writeSession() {}, deleteSession() {} }, clock: () => clock,
    transport: () => new Promise(resolve => pending.push(resolve)) });
  const grant = (licenseId, expiry) => ({ licenseId, session: 'fixture-session', copilotToken: 'fixture-only',
    tokenExpiresAt: 4000, leaseExpiresAt: 2200, renewAfter: 1900,
    ...(expiry === undefined ? {} : { licenseExpiresAt: expiry }) });
  return { client, pending, grant, advance(n) { clock += n; } };
}

test('plan expiration is distinct from a short credential lease and resets between activations', () => {
  const f = fixture();
  f.client.commit(f.grant('one', 999999), 0);
  assert.equal(f.client.licenseExpiresAt, 999999);
  f.client.commit(f.grant('one'), 0);
  assert.equal(f.client.licenseExpiresAt, 999999, 'missing old-service metadata cannot become unlimited');
  f.client.commit(f.grant('two'), 0);
  assert.equal(f.client.licenseExpiresAt, undefined, 'a new account must not inherit the prior expiry');
  f.client.commit(f.grant('two', null), 0);
  assert.equal(f.client.licenseExpiresAt, null);
  f.client.disconnect();
  assert.equal(f.client.licenseExpiresAt, undefined);
});

test('an older delayed renewal cannot overwrite an expiry learned from a later status request', async () => {
  const f = fixture();
  f.client.commit(f.grant('one', 999999), 0);
  const old = f.client.request('/fixture', {});
  f.advance(10);
  const fresh = f.client.request('/fixture', {});
  f.pending[1]({ status: 200, body: { ok: true, licenseExpiresAt: 1999999 } });
  f.client.applyLicenseInfo(await fresh);
  f.pending[0]({ status: 200, body: { ok: true, ...f.grant('one', 999999) } });
  f.client.commit(await old, 0);
  assert.equal(f.client.licenseExpiresAt, 1999999);
  f.client.applyLicenseInfo({ licenseExpiresAt: 'not-a-date' });
  assert.equal(f.client.licenseExpiresAt, 1999999);
  f.client.invalidate('license_disabled');
  assert.equal(f.client.licenseExpiresAt, undefined);
});
