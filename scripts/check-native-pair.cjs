// Development and CI only. Compare the artifacts with this checkout as well
// as with each other. A checksum list alone cannot establish that relationship.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {inflateRawSync} = require('node:zlib');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function zipEntries(data, expectedWindowsExe) {
  assert(Buffer.isBuffer(data), 'ZIP input must be a Buffer');
  const first = Math.max(0, data.length - 65557);
  let eocd = -1;
  for (let offset = data.length - 22; offset >= first; offset--) {
    if (data.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  assert(eocd >= 0, 'ZIP end-of-central-directory record is missing');
  const count = data.readUInt16LE(eocd + 10);
  const directorySize = data.readUInt32LE(eocd + 12);
  const directoryOffset = data.readUInt32LE(eocd + 16);
  assert.equal(directoryOffset + directorySize, eocd, 'ZIP central directory is outside the archive');
  assert.equal(eocd + 22 + data.readUInt16LE(eocd + 20), data.length, 'Unexpected data after ZIP');
  if (expectedWindowsExe) assert.equal(count, 1, 'Windows archive must contain exactly one executable');
  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    assert.equal(data.readUInt32LE(offset), 0x02014b50, 'ZIP central-directory entry is invalid');
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    assert.equal(flags & 1, 0, 'ZIP installer must not be encrypted');
    assert(method === 0 || method === 8, 'ZIP installer uses an unsupported compression method');
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (expectedWindowsExe) {
      assert.equal(name, 'TokenX.exe');
      assert.equal(size, expectedWindowsExe.length);
      assert(size > 0, 'Windows ZIP contains an empty executable');
      const packed = data.readUInt32LE(offset + 20);
      const local = data.readUInt32LE(offset + 42);
      assert.equal(local, 0, 'Unexpected data before Windows executable');
      assert.equal(data.readUInt32LE(local), 0x04034b50, 'Missing local ZIP entry');
      assert.equal(data.readUInt16LE(local + 8), method);
      const length = data.readUInt16LE(local + 26);
      assert.equal(data.subarray(local + 30, local + 30 + length).toString('utf8'), name);
      const start = local + 30 + length + data.readUInt16LE(local + 28);
      assert(start + packed <= directoryOffset, 'Truncated Windows archive');
      const bytes = data.subarray(start, start + packed);
      const executable = method === 0 ? bytes : inflateRawSync(bytes, {maxOutputLength:size});
      assert(executable.equals(expectedWindowsExe), 'Windows ZIP differs from the updater executable');
    }
    entries.push({name, size});
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(offset, directoryOffset + directorySize, 'ZIP central-directory size is inconsistent');
  return entries;
}

function snapshot(root) {
  const records = {};
  function add(rel) {
    const full = path.join(root, rel);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full)) add(rel + '/' + name);
    } else {
      assert(stat.isFile(), 'Build input must be a regular file');
      records[rel] = sha(fs.readFileSync(full));
    }
  }
  for (const entry of ['go.mod', 'package.json', 'cmd', 'internal', 'native', 'assets']) add(entry);
  if (fs.existsSync(path.join(root, 'go.sum'))) add('go.sum');
  return records;
}

function sourceDigest(sources) {
  const sorted = Object.keys(sources).sort().map(key => [key, sources[key]]);
  return sha(JSON.stringify(Object.fromEntries(sorted)));
}

function verifyPair(root, installers, records, ci) {
  const {version} = JSON.parse(fs.readFileSync(path.join(root,'package.json')));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const sources = snapshot(root);
  let first;
  for (const [target, arch, file] of [['darwin','arm64','TokenX-macOS-arm64.zip'], ['windows','amd64','TokenX.exe']]) {
    const record = JSON.parse(fs.readFileSync(path.join(records, 'last-native-' + target + (target === 'darwin' ? '-arm64' : '') + '-build.json')));
    const data = fs.readFileSync(path.join(installers, file));
    assert(data.length > 0);
    if (target === 'windows') {
      const archive = fs.readFileSync(path.join(installers, 'TokenX_Windows.zip'));
      assert.deepEqual(record.archive, {file:'TokenX_Windows.zip', bytes:archive.length, sha256:sha(archive)});
      zipEntries(archive, data);
    } else {
      const entries = zipEntries(data);
      assert(entries.every(entry => entry.name.startsWith('TokenX.app/')), 'Unexpected top-level Mac ZIP file');
      assert(entries.some(entry => entry.name === 'TokenX.app/Contents/MacOS/tokenx'), 'Mac ZIP does not contain TokenX.app');
    }
    for (const [key, value] of Object.entries({product:'TokenX', native:true, version, target, file,
      architecture:arch, architectures:[arch], bytes:data.length, sha256:sha(data), sourceUnchangedDuringBuild:true})) {
      assert.deepEqual(record[key], value, target + ' mismatched ' + key);
    }
    assert.deepEqual(record.sources, sources, target + ' does not match the checked out inputs');
    assert.equal(record.sourceDigest, sourceDigest(sources));
    if (first) assert.equal(record.sourceDigest, first.sourceDigest);
    if (ci) {
      assert.match(ci.GITHUB_SHA, /^[a-f0-9]{40}$/);
      assert.match(ci.GITHUB_RUN_ID, /^\d+$/);
      assert.equal(record.commit, ci.GITHUB_SHA);
      assert.equal(record.workflowRun, ci.GITHUB_RUN_ID);
      assert.equal(record.runtimeSelfTest, true);
      assert.equal(record.host, target + '/' + arch);
    } else {
      assert.equal(record.pairedLocalBuild, true, 'Use go run ./cmd/build -target all');
      if (first) assert.equal(record.createdUTC, first.createdUTC);
    }
    first = record;
  }
  return {version, sourceDigest:first.sourceDigest};
}
module.exports = {verifyPair, snapshot, zipEntries, sourceDigest};
if (require.main === module) {
  const ci = process.env.GITHUB_ACTIONS === 'true';
  const {version} = JSON.parse(fs.readFileSync('package.json'));
  const installers = process.argv[2] || (ci ? 'pair/dist' : path.join('dist', version));
  const records = process.argv[3] || (ci ? 'pair/output' : 'output');
  console.log(verifyPair(process.cwd(), installers, records, ci && process.env));
}
