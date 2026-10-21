const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dependencyPlan, ensureToolDependencies } = require('../scripts/tool-dependencies');

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-dependency-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'workspace');fs.mkdirSync(root);
  const manifest = { name: 'test-project', version: '1.0.0', scripts: { postinstall: 'must-never-run' }, devDependencies: { 'example-tool': '1.0.0' } };
  const lock = { name: manifest.name, version: manifest.version, lockfileVersion: 3,
    packages: { '': { version: manifest.version, devDependencies: manifest.devDependencies } } };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify(lock));
  let installs = 0;
  const install = async directory => {
    installs++;
    assert.ok(!directory.startsWith(root + path.sep));
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'))).scripts, undefined);
    const module = path.join(directory, 'node_modules/example-tool');fs.mkdirSync(module, { recursive: true });
    fs.writeFileSync(path.join(module, 'package.json'), JSON.stringify({ name: 'example-tool', version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(module, 'index.js'), 'module.exports = 42;');
  };
  const options = { root, cacheRoot: path.join(parent, 'local-tools'), install };
  return { root, parent, options, install, installs: () => installs };
}

test('tools install outside the repository, resolve there and reuse a locked cache', async t => {
  const f = fixture(t);
  const before = fs.readFileSync(path.join(f.root, 'package-lock.json'), 'utf8');
  const first = await ensureToolDependencies('build', f.options);
  const second = await ensureToolDependencies('build', f.options);
  assert.equal(f.installs(), 1);assert.equal(first.directory, second.directory);
  assert.equal(require(first.resolve('example-tool')), 42);
  assert.deepEqual(fs.readdirSync(f.root).sort(), ['package-lock.json', 'package.json']);
  assert.equal(fs.readFileSync(path.join(f.root, 'package-lock.json'), 'utf8'), before);
});

test('deleting temporary dependencies triggers automatic reinstall', async t => {
  const f = fixture(t);const first = await ensureToolDependencies('build', f.options);
  fs.rmSync(first.directory, { recursive: true });
  const next = await ensureToolDependencies('build', f.options);
  assert.equal(f.installs(), 2);assert.equal(require(next.resolve('example-tool')), 42);
});

test('failed installation does not publish a partial cache and is retryable', async t => {
  const f = fixture(t);const plan = dependencyPlan('build', f.options);
  await assert.rejects(ensureToolDependencies('build', { ...f.options, install: async () => { throw new Error('download failure'); } }), /download failure/);
  assert.equal(fs.existsSync(plan.directory), false);
  assert.deepEqual(fs.readdirSync(plan.base), []);
  await ensureToolDependencies('build', f.options);assert.equal(f.installs(), 1);
});

test('concurrent preparations publish one complete dependency set', async t => {
  const f = fixture(t);
  const options = { ...f.options, install: async directory => {
    await new Promise(resolve => setTimeout(resolve, 20));await f.install(directory);
  } };
  const [a, b] = await Promise.all([ensureToolDependencies('build', options), ensureToolDependencies('build', options)]);
  assert.equal(f.installs(), 1);assert.equal(a.directory, b.directory);
});

test('platform and ABI are isolated and synced cache destinations are rejected', t => {
  const f = fixture(t);
  const mac = dependencyPlan('build', { ...f.options, platform: 'darwin', arch: 'arm64', abi: '1' });
  const win = dependencyPlan('build', { ...f.options, platform: 'win32', arch: 'x64', abi: '1' });
  const abi = dependencyPlan('build', { ...f.options, platform: 'darwin', arch: 'arm64', abi: '2' });
  assert.notEqual(mac.directory, win.directory);assert.notEqual(mac.directory, abi.directory);
  assert.throws(() => dependencyPlan('build', { ...f.options, cacheRoot: path.join(f.root, 'cache') }), /outside/);
  assert.throws(() => dependencyPlan('build', { ...f.options, cacheRoot: path.join(f.parent, 'OneDrive-Xin/tools') }), /outside/);
});
