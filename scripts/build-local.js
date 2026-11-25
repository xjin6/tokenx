'use strict';

// macOS source stamping and compiler output stay in a disposable local copy.
// Publish only the verified ZIP, never an unpacked app or a credential file.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { CLIENT_ASSETS, WINDOWS_HELPER_ASSET } = require('./client-assets');

const RELEASE_NAME = 'TokenX_Mac.zip';
const INPUT_FILES = Object.freeze([
  'package.json', 'package-lock.json', 'index.js', ...CLIENT_ASSETS,
  'assets/tokenx-icon.icns', 'native/macos/main.swift', 'native/macos/device-key.swift',
  'native/windows/device-key.cs', 'scripts/build-local.js', 'scripts/build-mac-app.sh',
  'scripts/tool-dependencies.js', 'scripts/check-client-branding.js', 'scripts/client-assets.js',
  'scripts/prepare-client-release.js', 'scripts/verify-mac-package.js',
]);

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function resolvedLocation(directory) {
  let ancestor = path.resolve(directory);
  const suffix = [];
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Cannot resolve build location: ' + directory);
    suffix.unshift(path.basename(ancestor));ancestor = parent;
  }
  return path.join(fs.realpathSync(ancestor), ...suffix);
}

function assertLocal(directory, sourceRoot, env = process.env) {
  const resolved = resolvedLocation(directory);
  const roots = [sourceRoot, env.OneDrive, env.OneDriveCommercial, env.OneDriveConsumer].filter(Boolean);
  if (roots.some(root => inside(resolvedLocation(root), resolved)) ||
      /(?:^|[\\/])onedrive[^\\/]*(?:[\\/]|$)/i.test(resolved) ||
      /[\\/]Library[\\/]CloudStorage(?:[\\/]|$)/i.test(resolved)) {
    throw new Error('Build scratch and caches must be outside the repository and OneDrive: ' + directory);
  }
  return resolved;
}

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sourceInputs(root) {
  const files = [...INPUT_FILES];
  const walk = relative => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative + '/' + entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.push(name);
      else throw new Error('Unexpected linked source entry: ' + name);
    }
  };
  walk('src');
  if (fs.existsSync(path.join(root, WINDOWS_HELPER_ASSET))) files.push(WINDOWS_HELPER_ASSET);
  const result = {};
  for (const relative of files.sort()) {
    const file = path.join(root, relative), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected a regular build input: ' + relative);
    result[relative] = hashFile(file);
  }
  return result;
}

function assertSourcesMatch(before, after) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  if ([...names].some(name => before[name] !== after[name])) {
    throw new Error('Source changed during macOS packaging. Rebuild before publishing the ZIP.');
  }
}

function copyInputs(sourceRoot, workspace, inputs) {
  for (const relative of Object.keys(inputs)) {
    const destination = path.join(workspace, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, relative), destination);
    if (hashFile(destination) !== inputs[relative]) throw new Error('Source changed while staging: ' + relative);
  }
}

function runBuild(workspace, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['scripts/build-mac-app.sh'], {
      cwd: workspace, env, stdio: 'inherit', detached: true,
    });
    let interrupted = false;
    const stop = signal => {
      interrupted = true;
      // Only this owned build process group, never an installed application.
      if (child.pid) { try { process.kill(-child.pid, signal); } catch {} }
    };
    const interrupt = () => stop('SIGINT'), terminate = () => stop('SIGTERM');
    process.once('SIGINT', interrupt);process.once('SIGTERM', terminate);
    const finish = error => {
      process.removeListener('SIGINT', interrupt);process.removeListener('SIGTERM', terminate);
      if (error) reject(error);else resolve();
    };
    child.once('error', finish);
    child.once('exit', (code, signal) => finish(code === 0 && !interrupted ? null :
      new Error('macOS build failed (' + (signal || code) + ')')));
  });
}

function publishZip(sourceRoot, workspace) {
  const built = path.join(workspace, 'dist', RELEASE_NAME), stat = fs.lstatSync(built);
  if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw new Error('Missing verified macOS ZIP');
  const output = path.join(sourceRoot, 'dist');
  fs.mkdirSync(output, { recursive: true });
  const id = randomUUID(), staged = path.join(output, '.' + RELEASE_NAME + '.' + id + '.tmp');
  const sum = path.join(output, '.' + RELEASE_NAME + '.' + id + '.sha256.tmp');
  try {
    fs.copyFileSync(built, staged, fs.constants.COPYFILE_EXCL);
    const digest = hashFile(built);
    if (hashFile(staged) !== digest) throw new Error('Release copy checksum mismatch');
    fs.writeFileSync(sum, digest + '  ' + RELEASE_NAME + '\n', { flag: 'wx' });
    fs.renameSync(staged, path.join(output, RELEASE_NAME));
    fs.renameSync(sum, path.join(output, RELEASE_NAME + '.sha256'));
    return path.join(output, RELEASE_NAME);
  } finally {
    for (const file of [staged, sum]) {
      try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

async function buildLocal({ sourceRoot = path.resolve(__dirname, '..'), env = process.env,
  run = runBuild, log = console.log } = {}) {
  const root = fs.realpathSync(sourceRoot);
  const tempRoot = assertLocal(env.TOKENX_BUILD_TMPDIR || os.tmpdir(), root, env);
  fs.mkdirSync(tempRoot, { recursive: true });
  const workspace = fs.mkdtempSync(path.join(tempRoot, 'tokenx-macos-build-'));
  try {
    const inputs = sourceInputs(root);
    copyInputs(root, workspace, inputs);
    const scratch = path.join(workspace, 'tmp');fs.mkdirSync(scratch);
    const childEnv = { ...env, TOKENX_BUILD_STAGED: '1', TMPDIR: scratch, TMP: scratch, TEMP: scratch };
    // Keep the existing tool-dependencies cache stable even when TMPDIR now
    // points at the disposable compiler scratch directory.
    childEnv.TOKENX_DEPENDENCY_ROOT = assertLocal(env.TOKENX_DEPENDENCY_ROOT ||
      path.join(os.tmpdir(), 'tokenx-tool-dependencies'), root, env);
    for (const [key, fallback] of [['PKG_CACHE_PATH', '.pkg-cache'], ['npm_config_cache', '.npm']]) {
      const value = env[key] || (key === 'npm_config_cache' ? env.NPM_CONFIG_CACHE : null);
      try { childEnv[key] = assertLocal(value || path.join(os.homedir(), fallback), root, env); }
      catch { childEnv[key] = path.join(scratch, fallback); }
    }
    delete childEnv.NPM_CONFIG_CACHE;
    log('Local macOS build workspace: ' + workspace);
    await run(workspace, childEnv);
    assertSourcesMatch(inputs, sourceInputs(root));
    const output = publishZip(root, workspace);
    log('Done: ' + output);
    return output;
  } finally {
    // workspace is the unique directory created above; sourceRoot is never removed.
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

if (require.main === module) buildLocal().catch(error => { console.error(error.message);process.exitCode = 1; });
module.exports = { INPUT_FILES, RELEASE_NAME, assertLocal, sourceInputs, assertSourcesMatch, buildLocal };
