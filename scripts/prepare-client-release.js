'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { verifyRelease, safeDownloadUrl, inspectMacZip, validateWindowsExe, verifyMacBundle, MAX_ARTIFACT } = require('../lib/app-updater');

function hashFile(filename) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(filename, 'r'), buffer = Buffer.alloc(256 * 1024);
  try { let count; while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function createSignedRelease(options) {
  const keyInfo = fs.lstatSync(options.privateKeyPath);
  if (!keyInfo.isFile() || keyInfo.isSymbolicLink()) throw Error('Expected a regular release signing key file.');
  const privateKey = crypto.createPrivateKey(fs.readFileSync(options.privateKeyPath));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('The release signing key must use Ed25519.');
  const artifacts = {};
  for (const [target, item] of Object.entries(options.artifacts || {})) {
    if (!['darwin-universal', 'win32-x64'].includes(target)) throw Error('Unknown release target.');
    const file = path.resolve(item.file), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > MAX_ARTIFACT) throw Error('Invalid release artifact.');
    if (target === 'darwin-universal') inspectMacZip(file); else validateWindowsExe(file);
    artifacts[target] = { url: safeDownloadUrl(item.url), sha256: hashFile(file), size: stat.size, format: target === 'darwin-universal' ? 'zip' : 'exe' };
  }
  const payload = Buffer.from(JSON.stringify({ schema: 1, channel: 'stable', version: options.version,
    publishedAt: options.publishedAt || Math.floor(Date.now() / 1000), notes: options.notes || '', artifacts }));
  const envelope = { keyId: options.keyId, payload: payload.toString('base64url'), signature: crypto.sign(null, payload, privateKey).toString('base64url') };
  verifyRelease(envelope, { [options.keyId]: crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) });
  return envelope;
}
function prepareMacArchive(appPath, outputPath, version) {
  if (process.platform !== 'darwin') throw Error('Create the macOS update archive on macOS.');
  const app = path.resolve(appPath), output = path.resolve(outputPath);
  if (path.basename(app) !== 'TokenX.app' || fs.existsSync(output)) throw Error('Use TokenX.app and a new archive output path.');
  verifyMacBundle(app, version);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', app, output], { stdio: 'inherit', timeout: 120000 });
  inspectMacZip(output);
  return output;
}
if (require.main === module) {
  try {
    if (process.argv[2] === '--archive-mac') {
      if (process.argv.length !== 6) throw Error('Usage: node scripts/prepare-client-release.js --archive-mac /path/TokenX.app /path/update.zip VERSION');
      console.log(prepareMacArchive(process.argv[3], process.argv[4], process.argv[5]));
    } else {
      const [configPath, outputPath] = process.argv.slice(2);
      if (!configPath || !outputPath) throw Error('Usage: node scripts/prepare-client-release.js release-config.json signed-release.json');
      const options = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      fs.writeFileSync(outputPath, JSON.stringify({ release: createSignedRelease(options) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log('Signed release manifest created. No upload or publication was performed.');
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { createSignedRelease, prepareMacArchive };
