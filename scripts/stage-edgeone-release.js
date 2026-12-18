'use strict';

// Rebuild a complete deployment tree without putting installer parts in the
// synchronized repository. This helper stages files; it never deploys them.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const ROOT = path.resolve(__dirname, '..');
const PREFIX = 'tokenx-edgeone-release-';
const SOURCE_FILES = ['index.html', 'edgeone.json', 'package.json', 'inbox-retired.json', 'support-retired.html'];
const SOURCE_FOLDERS = ['src', 'cloud-functions'];
const MAX_PART = 20 * 1024 * 1024;
const RELEASE_NAME = /^TokenX-\d+\.\d+\.\d+-(?:mac\.zip|windows\.exe)$/;

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function outsideSync(directory, root) {
  if (inside(root, directory) || /(?:^|[\\/])onedrive[^\\/]*(?:[\\/]|$)/i.test(directory)) {
    throw new Error('Release staging and part caches must be outside the repository and OneDrive.');
  }
}

async function regular(filename, directory = false) {
  const stat = await fsp.lstat(filename);
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error('Unexpected linked or non-regular release path: ' + filename);
  }
  return stat;
}

async function copySourceTree(source, destination) {
  await regular(source, true);
  await fsp.mkdir(destination, { recursive: true, mode: 0o700 });
  const entries = await fsp.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copySourceTree(from, to);
    else {
      await regular(from);
      await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    }
  }
}

function partPath(root, declared) {
  // validateRelease already enforces the public path syntax. Check the joined
  // filesystem path independently before any read or write.
  if (typeof declared !== 'string' || !declared.startsWith('/releases/')) throw new Error('Invalid release part path.');
  const relative = declared.slice(1), target = path.resolve(root, relative);
  if (!inside(root, target) || target === root || relative.split(/[\\/]/).some(p => !p || p === '.' || p === '..')) {
    throw new Error('Release part escaped its staging directory.');
  }
  return target;
}

async function cachePart(cache, declared) {
  if (!cache) return null;
  const target = partPath(cache, declared), relative = path.relative(cache, target).split(path.sep);
  let current = cache;
  for (let i = 0; i < relative.length; i++) {
    current = path.join(current, relative[i]);
    let stat;
    try { stat = await fsp.lstat(current); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (stat.isSymbolicLink() || (i === relative.length - 1 ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error('Unexpected linked or non-regular cached release part: ' + current);
    }
  }
  if (!inside(cache, await fsp.realpath(target))) throw new Error('Cached release part is outside the cache.');
  return target;
}

function serviceOrigin(config) {
  const url = new URL(config.licenseServiceUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port
      || url.pathname !== '/' || net.isIP(hostname) || hostname === 'localhost'
      || /\.(?:localhost|local|internal)$/i.test(hostname)) {
    throw new Error('The configured release service must be a canonical public HTTPS origin.');
  }
  return url.origin;
}

function lengthGuard(expected) {
  let size = 0;
  return new Transform({
    transform(chunk, encoding, done) {
      size += chunk.length;
      if (size > expected || size > MAX_PART) { done(new Error('Release part exceeds its declared size.')); return; }
      done(null, chunk);
    },
    flush(done) { done(size === expected ? null : new Error('Release part is shorter than its declared size.')); },
  });
}

async function writePart(stream, destination, expected, signal) {
  await fsp.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  await pipeline(stream, lengthGuard(expected), fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
}

async function copyPart(from, destination, part) {
  const handle = await fsp.open(from, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== part.size) throw new Error('Cached release part has an incorrect size.');
    await writePart(handle.createReadStream({ autoClose: false }), destination, part.size);
  } finally { await handle.close(); }
}

async function downloadPart(origin, part, destination, fetchImpl, timeoutMs) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    const url = origin + part.path;
    response = await fetchImpl(url, { method: 'GET', redirect: 'manual', credentials: 'omit',
      headers: { 'Accept-Encoding': 'identity' }, signal: controller.signal });
    const length = response.headers.get('Content-Length'), encoding = response.headers.get('Content-Encoding');
    if (response.status !== 200 || !response.body || response.redirected || response.url && response.url !== url
        || length !== null && (!/^\d+$/.test(length) || Number(length) !== part.size)
        || encoding && encoding !== 'identity') {
      throw new Error('Release part response is missing, redirected or has an invalid size.');
    }
    await writePart(Readable.fromWeb(response.body), destination, part.size, controller.signal);
  } catch (error) {
    controller.abort();
    try { await response?.body?.cancel(); } catch {}
    throw error;
  } finally { clearTimeout(timer); }
}

async function verifyArchive(stage, item) {
  const hash = crypto.createHash('sha256');
  let total = 0;
  for (const part of item.parts) {
    const filename = partPath(stage, part.path), stat = await regular(filename);
    if (stat.size !== part.size) throw new Error('Staged release part has an incorrect size.');
    let received = 0;
    for await (const chunk of fs.createReadStream(filename)) {
      received += chunk.length; total += chunk.length;
      if (received > part.size || total > item.size) throw new Error('Release part changed while verifying.');
      hash.update(chunk);
    }
    if (received !== part.size) throw new Error('Release part changed while verifying.');
  }
  if (total !== item.size || hash.digest('hex') !== item.sha256) throw new Error('Reconstructed release archive checksum mismatch.');
}

async function removeOwnedStage(stage, temporary) {
  if (!stage || path.dirname(stage) !== temporary || !path.basename(stage).startsWith(PREFIX)) {
    throw new Error('Refusing to remove an unexpected staging directory.');
  }
  await regular(stage, true);
  if (await fsp.realpath(stage) !== stage) throw new Error('Refusing to remove a redirected staging directory.');
  await fsp.rm(stage, { recursive: true });
}

async function stageEdgeOneRelease(options = {}) {
  const root = await fsp.realpath(options.root || ROOT);
  const temporary = await fsp.realpath(options.tempRoot || os.tmpdir());
  outsideSync(temporary, root);
  await regular(temporary, true);
  const source = path.join(root, 'services', 'edgeone');
  await regular(source, true);
  const configuration = path.join(root, 'assets', 'service-config.json');
  await regular(path.dirname(configuration), true);
  await regular(configuration);
  const origin = serviceOrigin(JSON.parse(await fsp.readFile(configuration, 'utf8')));
  let cache = null;
  if (options.from) {
    await regular(path.resolve(options.from), true);
    cache = await fsp.realpath(options.from);
    outsideSync(cache, root);
    if (path.dirname(cache) === cache) throw new Error('The part cache cannot be a filesystem root.');
  }
  const { validateRelease } = await import('../services/edgeone/src/downloads.mjs');
  const fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? 300000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 900000) throw new Error('Invalid release transfer timeout.');
  let stage;
  try {
    stage = await fsp.mkdtemp(path.join(temporary, PREFIX));
    await fsp.chmod(stage, 0o700);
    for (const filename of SOURCE_FILES) { await regular(path.join(source, filename)); await fsp.copyFile(path.join(source, filename), path.join(stage, filename), fs.constants.COPYFILE_EXCL); }
    for (const folder of SOURCE_FOLDERS) await copySourceTree(path.join(source, folder), path.join(stage, folder));
    const metadataPath = path.join(stage, 'src', 'releases.json');
    if ((await regular(metadataPath)).size > 1024 * 1024) throw new Error('Release catalogue is too large.');
    const releases = JSON.parse(await fsp.readFile(metadataPath, 'utf8'));
    if (!releases || typeof releases !== 'object' || Array.isArray(releases)) throw new Error('Invalid release catalogue.');
    const items = Object.entries(releases), parts = new Map();
    for (const [name, item] of items) {
      if (!RELEASE_NAME.test(name)) throw new Error('Invalid published release filename.');
      validateRelease(item);
      for (const part of item.parts) {
        if (parts.has(part.path) && parts.get(part.path).size !== part.size) throw new Error('Conflicting release part sizes.');
        partPath(stage, part.path); parts.set(part.path, part);
      }
    }
    for (const part of parts.values()) {
      const existing = await cachePart(cache, part.path), destination = partPath(stage, part.path);
      if (existing) await copyPart(existing, destination, part);
      else await downloadPart(origin, part, destination, fetchImpl, timeoutMs);
    }
    for (const [, item] of items) await verifyArchive(stage, item);
    return { stagePath: stage, releaseCount: items.length, partCount: parts.size,
      totalBytes: [...parts.values()].reduce((sum, part) => sum + part.size, 0) };
  } catch (error) {
    if (stage) await removeOwnedStage(stage, temporary);
    throw error;
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--from' || !args[1])) {
    console.error('Usage: node scripts/stage-edgeone-release.js [--from /absolute/previous-stage]');
    process.exitCode = 1;
  } else stageEdgeOneRelease({ from: args[1] }).then(result => console.log(result.stagePath)).catch(error => {
    console.error('Release staging failed: ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { stageEdgeOneRelease };
