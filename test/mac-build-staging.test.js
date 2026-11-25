const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { INPUT_FILES, RELEASE_NAME, buildLocal, assertLocal } = require('../scripts/build-local');
const { EXECUTABLES, verifyExecutableModes, verifyArchitectures } = require('../scripts/verify-mac-package');

function fixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-build-test-')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'OneDrive-Xin', 'repo with spaces');
  for (const relative of INPUT_FILES) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });fs.writeFileSync(file, relative);
  }
  fs.mkdirSync(path.join(root, 'src'));fs.writeFileSync(path.join(root, 'src', 'client.js'), 'client source');
  fs.writeFileSync(path.join(root, 'index.js'), '/* BUILD_STAMP */');
  for (const relative of ['docs/TokenX-Admin-Guide.md', '.git/private', '.env', 'output/private',
    'dist/TokenX.app/Contents/keep', 'dist/tokenx.exe', 'dist/TokenX_Windows.zip',
    'dist/' + RELEASE_NAME, 'dist/' + RELEASE_NAME + '.sha256']) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });fs.writeFileSync(file, 'original:' + relative);
  }
  const temporary = path.join(parent, 'local temporary');
  const tools = path.join(parent, 'existing-tool-cache');
  return { root, parent, temporary, tools, options: { sourceRoot: root,
    env: { ...process.env, TOKENX_BUILD_TMPDIR: temporary, TOKENX_DEPENDENCY_ROOT: tools }, log() {} } };
}

test('macOS build stages approved sources locally and publishes only ZIP and checksum', async t => {
  const f = fixture(t);let staged;
  const output = await buildLocal({ ...f.options, run: async (workspace, env) => {
    staged = workspace;
    assert.equal(path.dirname(workspace), fs.realpathSync(f.temporary));
    assert.equal(env.TOKENX_BUILD_STAGED, '1');
    assert.equal(env.TOKENX_DEPENDENCY_ROOT, f.tools);
    assert.equal(env.TMPDIR, path.join(workspace, 'tmp'));
    for (const omitted of ['docs', '.git', '.env', 'output', 'dist', 'node_modules']) {
      assert.equal(fs.existsSync(path.join(workspace, omitted)), false, omitted + ' must not enter build inputs');
    }
    assert.equal(fs.readFileSync(path.join(workspace, 'src/client.js'), 'utf8'), 'client source');
    fs.writeFileSync(path.join(workspace, 'index.js'), 'stamped local copy');
    fs.mkdirSync(path.join(workspace, 'dist/TokenX.app'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'dist/TokenX.app/intermediate'), 'not published');
    fs.writeFileSync(path.join(workspace, 'dist', RELEASE_NAME), 'verified ZIP fixture');
  } });
  assert.equal(output, path.join(f.root, 'dist', RELEASE_NAME));
  assert.equal(fs.readFileSync(path.join(f.root, 'index.js'), 'utf8'), '/* BUILD_STAMP */');
  assert.equal(fs.existsSync(staged), false);
  assert.equal(fs.readFileSync(path.join(f.root, 'dist/TokenX.app/Contents/keep'), 'utf8'), 'original:dist/TokenX.app/Contents/keep');
  assert.equal(fs.readFileSync(path.join(f.root, 'dist/tokenx.exe'), 'utf8'), 'original:dist/tokenx.exe');
  const digest = createHash('sha256').update(fs.readFileSync(output)).digest('hex');
  assert.equal(fs.readFileSync(output + '.sha256', 'utf8'), digest + '  ' + RELEASE_NAME + '\n');
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'dist')).sort(),
    ['TokenX.app', 'tokenx.exe', 'TokenX_Windows.zip', RELEASE_NAME, RELEASE_NAME + '.sha256'].sort());
});

test('failed macOS builds preserve previous releases and remove compiler scratch', async t => {
  const f = fixture(t);let staged;
  await assert.rejects(buildLocal({ ...f.options, run: async workspace => {
    staged = workspace;fs.writeFileSync(path.join(workspace, 'index.js'), 'partly stamped');
    throw new Error('compiler failure');
  } }), /compiler failure/);
  assert.equal(fs.existsSync(staged), false);
  assert.equal(fs.readFileSync(path.join(f.root, 'index.js'), 'utf8'), '/* BUILD_STAMP */');
  assert.equal(fs.readFileSync(path.join(f.root, 'dist', RELEASE_NAME), 'utf8'), 'original:dist/' + RELEASE_NAME);
});

test('concurrent source edits stop publication and are never restored to an older snapshot', async t => {
  const f = fixture(t);
  await assert.rejects(buildLocal({ ...f.options, run: async workspace => {
    fs.writeFileSync(path.join(workspace, 'index.js'), 'stamped');
    fs.mkdirSync(path.join(workspace, 'dist'));
    fs.writeFileSync(path.join(workspace, 'dist', RELEASE_NAME), 'new ZIP');
    fs.writeFileSync(path.join(f.root, 'index.js'), 'a user edit made during compilation');
  } }), /Source changed during macOS packaging/);
  assert.equal(fs.readFileSync(path.join(f.root, 'index.js'), 'utf8'), 'a user edit made during compilation');
  assert.equal(fs.readFileSync(path.join(f.root, 'dist', RELEASE_NAME), 'utf8'), 'original:dist/' + RELEASE_NAME);
});

test('build scratch and dependency caches cannot resolve into synced storage', async t => {
  const f = fixture(t), link = path.join(f.parent, 'apparently-local');
  fs.symlinkSync(path.dirname(f.root), link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const directory of [path.join(f.root, 'tmp'), path.join(link, 'temp'),
    path.join(f.parent, 'Library/CloudStorage/provider/temp')]) {
    assert.throws(() => assertLocal(directory, f.root, {}), /outside/);
  }
  let ran = false;
  await assert.rejects(buildLocal({ ...f.options, env: { ...f.options.env,
    TOKENX_DEPENDENCY_ROOT: path.join(f.root, 'tool-cache') }, run: async () => { ran = true; } }), /outside/);
  assert.equal(ran, false);
  assert.equal(fs.existsSync(path.join(f.root, 'tool-cache')), false);
});

test('local staging never follows linked source files into a release', async t => {
  const f = fixture(t);
  fs.symlinkSync(path.join(f.root, 'docs/TokenX-Admin-Guide.md'), path.join(f.root, 'src/unexpected-link'));
  await assert.rejects(buildLocal({ ...f.options, run: async () => assert.fail('must not build') }), /linked source/);
});

test('extracted package validation rejects missing execute bits and runtime links', { skip: process.platform === 'win32' }, t => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-mode-check-'));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  for (const relative of EXECUTABLES) {
    const file = path.join(app, relative);fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');fs.chmodSync(file, 0o755);
  }
  verifyExecutableModes(app);
  for (const relative of EXECUTABLES) {
    const file = path.join(app, relative);fs.chmodSync(file, 0o644);
    assert.throws(() => verifyExecutableModes(app), /regular 755 file/);fs.chmodSync(file, 0o755);
  }
  fs.unlinkSync(path.join(app, EXECUTABLES[0]));
  fs.symlinkSync(path.join(app, EXECUTABLES[1]), path.join(app, EXECUTABLES[0]));
  assert.throws(() => verifyExecutableModes(app), /regular 755 file/);
});

test('ZIP verification checks the device helper and both runtime architectures', () => {
  const call = (_command, args) => args[1].endsWith('tokenx-arm64') ? 'arm64\n' :
    args[1].endsWith('tokenx-x64') ? 'x86_64\n' : 'x86_64 arm64\n';
  verifyArchitectures('/fixture/TokenX.app', call);
  assert.throws(() => verifyArchitectures('/fixture/TokenX.app', (_command, args) =>
    args[1].endsWith('tokenx-device-key') ? 'arm64\n' : call(_command, args)), /architecture/);
});
