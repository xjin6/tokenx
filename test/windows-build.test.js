const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { releaseSources, assertSourcesMatch } = require('../scripts/build-win');
const { CLIENT_ASSETS } = require('../scripts/client-assets');

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'tokenx-build-test-'));
  t.after(() => {
    if (path.dirname(directory) !== parent || !path.basename(directory).startsWith('tokenx-build-test-')) {
      throw Error('Unexpected fixture path');
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function sourceFixture(t) {
  const directory = fixture(t);
  for (const name of [
    'index.js', 'native/windows/device-key.cs', 'package.json', 'package-lock.json',
    'scripts/build-win.js', 'scripts/build-device-helper.js', 'scripts/set-icon.js',
    'scripts/tool-dependencies.js', 'scripts/archive-windows.ps1',
    'scripts/client-assets.js', 'scripts/check-client-branding.js',
    'scripts/windows-cross-build.js',
    'src/usage-reporter.js', ...CLIENT_ASSETS,
  ]) {
    const filename = path.join(directory, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, name);
  }
  return directory;
}

test('release freeze rejects added, removed and changed runtime inputs', t => {
  const directory = sourceFixture(t);
  const before = releaseSources(directory);
  assert.doesNotThrow(() => assertSourcesMatch(before, releaseSources(directory)));
  const added = path.join(directory, 'src/new-runtime.js');
  fs.writeFileSync(added, 'module.exports = {};');
  assert.throws(() => assertSourcesMatch(before, releaseSources(directory)), /Source changed/);
  fs.unlinkSync(added);
  const asset = path.join(directory, 'assets/ui.html');
  fs.writeFileSync(asset, 'updated ui');
  assert.throws(() => assertSourcesMatch(before, releaseSources(directory)), /Source changed/);
  fs.unlinkSync(asset);
  assert.throws(() => assertSourcesMatch(before, releaseSources(directory)), /Source changed/);
});

test('release provenance includes supporting build scripts but excludes other platform artifacts', t => {
  const directory = sourceFixture(t);
  const before = releaseSources(directory);
  fs.mkdirSync(path.join(directory, 'dist'));
  fs.writeFileSync(path.join(directory, 'dist/TokenX_Mac.zip'), 'mac release');
  assert.doesNotThrow(() => assertSourcesMatch(before, releaseSources(directory)));
  for (const name of ['build-device-helper.js', 'set-icon.js', 'tool-dependencies.js', 'archive-windows.ps1', 'client-assets.js', 'check-client-branding.js', 'windows-cross-build.js']) {
    const filename = path.join(directory, 'scripts', name);
    const source = fs.readFileSync(filename);
    fs.appendFileSync(filename, '\nchanged');
    assert.throws(() => assertSourcesMatch(before, releaseSources(directory)), /Source changed/, name);
    fs.writeFileSync(filename, source);
  }
});

const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const archiveScript = path.join(__dirname, '../scripts/archive-windows.ps1');
function archive(source, destination) {
  return execFileSync(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', archiveScript, '-SourceDirectory', source, '-DestinationPath', destination,
  ], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
}

test('Windows ZIP contains only the verified EXE under the existing root filename', { skip: process.platform !== 'win32' }, t => {
  const directory = fixture(t);
  const source = path.join(directory, 'source');fs.mkdirSync(source);
  const bytes = crypto.randomBytes(512);
  fs.writeFileSync(path.join(source, 'tokenx.exe'), bytes);
  const zip = path.join(directory, 'TokenX_Windows.zip');
  assert.match(archive(source, zip), /matching SHA-256/);
  const inspected = JSON.parse(execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($env:TOKENX_TEST_ARCHIVE_PATH)
    try {
      $entries = @($zip.Entries | ForEach-Object {
        $stream = $_.Open()
        $hash = [System.Security.Cryptography.SHA256]::Create()
        try { [pscustomobject]@{name=$_.FullName;sha256=[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLower()} }
        finally { $stream.Dispose(); $hash.Dispose() }
      })
      ConvertTo-Json -InputObject $entries -Compress
    } finally { $zip.Dispose() }
  `], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TOKENX_TEST_ARCHIVE_PATH: zip } }));
  assert.deepEqual(inspected, [{ name: 'TokenX.exe', sha256: crypto.createHash('sha256').update(bytes).digest('hex') }]);
  const originalZip = fs.readFileSync(zip);
  assert.throws(() => archive(source, zip), /Command failed/);
  assert.deepEqual(fs.readFileSync(zip), originalZip, 'never merge a new EXE into an existing ZIP');
});

test('Windows ZIP rejects extra files instead of including a helper or Mac artifact', { skip: process.platform !== 'win32' }, t => {
  const directory = fixture(t);
  const source = path.join(directory, 'source');fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'tokenx.exe'), 'test exe, never executed');
  fs.writeFileSync(path.join(source, 'tokenx-device-key.exe'), 'obsolete sidecar');
  const zip = path.join(directory, 'TokenX_Windows.zip');
  assert.throws(() => archive(source, zip), /Command failed/);
  assert.equal(fs.existsSync(zip), false);
});
