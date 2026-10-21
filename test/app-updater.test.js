const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { AppUpdater, verifyRelease, compareVersions, safeDownloadUrl, inspectMacZip, verifyMacBundle, verifyWindowsVersion, macInstaller, windowsInstaller } = require('../lib/app-updater');
const { createSignedRelease } = require('../scripts/prepare-client-release');
const now = 1800000000;
const key = crypto.generateKeyPairSync('ed25519');
const keys = { release: key.publicKey.export({ type: 'spki', format: 'pem' }) };
function temporary(t) { const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tokenx-update-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
function exeBytes() { const b = Buffer.alloc(200); b.write('MZ'); b.writeUInt32LE(80, 60); b.writeUInt32LE(0x4550, 80); b.writeUInt16LE(0x8664, 84); return b; }
function document(bytes = exeBytes(), changes = {}) {
  return { schema: 1, channel: 'stable', version: '2.3.0', publishedAt: now, notes: 'New release\n更新说明',
    artifacts: { 'win32-x64': { url: 'https://downloads.example.com/tokenx.exe', sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length, format: 'exe' } }, ...changes };
}
function sign(payload, signingKey = key.privateKey) { const bytes = Buffer.from(JSON.stringify(payload)); return { keyId: 'release', payload: bytes.toString('base64url'), signature: crypto.sign(null, bytes, signingKey).toString('base64url') }; }
function updater(t, options = {}, release = sign(document())) {
  return new AppUpdater({ currentVersion: '2.2.0', platform: 'win32', arch: 'x64', keys, now: () => now,
    cacheDir: temporary(t), fetchRelease: async () => ({ release }), fetch: async () => new Response(exeBytes()), ...options });
}
function zipBytes(entries) {
  let offset = 0; const locals = [], central = [];
  for (const entry of entries) {
    const name = Buffer.from(entry.name), body = Buffer.from(entry.body || ''), local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46); head.writeUInt32LE(0x02014b50); head.writeUInt16LE(0x314, 4); head.writeUInt16LE(20, 6);
    head.writeUInt32LE(body.length, 20); head.writeUInt32LE(body.length, 24); head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(((entry.mode || 0o100644) << 16) >>> 0, 38); head.writeUInt32LE(offset, 42);
    locals.push(local, name, body); central.push(head, name); offset += local.length + name.length + body.length;
  }
  const table = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, table, end]);
}
const macEntries = [{ name: 'TokenX.app/Contents/Info.plist', body: 'plist' }, { name: 'TokenX.app/Contents/MacOS/tokenx', body: 'executable', mode: 0o100755 }];

test('signed release accepts only a pinned Ed25519 signer and untampered bounded payload', () => {
  const release = document(); assert.deepEqual(verifyRelease(sign(release), keys, now), release);
  const envelope = sign(release); envelope.payload = Buffer.from(JSON.stringify({ ...release, notes: 'tampered' })).toString('base64url');
  assert.throws(() => verifyRelease(envelope, keys, now), /untrusted_update/);
  assert.throws(() => verifyRelease(sign(release, crypto.generateKeyPairSync('ed25519').privateKey), keys, now), /untrusted_update/);
  assert.throws(() => verifyRelease({ ...sign(release), keyId: 'unknown' }, keys, now), /untrusted_update/);
  assert.throws(() => verifyRelease(sign({ ...release, extra: true }), keys, now), /invalid_update_manifest/);
  assert.throws(() => verifyRelease(sign({ ...release, notes: 'x'.repeat(8001) }), keys, now), /invalid_update_manifest/);
});

test('version comparison rejects malformed versions and prevents lexicographic downgrade mistakes', () => {
  assert.equal(compareVersions('2.10.0', '2.9.9'), 1); assert.equal(compareVersions('2.2.0', '2.2.0'), 0);
  for (const version of ['2.2', '02.2.0', '2.2.0-beta', '2.2.0\n', '2.999999999999.0']) assert.throws(() => compareVersions(version, '2.2.0'));
});

test('download URLs require HTTPS and exclude local, IP, credential and fragment destinations', () => {
  assert.equal(safeDownloadUrl('https://downloads.example.com/app?a=1'), 'https://downloads.example.com/app?a=1');
  for (const url of ['http://example.com/a','https://127.0.0.1/a','https://2130706433/a','https://[::1]/a','https://service.local/a','https://localhost/a','https://user:pass@example.com/a','https://example.com/a#x','https://example.com:8443/a']) assert.throws(() => safeDownloadUrl(url));
});

test('empty, older and equal feeds never offer installation', async t => {
  for (const release of [null, sign(document(undefined, { version: '2.1.0' })), sign(document(undefined, { version: '2.2.0' }))]) {
    const u = updater(t, {}, release); assert.equal((await u.check()).state, 'up-to-date'); await assert.rejects(u.download(), /update_not_available/);
  }
});

test('platform without a release is explicit and never borrows another executable', async t => {
  const u = updater(t, { platform: 'darwin', arch: 'arm64' }); await assert.rejects(u.check(), /unsupported_platform/); assert.equal(u.status().state, 'error');
});

test('available update downloads with progress and verified size, hash and executable architecture', async t => {
  const u = updater(t); assert.equal((await u.check()).state, 'available'); const result = await u.download();
  assert.equal(result.state, 'ready'); assert.equal(result.progress, 100); assert.equal(result.version, '2.3.0'); assert.deepEqual(fs.readFileSync(u.file), exeBytes());
  // Windows stat modes do not represent filesystem ACLs or POSIX chmod bits.
  if (process.platform !== 'win32') assert.equal(fs.statSync(u.work).mode & 0o777, 0o700);
  assert.equal((await u.check()).state, 'ready');
});

test('mismatched length, hash, truncation and executable architecture never become ready', async t => {
  const corrupt = exeBytes(); corrupt[150] = 1;
  for (const fetch of [
    async () => new Response(exeBytes(), { headers: { 'Content-Length': '9999' } }),
    async () => new Response(corrupt), async () => new Response(exeBytes().subarray(0, 40)),
    async () => new Response(Buffer.alloc(201)),
  ]) { const u = updater(t, { fetch }); await u.check(); await assert.rejects(u.download()); assert.equal(u.status().state, 'error'); assert.equal(u.file, null); assert.deepEqual(fs.readdirSync(u.work), []); }
  const bad = Buffer.alloc(200); const u = updater(t, { fetch: async () => new Response(bad) }, sign(document(bad))); await u.check(); await assert.rejects(u.download(), /invalid_update_executable/);
});

test('redirects never forward credentials or allow private destination and loops are bounded', async t => {
  const seen = [];
  const u = updater(t, { fetch: async (url, options) => { seen.push({ url, options }); return seen.length === 1 ? new Response(null, { status: 302, headers: { Location: 'https://cdn.example.com/file' } }) : new Response(exeBytes()); } });
  await u.check(); await u.download(); assert.equal(seen.length, 2); assert.equal(seen[1].options.credentials, 'omit'); assert.equal(seen[1].options.headers.Authorization, undefined);
  for (const destination of ['http://example.com/a', 'https://127.0.0.1/a']) {
    const bad = updater(t, { fetch: async () => new Response(null, { status: 302, headers: { Location: destination } }) }); await bad.check(); await assert.rejects(bad.download(), /invalid_update_url/);
  }
  let calls = 0; const loop = updater(t, { fetch: async () => { calls++; return new Response(null, { status: 302, headers: { Location: '/again' } }); } }); await loop.check(); await assert.rejects(loop.download(), /invalid_update_url/); assert.equal(calls, 6);
});

test('manifest response is bounded before JSON parsing', async t => {
  const u = updater(t, { fetchRelease: undefined, serviceUrl: 'https://auth.example.com', fetch: async () => new Response('x'.repeat(70000)) });
  await assert.rejects(u.check(), /invalid_update_manifest/);
});

test('archive inspection rejects traversal, symlinks, duplicate-case names and conflicting local names', t => {
  const dir = temporary(t), file = path.join(dir, 'update.zip'); fs.writeFileSync(file, zipBytes(macEntries)); assert.equal(inspectMacZip(file).entries, 2);
  for (const entry of [
    { name: '../escape' }, { name: 'TokenX.app/../escape' }, { name: 'TokenX.app/Contents/link', mode: 0o120777 },
    { name: 'TokenX.app/Contents/Info.plist' }, { name: 'TOKENX.APP/Contents/Info.plist' }, { name: 'TokenX.app/Contents/a\\b' }, { name: 'Other.app/Contents/data' },
  ]) { fs.writeFileSync(file, zipBytes([...macEntries, entry])); assert.throws(() => inspectMacZip(file), /update_archive/); }
  const bad = zipBytes(macEntries); bad[30] = 88; fs.writeFileSync(file, bad); assert.throws(() => inspectMacZip(file), /invalid_update_archive/);
});

test('unpackaged client and changed ready file cannot install', async t => {
  const u = updater(t); await u.check(); await u.download(); await assert.rejects(u.prepareInstall(), /manual_update_required/);
  const second = updater(t, { packaged: true }); await second.check(); await second.download(); fs.appendFileSync(second.file, 'changed'); await assert.rejects(second.prepareInstall(), /update_checksum_mismatch/);
});

test('Windows install preparation stages a verified sibling and waits for explicit graceful exit', async t => {
  const dir = temporary(t), target = path.join(dir, 'Token X.exe'); fs.writeFileSync(target, exeBytes()); const spawned = [];
  const u = updater(t, { packaged: true, execPath: target, pid: 98765, run(command,args) { return args.includes('-EncodedCommand') ? JSON.stringify({name:'TokenX',version:'2.3.0',original:'tokenx.exe'}) : ''; }, spawn(command, args, options) { spawned.push({ command, args, options }); const child = new EventEmitter(); child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child; } });
  await u.check(); await u.download(); const state = await u.prepareInstall(); assert.equal(state.restartRequired, true); assert.equal(state.state, 'installing');
  assert.deepEqual(fs.readFileSync(target), exeBytes(), 'running executable remains untouched');
  const plan = JSON.parse(fs.readFileSync(spawned[0].args.at(-1), 'utf8')); assert.equal(plan.target, target); assert.equal(plan.pid, 98765);
  assert.equal(plan.version, '2.3.0'); assert.deepEqual(fs.readFileSync(plan.incoming), exeBytes()); assert.equal(fs.existsSync(plan.backup), false);
  assert.equal(spawned[0].options.detached, true); assert.equal(spawned[0].options.stdio, 'ignore');
  assert.match(windowsInstaller(), /WaitForExit\(120000\)/); assert.doesNotMatch(windowsInstaller(), /Stop-Process|taskkill|\.Kill\(/);
  assert.match(macInstaller(), /kill -0/); assert.doesNotMatch(macInstaller(), /kill -(?:TERM|KILL|9|15)/);
});

test('failed helper creation removes staged executable and does not alter running app', async t => {
  const dir = temporary(t), target = path.join(dir, 'tokenx.exe'); fs.writeFileSync(target, exeBytes());
  const u = updater(t, { packaged: true, execPath: target, run(command,args) { return args.includes('-EncodedCommand') ? JSON.stringify({name:'TokenX',version:'2.3.0',original:'tokenx.exe'}) : ''; }, spawn() { const child = new EventEmitter(); queueMicrotask(() => child.emit('error', Error('launch failed'))); return child; } });
  await u.check(); await u.download(); await assert.rejects(u.prepareInstall(), /update_install_failed/);
  assert.deepEqual(fs.readdirSync(dir), ['tokenx.exe']); assert.deepEqual(fs.readFileSync(target), exeBytes());
});

test('Windows PowerShell 5.1 reads UTF-8 update paths without changing non-ASCII filenames', { skip: process.platform !== 'win32' }, t => {
  const dir = temporary(t), script = path.join(dir, 'install.ps1'), planFile = path.join(dir, 'install.json');
  const result = path.join(dir, '更新结果.txt'), incoming = path.join(dir, '新版本.exe');
  fs.writeFileSync(incoming, 'untouched fixture');
  fs.writeFileSync(script, windowsInstaller());
  // The nonexistent target stops the helper before any move or launch. Its
  // error result must still be written to the exact UTF-8 path in the plan.
  const plan = { target: path.join(dir, '不存在.exe'), incoming, backup: path.join(dir, '旧版本.exe'),
    result, pid: -1, version: '2.3.0', port: 18922, work: dir };
  fs.writeFileSync(planFile, JSON.stringify(plan));
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  assert.throws(() => execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Plan', planFile],
    { timeout: 10000, stdio: 'pipe', windowsHide: true }), error => error.status === 1);
  assert.equal(fs.readFileSync(result, 'utf8'), 'install_failed');
  assert.equal(fs.readFileSync(incoming, 'utf8'), 'untouched fixture');
  assert.equal(fs.existsSync(plan.backup), false);
});

test('Mac bundle identity, version, executable and signature are checked without launching it', t => {
  const dir = temporary(t), app = path.join(dir, 'TokenX.app');
  const executableModes = new Map();
  for (const file of ['Contents/MacOS/tokenx','Contents/Resources/bin/tokenx-arm64','Contents/Resources/bin/tokenx-x64','Contents/Resources/bin/tokenx-device-key']) {
    const filename = path.join(app,file);
    fs.mkdirSync(path.dirname(filename),{recursive:true}); fs.writeFileSync(filename,'fixture',{mode:0o755});
    executableModes.set(filename, 0o755);
  }
  if (process.platform === 'win32') {
    // These are simulated Mac files; Windows cannot express their executable
    // mode. Preserve real file/type checks and mock only the Mac permission bits.
    const lstatSync = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (filename, ...options) => {
      const stat = lstatSync(filename, ...options);
      if (executableModes.has(filename)) stat.mode = (stat.mode & ~0o777) | executableModes.get(filename);
      return stat;
    });
  }
  const values = { CFBundleIdentifier: 'app.tokenx.desktop', CFBundleShortVersionString: '2.3.0', CFBundleExecutable: 'tokenx' };
  const run = (command,args) => command.endsWith('PlistBuddy') ? values[args[1].slice('Print :'.length)] : '';
  assert.doesNotThrow(() => verifyMacBundle(app, '2.3.0', run)); values.CFBundleIdentifier = 'other.app'; assert.throws(() => verifyMacBundle(app,'2.3.0',run), /invalid_update_bundle/);
  values.CFBundleIdentifier = 'app.tokenx.desktop'; assert.throws(() => verifyMacBundle(app,'2.3.0',(command,args)=>{if(command.endsWith('codesign'))throw Error('bad signature');return run(command,args);}), /invalid_update_bundle/);
  const launcher = path.join(app, 'Contents/MacOS/tokenx');
  if (process.platform === 'win32') executableModes.set(launcher, 0o644); else fs.chmodSync(launcher, 0o644);
  assert.throws(() => verifyMacBundle(app, '2.3.0', run), /invalid_update_bundle/);
});

test('release preparation signs real file size and SHA256 without publishing', t => {
  const dir = temporary(t), file = path.join(dir,'tokenx.exe'), privateKeyPath=path.join(dir,'key.pem'); fs.writeFileSync(file,exeBytes()); fs.writeFileSync(privateKeyPath,key.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const release=createSignedRelease({version:'2.3.0',keyId:'release',privateKeyPath,notes:'Release',artifacts:{'win32-x64':{file,url:'https://downloads.example.com/app.exe'}}});
  const parsed=verifyRelease(release,keys); assert.equal(parsed.artifacts['win32-x64'].size,200); assert.equal(parsed.artifacts['win32-x64'].sha256,crypto.createHash('sha256').update(exeBytes()).digest('hex'));
});


test('Windows PE product identity and version must match the signed release', () => {
  const run = () => JSON.stringify({name:'TokenX',version:'2.3.0.0',original:'tokenx.exe'});
  assert.doesNotThrow(()=>verifyWindowsVersion('/temporary/fixture.exe','2.3.0',run));
  assert.throws(()=>verifyWindowsVersion('/temporary/fixture.exe','2.4.0',run),/invalid_update_executable/);
  assert.throws(()=>verifyWindowsVersion('/temporary/fixture.exe','2.3.0',()=>JSON.stringify({name:'Other',version:'2.3.0',original:'tokenx.exe'})),/invalid_update_executable/);
});
