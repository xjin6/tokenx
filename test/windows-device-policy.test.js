const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('Windows credential recovery distinguishes missing hardware from temporary TPM failure', {
  skip: process.platform !== 'win32',
}, t => {
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework']
    .map(name => path.join(framework, name, 'v4.0.30319', 'csc.exe'))
    .find(candidate => fs.existsSync(candidate));
  assert.ok(compiler, 'The native Windows build requires the .NET Framework compiler');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-native-policy-'));
  const executable = path.join(directory, 'policy-test.exe');
  t.after(() => {
    if (fs.existsSync(executable)) fs.unlinkSync(executable);
    fs.rmdirSync(directory);
  });
  execFileSync(compiler, [
    '/nologo', '/optimize+', '/target:exe', '/main:WindowsDevicePolicyTest',
    '/reference:System.Web.Extensions.dll', '/reference:System.Security.dll',
    '/out:' + executable, path.join(__dirname, '../native/windows/device-key.cs'),
    path.join(__dirname, 'windows-device-policy.cs'),
  ], { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = execFileSync(executable, [], {
    encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(result, /^PASS: no-TPM fallback/);
});
