'use strict';

// Static verification for an explicitly requested Mac -> Windows package.
// This never substitutes for executing the packaged --self-test on Windows.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { WINDOWS_HELPER_ASSET } = require('./client-assets');
const { peEndOf } = require('./set-icon');

const NODE_VERSION = 'v22.23.2';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function assertLocalDirectory(directory, root) {
  const target = fs.realpathSync(directory);
  const relative = path.relative(fs.realpathSync(root), target);
  if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
      || /(?:^|[\\/])(?:onedrive[^\\/]*|CloudStorage|Mobile Documents)(?:[\\/]|$)/i.test(target)) {
    throw new Error('Windows build intermediates must stay outside the repository and cloud storage.');
  }
  return target;
}

function pkgFilesystem(executable) {
  const bytes = fs.readFileSync(executable);
  const imageEnd = peEndOf(bytes);
  const marker = Buffer.from('(function(process, require, console, EXECPATH_FD, PAYLOAD_POSITION, PAYLOAD_SIZE)');
  const preludePosition = bytes.lastIndexOf(marker);
  if (preludePosition < imageEnd) throw new Error('Cannot locate the packaged filesystem prelude.');
  const prelude = bytes.subarray(preludePosition).toString('utf8');
  const match = /\{"[^"\r\n]*\\\\app\\\\launcher\.js":\{"1":/.exec(prelude);
  if (!match) throw new Error('Cannot locate the packaged filesystem table.');
  let depth = 0, string = false, escaped = false, end = -1;
  for (let index = match.index; index < prelude.length; index++) {
    const char = prelude[index];
    if (string) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') string = false;
    } else if (char === '"') string = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) { end = index + 1; break; }
  }
  if (end < 0) throw new Error('Packaged filesystem table is incomplete.');
  let entries;
  try { entries = JSON.parse(prelude.slice(match.index, end)); }
  catch { throw new Error('Packaged filesystem table is invalid.'); }
  let payloadSize = 0;
  for (const entry of Object.values(entries)) for (const segment of Object.values(entry)) {
    if (!Array.isArray(segment) || segment.length !== 2
        || !segment.every(value => Number.isSafeInteger(value) && value >= 0)
        || !Number.isSafeInteger(segment[0] + segment[1])) {
      throw new Error('Packaged filesystem contains an invalid segment.');
    }
    payloadSize = Math.max(payloadSize, segment[0] + segment[1]);
  }
  const payloadPosition = preludePosition - payloadSize;
  if (payloadPosition < imageEnd) throw new Error('Packaged payload overlaps the PE image.');
  return { bytes, entries, payloadPosition, preludePosition };
}

function extractPkgAsset(executable, suffix) {
  const pkg = typeof executable === 'string' ? pkgFilesystem(executable) : executable;
  const normalized = suffix.replace(/\//g, '\\').toLowerCase();
  const filenames = Object.keys(pkg.entries).filter(name => name.toLowerCase().endsWith('\\app\\' + normalized)
    && Object.hasOwn(pkg.entries[name], '1'));
  const segment = filenames.length === 1 && pkg.entries[filenames[0]]['1'];
  if (!Array.isArray(segment) || segment.length !== 2) throw new Error('Packaged asset is missing or ambiguous: ' + suffix);
  const start = pkg.payloadPosition + segment[0];
  const end = start + segment[1];
  if (start < pkg.payloadPosition || end > pkg.preludePosition) throw new Error('Packaged asset is outside the payload.');
  return Buffer.from(pkg.bytes.subarray(start, end));
}

function inspectNativeWindowsHelper({ executable, reportPath, sourcePath }) {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  // Require a direct native record. A cross-build's success cannot establish
  // TPM/DPAPI support, even when another cross-build claims prior verification.
  if (report.ok !== true || report.platform !== 'win32' || report.architecture !== 'x64'
      || report.crossBuild === true || report.nativeExecutableSelfTest === false
      || report.deviceProof !== true || report.secureSession !== true
      || report.deviceHelperBundled !== true || report.bundledAssetsVerified !== true) {
    throw new Error('A successful native Windows helper self-test record is required.');
  }
  const executableHash = hash(fs.readFileSync(executable));
  if (report.binaries?.['tokenx.exe'] !== executableHash) throw new Error('Prior Windows EXE does not match its native build record.');
  const sourceHash = hash(fs.readFileSync(sourcePath));
  if (report.sources?.['native/windows/device-key.cs'] !== sourceHash) {
    throw new Error('Windows device helper source changed; rebuild natively on Windows.');
  }
  const bytes = extractPkgAsset(executable, WINDOWS_HELPER_ASSET);
  const helperHash = hash(bytes);
  if (report.assets?.[WINDOWS_HELPER_ASSET] !== helperHash) throw new Error('Extracted Windows helper failed hash verification.');
  peEndOf(bytes);
  return { bytes, provenance: { sha256: helperHash, sourceSha256: sourceHash, sourceBuildVersion: report.version,
    executableSha256: executableHash, nativeSelfTest: true, protection: report.protection,
    reportSha256: hash(fs.readFileSync(reportPath)) } };
}

function reuseVerifiedWindowsHelper(options) {
  const { bytes, provenance } = inspectNativeWindowsHelper(options);
  fs.mkdirSync(path.dirname(options.destination), { recursive: true });
  fs.writeFileSync(options.destination, bytes, { flag: 'wx', mode: 0o600 });
  return { ...provenance, executable: options.executable, reportPath: options.reportPath };
}

function preserveNativeWindowsEvidence(root, sourcePath, options = {}) {
  const configuredExe = options.executable || process.env.TOKENX_WINDOWS_HELPER_EXE;
  const configuredReport = options.reportPath || process.env.TOKENX_WINDOWS_HELPER_REPORT;
  if (Boolean(configuredExe) !== Boolean(configuredReport)) {
    throw new Error('Set both TOKENX_WINDOWS_HELPER_EXE and TOKENX_WINDOWS_HELPER_REPORT.');
  }
  const cache = options.cacheRoot || path.join(os.homedir(), 'Library', 'Caches', 'TokenX', 'windows-native-provenance');
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  assertLocalDirectory(cache, root);
  const pointer = path.join(cache, 'latest-native.json');
  let evidence = { executable: configuredExe || path.join(root, 'dist', 'tokenx.exe'),
    reportPath: configuredReport || path.join(root, 'output', 'last-windows-build.json'), sourcePath };
  // A trial cross build never overwrites the normal record. After a completed
  // cross build replaces dist, recover the immutable native pair from cache.
  const currentReport = fs.existsSync(evidence.reportPath)
    ? JSON.parse(fs.readFileSync(evidence.reportPath, 'utf8')) : null;
  if (!configuredExe && (currentReport?.crossBuild === true || !currentReport || !fs.existsSync(evidence.executable))) {
    if (!fs.existsSync(pointer)) throw new Error('No preserved native Windows build is available.');
    const latest = JSON.parse(fs.readFileSync(pointer, 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(latest.executableSha256)) throw new Error('Invalid native Windows provenance pointer.');
    const directory = path.join(cache, latest.executableSha256);
    evidence = { executable: path.join(directory, 'tokenx.exe'), reportPath: path.join(directory, 'native-build.json'), sourcePath };
  }
  const { provenance } = inspectNativeWindowsHelper(evidence);
  const destination = path.join(cache, provenance.executableSha256);
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  assertLocalDirectory(destination, root);
  for (const [source, name, expected] of [
    [evidence.executable, 'tokenx.exe', provenance.executableSha256],
    [evidence.reportPath, 'native-build.json', provenance.reportSha256],
  ]) {
    const target = path.join(destination, name);
    if (!fs.existsSync(target)) fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    if (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()
        || hash(fs.readFileSync(target)) !== expected) throw new Error('Preserved native Windows evidence does not match.');
  }
  const result = { executable: path.join(destination, 'tokenx.exe'), reportPath: path.join(destination, 'native-build.json'), sourcePath };
  inspectNativeWindowsHelper(result);
  fs.writeFileSync(pointer, JSON.stringify({ executableSha256: provenance.executableSha256 }) + '\n', { mode: 0o600 });
  return result;
}

async function verifiedWindowsRuntime(tools, root) {
  if (process.env.PKG_NODE_PATH) throw new Error('PKG_NODE_PATH bypasses runtime verification and is not allowed for cross packaging.');
  const fetchPackage = require(tools.resolve('@yao-pkg/pkg-fetch/package.json'));
  const expected = require(tools.resolve('@yao-pkg/pkg-fetch/lib-es5/expected-shas.json'));
  const { localPlace } = require(tools.resolve('@yao-pkg/pkg-fetch/lib-es5/places.js'));
  const destination = localPlace({ from: 'fetched', version: fetchPackage.version,
    nodeVersion: NODE_VERSION, platform: 'win', arch: 'x64' });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  assertLocalDirectory(path.dirname(destination), root);
  const { need } = require(tools.resolve('@yao-pkg/pkg-fetch/lib-es5/index.js'));
  const runtime = await need({ nodeRange: 'node' + NODE_VERSION.slice(1), platform: 'win', arch: 'x64', forceFetch: true });
  if (runtime !== destination) throw new Error('Unexpected Windows runtime path.');
  const bytes = fs.readFileSync(runtime);
  const digest = hash(bytes);
  if (!expected['node-' + NODE_VERSION + '-win-x64'] || digest !== expected['node-' + NODE_VERSION + '-win-x64']) {
    throw new Error('Windows runtime checksum mismatch.');
  }
  peEndOf(bytes);
  const offset = bytes.readUInt32LE(0x3c);
  if (bytes.readUInt16LE(offset + 4) !== 0x8664 || bytes.readUInt16LE(offset + 24) !== 0x20b) {
    throw new Error('Expected a Windows x64 PE32+ runtime.');
  }
  return { path: runtime, sha256: digest, version: NODE_VERSION, pkgFetchVersion: fetchPackage.version };
}

function verifyCrossPackage(executable, app, sourceHashes, assetHashes, version) {
  const pkg = pkgFilesystem(executable);
  const offset = pkg.bytes.readUInt32LE(0x3c);
  if (pkg.bytes.readUInt16LE(offset + 4) !== 0x8664 || pkg.bytes.readUInt16LE(offset + 24) !== 0x20b
      || pkg.bytes.readUInt16LE(offset + 0x5c) !== 2) throw new Error('Expected a Windows x64 GUI executable.');
  const files = ['launcher.js', 'index.js', ...Object.keys(sourceHashes).filter(name => name.startsWith('src/')),
    ...Object.keys(assetHashes)];
  for (const name of files) {
    const expected = fs.readFileSync(path.join(app, name));
    const actual = extractPkgAsset(pkg, name);
    if (!actual.equals(expected)) throw new Error('Packaged input mismatch: ' + name);
  }
  const bundledManifest = JSON.parse(extractPkgAsset(pkg, 'package.json').toString('utf8'));
  if (bundledManifest.version !== version) throw new Error('Packaged version mismatch.');
  return { bundledAssetsVerified: true, bundledAssetCount: Object.keys(assetHashes).length,
    bundledSourceFilesVerified: true, bundledSourceFileCount: files.length - Object.keys(assetHashes).length,
    peMachine: '0x8664', peFormat: 'PE32+', peSubsystem: 2 };
}

module.exports = { NODE_VERSION, assertLocalDirectory, pkgFilesystem, extractPkgAsset,
  reuseVerifiedWindowsHelper, preserveNativeWindowsEvidence, verifiedWindowsRuntime, verifyCrossPackage };
