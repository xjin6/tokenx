'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { buildDeviceHelper } = require('./build-device-helper');
const { setIcon } = require('./set-icon');
const { ensureToolDependencies } = require('./tool-dependencies');
const { CLIENT_ASSETS, WINDOWS_HELPER_ASSET, copyClientAssets } = require('./client-assets');
const { auditClientSource, auditClientArtifact } = require('./check-client-branding');
const { NODE_VERSION, assertLocalDirectory, reuseVerifiedWindowsHelper, preserveNativeWindowsEvidence,
  verifiedWindowsRuntime, verifyCrossPackage } = require('./windows-cross-build');

const root = path.resolve(__dirname, '..');
const buildInputs = [
  'index.js', 'native/windows/device-key.cs', 'package.json', 'package-lock.json',
  'scripts/build-win.js', 'scripts/build-device-helper.js', 'scripts/set-icon.js',
  'scripts/tool-dependencies.js', 'scripts/archive-windows.ps1',
  'scripts/client-assets.js', 'scripts/check-client-branding.js',
  'scripts/windows-cross-build.js',
];

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function removeBuildStaging(staging) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const target = fs.realpathSync(staging);
  if (!inside(tempRoot, target) || !path.basename(target).startsWith('tokenx-windows-build-')) {
    throw new Error('Refusing to remove an unexpected build staging path.');
  }
  fs.rmSync(target, { recursive: true, force: true });
}

function archiveLegacyHelper() {
  const helper = path.join(root, 'dist', 'tokenx-device-key.exe');
  if (!fs.existsSync(helper)) return null;
  const destination = path.join(root, 'output', 'legacy-windows-2.1.9', 'tokenx-device-key.exe');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const workspace = fs.realpathSync(root);
  // Archive only this exact obsolete sidecar, never an application directory.
  if (fs.lstatSync(helper).isSymbolicLink() || !fs.lstatSync(helper).isFile()
      || !inside(workspace, fs.realpathSync(helper))
      || !inside(workspace, fs.realpathSync(path.dirname(destination)))) {
    throw new Error('Legacy helper archive path is outside the workspace.');
  }
  if (fs.existsSync(destination)) throw new Error('The legacy helper archive already exists; preserve both files before rebuilding.');
  fs.renameSync(helper, destination);
  return destination;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root, stdio: 'inherit', windowsHide: true, ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (result.stdout) console.error(String(result.stdout).trim());
    if (result.stderr) console.error(String(result.stderr).trim());
    throw new Error(`${path.basename(command)} failed (exit ${result.status})`);
  }
  return result;
}

function sha256(filename) {
  return crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function writeWindowsChecksums(directory, hashes) {
  const single = name => hashes[name] + '  ' + name + '\n';
  fs.writeFileSync(path.join(directory, 'tokenx.exe.sha256'), single('tokenx.exe'));
  fs.writeFileSync(path.join(directory, 'TokenX_Windows.zip.sha256'), single('TokenX_Windows.zip'));
  fs.writeFileSync(path.join(directory, 'TokenX_Windows.sha256'),
    single('tokenx.exe') + single('TokenX_Windows.zip'));
}

function sourceFiles(directory, prefix = '') {
  const files = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, sourceFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) files[relative] = sha256(path.join(directory, entry.name));
    else throw new Error(`Unexpected linked source entry: ${relative}`);
  }
  return files;
}

function releaseSources(directory) {
  const files = {};
  for (const folder of ['src']) {
    Object.assign(files, sourceFiles(path.join(directory, folder), folder));
  }
  for (const relative of CLIENT_ASSETS) {
    const filename = path.join(directory, relative);
    if (fs.existsSync(filename)) files[relative] = sha256(filename);
  }
  for (const name of buildInputs) files[name] = sha256(path.join(directory, name));
  return files;
}

function assertSourcesMatch(expected, actual) {
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  if ([...names].some(name => expected[name] !== actual[name])) {
    throw new Error('Source changed during packaging. Rebuild before publishing the Windows release.');
  }
}

async function buildWindows() {
  const crossBuild = process.argv.includes('--cross');
  if ((!crossBuild && (process.platform !== 'win32' || process.arch !== 'x64'))
      || (crossBuild && process.platform !== 'darwin')) {
    throw new Error('Build this Windows x64 release on a Windows x64 host.');
  }
  const noPublish = process.argv.includes('--no-publish');
  auditClientSource(root);
  const tools = await ensureToolDependencies('build');
  const runtime = crossBuild ? await verifiedWindowsRuntime(tools, root) : null;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = manifest.version;
  const releaseDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const output = path.join(root, 'output');
  const dist = path.join(root, 'dist');
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(dist, { recursive: true });
  // Build intermediates must not accumulate or sync through the repository.
  const stagingRoot = assertLocalDirectory(os.tmpdir(), root);
  const staging = fs.mkdtempSync(path.join(stagingRoot, 'tokenx-windows-build-'));
  const app = path.join(staging, 'app');
  const release = path.join(staging, 'TokenX-Windows-x64');
  fs.mkdirSync(app);
  fs.mkdirSync(release);

  // Only these source inputs may enter the package. In particular, never copy
  // docs/, user credentials, or the workspace's existing dist/ and output/.
  for (const folder of ['src']) {
    fs.cpSync(path.join(root, folder), path.join(app, folder), { recursive: true });
  }
  copyClientAssets(root, app);
  fs.copyFileSync(path.join(root, 'index.js'), path.join(app, 'index.js'));
  const sourceHashes = sourceFiles(app);
  const source = fs.readFileSync(path.join(app, 'index.js'), 'utf8');
  if (!source.includes('/* BUILD_STAMP */')) throw new Error('BUILD_STAMP marker is missing from index.js');
  fs.writeFileSync(path.join(app, 'index.js'), source.replace(
    '/* BUILD_STAMP */',
    `APP_VERSION = ${JSON.stringify(version)}; APP_DATE = ${JSON.stringify(releaseDate)};`,
  ));
  const nativeSource = path.join(staging, 'device-key.cs');
  fs.copyFileSync(path.join(root, 'native', 'windows', 'device-key.cs'), nativeSource);
  sourceHashes['native/windows/device-key.cs'] = sha256(nativeSource);
  for (const name of buildInputs.filter(name => name !== 'index.js' && name !== 'native/windows/device-key.cs')) {
    sourceHashes[name] = sha256(path.join(root, name));
  }
  assertSourcesMatch(sourceHashes, releaseSources(root));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
    name: manifest.name, version, bin: 'launcher.js', main: 'launcher.js', pkg: manifest.pkg,
  }, null, 2));
  console.log(`Building TokenX ${version} Windows x64 (${releaseDate})`);
  const helperOutput = path.join(app, WINDOWS_HELPER_ASSET);
  const helperProvenance = crossBuild ? reuseVerifiedWindowsHelper({
    ...preserveNativeWindowsEvidence(root, nativeSource), destination: helperOutput,
  }) : (buildDeviceHelper({ sourcePath: nativeSource, outputPath: helperOutput }), null);
  const assetHashes = sourceFiles(path.join(app, 'assets'), 'assets');
  fs.writeFileSync(path.join(app, 'launcher.js'), `'use strict';
// Verify the real bundled helper using disposable identities and an isolated
// runtime cache. Never start the app, read live credentials, or change Codex.
if (process.argv.includes('--self-test')) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const { execFileSync } = require('node:child_process');
  const { createDeviceIdentity } = require('./src/device-identity');
  const { resolveWindowsDeviceHelper } = require('./src/windows-device-helper');
  const { LicenseClient } = require('./src/license-client');
  const { UsageReporter } = require('./src/usage-reporter');
  const { ClientInbox } = require('./src/client-inbox');
  const { AppUpdater, windowsInstaller } = require('./src/app-updater');
  const { injectCodexConfig } = require('./src/codex-config');
  const { migrateNativeAuth } = require('./src/codex-native-auth');
  const { createCodexDesktopLauncher } = require('./src/codex-desktop-launcher');
  const { planEnvironmentChanges } = require('./src/windows-environment');
  const testNamespace = 'test-' + crypto.randomUUID();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-windows-self-test-'));
  let helper;
  let info;
  try {
    const assets = ${JSON.stringify(assetHashes)};
    for (const [name, digest] of Object.entries(assets)) {
      const bytes = fs.readFileSync(path.join(__dirname, name));
      assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), digest,
        'Bundled asset mismatch: ' + name);
    }
    const html = fs.readFileSync(path.join(__dirname, 'assets', 'ui.html'), 'utf8');
    const service = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'service-config.json'), 'utf8'));
    const update = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'update-config.json'), 'utf8'));
    assert.ok(process.pkg && html.includes('TokenX') && service);
    assert.equal(update.schema, 1);
    assert.ok(Object.keys(update.keys).length > 0);
    for (const publicKey of Object.values(update.keys)) assert.equal(crypto.createPublicKey(publicKey).asymmetricKeyType, 'ed25519');
    const inbox = new ClientInbox({ client: { session: null, generation: 0 }, device: {} });
    assert.equal(inbox.status().unreadCount, 0);
    const updater = new AppUpdater({ currentVersion: ${JSON.stringify(version)}, keys: update.keys, serviceUrl: service.licenseServiceUrl });
    assert.equal(updater.target, 'win32-x64');
    assert.equal(updater.status().state, 'idle');
    assert.ok(windowsInstaller().includes('Get-Content -LiteralPath $Plan -Raw -Encoding UTF8'));
    assert.equal(typeof LicenseClient, 'function');
    const usage = new UsageReporter({ client: { grant: { usageProtocol: 2 }, monotonic: () => 0 }, device: {} });
    assert.equal(usage.protocol(), 2);
    assert.equal(usage.diagnostics().reporting, false);
    const provider = injectCodexConfig('', 18921, { platform: 'win32', chatgptAuth: true });
    assert.ok(provider.includes('requires_openai_auth = true') && !/env_key|experimental_bearer_token/.test(provider));
    assert.ok(provider.includes('model_provider = "tokenx"') && provider.includes('[model_providers.tokenx]'));
    const legacyProvider = injectCodexConfig('', 18921, { platform: 'win32', chatgptAuth: false });
    assert.ok(legacyProvider.includes('experimental_bearer_token = "PROXY_MANAGED"'));
    const native = JSON.stringify({ tokens: { access_token: 'fixture-access', id_token: 'fixture-id', refresh_token: 'fixture-refresh' } });
    const authPath = 'fixture-auth.json';
    const authFiles = new Map([[authPath, JSON.stringify({ OPENAI_API_KEY: 'PROXY_MANAGED' })], [authPath + '.bak', native]]);
    assert.equal(migrateNativeAuth({ authPath, fs: { readFileSync: p => authFiles.get(p) },
      writeTextAtomic: (p, value, mode) => { assert.equal(mode, 0o600); authFiles.set(p, value); } }), 'restore');
    assert.equal(authFiles.get(authPath), native);
    assert.equal(authFiles.get(authPath + '.bak'), native);
    assert.equal(createCodexDesktopLauncher().supported, true);
    const emptyEnvironment = Object.fromEntries(['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'NO_PROXY']
      .map(name => [name, { user: { exists: false }, machine: { exists: false } }]));
    const environmentChanges = planEnvironmentChanges(emptyEnvironment, 18921, { manageCredentials: false });
    assert.ok(environmentChanges.every(change => change.name === 'NO_PROXY'));
    helper = resolveWindowsDeviceHelper({ cacheRoot: cache });
    const helperRelative = path.relative(cache, helper);
    assert.ok(helperRelative && !helperRelative.startsWith('..') && !path.isAbsolute(helperRelative));
    const device = createDeviceIdentity({ testNamespace, helperCacheRoot: cache });
    assert.equal(device.readSession(), null);
    assert.throws(() => device.identity(false), /device_key_missing/);
    const identity = device.identity(true);
    assert.deepEqual(device.identity(false).publicKey, identity.publicKey);
    assert.equal('d' in identity.publicKey, false);
    const message = 'TokenX disposable packaged device proof';
    const key = crypto.createPublicKey({ key: identity.publicKey, format: 'jwk' });
    assert.ok(crypto.verify('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(device.sign(message), 'base64url')));
    const session = { licenseId: 'self-test', session: crypto.randomUUID(), serviceUrl: 'https://test.invalid' };
    device.writeSession(session);
    assert.deepEqual(createDeviceIdentity({ testNamespace, helperCacheRoot: cache }).readSession(), session);
    device.deleteSession();
    assert.equal(device.readSession(), null);
    info = { ok: true, version: ${JSON.stringify(version)}, releaseDate: ${JSON.stringify(releaseDate)},
      platform: process.platform, architecture: process.arch, node: process.version,
      deviceHelper: true, deviceHelperBundled: true, singleExecutable: true,
      deviceProof: true, secureSession: true, windowsNativeAccountAuth: true, legacyAuthMigration: true,
      desktopLaunchSupported: true, protection: identity.protection,
      bundledAssetsVerified: true, bundledAssetCount: Object.keys(assets).length, dailyUsageModule: true,
      clientInboxModule: true, signedUpdaterModule: true, codexProvider: 'tokenx' };
  } catch (error) {
    console.error('Packaged application verification failed: ' + error.message);
    process.exitCode = 1;
  } finally {
    try {
      if (helper) {
        const result = JSON.parse(execFileSync(helper, [], {
          input: JSON.stringify({ action: 'cleanup-test', testNamespace }),
          encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        }));
        assert.equal(result.ok, true);
      }
      const tempRoot = fs.realpathSync(os.tmpdir());
      const target = fs.realpathSync(cache);
      const relative = path.relative(tempRoot, target);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)
        && path.basename(target).startsWith('tokenx-windows-self-test-'));
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      console.error('Packaged self-test cleanup failed: ' + error.message);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log(JSON.stringify(info));
} else {
  require('./index');
}
`);

  const exe = path.join(release, 'tokenx.exe');
  const pkgCli = tools.resolve('@yao-pkg/pkg/lib-es5/bin.js');
  run(process.execPath, [
    pkgCli, app, '--targets', crossBuild ? 'node' + NODE_VERSION.slice(1) + '-win-x64' : 'node22-win-x64', '--output', exe,
    '--no-bytecode', '--public',
  ]);
  await setIcon(exe, path.join(app, 'assets', 'tokenx-icon.ico'), { version, tools });
  const pe = fs.readFileSync(exe);
  const peOffset = pe.readUInt32LE(0x3c);
  pe.writeUInt16LE(2, peOffset + 0x5c); // IMAGE_SUBSYSTEM_WINDOWS_GUI
  fs.writeFileSync(exe, pe);
  auditClientArtifact(exe);

  console.log(crossBuild
    ? 'Checking all embedded source/assets and Windows PE structure; native self-test requires Windows.'
    : 'Checking the lone executable, bundled helper extraction, device proof and encrypted storage...');
  const verification = path.join(staging, 'single-exe-verification');
  fs.mkdirSync(verification);
  const loneExe = path.join(verification, crossBuild ? 'TokenX.exe' : 'tokenx.exe');
  fs.copyFileSync(exe, loneExe);
  let info;
  if (crossBuild) {
    const staticChecks = verifyCrossPackage(loneExe, app, sourceHashes, assetHashes, version);
    if (sha256(runtime.path) !== runtime.sha256 || fs.readdirSync(verification).length !== 1) {
      throw new Error('Cross-package verification inputs changed.');
    }
    info = { ok: true, version, releaseDate, platform: 'win32', architecture: 'x64', node: runtime.version,
      crossBuild: true, nativeExecutableSelfTest: false, priorNativeHelperSelfTest: true,
      helperSourceBuildVersion: helperProvenance.sourceBuildVersion, helperSha256: helperProvenance.sha256,
      helperProvenance, runtime, deviceHelperBundled: true, singleExecutable: true, ...staticChecks };
    console.log(JSON.stringify(info));
  } else {
    const check = run(loneExe, ['--self-test'], { cwd: verification, encoding: 'utf8', stdio: 'pipe', timeout: 120000 });
    try { info = JSON.parse(check.stdout); } catch { throw new Error('Packaged self-test returned invalid output'); }
    if (!info.ok || info.version !== version || info.platform !== 'win32' || info.architecture !== 'x64'
        || !info.singleExecutable || !info.deviceHelperBundled || !info.deviceProof || !info.secureSession
        || !info.windowsNativeAccountAuth || !info.legacyAuthMigration || !info.desktopLaunchSupported
        || !info.bundledAssetsVerified || !info.dailyUsageModule
        || !info.clientInboxModule || !info.signedUpdaterModule || info.codexProvider !== 'tokenx'
        || info.bundledAssetCount !== Object.keys(assetHashes).length
        || fs.readdirSync(verification).length !== 1) {
      throw new Error('Packaged self-test did not match the release');
    }
    console.log(check.stdout.trim());
  }
  // The existing distribution ZIP must advance with the EXE. Archive only the
  // isolated, verified file; never sweep dist/ (which contains Mac artifacts).
  if (sha256(loneExe) !== sha256(exe)) throw new Error('Verified executable differs from the release.');
  const archive = path.join(release, 'TokenX_Windows.zip');
  if (crossBuild) {
    run('/usr/bin/zip', ['-j', '-X', '-9', archive, loneExe], { cwd: verification });
    const names = run('/usr/bin/unzip', ['-Z1', archive], { encoding: 'utf8', stdio: 'pipe' }).stdout.trim().split(/\r?\n/);
    if (names.length !== 1 || names[0] !== 'TokenX.exe') throw new Error('Windows ZIP must contain one root TokenX.exe.');
    const extracted = run('/usr/bin/unzip', ['-p', archive, 'TokenX.exe'], {
      encoding: null, stdio: 'pipe', maxBuffer: 128 * 1024 * 1024,
    }).stdout;
    if (crypto.createHash('sha256').update(extracted).digest('hex') !== sha256(exe)) {
      throw new Error('Windows ZIP executable hash mismatch.');
    }
  } else {
    run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(root, 'scripts', 'archive-windows.ps1'),
      '-SourceDirectory', verification, '-DestinationPath', archive,
    ]);
  }
  const binaryHashes = Object.fromEntries(['tokenx.exe', 'TokenX_Windows.zip']
    .map(name => [name, sha256(path.join(release, name))]));
  const destination = noPublish ? release : dist;

  assertSourcesMatch(sourceHashes, releaseSources(root));
  if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version !== version) {
    throw new Error('Package version changed during packaging. Rebuild before publishing the Windows release.');
  }
  let archivedLegacyHelper = null;
  if (!noPublish) {
    // Publish only after the staged executable and single-file ZIP pass checks.
    // Never delete or rename dist/, which also holds the macOS application.
    fs.copyFileSync(exe, path.join(dist, 'tokenx.exe'));
    fs.copyFileSync(archive, path.join(dist, 'TokenX_Windows.zip'));
    writeWindowsChecksums(dist, binaryHashes);
    archivedLegacyHelper = archiveLegacyHelper();
  }
  const buildRecord = JSON.stringify({
    ...info, published: !noPublish, destination,
    files: Object.keys(binaryHashes).map(name => path.join(destination, name)),
    staging: noPublish ? staging : null, archivedLegacyHelper, sources: sourceHashes, assets: assetHashes, binaries: binaryHashes,
  }, null, 2) + '\n';
  if (crossBuild) fs.writeFileSync(path.join(output, 'last-windows-cross-build.json'), buildRecord);
  if (!crossBuild || !noPublish) fs.writeFileSync(path.join(output, 'last-windows-build.json'), buildRecord);
  // --no-publish preserves the trial executables at the printed destination.
  if (!noPublish) removeBuildStaging(staging);
  console.log(`${noPublish ? 'Trial build (dist unchanged)' : 'Done'}: ${destination}`);
  console.log('Distribute tokenx.exe or TokenX_Windows.zip (one TokenX.exe). The device helper is embedded and managed automatically.');
}

if (require.main === module) {
  buildWindows().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = { releaseSources, assertSourcesMatch, writeWindowsChecksums };
