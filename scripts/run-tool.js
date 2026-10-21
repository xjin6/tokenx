'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { ensureToolDependencies } = require('./tool-dependencies');

(async () => {
  const [group, modulePath, ...args] = process.argv.slice(2);
  if (!modulePath) throw new Error('Usage: run-tool.js <build|cloudflare> <module entry> [arguments]');
  const tools = await ensureToolDependencies(group);
  // Wrangler exports its library entry, but not its executable subpath.
  const entry = modulePath === 'wrangler/bin/wrangler.js'
    ? path.join(path.dirname(tools.resolve('wrangler/package.json')), 'bin', 'wrangler.js')
    : tools.resolve(modulePath);
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: process.cwd(), stdio: 'inherit', windowsHide: true,
  });
  child.on('error', error => { console.error(error.message);process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code === null ? 1 : code; });
})().catch(error => { console.error(error.message);process.exitCode = 1; });
