const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { stageEdgeOneRelease } = require('../scripts/stage-edgeone-release');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tokenx-stage-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'repo'), cache = path.join(base, 'cache'), tempRoot = path.join(base, 'staging');
  for (const directory of [root, cache, tempRoot]) fs.mkdirSync(directory);
  const parts = [Buffer.from('first complete part'), Buffer.from('second complete part')];
  const item = { size: parts.reduce((sum, bytes) => sum + bytes.length, 0),
    sha256: crypto.createHash('sha256').update(Buffer.concat(parts)).digest('hex'),
    parts: parts.map((bytes, i) => ({ path: '/releases/2.3.0/mac/abcdefabcdef-part-00' + (i + 1) + '.bin', size: bytes.length })) };
  const write = (relative, contents) => { const target = path.join(root, relative); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, contents); };
  for (const relative of ['services/edgeone/index.html', 'services/edgeone/edgeone.json', 'services/edgeone/package.json',
    'services/edgeone/inbox-retired.json', 'services/edgeone/support-retired.html',
    'services/edgeone/src/relay.mjs', 'services/edgeone/src/downloads.mjs', 'services/edgeone/cloud-functions/[[path]].js']) write(relative, 'preserve:' + relative);
  const catalogue = { 'TokenX-2.3.0-mac.zip': item };
  write('services/edgeone/src/releases.json', JSON.stringify(catalogue));
  write('assets/service-config.json', JSON.stringify({ licenseServiceUrl: 'https://auth.tokenx.dns.army' }));
  write('services/edgeone/.edgeone/project.json', 'PRIVATE PROJECT ASSOCIATION');
  write('services/edgeone/README.md', 'not a deployment input');
  fs.writeFileSync(path.join(tempRoot, 'unrelated.txt'), 'keep me');
  function cachePart(i, bytes = parts[i]) { const file = path.join(cache, item.parts[i].path.slice(1)); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; }
  const options = { root, tempRoot, fetchImpl: () => assert.fail('No real network or unexpected download') };
  return { base, root, cache, tempRoot, parts, item, catalogue, write, cachePart, options };
}

async function rejectsCleanly(f, options, pattern) {
  const before = fs.readdirSync(f.tempRoot).sort();
  await assert.rejects(stageEdgeOneRelease({ ...f.options, ...options }), pattern);
  assert.deepEqual(fs.readdirSync(f.tempRoot).sort(), before, 'failed stage is removed; unrelated files remain');
  assert.equal(fs.readFileSync(path.join(f.tempRoot, 'unrelated.txt'), 'utf8'), 'keep me');
}

test('complete cached parts produce an isolated deployment with approved source and verified archive', async t => {
  const f = fixture(t); f.parts.forEach((_, i) => f.cachePart(i));
  const result = await stageEdgeOneRelease({ ...f.options, from: f.cache });
  assert.equal(path.dirname(result.stagePath), f.tempRoot);
  assert.equal(result.releaseCount, 1); assert.equal(result.partCount, 2); assert.equal(result.totalBytes, f.item.size);
  for (const relative of ['index.html', 'edgeone.json', 'package.json', 'inbox-retired.json', 'support-retired.html',
    'src/relay.mjs', 'src/downloads.mjs', 'src/releases.json', 'cloud-functions/[[path]].js']) {
    assert.deepEqual(await fsp.readFile(path.join(result.stagePath, relative)), await fsp.readFile(path.join(f.root, 'services', 'edgeone', relative)));
  }
  assert.equal(fs.existsSync(path.join(result.stagePath, '.edgeone')), false);
  assert.equal(fs.existsSync(path.join(result.stagePath, 'README.md')), false);
  const combined = Buffer.concat(f.item.parts.map(part => fs.readFileSync(path.join(result.stagePath, part.path.slice(1)))));
  assert.equal(crypto.createHash('sha256').update(combined).digest('hex'), f.item.sha256);
  assert.equal(fs.existsSync(path.join(f.root, 'services/edgeone/releases')), false);
});

test('missing cache parts are fetched only from the configured origin with no credentials or redirects', async t => {
  const f = fixture(t); f.cachePart(0); const calls = [];
  const result = await stageEdgeOneRelease({ ...f.options, from: f.cache, fetchImpl: async (url, options) => {
    calls.push({ url, options }); return new Response(f.parts[1], { headers: { 'Content-Length': String(f.parts[1].length) } });
  } });
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://auth.tokenx.dns.army' + f.item.parts[1].path);
  assert.equal(calls[0].options.redirect, 'manual'); assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.headers.Authorization, undefined); assert.equal(calls[0].options.headers.Cookie, undefined);
  assert.deepEqual(Object.keys(calls[0].options.headers), ['Accept-Encoding']);
  assert.equal(fs.readFileSync(path.join(result.stagePath, f.item.parts[1].path.slice(1))).length, f.parts[1].length);
});

test('corrupt cached parts are rejected by full archive hashing without changing the cache', async t => {
  const f = fixture(t), bad = Buffer.alloc(f.parts[0].length, 7); const cached = f.cachePart(0, bad); f.cachePart(1);
  await rejectsCleanly(f, { from: f.cache }, /checksum mismatch/);
  assert.deepEqual(fs.readFileSync(cached), bad);
});

test('invalid part paths, duplicate paths and over-limit metadata fail before any fetch', async t => {
  const f = fixture(t);
  for (const changed of [
    { parts: [{ path: '/releases/../../outside.bin', size: f.item.size }] },
    { parts: [{ path: 'https://other.example/file', size: f.item.size }] },
    { parts: [f.item.parts[0], f.item.parts[0]], size: f.item.parts[0].size * 2 },
    { parts: [{ ...f.item.parts[0], size: 20 * 1024 * 1024 + 1 }], size: 20 * 1024 * 1024 + 1 },
  ]) {
    f.write('services/edgeone/src/releases.json', JSON.stringify({ 'TokenX-2.3.0-mac.zip': { ...f.item, ...changed } }));
    await rejectsCleanly(f, {}, /invalid_release_asset/);
  }
});

test('short, excessive, redirected or encoded responses never return a stage', async t => {
  const f = fixture(t); f.cachePart(0);
  for (const response of [
    () => new Response(Buffer.alloc(f.parts[1].length - 1)),
    () => new Response(Buffer.alloc(f.parts[1].length + 1)),
    () => new Response(f.parts[1], { headers: { 'Content-Length': '20971521' } }),
    () => new Response(null, { status: 302, headers: { Location: 'https://other.example/part' } }),
    () => new Response(f.parts[1], { headers: { 'Content-Encoding': 'gzip' } }),
  ]) await rejectsCleanly(f, { from: f.cache, fetchImpl: async () => response() }, /declared size|part response/);
});

test('source and cached parent symlinks are rejected without following them', async t => {
  const f = fixture(t); const original = path.join(f.root, 'services/edgeone/src/relay.mjs');
  fs.renameSync(original, original + '.saved'); fs.symlinkSync(original + '.saved', original);
  await rejectsCleanly(f, {}, /linked/);
  fs.unlinkSync(original); fs.renameSync(original + '.saved', original);
  const elsewhere = path.join(f.base, 'elsewhere'); fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(f.cache, 'releases'), process.platform === 'win32' ? 'junction' : 'dir');
  await rejectsCleanly(f, { from: f.cache }, /linked/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('staging paths inside the repo or a OneDrive path are refused', async t => {
  const f = fixture(t); const inRepo = path.join(f.root, 'temp'); fs.mkdirSync(inRepo);
  await assert.rejects(stageEdgeOneRelease({ ...f.options, tempRoot: inRepo }), /outside the repository and OneDrive/);
  const cloud = path.join(f.base, 'OneDrive-Example'); fs.mkdirSync(cloud);
  await assert.rejects(stageEdgeOneRelease({ ...f.options, tempRoot: cloud }), /outside the repository and OneDrive/);
  assert.deepEqual(fs.readdirSync(inRepo), []); assert.deepEqual(fs.readdirSync(cloud), []);
});
