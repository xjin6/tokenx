'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function buildDeviceHelper(options = {}) {
  if (process.platform === 'darwin') {
    const result = spawnSync('bash', [path.join(__dirname, 'build-device-helper.sh')], {
      cwd: root, stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('macOS device helper compilation failed');
    return path.join(root, 'output', 'native', 'tokenx-device-key');
  }
  if (process.platform !== 'win32') {
    throw new Error('Build the device helper on Windows or macOS.');
  }

  const frameworkRoot = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework']
    .map(name => path.join(frameworkRoot, name, 'v4.0.30319', 'csc.exe'))
    .find(candidate => fs.existsSync(candidate));
  if (!compiler) {
    throw new Error('The .NET Framework C# compiler is missing. Install .NET Framework 4.8 before building.');
  }
  const source = options.sourcePath || path.join(root, 'native', 'windows', 'device-key.cs');
  if (!fs.existsSync(source)) throw new Error('Missing native/windows/device-key.cs');
  const output = options.outputPath || path.join(root, 'output', 'native', 'tokenx-device-key.exe');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const result = spawnSync(compiler, [
    '/nologo', '/optimize+', '/target:exe', '/platform:anycpu',
    '/reference:System.Web.Extensions.dll', '/reference:System.Security.dll',
    `/out:${output}`, source,
  ], { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Windows device helper compilation failed');
  console.log(`Built device helper: ${output}`);
  return output;
}

if (require.main === module) {
  try {
    buildDeviceHelper();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildDeviceHelper };
