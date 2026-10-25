'use strict';

// Development tools live in a per-machine temporary cache, never in OneDrive.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function dependencyPlan(group, options = {}) {
  const root = path.resolve(options.root || ROOT);
  const project = group === 'build' ? root : group === 'cloudflare' ? path.join(root, 'services', 'cloudflare') : null;
  if (!project) throw new Error('Unknown tool group: ' + group);
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
  const lockText = fs.readFileSync(path.join(project, 'package-lock.json'), 'utf8');
  const lock = JSON.parse(lockText);
  if (JSON.stringify(manifest.devDependencies || {}) !== JSON.stringify(lock.packages?.['']?.devDependencies || {})) {
    throw new Error('Tool versions and lockfile disagree. Update the lockfile before preparing dependencies.');
  }
  const base = path.resolve(options.cacheRoot || process.env.TOKENX_DEPENDENCY_ROOT || path.join(os.tmpdir(), 'tokenx-tool-dependencies'));
  // Reject a user-overridden temp/cache directory that points back into sync storage.
  const syncRoots = [root, process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer].filter(Boolean);
  if (syncRoots.some(sync => inside(path.resolve(sync), base)) || /(?:^|[\\/])onedrive[^\\/]*(?:[\\/]|$)/i.test(base)) {
    throw new Error('The dependency cache must be outside the repository and OneDrive. Choose a local TOKENX_DEPENDENCY_ROOT.');
  }
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const abi = options.abi || process.versions.modules;
  const fingerprint = crypto.createHash('sha256').update(lockText).update(`${platform}:${arch}:${abi}`).digest('hex').slice(0, 20);
  const directory = path.join(base, `${group}-${platform}-${arch}-${fingerprint}`);
  const installManifest = { ...lock.packages[''], name: manifest.name, version: manifest.version || '0.0.0', private: true };
  // This package only installs tools; never run repository lifecycle scripts or bins.
  delete installManifest.scripts;delete installManifest.bin;
  return { base, directory, fingerprint, installManifest, lockText,
    required: Object.keys(manifest.devDependencies || {}) };
}

function npmCli() {
  const candidates = [process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')];
  const found = candidates.find(value => value && path.basename(value) === 'npm-cli.js' && fs.existsSync(value));
  if (!found) throw new Error('npm was not found. Use npm run tools:prepare with your Node.js installation.');
  return found;
}

async function install(directory, base) {
  const args = [npmCli(), 'ci', '--include=dev', '--no-audit', '--no-fund',
    '--registry', 'https://registry.npmjs.org', '--cache', path.join(base, 'npm-cache')];
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: directory, stdio: ['ignore', 2, 2], windowsHide: true });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error('Temporary tool installation failed (exit ' + code + ').')));
  });
}

function ready(plan) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(plan.directory, '.tokenx-ready.json'), 'utf8'));
    return marker.fingerprint === plan.fingerprint && plan.required.every(name =>
      fs.existsSync(path.join(plan.directory, 'node_modules', name, 'package.json')));
  } catch { return false; }
}

async function ensureToolDependencies(group, options = {}) {
  const plan = dependencyPlan(group, options);
  fs.mkdirSync(plan.base, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(plan.base).isSymbolicLink()) throw new Error('Dependency cache root must not be a symbolic link.');
  // Also check real paths so a parent symlink cannot silently redirect into sync storage.
  dependencyPlan(group, { ...options, root: fs.realpathSync(options.root || ROOT), cacheRoot: fs.realpathSync(plan.base) });
  const lock = plan.directory + '.lock';
  const started = Date.now();let ownsLock = false;
  while (!ready(plan)) {
    try { fs.mkdirSync(lock);ownsLock = true;fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (probe) {
            if (probe.code === 'ESRCH') { fs.rmSync(lock, { recursive: true, force: true });continue; }
          }
        }
      } catch {}
      if (Date.now() - started > 120000) throw new Error('Another tool installation is still running. Retry after it completes.');
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  if (ownsLock) {
    let staging;
    try {
      if (!ready(plan)) {
        staging = fs.mkdtempSync(path.join(plan.base, '.install-'));
        fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(plan.installManifest, null, 2));
        fs.writeFileSync(path.join(staging, 'package-lock.json'), plan.lockText);
        console.error(`[TokenX] Preparing ${group} tools outside OneDrive: ${plan.directory}`);
        await (options.install || install)(staging, plan.base);
        for (const name of plan.required) {
          if (!fs.existsSync(path.join(staging, 'node_modules', name, 'package.json'))) throw new Error('Missing installed tool: ' + name);
        }
        fs.writeFileSync(path.join(staging, '.tokenx-ready.json'), JSON.stringify({ fingerprint: plan.fingerprint }));
        fs.rmSync(plan.directory, { recursive: true, force: true });
        fs.renameSync(staging, plan.directory);staging = null;
      }
    } finally {
      if (staging) fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  const resolver = createRequire(path.join(plan.directory, 'package.json'));
  return { directory: plan.directory, resolve: specifier => resolver.resolve(specifier) };
}

if (require.main === module) {
  const [command, group = 'build', specifier] = process.argv.slice(2);
  (async () => {
    if (command === 'path') { console.log(dependencyPlan(group).directory);return; }
    if (!['prepare', 'resolve'].includes(command)) throw new Error('Usage: tool-dependencies.js prepare|path|resolve build|cloudflare [module]');
    const tools = await ensureToolDependencies(group);
    console.log(command === 'resolve' ? tools.resolve(specifier) : tools.directory);
  })().catch(error => { console.error(error.message);process.exitCode = 1; });
}

module.exports = { dependencyPlan, ensureToolDependencies };
