'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CLIENT_ASSETS, PACKAGED_ASSETS } = require('./client-assets');

const retiredBrand = /kobashi/i;
// Scan byte spellings instead of decoding arbitrary PE data as UTF-16. On
// Windows Node 24, an odd-offset/odd-length UTF-16 buffer view can corrupt the
// native heap. Latin-1 preserves every byte and finds either UTF-16 alignment.
const retiredBrandBytes = /kobashi|k\0o\0b\0a\0s\0h\0i\0/i;

function filesIn(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected linked release input: ' + filename);
    return entry.isDirectory() ? filesIn(filename) : entry.isFile() ? [filename] : [];
  });
}

function assertCleanFile(filename) {
  if (fs.lstatSync(filename).isSymbolicLink()) throw new Error('Unexpected linked release input: ' + filename);
  if (retiredBrand.test(filename)) throw new Error('Retired brand in release path: ' + filename);
  const handle = fs.openSync(filename, 'r');
  const chunk = Buffer.alloc(64 * 1024);
  let tail = Buffer.alloc(0);
  try {
    let count;
    while ((count = fs.readSync(handle, chunk, 0, chunk.length, null)) > 0) {
      const bytes = Buffer.concat([tail, chunk.subarray(0, count)]);
      // ASCII names have the same bytes in UTF-8; native resources use UTF-16LE.
      if (retiredBrandBytes.test(bytes.toString('latin1'))) {
        throw new Error('Retired brand in release content: ' + filename);
      }
      tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 32)));
    }
  } finally { fs.closeSync(handle); }
}

function auditClientSource(root = path.resolve(__dirname, '..')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (JSON.stringify(manifest.pkg?.assets) !== JSON.stringify(PACKAGED_ASSETS)) {
    throw new Error('Client packaging must use the approved asset allowlist.');
  }
  const files = [
    'index.js', 'package.json', ...CLIENT_ASSETS, 'assets/tokenx-icon.icns',
    'native/macos/main.swift', 'native/macos/device-key.swift', 'native/windows/device-key.cs',
  ].map(relative => path.join(root, relative));
  files.push(...filesIn(path.join(root, 'src')));
  files.forEach(assertCleanFile);
  return { ok: true, files: files.length };
}

function auditClientArtifact(target) {
  if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Expected a regular release path.');
  const files = fs.statSync(target).isDirectory() ? filesIn(target) : [target];
  files.forEach(assertCleanFile);
  return { ok: true, files: files.length };
}

if (require.main === module) {
  const result = process.argv[2] === '--artifact'
    ? auditClientArtifact(path.resolve(process.argv[3] || '')) : auditClientSource();
  console.log('TokenX release branding check passed (' + result.files + ' files).');
}

module.exports = { auditClientSource, auditClientArtifact, assertCleanFile };
