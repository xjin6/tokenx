const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertLocalDirectory, pkgFilesystem, extractPkgAsset,
  reuseVerifiedWindowsHelper, preserveNativeWindowsEvidence, verifyCrossPackage } = require('../scripts/windows-cross-build');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tokenx-cross-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function pe() {
  const bytes = Buffer.alloc(512);
  bytes.write('MZ'); bytes.writeUInt32LE(64, 0x3c); bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68); bytes.writeUInt16LE(0x20b, 88); bytes.writeUInt16LE(2, 64 + 0x5c);
  return bytes;
}
function pkg(filename, files, alter = () => {}) {
  const entries = {}, payload = [];
  let offset = 0;
  for (const [name, value] of Object.entries({ 'launcher.js': Buffer.from('self-test fixture'), ...files })) {
    const bytes = Buffer.from(value);
    entries['C:\\snapshot\\app\\' + name.replace(/\//g, '\\')] = { '1': [offset, bytes.length] };
    payload.push(bytes); offset += bytes.length;
  }
  alter(entries);
  const marker = '(function(process, require, console, EXECPATH_FD, PAYLOAD_POSITION, PAYLOAD_SIZE)\n';
  fs.writeFileSync(filename, Buffer.concat([pe(), ...payload, Buffer.from(marker + JSON.stringify(entries))]));
}
function helperFixture(t) {
  const directory = fixture(t);
  const executable = path.join(directory, 'prior.exe');
  const reportPath = path.join(directory, 'report.json');
  const sourcePath = path.join(directory, 'device-key.cs');
  const destination = path.join(directory, 'helper.exe');
  const source = Buffer.from('native helper source fixture');
  const helper = pe();
  fs.writeFileSync(sourcePath, source);
  pkg(executable, { 'assets/native/tokenx-device-key.exe': helper });
  const report = { ok: true, version: '2.4.3', platform: 'win32', architecture: 'x64',
    deviceProof: true, secureSession: true, deviceHelperBundled: true, bundledAssetsVerified: true,
    binaries: { 'tokenx.exe': hash(fs.readFileSync(executable)) },
    sources: { 'native/windows/device-key.cs': hash(source) },
    assets: { 'assets/native/tokenx-device-key.exe': hash(helper) } };
  fs.writeFileSync(reportPath, JSON.stringify(report));
  return { executable, reportPath, sourcePath, destination, report, helper };
}

test('cross packaging accepts only the exact native-tested helper and unchanged C# source', t => {
  const input = helperFixture(t);
  const provenance = reuseVerifiedWindowsHelper(input);
  assert.deepEqual(fs.readFileSync(input.destination), input.helper);
  assert.equal(provenance.nativeSelfTest, true);
  assert.equal(provenance.sourceBuildVersion, '2.4.3');
  assert.equal(provenance.executableSha256, input.report.binaries['tokenx.exe']);
  assert.throws(() => reuseVerifiedWindowsHelper(input), /EEXIST/);
  fs.unlinkSync(input.destination);
  fs.appendFileSync(input.sourcePath, 'changed');
  assert.throws(() => reuseVerifiedWindowsHelper(input), /source changed/);
  assert.equal(fs.existsSync(input.destination), false);
});

test('cross packaging refuses unverified provenance, changed EXEs and helper hashes', t => {
  const input = helperFixture(t);
  for (const patch of [{ crossBuild: true }, { nativeExecutableSelfTest: false }, { deviceProof: false },
    { secureSession: false }, { binaries: { 'tokenx.exe': 'wrong' } },
    { assets: { 'assets/native/tokenx-device-key.exe': 'wrong' } }]) {
    fs.writeFileSync(input.reportPath, JSON.stringify({ ...input.report, ...patch }));
    assert.throws(() => reuseVerifiedWindowsHelper(input), /native|match|verification/);
    assert.equal(fs.existsSync(input.destination), false);
  }
});

test('native evidence remains reusable after a cross package replaces the current distribution', t => {
  const input = helperFixture(t);
  const directory = path.dirname(input.executable);
  const root = path.join(directory, 'repo'), cacheRoot = path.join(directory, 'cache');
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(root, 'output'));
  fs.copyFileSync(input.executable, path.join(root, 'dist', 'tokenx.exe'));
  fs.copyFileSync(input.reportPath, path.join(root, 'output', 'last-windows-build.json'));
  const native = preserveNativeWindowsEvidence(root, input.sourcePath, { cacheRoot });
  assert.deepEqual(fs.readFileSync(native.executable), fs.readFileSync(input.executable));
  assert.deepEqual(fs.readFileSync(native.reportPath), fs.readFileSync(input.reportPath));
  fs.writeFileSync(path.join(root, 'dist', 'tokenx.exe'), 'new cross package');
  fs.writeFileSync(path.join(root, 'output', 'last-windows-build.json'), JSON.stringify({ crossBuild: true, nativeExecutableSelfTest: false }));
  const reused = preserveNativeWindowsEvidence(root, input.sourcePath, { cacheRoot });
  assert.deepEqual(reused, native);
  assert.equal(reuseVerifiedWindowsHelper({ ...reused, destination: input.destination }).nativeSelfTest, true);
  fs.appendFileSync(native.executable, 'tampered');
  assert.throws(() => preserveNativeWindowsEvidence(root, input.sourcePath, { cacheRoot }), /does not match/);
});

test('pkg inspection rejects invalid or overlapping payload offsets and missing files', t => {
  const directory = fixture(t), filename = path.join(directory, 'test.exe');
  pkg(filename, { 'assets/ui.html': '<html>TokenX</html>' });
  assert.equal(extractPkgAsset(filename, 'assets/ui.html').toString(), '<html>TokenX</html>');
  assert.throws(() => extractPkgAsset(filename, 'assets/missing.html'), /missing/);
  pkg(filename, { 'assets/ui.html': '<html>TokenX</html>' }, entries => {
    entries['C:\\snapshot\\alias\\app\\assets\\ui.html'] = { '3': [0, 1] };
  });
  assert.equal(extractPkgAsset(filename, 'assets/ui.html').toString(), '<html>TokenX</html>');
  pkg(filename, { 'assets/ui.html': '<html>TokenX</html>' }, entries => {
    entries['C:\\snapshot\\alias\\app\\assets\\ui.html'] = { '1': [0, 1] };
  });
  assert.throws(() => extractPkgAsset(filename, 'assets/ui.html'), /ambiguous/);
  pkg(filename, {}, entries => { Object.values(entries)[0]['1'][0] = -1; });
  assert.throws(() => pkgFilesystem(filename), /invalid segment/);
  pkg(filename, {}, entries => { Object.values(entries)[0]['1'][1] = 99999; });
  assert.throws(() => pkgFilesystem(filename), /overlaps/);
});

test('static package checks verify every asset and runtime source against staged inputs', t => {
  const directory = fixture(t), filename = path.join(directory, 'test.exe');
  const files = { 'launcher.js': 'self-test fixture', 'index.js': 'version 2.4.4',
    'src/client.js': 'current client', 'assets/ui.html': 'current general UI',
    'package.json': JSON.stringify({ version: '2.4.4' }) };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), text);
  }
  pkg(filename, files);
  const verify = () => verifyCrossPackage(filename, directory, { 'src/client.js': '' }, { 'assets/ui.html': '' }, '2.4.4');
  assert.equal(verify().bundledSourceFileCount, 3);
  fs.writeFileSync(path.join(directory, 'src/client.js'), 'changed client');
  assert.throws(verify, /Packaged input mismatch: src\/client.js/);
  fs.writeFileSync(path.join(directory, 'src/client.js'), files['src/client.js']);
  pkg(filename, { ...files, 'assets/ui.html': 'private alternate UI' });
  assert.throws(verify, /Packaged input mismatch: assets\/ui.html/);
});

test('Windows staging rejects repository and cloud paths, including symlinks', t => {
  const directory = fixture(t), root = path.join(directory, 'repo');
  fs.mkdirSync(root);
  assert.equal(assertLocalDirectory(directory, root), fs.realpathSync(directory));
  assert.throws(() => assertLocalDirectory(root, root), /cloud storage/);
  const cloud = path.join(directory, 'OneDrive-Test');fs.mkdirSync(cloud);
  assert.throws(() => assertLocalDirectory(cloud, root), /cloud storage/);
  if (process.platform !== 'win32') {
    const linked = path.join(directory, 'linked');fs.symlinkSync(cloud, linked);
    assert.throws(() => assertLocalDirectory(linked, root), /cloud storage/);
  }
});
