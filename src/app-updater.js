'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const MAX_ARTIFACT = 512 * 1024 * 1024;
const MAX_DOCUMENT = 32 * 1024;
const TARGETS = { 'darwin-universal': 'zip', 'win32-x64': 'exe' };
class UpdateError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new UpdateError(code); };
const exactKeys = (object, keys) => object && typeof object === 'object' && !Array.isArray(object)
  && Object.keys(object).every(key => keys.includes(key));
function versionParts(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(version)) fail('invalid_update_manifest');
  return version.split('.').map(Number);
}
function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
function safeDownloadUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail('invalid_update_url'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')
    || !host.includes('.') || host === 'localhost' || /\.(?:localhost|local|internal|lan)$/.test(host) || net.isIP(host)) fail('invalid_update_url');
  return url.href;
}
function decode64(value, max, length) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > Math.ceil(max * 4 / 3)) fail('invalid_update_manifest');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value || bytes.length > max || (length && bytes.length !== length)) fail('invalid_update_manifest');
  return bytes;
}
function verifyRelease(envelope, keys, now = Math.floor(Date.now() / 1000)) {
  if (!exactKeys(envelope, ['keyId', 'payload', 'signature']) || typeof envelope.keyId !== 'string'
    || !/^[A-Za-z0-9_-]{1,80}$/.test(envelope.keyId) || !Object.hasOwn(keys || {}, envelope.keyId)) fail('untrusted_update');
  if (typeof envelope.payload !== 'string' || envelope.payload.length > 24000) fail('invalid_update_manifest');
  const payload = decode64(envelope.payload, MAX_DOCUMENT), signature = decode64(envelope.signature, 64, 64);
  let key;
  try { key = crypto.createPublicKey(keys[envelope.keyId]); } catch { fail('untrusted_update'); }
  if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, payload, key, signature)) fail('untrusted_update');
  let release;
  try { release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)); } catch { fail('invalid_update_manifest'); }
  if (!exactKeys(release, ['schema', 'channel', 'version', 'publishedAt', 'notes', 'artifacts']) || release.schema !== 1
    || release.channel !== 'stable' || typeof release.notes !== 'string' || release.notes.length > 8000
    || !Number.isSafeInteger(release.publishedAt) || release.publishedAt < 1 || release.publishedAt > now + 300
    || !exactKeys(release.artifacts, Object.keys(TARGETS)) || !Object.keys(release.artifacts).length) fail('invalid_update_manifest');
  versionParts(release.version);
  for (const [target, artifact] of Object.entries(release.artifacts)) {
    if (!exactKeys(artifact, ['url', 'sha256', 'size', 'format']) || artifact.format !== TARGETS[target]
      || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size)
      || artifact.size < 1 || artifact.size > MAX_ARTIFACT) fail('invalid_update_manifest');
    safeDownloadUrl(artifact.url);
  }
  return release;
}
function assertRegularFile(filename) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('unsafe_update_path');
  return stat;
}
function hashFile(filename) {
  assertRegularFile(filename);
  const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(256 * 1024), fd = fs.openSync(filename, 'r');
  try { let read; while ((read = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function verifyArtifact(filename, artifact) {
  if (assertRegularFile(filename).size !== artifact.size || hashFile(filename) !== artifact.sha256) fail('update_checksum_mismatch');
}
function assertNoLinks(root) {
  for (const item of fs.readdirSync(root, { withFileTypes: true })) {
    const filename = path.join(root, item.name);
    if (item.isSymbolicLink()) fail('unsafe_update_path');
    if (item.isDirectory()) assertNoLinks(filename);
    else if (!item.isFile()) fail('unsafe_update_path');
  }
}

// Inspect both central and local headers before the OS archive extractor sees
// the file. Update archives intentionally contain only one ordinary app bundle.
function inspectMacZip(filename) {
  const stat = assertRegularFile(filename), fd = fs.openSync(filename, 'r');
  const read = (offset, length) => {
    if (offset < 0 || length < 0 || offset + length > stat.size) fail('invalid_update_archive');
    const bytes = Buffer.alloc(length);
    if (fs.readSync(fd, bytes, 0, length, offset) !== length) fail('invalid_update_archive');
    return bytes;
  };
  const checkExtra = bytes => {
    let offset = 0;
    while (offset < bytes.length) {
      if (offset + 4 > bytes.length) fail('unsafe_update_archive');
      const kind = bytes.readUInt16LE(offset), size = bytes.readUInt16LE(offset + 2);
      // Timestamp/UID fields only: path overrides, symlink targets and ZIP64
      // records must not change what the extractor sees after this validation.
      const max = { 0x5855: 12, 0x5455: 13, 0x7875: 18 }[kind];
      if (max === undefined || size > max || offset + 4 + size > bytes.length) fail('unsafe_update_archive');
      offset += 4 + size;
    }
  };
  try {
    const tail = read(Math.max(0, stat.size - 65557), Math.min(65557, stat.size));
    let at = tail.length - 22;
    while (at >= 0 && tail.readUInt32LE(at) !== 0x06054b50) at--;
    if (at < 0 || at + 22 + tail.readUInt16LE(at + 20) !== tail.length) fail('invalid_update_archive');
    const count = tail.readUInt16LE(at + 10), directorySize = tail.readUInt32LE(at + 12), directoryAt = tail.readUInt32LE(at + 16);
    if (tail.readUInt16LE(at + 4) || tail.readUInt16LE(at + 6) || count !== tail.readUInt16LE(at + 8)
      || !count || count > 5000 || directorySize > 4 * 1024 * 1024 || directoryAt + directorySize > stat.size - 22) fail('invalid_update_archive');
    const directory = read(directoryAt, directorySize), seen = new Set();
    let cursor = 0, total = 0;
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== 0x02014b50) fail('invalid_update_archive');
      const flags = directory.readUInt16LE(cursor + 8), method = directory.readUInt16LE(cursor + 10);
      const compressed = directory.readUInt32LE(cursor + 20), expanded = directory.readUInt32LE(cursor + 24);
      const nameLength = directory.readUInt16LE(cursor + 28), extraLength = directory.readUInt16LE(cursor + 30), commentLength = directory.readUInt16LE(cursor + 32);
      const mode = directory.readUInt32LE(cursor + 38) >>> 16, localOffset = directory.readUInt32LE(cursor + 42);
      if (cursor + 46 + nameLength + extraLength + commentLength > directory.length || flags & 1 || ![0, 8].includes(method)
        || directory.readUInt16LE(cursor + 34) || [0xa000, 0x6000, 0x2000, 0x1000, 0xc000].includes(mode & 0xf000)) fail('unsafe_update_archive');
      checkExtra(directory.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength));
      const rawName = directory.subarray(cursor + 46, cursor + 46 + nameLength);
      let name; try { name = new TextDecoder('utf-8', { fatal: true }).decode(rawName); } catch { fail('unsafe_update_archive'); }
      if (!name.startsWith('TokenX.app/') || /[\\:\x00-\x1f\x7f]/.test(name)
        || name.split('/').some(part => part === '..' || part === '.') || name.includes('//')
        || seen.has(name.toLowerCase()) || nameLength > 1024) fail('unsafe_update_archive');
      seen.add(name.toLowerCase());
      const local = read(localOffset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== flags || local.readUInt16LE(8) !== method
        || local.readUInt16LE(26) !== nameLength || (!(flags & 8) && (local.readUInt32LE(18) !== compressed || local.readUInt32LE(22) !== expanded || local.readUInt32LE(14) !== directory.readUInt32LE(cursor + 16)))
        || !read(localOffset + 30, nameLength).equals(rawName)
        || localOffset + 30 + nameLength + local.readUInt16LE(28) + compressed > directoryAt) fail('invalid_update_archive');
      checkExtra(read(localOffset + 30 + nameLength, local.readUInt16LE(28)));
      total += expanded;
      if (total > 1024 * 1024 * 1024 || expanded > MAX_ARTIFACT) fail('update_archive_too_large');
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    if (cursor !== directory.length || !seen.has('tokenx.app/contents/info.plist') || !seen.has('tokenx.app/contents/macos/tokenx')) fail('invalid_update_archive');
    return { entries: count, expandedBytes: total };
  } finally { fs.closeSync(fd); }
}
function validateWindowsExe(filename) {
  const stat = assertRegularFile(filename), fd = fs.openSync(filename, 'r');
  try {
    const dos = Buffer.alloc(64); if (fs.readSync(fd, dos, 0, 64, 0) !== 64 || dos.toString('ascii', 0, 2) !== 'MZ') fail('invalid_update_executable');
    const at = dos.readUInt32LE(60), pe = Buffer.alloc(24);
    if (at < 64 || at + 24 > stat.size || fs.readSync(fd, pe, 0, 24, at) !== 24 || pe.readUInt32LE(0) !== 0x4550
      || pe.readUInt16LE(4) !== 0x8664) fail('invalid_update_executable');
  } finally { fs.closeSync(fd); }
}
function verifyWindowsVersion(filename, version, run = execFileSync) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = "$v=[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:TOKENX_UPDATE_EXE);[pscustomobject]@{name=$v.ProductName;version=$v.ProductVersion;original=$v.OriginalFilename}|ConvertTo-Json -Compress";
  let info;
  try {
    info = JSON.parse(String(run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      env: { ...process.env, TOKENX_UPDATE_EXE: filename }, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })));
  } catch { fail('invalid_update_executable'); }
  if (info.name !== 'TokenX' || ![version, version + '.0'].includes(info.version) || String(info.original).toLowerCase() !== 'tokenx.exe') fail('invalid_update_executable');
}
function plistValue(file, key, run = execFileSync) {
  try { return String(run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, file], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] })).trim(); }
  catch { fail('invalid_update_bundle'); }
}
function verifyMacBundle(bundle, version, run = execFileSync) {
  assertNoLinks(bundle);
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  if (plistValue(plist, 'CFBundleIdentifier', run) !== 'app.tokenx.desktop'
    || plistValue(plist, 'CFBundleShortVersionString', run) !== version
    || plistValue(plist, 'CFBundleExecutable', run) !== 'tokenx') fail('invalid_update_bundle');
  for (const relative of ['Contents/MacOS/tokenx', 'Contents/Resources/bin/tokenx-arm64', 'Contents/Resources/bin/tokenx-x64', 'Contents/Resources/bin/tokenx-device-key']) {
    if (!(assertRegularFile(path.join(bundle, relative)).mode & 0o111)) fail('invalid_update_bundle');
  }
  try { run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { timeout: 30000, stdio: 'pipe' }); }
  catch { fail('invalid_update_bundle'); }
}
function macInstaller() {
  return `#!/bin/sh\nset -eu\nTARGET=$1\nINCOMING=$2\nBACKUP=$3\nPID=$4\nPARENT_PID=$5\nWORK=$6\nRESULT=$7\nVERSION=$8\nPORT=$9\nfinish() { printf '%s\\n' "$1" > "$RESULT"; }\nfor ACTIVE in "$PID" "$PARENT_PID"; do\n  if [ "$ACTIVE" -le 1 ]; then continue; fi\n  TRIES=0\n  while kill -0 "$ACTIVE" 2>/dev/null; do\n    TRIES=$((TRIES + 1))\n    if [ "$TRIES" -gt 120 ]; then finish shutdown_timeout; exit 1; fi\n    sleep 1\n  done\ndone\nif [ -L "$TARGET" ] || [ -L "$INCOMING" ] || [ -e "$BACKUP" ] || [ ! -d "$TARGET" ] || [ ! -d "$INCOMING" ]; then finish unsafe_update_path; exit 1; fi\nMOVED=0\nrollback() {\n  if [ "$MOVED" = 1 ] && [ -d "$BACKUP" ]; then\n    if [ -d "$TARGET" ]; then /bin/mv "$TARGET" "$INCOMING.failed" || true; fi\n    /bin/mv "$BACKUP" "$TARGET" || true\n    /usr/bin/open "$TARGET" || true\n  fi\n  finish install_failed\n}\ntrap rollback HUP INT TERM\nif ! /bin/mv "$TARGET" "$BACKUP"; then finish install_failed; exit 1; fi\nMOVED=1\nif ! /bin/mv "$INCOMING" "$TARGET"; then rollback; exit 1; fi\nif ! /usr/bin/open "$TARGET"; then rollback; exit 1; fi\nfinish installed\n# Remove the old package only after the new application reports its version.\nTRIES=0\nwhile [ \"$TRIES\" -lt 45 ]; do\n  if /usr/bin/curl --noproxy '*' --max-time 2 --silent --fail \"http://127.0.0.1:$PORT/api/status\" | /usr/bin/grep -F '\"version\":\"'\"$VERSION\"'\"' >/dev/null; then\n    /bin/rm -rf \"$BACKUP\" \"$WORK\"\n    exit 0\n  fi\n  TRIES=$((TRIES + 1))\n  sleep 1\ndone\nfinish restart_unconfirmed\nexit 0\n`;
}
function windowsInstaller() {
  return `param([Parameter(Mandatory=$true)][string]$Plan,[switch]$ValidateOnly)\n$ErrorActionPreference='Stop'\n$p = Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json\nif ($ValidateOnly) { exit 0 }\nfunction Write-Result([string]$message) { [System.IO.File]::WriteAllText($p.result, $message) }\ntry {\n  try { $old = [System.Diagnostics.Process]::GetProcessById([int]$p.pid); if (!$old.WaitForExit(120000)) { Write-Result 'shutdown_timeout'; exit 1 } } catch [System.ArgumentException] {}\n  foreach ($file in @($p.target,$p.incoming)) { if (!(Test-Path -LiteralPath $file -PathType Leaf) -or ((Get-Item -LiteralPath $file).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw 'unsafe_update_path' } }\n  if (Test-Path -LiteralPath $p.backup) { throw 'unsafe_update_path' }\n  [System.IO.File]::Move($p.target,$p.backup)\n  try {\n    [System.IO.File]::Move($p.incoming,$p.target)\n    $started = Start-Process -FilePath $p.target -PassThru\n    Start-Sleep -Seconds 2\n    if ($started.HasExited -and $started.ExitCode -ne 0) { throw 'update_start_failed' }\n  } catch {\n    if (Test-Path -LiteralPath $p.target) { [System.IO.File]::Move($p.target,($p.incoming+'.failed')) }\n    [System.IO.File]::Move($p.backup,$p.target)\n    Start-Process -FilePath $p.target\n    throw\n  }\n  Write-Result 'installed'\n  for ($tries=0; $tries -lt 45; $tries++) {\n    try { $status = Invoke-RestMethod -Uri ('http://127.0.0.1:'+$p.port+'/api/status') -TimeoutSec 2; if ($status.version -eq $p.version) { Remove-Item -LiteralPath $p.backup -Force; Remove-Item -LiteralPath $p.work -Recurse -Force; exit 0 } } catch {}\n    Start-Sleep -Seconds 1\n  }\n  Write-Result 'restart_unconfirmed'\n} catch { Write-Result 'install_failed'; exit 1 }\n`;
}

class AppUpdater {
  constructor(options = {}) {
    this.currentVersion = options.currentVersion;
    versionParts(this.currentVersion);
    this.platform = options.platform || process.platform; this.arch = options.arch || process.arch;
    this.target = this.platform === 'darwin' && ['arm64', 'x64'].includes(this.arch) ? 'darwin-universal' : this.platform === 'win32' && this.arch === 'x64' ? 'win32-x64' : null;
    this.keys = options.keys || {}; this.serviceUrl = options.serviceUrl;
    this.fetch = options.fetch || globalThis.fetch; this.fetchRelease = options.fetchRelease;
    this.execPath = options.execPath || process.execPath; this.packaged = options.packaged === undefined ? !!process.pkg : options.packaged;
    this.installationPath = options.installationPath; this.parentPid = options.parentPid === undefined ? process.ppid : options.parentPid;
    this.pid = options.pid || process.pid; this.healthPort = options.healthPort || 18922; this.cacheDir = options.cacheDir || null;
    if (!Number.isInteger(this.healthPort) || this.healthPort < 1 || this.healthPort > 65535) fail('invalid_update_configuration');
    this.run = options.run || execFileSync; this.spawn = options.spawn || spawn;
    this.now = options.now || (() => Math.floor(Date.now() / 1000));
    this.operation = null; this.release = null; this.envelope = null; this.file = null; this.work = null;
    this.view = { state: 'idle', currentVersion: this.currentVersion, version: null, notes: '', progress: 0, error: null, reason: null };
  }
  status() { return { ...this.view }; }
  async operationRun(state, callback) {
    if (this.operation) return this.operation;
    if (this.view.state === 'installing') fail('update_busy');
    this.view.state = state; this.view.error = null;
    this.operation = (async () => {
      try { return await callback(); }
      catch (error) { const code = error instanceof UpdateError ? error.code : error.name === 'AbortError' ? 'update_timeout' : 'update_network_error'; this.view.state = 'error'; this.view.error = code; throw new UpdateError(code); }
      finally { this.operation = null; }
    })();
    return this.operation;
  }
  async check() {
    return this.operationRun('checking', async () => {
      if (!this.target) fail('unsupported_platform');
      let data;
      if (this.fetchRelease) data = await this.fetchRelease();
      else {
        const url = safeDownloadUrl(new URL('/v1/releases/latest', this.serviceUrl).href);
        const response = await this.fetch(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' } });
        if (!response.ok) fail('update_check_failed');
        const bytes = await boundedResponse(response, MAX_DOCUMENT * 2);
        try { data = JSON.parse(bytes.toString('utf8')); } catch { fail('invalid_update_manifest'); }
      }
      if (!exactKeys(data, ['release']) || !Object.hasOwn(data, 'release')) fail('invalid_update_manifest');
      if (data.release === null) {
        this.release = null; this.envelope = null;
        Object.assign(this.view, { state: 'up-to-date', version: null, notes: '', progress: 0, reason: 'no_release' }); return this.status();
      }
      const release = verifyRelease(data.release, this.keys, this.now());
      if (compareVersions(release.version, this.currentVersion) <= 0) {
        this.release = null; this.envelope = null;
        Object.assign(this.view, { state: 'up-to-date', version: null, notes: '', progress: 0, reason: 'up_to_date' }); return this.status();
      }
      if (!release.artifacts[this.target]) fail('unsupported_platform');
      if (this.release?.version === release.version && this.file && this.view.version === release.version) {
        verifyArtifact(this.file, release.artifacts[this.target]);
        this.release = release; this.envelope = structuredClone(data.release); this.view.state = 'ready'; return this.status();
      }
      this.release = release; this.envelope = structuredClone(data.release); this.file = null;
      Object.assign(this.view, { state: 'available', version: release.version, notes: release.notes, progress: 0, reason: null }); return this.status();
    });
  }
  workingDirectory() {
    if (this.work) return this.work;
    const parent = path.resolve(this.cacheDir || os.tmpdir());
    if (fs.lstatSync(parent).isSymbolicLink()) fail('unsafe_update_path');
    const real = fs.realpathSync(parent);
    this.work = fs.mkdtempSync(path.join(real, 'tokenx-update-')); fs.chmodSync(this.work, 0o700);
    return this.work;
  }
  async download() {
    if (this.operation) return this.operation;
    if (!this.release || !this.envelope) fail('update_not_available');
    return this.operationRun('downloading', async () => {
      const release = verifyRelease(this.envelope, this.keys, this.now()), artifact = release.artifacts[this.target];
      if (!artifact || compareVersions(release.version, this.currentVersion) <= 0) fail('update_not_available');
      const work = this.workingDirectory(), part = path.join(work, crypto.randomUUID() + '.part');
      const file = path.join(work, 'download-' + crypto.randomUUID() + '.' + artifact.format);
      const controller = new AbortController(), deadline = setTimeout(() => controller.abort(), 15 * 60 * 1000);
      let handle, reader, stall;
      try {
        let url = safeDownloadUrl(artifact.url), response;
        for (let redirects = 0; redirects <= 5; redirects++) {
          response = await this.fetch(url, { redirect: 'manual', credentials: 'omit', signal: controller.signal, headers: { 'Accept-Encoding': 'identity' } });
          if (![301, 302, 303, 307, 308].includes(response.status)) break;
          const location = response.headers.get('location'); await response.body?.cancel();
          if (redirects === 5 || !location) fail('invalid_update_url');
          url = safeDownloadUrl(new URL(location, url).href);
        }
        if (!response?.ok || response.status !== 200 || !response.body) fail('update_download_failed');
        const length = response.headers.get('content-length'), encoding = response.headers.get('content-encoding');
        if ((length !== null && (!/^\d+$/.test(length) || Number(length) !== artifact.size)) || (encoding && encoding !== 'identity')) fail('update_size_mismatch');
        handle = fs.openSync(part, 'wx', 0o600); reader = response.body.getReader();
        let size = 0; const hash = crypto.createHash('sha256');
        for (;;) {
          stall = setTimeout(() => controller.abort(), 30000);
          const { value, done } = await reader.read(); clearTimeout(stall);
          if (done) break;
          size += value.byteLength; if (size > artifact.size || size > MAX_ARTIFACT) fail('update_size_mismatch');
          hash.update(value); let written = 0; while (written < value.byteLength) written += fs.writeSync(handle, value, written, value.byteLength - written); this.view.progress = Math.floor(size / artifact.size * 100);
        }
        if (size !== artifact.size || hash.digest('hex') !== artifact.sha256) fail('update_checksum_mismatch');
        fs.fsyncSync(handle); fs.closeSync(handle); handle = undefined;
        if (artifact.format === 'zip') inspectMacZip(part); else validateWindowsExe(part);
        fs.renameSync(part, file); this.file = file;
        Object.assign(this.view, { state: 'ready', progress: 100, version: release.version, notes: release.notes }); return this.status();
      } finally {
        clearTimeout(deadline); clearTimeout(stall); if (handle !== undefined) fs.closeSync(handle);
        try { await reader?.cancel(); } catch {}
        try { fs.unlinkSync(part); } catch {}
      }
    });
  }
  installationTarget() {
    if (!this.packaged) fail('manual_update_required');
    const executable = path.resolve(this.execPath);
    let target = this.installationPath && path.resolve(this.installationPath);
    if (this.platform === 'darwin') {
      if (!/\/Contents\/Resources\/bin\/tokenx-(?:arm64|x64)$/.test(executable)) fail('manual_update_required');
      target ||= path.dirname(path.dirname(path.dirname(path.dirname(executable))));
      if (!target.endsWith('.app') || target.includes('/AppTranslocation/') || !fs.lstatSync(target).isDirectory()) fail('manual_update_required');
      const plist = path.join(target, 'Contents', 'Info.plist');
      if (plistValue(plist, 'CFBundleIdentifier', this.run) !== 'app.tokenx.desktop') fail('manual_update_required');
    } else if (this.platform === 'win32') { target ||= executable; assertRegularFile(target); }
    else fail('unsupported_platform');
    if (fs.lstatSync(target).isSymbolicLink() || fs.realpathSync(target) !== target) fail('unsafe_update_path');
    try { fs.accessSync(path.dirname(target), fs.constants.W_OK); fs.accessSync(target, fs.constants.W_OK); } catch { fail('manual_update_required'); }
    return target;
  }
  async prepareInstall() {
    if (this.operation) fail('update_busy');
    if (this.view.state !== 'ready' || !this.file || !this.envelope) fail('update_not_ready');
    return this.operationRun('installing', async () => {
      const release = verifyRelease(this.envelope, this.keys, this.now()), artifact = release.artifacts[this.target];
      if (compareVersions(release.version, this.currentVersion) <= 0 || !artifact) fail('update_not_available');
      verifyArtifact(this.file, artifact);
      const target = this.installationTarget(), id = crypto.randomUUID(), work = this.workingDirectory();
      const incoming = path.join(path.dirname(target), '.tokenx-incoming-' + id + (this.platform === 'darwin' ? '.app' : '.exe'));
      const backup = path.join(path.dirname(target), '.tokenx-previous-' + id + (this.platform === 'darwin' ? '.app' : '.exe'));
      const result = path.join(work, 'install-result.txt');
      let child;
      try {
        if (this.platform === 'darwin') {
          inspectMacZip(this.file);
          const extracted = path.join(work, 'unpacked-' + id); fs.mkdirSync(extracted, { mode: 0o700 });
          try { this.run('/usr/bin/ditto', ['-x', '-k', this.file, extracted], { timeout: 120000, stdio: 'pipe' }); } catch { fail('invalid_update_archive'); }
          const bundle = path.join(extracted, 'TokenX.app'); verifyMacBundle(bundle, release.version, this.run);
          fs.cpSync(bundle, incoming, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
          verifyMacBundle(incoming, release.version, this.run);
          const script = path.join(work, 'install.sh'); fs.writeFileSync(script, macInstaller(), { flag: 'wx', mode: 0o700 });
          this.run('/bin/sh', ['-n', script], { timeout: 10000, stdio: 'pipe' });
          child = this.spawn('/bin/sh', [script, target, incoming, backup, String(this.pid), String(this.parentPid), work, result, release.version, String(this.healthPort)], { detached: true, stdio: 'ignore', cwd: work });
        } else {
          validateWindowsExe(this.file); verifyWindowsVersion(this.file, release.version, this.run); fs.copyFileSync(this.file, incoming, fs.constants.COPYFILE_EXCL); verifyArtifact(incoming, artifact);
          const script = path.join(work, 'install.ps1'), plan = path.join(work, 'install.json');
          fs.writeFileSync(script, windowsInstaller(), { flag: 'wx', mode: 0o600 });
          fs.writeFileSync(plan, JSON.stringify({ target, incoming, backup, result, pid: this.pid, version: release.version, port: this.healthPort, work }), { flag: 'wx', mode: 0o600 });
          const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
          this.run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Plan', plan, '-ValidateOnly'], { timeout: 10000, stdio: 'pipe', windowsHide: true });
          child = this.spawn(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script, '-Plan', plan], { detached: true, stdio: 'ignore', windowsHide: true, cwd: work });
        }
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref(); return { ...this.status(), restartRequired: true };
      } catch (error) {
        try { fs.rmSync(incoming, { recursive: this.platform === 'darwin', force: true }); } catch {}
        if (error instanceof UpdateError) throw error;
        fail('update_install_failed');
      }
    });
  }
}
async function boundedResponse(response, limit) {
  if (Number(response.headers.get('content-length') || 0) > limit || !response.body) fail('invalid_update_manifest');
  const reader = response.body.getReader(), chunks = []; let size = 0;
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > limit) fail('invalid_update_manifest'); chunks.push(value); } }
  finally { try { await reader.cancel(); } catch {} }
  return Buffer.concat(chunks);
}
module.exports = { AppUpdater, UpdateError, verifyRelease, compareVersions, safeDownloadUrl, inspectMacZip,
  verifyArtifact, validateWindowsExe, verifyWindowsVersion, verifyMacBundle, macInstaller, windowsInstaller, MAX_ARTIFACT };
