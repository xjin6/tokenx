'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Reference artwork and screenshots stay in the workspace, outside releases.
const CLIENT_ASSETS = Object.freeze([
  'assets/ui.html',
  'assets/tokenx.svg',
  'assets/tokenx-icon.ico',
  'assets/codex.png',
  'assets/service-config.json',
  'assets/update-config.json',
]);
const WINDOWS_HELPER_ASSET = 'assets/native/tokenx-device-key.exe';
const PACKAGED_ASSETS = Object.freeze([...CLIENT_ASSETS, WINDOWS_HELPER_ASSET]);

function copyClientAssets(sourceRoot, destinationRoot) {
  for (const relative of CLIENT_ASSETS) {
    const source = path.join(sourceRoot, relative);
    if (!fs.lstatSync(source).isFile() || fs.lstatSync(source).isSymbolicLink()) {
      throw new Error('Expected a regular client asset: ' + relative);
    }
    const destination = path.join(destinationRoot, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }
}

module.exports = { CLIENT_ASSETS, WINDOWS_HELPER_ASSET, PACKAGED_ASSETS, copyClientAssets };
