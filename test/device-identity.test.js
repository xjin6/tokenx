const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../src/device-identity.js'), 'utf8');
function adapter(platform, respond, { packaged = true, exists = true } = {}) {
  const calls = [], resolutions = [];
  const executable = path.resolve('disposable-package', 'tokenx.exe');
  const cachedHelper = path.resolve('disposable-runtime-cache', 'helper-hash', 'tokenx-device-key.exe');
  const context = vm.createContext({
    Buffer, module: { exports: {} }, __dirname: path.join(__dirname, '../src'),
    process: { platform, pkg: packaged, execPath: executable },
    require(name) {
      if (name === './windows-device-helper') return {
        resolveWindowsDeviceHelper(options) { resolutions.push(options); return cachedHelper; },
      };
      if (name === 'node:fs') return { existsSync: () => exists };
      if (name === 'node:child_process') return {
        execFileSync(helper, args, options) {
          const command = JSON.parse(options.input);
          calls.push({ helper, args, options, command });
          return JSON.stringify(respond(command));
        },
      };
      return require(name);
    },
  });
  vm.runInContext(source, context);
  return { create: context.module.exports.createDeviceIdentity, calls, resolutions, executable, cachedHelper };
}

test('packaged Windows devices resolve the bundled helper for every call and verify CNG signatures', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const fixture = adapter('win32', ({ action, message }) => action === 'identity'
    ? { ok: true, publicKey: publicKey.export({ format: 'jwk' }), protection: 'windows-cng' }
    : { ok: true, signatureFormat: 'ieee-p1363', signature: crypto.sign('sha256', Buffer.from(message),
      { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') });
  const helperCacheRoot = path.resolve('disposable-runtime-cache');
  const device = fixture.create({ testNamespace: 'test-windows-adapter', helperCacheRoot });
  assert.equal(fixture.resolutions.length, 0, 'loading the adapter must not extract or access credentials');
  const identity = device.identity(true);
  const message = 'tokenx-device-proof-v1 / 设备';
  const signature = Buffer.from(device.sign(message), 'base64url');
  assert.equal(crypto.verify('sha256', Buffer.from(message),
    { key: crypto.createPublicKey({ key: identity.publicKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, signature), true);
  assert.equal(fixture.resolutions.length, fixture.calls.length);
  assert.ok(fixture.resolutions.every(options => options.cacheRoot === helperCacheRoot));
  for (const call of fixture.calls) {
    assert.equal(call.helper, fixture.cachedHelper);
    assert.equal(call.args.length, 0, 'credentials must not be command-line arguments');
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.command.testNamespace, 'test-windows-adapter');
  }
});

test('macOS continues to use DER signatures and its existing helper filename', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const fixture = adapter('darwin', ({ message }) =>
    ({ ok: true, signature: crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64') }));
  const message = 'macOS compatibility';
  const signature = Buffer.from(fixture.create().sign(message), 'base64url');
  assert.equal(crypto.verify('sha256', Buffer.from(message), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), true);
  assert.equal(fixture.calls[0].helper, path.join(path.dirname(fixture.executable), 'tokenx-device-key'));
  assert.equal(fixture.resolutions.length, 0);
});

test('development and explicit native-test helpers retain their existing locations', () => {
  const fixture = adapter('win32', () => ({ ok: true }), { packaged: false });
  fixture.create().identity(true);
  assert.equal(fixture.calls[0].helper, path.resolve(__dirname, '../output/native/tokenx-device-key.exe'));
  assert.equal(fixture.resolutions.length, 0);
  const selected = path.resolve('disposable-native-test', 'helper.exe');
  const packaged = adapter('win32', () => ({ ok: true }));
  packaged.create({ helperPath: selected }).identity(false);
  assert.equal(packaged.calls[0].helper, selected);
  assert.equal(packaged.resolutions.length, 0);
});

test('malformed native signatures, absent helpers and invalid test namespaces fail closed', () => {
  assert.throws(() => adapter('win32', () => ({ ok: true, signatureFormat: 'ieee-p1363', signature: 'AQ==' })).create().sign('x'), /invalid_signature/);
  assert.throws(() => adapter('win32', () => ({ ok: true, signatureFormat: 'unknown', signature: 'AQ==' })).create().sign('x'), /invalid_signature/);
  assert.throws(() => adapter('win32', () => {}, { exists: false }).create().identity(true), /device_helper_missing/);
  assert.throws(() => adapter('linux', () => {}).create().identity(true), /platform_not_supported/);
  const fixture = adapter('win32', () => {});
  assert.throws(() => fixture.create({ testNamespace: '../v1' }), /invalid_request/);
  assert.equal(fixture.calls.length, 0);
});

test('native sessions stay in the helper protocol and errors preserve their meaning', () => {
  let stored = null;
  const fixture = adapter('win32', ({ action, session }) => {
    if (action === 'write-session') stored = session;
    if (action === 'delete-session') stored = null;
    return { ok: true, session: stored };
  });
  const device = fixture.create();
  assert.equal(device.readSession(), null);
  device.writeSession({ licenseId: 'test-license', session: 'test-session' });
  assert.equal(device.readSession().session, 'test-session');
  device.deleteSession();
  assert.equal(device.readSession(), null);
  assert.throws(() => adapter('win32', () => ({ ok: false, error: 'device_store_locked' })).create().readSession(), /device_store_locked/);
});
