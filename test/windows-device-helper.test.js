const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolveWindowsDeviceHelper } = require('../src/windows-device-helper');

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'tokenx-helper-test-'));
  t.after(() => {
    if (path.dirname(root) !== parent || !path.basename(root).startsWith('tokenx-helper-test-')) throw Error('Unexpected fixture path');
    fs.rmSync(root, { recursive: true, force: true });
  });
  // Stub PE bytes are only cached, never executed. Packaged self-test separately
  // launches the real embedded native program and verifies its device proof.
  const bytes = Buffer.alloc(256, 0x41);
  bytes.write('MZ');
  const bundledPath = path.join(root, 'bundled-helper.exe');
  fs.writeFileSync(bundledPath, bytes);
  const cacheRoot = path.join(root, 'TokenX', 'runtime');
  return { root, bytes, bundledPath, cacheRoot, resolve: () => resolveWindowsDeviceHelper({ bundledPath, cacheRoot }) };
}

test('embedded Windows helper installs automatically and reuses only verified cache bytes', t => {
  const f = fixture(t);
  const helper = f.resolve();
  assert.equal(helper, path.join(f.cacheRoot, crypto.createHash('sha256').update(f.bytes).digest('hex'), 'tokenx-device-key.exe'));
  assert.deepEqual(fs.readFileSync(helper), f.bytes);
  fs.utimesSync(helper, 1000000000, 1000000000);
  const timestamp = fs.statSync(helper).mtimeMs;
  assert.equal(f.resolve(), helper);
  assert.equal(fs.statSync(helper).mtimeMs, timestamp, 'valid cache must not be rewritten on every proof');
  assert.deepEqual(fs.readdirSync(path.dirname(helper)), ['tokenx-device-key.exe']);
});

test('missing, partial and same-size corrupt caches repair from embedded bytes', t => {
  const f = fixture(t), helper = f.resolve();
  for (const corrupt of [Buffer.from('partial'), Buffer.alloc(f.bytes.length, 0x42)]) {
    fs.writeFileSync(helper, corrupt);
    assert.equal(f.resolve(), helper);
    assert.deepEqual(fs.readFileSync(helper), f.bytes);
  }
  fs.unlinkSync(helper);
  assert.equal(f.resolve(), helper);
  assert.deepEqual(fs.readFileSync(helper), f.bytes);
  fs.unlinkSync(helper);
  fs.rmdirSync(path.dirname(helper));
  assert.equal(f.resolve(), helper);
  assert.deepEqual(fs.readFileSync(helper), f.bytes);
});

test('helper upgrades preserve the previous version and leave the identity directory untouched', t => {
  const f = fixture(t), oldHelper = f.resolve();
  const identity = path.join(f.root, 'TokenX', 'identity', 'v1', 'fixture-only.txt');
  fs.mkdirSync(path.dirname(identity), { recursive: true });
  fs.writeFileSync(identity, 'disposable identity sentinel');
  const newer = Buffer.from(f.bytes);
  newer[128] ^= 1;
  fs.writeFileSync(f.bundledPath, newer);
  const newHelper = f.resolve();
  assert.notEqual(newHelper, oldHelper);
  assert.deepEqual(fs.readFileSync(oldHelper), f.bytes);
  assert.deepEqual(fs.readFileSync(newHelper), newer);
  assert.equal(fs.readFileSync(identity, 'utf8'), 'disposable identity sentinel');
});

test('concurrent processes install one complete executable without partial scratch files', async t => {
  const f = fixture(t);
  const script = `const {resolveWindowsDeviceHelper}=require(process.argv[1]);process.stdout.write(resolveWindowsDeviceHelper({bundledPath:process.argv[2],cacheRoot:process.argv[3]}));`;
  const results = await Promise.all(Array.from({ length: 6 }, () => promisify(execFile)(process.execPath,
    ['-e', script, require.resolve('../src/windows-device-helper'), f.bundledPath, f.cacheRoot],
    { encoding: 'utf8', timeout: 20000, windowsHide: true })));
  const helpers = results.map(result => result.stdout);
  assert.equal(new Set(helpers).size, 1);
  assert.deepEqual(fs.readFileSync(helpers[0]), f.bytes);
  assert.deepEqual(fs.readdirSync(path.dirname(helpers[0])), ['tokenx-device-key.exe']);
});

test('cache junctions and non-file executable destinations fail without following them', t => {
  const f = fixture(t);
  const target = path.join(f.root, 'unrelated-fixture');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'sentinel'), 'unchanged');
  fs.mkdirSync(path.dirname(f.cacheRoot), { recursive: true });
  fs.symlinkSync(target, f.cacheRoot, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(f.resolve, { code: 'device_store_unavailable' });
  assert.deepEqual(fs.readdirSync(target), ['sentinel']);
  fs.unlinkSync(f.cacheRoot);
  const helper = f.resolve();
  fs.unlinkSync(helper);
  fs.rmdirSync(path.dirname(helper));
  fs.symlinkSync(target, path.dirname(helper), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(f.resolve, { code: 'device_store_unavailable' });
  assert.deepEqual(fs.readdirSync(target), ['sentinel']);
  fs.unlinkSync(path.dirname(helper));
  fs.mkdirSync(helper, { recursive: true });
  assert.throws(f.resolve, { code: 'device_store_unavailable' });
});

test('invalid bundled contents fail before writing any runtime cache', t => {
  const f = fixture(t);
  fs.writeFileSync(f.bundledPath, 'invalid');
  assert.throws(f.resolve, { code: 'device_helper_missing' });
  assert.equal(fs.existsSync(f.cacheRoot), false);
  fs.unlinkSync(f.bundledPath);
  assert.throws(f.resolve, { code: 'device_helper_missing' });
  assert.equal(fs.existsSync(f.cacheRoot), false);
  assert.throws(() => resolveWindowsDeviceHelper({ bundledPath: __filename, cacheRoot: 'relative-cache' }), { code: 'device_helper_missing' });
});

test('an unrelated scratch collision is preserved when exclusive creation fails', t => {
  const f = fixture(t);
  const versionDirectory = path.join(f.cacheRoot, crypto.createHash('sha256').update(f.bytes).digest('hex'));
  fs.mkdirSync(versionDirectory, { recursive: true });
  const random = 'disposable-collision';
  const scratch = path.join(versionDirectory, '.device-' + random + '.tmp');
  fs.writeFileSync(scratch, 'another process owns this');
  t.mock.method(crypto, 'randomUUID', () => random);
  assert.throws(f.resolve, { code: 'device_store_unavailable' });
  assert.equal(fs.readFileSync(scratch, 'utf8'), 'another process owns this');
});
