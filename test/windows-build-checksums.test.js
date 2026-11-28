const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { writeWindowsChecksums } = require('../scripts/build-win');

test('Windows publication rewrites individual and combined checksum sidecars', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-windows-checksums-'));
  t.after(() => fs.rmSync(directory, {recursive:true,force:true}));
  for (const name of ['tokenx.exe.sha256','TokenX_Windows.zip.sha256','TokenX_Windows.sha256']) {
    fs.writeFileSync(path.join(directory,name),'stale  old\n');
  }
  writeWindowsChecksums(directory, {'tokenx.exe':'a'.repeat(64),'TokenX_Windows.zip':'b'.repeat(64)});
  assert.equal(fs.readFileSync(path.join(directory,'tokenx.exe.sha256'),'utf8'),
    'a'.repeat(64)+'  tokenx.exe\n');
  assert.equal(fs.readFileSync(path.join(directory,'TokenX_Windows.zip.sha256'),'utf8'),
    'b'.repeat(64)+'  TokenX_Windows.zip\n');
  assert.equal(fs.readFileSync(path.join(directory,'TokenX_Windows.sha256'),'utf8'),
    'a'.repeat(64)+'  tokenx.exe\n'+'b'.repeat(64)+'  TokenX_Windows.zip\n');
});
