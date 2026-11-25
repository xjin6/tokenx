'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { inspectMacZip, verifyMacBundle } = require('../src/app-updater');

const EXECUTABLES = Object.freeze([
  'Contents/MacOS/tokenx', 'Contents/Resources/bin/tokenx-arm64',
  'Contents/Resources/bin/tokenx-x64', 'Contents/Resources/bin/tokenx-device-key',
]);

function verifyExecutableModes(app) {
  for (const relative of EXECUTABLES) {
    const stat = fs.lstatSync(path.join(app, relative));
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o755) {
      throw new Error('Extracted executable must be a regular 755 file: ' + relative);
    }
  }
}

function verifyArchitectures(app, run = execFileSync) {
  for (const [relative, expected] of [
    [EXECUTABLES[0], ['arm64', 'x86_64']], [EXECUTABLES[1], ['arm64']],
    [EXECUTABLES[2], ['x86_64']], [EXECUTABLES[3], ['arm64', 'x86_64']],
  ]) {
    const actual = String(run('/usr/bin/lipo', ['-archs', path.join(app, relative)], { encoding: 'utf8' }))
      .trim().split(/\s+/).sort();
    if (actual.join(',') !== expected.join(',')) throw new Error('Incorrect executable architecture: ' + relative);
  }
}

function verifyPackage(archive, version) {
  if (process.platform !== 'darwin') throw new Error('macOS ZIP verification requires macOS');
  const contents = inspectMacZip(archive); // Validate paths/types before extraction.
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-zip-check-'));
  try {
    execFileSync('/usr/bin/ditto', ['-x', '-k', path.resolve(archive), temporary]);
    const app = path.join(temporary, 'TokenX.app');
    verifyExecutableModes(app);
    verifyMacBundle(app, version);
    verifyArchitectures(app);
    return { version, ...contents, executableModes: '755', architectures: ['arm64', 'x86_64'],
      deviceHelper: 'present and signed', signature: 'valid ad-hoc', extractedZipVerified: true };
  } finally {
    // Only our unique validation directory; no application is started or altered.
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node verify-mac-package.js TokenX_Mac.zip VERSION');
    console.log(JSON.stringify(verifyPackage(process.argv[2], process.argv[3])));
  } catch (error) { console.error(error.message);process.exitCode = 1; }
}
module.exports = { EXECUTABLES, verifyExecutableModes, verifyArchitectures, verifyPackage };
