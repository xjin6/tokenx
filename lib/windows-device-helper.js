'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function directory(location) {
  fs.mkdirSync(location, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(location);
  if (!info.isDirectory() || info.isSymbolicLink()) throw failure('device_store_unavailable');
}

function matches(filename, bytes, digest) {
  let info;
  try { info = fs.lstatSync(filename); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  // Never follow a redirected executable or accept a partial/corrupt cache.
  if (!info.isFile() || info.isSymbolicLink()) throw failure('device_store_unavailable');
  if (info.size !== bytes.length) return false;
  return crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex') === digest;
}

// A packaged Windows release contains the native program as a pkg asset. The
// OS needs a physical executable to launch it, so materialize a verified copy in
// this user's local runtime cache. This is separate from CNG keys / DPAPI state;
// clearing or upgrading the runtime cache never changes the device identity.
function resolveWindowsDeviceHelper(options = {}) {
  const bundledPath = options.bundledPath || path.join(__dirname, '../assets/native/tokenx-device-key.exe');
  let bytes;
  try {
    const info = fs.statSync(bundledPath);
    if (!info.isFile() || info.size < 64 || info.size > 8 * 1024 * 1024) throw failure('device_helper_missing');
    bytes = fs.readFileSync(bundledPath);
    if (bytes.length !== info.size || bytes.toString('ascii', 0, 2) !== 'MZ') throw failure('device_helper_missing');
  } catch { throw failure('device_helper_missing'); }
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  let temporary;
  try {
    let cacheRoot = options.cacheRoot;
    if (cacheRoot === undefined) {
      const localData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      if (!path.isAbsolute(localData)) throw failure('device_store_unavailable');
      // Check each application-owned directory before descending into it.
      const applicationRoot = path.join(localData, 'TokenX');
      directory(applicationRoot);
      cacheRoot = path.join(applicationRoot, 'runtime');
    }
    if (typeof cacheRoot !== 'string' || !path.isAbsolute(cacheRoot)) throw failure('device_store_unavailable');
    directory(cacheRoot);
    const versionDirectory = path.join(cacheRoot, digest);
    directory(versionDirectory);
    const helper = path.join(versionDirectory, 'tokenx-device-key.exe');
    if (matches(helper, bytes, digest)) return helper;

    const scratch = path.join(versionDirectory, '.device-' + crypto.randomUUID() + '.tmp');
    // Unique same-directory writes and rename let concurrent launches converge
    // on one complete file without exposing a partially written executable.
    const fd = fs.openSync(scratch, 'wx', 0o700);
    temporary = scratch;
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    try {
      fs.renameSync(temporary, helper);
      temporary = undefined;
    } catch (error) {
      // Windows can lock an executable another simultaneous launch already
      // installed. Accept that winner only after checking its complete bytes.
      if (!matches(helper, bytes, digest)) throw error;
    }
    if (!matches(helper, bytes, digest)) throw failure('device_store_unavailable');
    return helper;
  } catch { throw failure('device_store_unavailable'); }
  finally {
    // Only remove the exact scratch file created by this invocation. Old
    // versions and secure identity/session files are never cleaned up here.
    if (temporary) { try { fs.unlinkSync(temporary); } catch {} }
  }
}

module.exports = { resolveWindowsDeviceHelper };
