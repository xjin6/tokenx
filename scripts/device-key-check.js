const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createDeviceIdentity } = require('../src/device-identity');

if (!['darwin', 'win32'].includes(process.platform)) {
  throw Error('Native device checks require Windows or macOS.');
}
const helper = path.resolve(process.argv[2] || path.join(__dirname, '../output/native',
  process.platform === 'win32' ? 'tokenx-device-key.exe' : 'tokenx-device-key'));
const testNamespace = 'test-' + crypto.randomUUID();
const device = createDeviceIdentity({ helperPath: helper, testNamespace });
function call(action, values = {}) {
  let output;
  try {
    output = execFileSync(helper, [], {
      input: JSON.stringify({ action, testNamespace, ...values }),
      encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) { output = error.stdout || ''; }
  return JSON.parse(output);
}

try {
  assert.equal(device.readSession(), null);
  assert.throws(() => device.identity(false), /device_key_missing/);
  const first = device.identity(true);
  assert.deepEqual(device.identity(false).publicKey, first.publicKey);
  assert.equal('d' in first.publicKey, false);
  const publicKey = crypto.createPublicKey({ key: first.publicKey, format: 'jwk' });
  const message = 'Disposable TokenX native device proof — 设备验证';
  const signature = Buffer.from(device.sign(message), 'base64url');
  assert.equal(signature.length, 64);
  assert.equal(crypto.verify('sha256', Buffer.from(message), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), true);
  assert.equal(crypto.verify('sha256', Buffer.from(message + '!'), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), false);
  const creditBatch = 'x'.repeat(65536);
  const batchSignature = Buffer.from(device.sign(creditBatch), 'base64url');
  assert.equal(crypto.verify('sha256', Buffer.from(creditBatch), { key: publicKey, dsaEncoding: 'ieee-p1363' }, batchSignature), true);
  assert.equal(call('sign', { message: 'x'.repeat(65537) }).error, 'invalid_request');
  assert.equal(call('write-session', { session: 'x'.repeat(4097) }).error, 'invalid_request');
  assert.equal(call('identity', { testNamespace: '../v1' }).error, 'invalid_request');
  assert.equal(call('cleanup-test', { testNamespace: null }).error, 'invalid_request');

  const session = { licenseId: 'disposable-license', session: 'disposable-secret-' + crypto.randomUUID(), serviceUrl: 'https://test.invalid' };
  device.writeSession(session);
  assert.deepEqual(createDeviceIdentity({ helperPath: helper, testNamespace }).readSession(), session);
  // Exercise atomic replacement as well as first write.
  session.session += '-renewed';
  device.writeSession(session);
  assert.deepEqual(device.readSession(), session);

  if (process.platform === 'win32') {
    const directory = path.join(process.env.LOCALAPPDATA, 'TokenX', 'identity', testNamespace);
    const sessionPath = path.join(directory, 'license-session.bin');
    const encrypted = fs.readFileSync(sessionPath);
    assert.equal(encrypted.includes(Buffer.from(session.session)), false);
    assert.equal(encrypted.includes(Buffer.from(JSON.stringify(session))), false);
    const damaged = Buffer.from(encrypted);
    damaged[damaged.length - 1] ^= 1;
    fs.writeFileSync(sessionPath, damaged);
    assert.throws(() => device.readSession(), /device_session_unreadable/);
    fs.writeFileSync(sessionPath, encrypted);
    assert.deepEqual(device.readSession(), session);

    // Independently ask the Windows API to export only this disposable key.
    // The test prints no key material, even if the export unexpectedly succeeds.
    const provider = first.protection === 'tpm'
      ? 'Microsoft Platform Crypto Provider' : 'Microsoft Software Key Storage Provider';
    const script = `
$ErrorActionPreference = 'Stop'
$key = [System.Security.Cryptography.CngKey]::Open('app.tokenx.device.${testNamespace}', [System.Security.Cryptography.CngProvider]::new('${provider}'), [System.Security.Cryptography.CngKeyOpenOptions]::Silent)
try {
  $blocked = $false
  try { $private = $key.Export([System.Security.Cryptography.CngKeyBlobFormat]::EccPrivateBlob); [Array]::Clear($private, 0, $private.Length) }
  catch [System.Security.Cryptography.CryptographicException] { $blocked = $true }
  @{ exportPolicy = [int]$key.ExportPolicy; exportBlocked = $blocked } | ConvertTo-Json -Compress
} finally { $key.Dispose() }
`;
    const checked = JSON.parse(execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
    assert.equal(checked.exportPolicy, 0);
    assert.equal(checked.exportBlocked, true);
    console.log('PASS: Windows private-key export is blocked; DPAPI session ciphertext rejects tampering.');
  }

  device.deleteSession();
  assert.equal(device.readSession(), null);
  assert.deepEqual(device.identity(false).publicKey, first.publicKey, 'Disconnect must preserve the device binding');
  console.log('PASS: persistent device identity, SHA-256 signatures, secure session replacement and deletion (' + first.protection + ').');
} finally {
  assert.equal(call('cleanup-test').ok, true);
}
