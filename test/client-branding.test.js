const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CLIENT_ASSETS, PACKAGED_ASSETS, copyClientAssets } = require('../scripts/client-assets');
const { auditClientSource, auditClientArtifact, assertCleanFile } = require('../scripts/check-client-branding');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-branding-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('client staging excludes historical artwork, screenshots and stray native binaries', t => {
  const root = temporary(t), source = path.join(root, 'source'), destination = path.join(root, 'client');
  for (const name of [...CLIENT_ASSETS, 'assets/dark.png', 'assets/light.png',
    'assets/kobashi.svg', 'assets/native/tokenx-device-key.exe', 'assets/extra.json']) {
    const filename = path.join(source, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, name);
  }
  copyClientAssets(source, destination);
  for (const name of CLIENT_ASSETS) {
    assert.equal(fs.readFileSync(path.join(destination, name), 'utf8'), name);
  }
  assert.equal(fs.existsSync(path.join(destination, 'assets/dark.png')), false);
  assert.equal(fs.existsSync(path.join(destination, 'assets/light.png')), false);
  assert.equal(fs.existsSync(path.join(destination, 'assets/kobashi.svg')), false);
  assert.equal(fs.existsSync(path.join(destination, 'assets/native')), false);
  assert.equal(fs.existsSync(path.join(destination, 'assets/extra.json')), false);
});

test('release scan catches case-insensitive names and UTF-16 content across chunk boundaries', t => {
  const root = temporary(t), file = path.join(root, 'tokenx.exe');
  for (const contents of [
    Buffer.from('TokenX (KOBASHI)'),
    Buffer.from('old Kobashi class name', 'utf16le'),
    Buffer.concat([Buffer.alloc(65531, 0), Buffer.from('KoBaShI', 'utf16le')]),
    Buffer.concat([Buffer.alloc(65533, 0), Buffer.from('kobashi')]),
  ]) {
    fs.writeFileSync(file, contents);
    assert.throws(() => assertCleanFile(file), /Retired brand in release content/);
  }
  fs.writeFileSync(file, 'TokenX clean release');
  assert.doesNotThrow(() => auditClientArtifact(root));
  const oldName = path.join(root, 'kobashi-arm64');
  fs.writeFileSync(oldName, 'TokenX');
  assert.throws(() => auditClientArtifact(root), /Retired brand in release path/);
});

test('current client inputs and package asset allowlist are clean', () => {
  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.pkg.assets, PACKAGED_ASSETS);
  assert.equal(auditClientSource(root).ok, true);
});

test('branding scans even and odd byte counts without decoding unaligned UTF-16', t => {
  const root = temporary(t), file = path.join(root, 'tokenx.exe');
  // The previous UTF-16 decoder crashed Node 24 on Windows for a 1,130-byte
  // input when inspecting its odd-offset, 1,129-byte view.
  for (const size of [1129, 1130, 1131, 65535, 65536, 65537]) {
    const clean = Buffer.alloc(size, 0x61);
    fs.writeFileSync(file, clean);
    assert.doesNotThrow(() => assertCleanFile(file), 'clean byte count ' + size);
    for (const offset of [0, 1, size - 14]) {
      const dirty = Buffer.from(clean);
      Buffer.from('KoBaShI', 'utf16le').copy(dirty, offset);
      fs.writeFileSync(file, dirty);
      assert.throws(() => assertCleanFile(file), /Retired brand in release content/,
        'UTF-16 at byte ' + offset + ' of ' + size);
    }
  }
});

test('branding gate rejects a broad asset glob before reading any runtime file', t => {
  const root = temporary(t);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({pkg:{assets:['assets/**/*']}}));
  assert.throws(() => auditClientSource(root), /approved asset allowlist/);
});
