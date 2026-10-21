'use strict';

// pkg stores absolute offsets for its appended application payload in the PE
// image. Resource editing must preserve the original overlay offset.
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { ensureToolDependencies } = require('./tool-dependencies');

function peEndOf(buffer) {
  if (buffer.length < 64 || buffer.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error('Invalid Windows executable');
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset + 24 > buffer.length || buffer.readUInt32LE(peOffset) !== 0x4550) {
    throw new Error('Invalid PE header');
  }
  const sectionCount = buffer.readUInt16LE(peOffset + 6);
  const tableOffset = peOffset + 24 + buffer.readUInt16LE(peOffset + 20);
  if (tableOffset + sectionCount * 40 > buffer.length) throw new Error('Invalid PE section table');
  let end = tableOffset + sectionCount * 40;
  for (let i = 0; i < sectionCount; i++) {
    const offset = tableOffset + i * 40;
    end = Math.max(end, buffer.readUInt32LE(offset + 20) + buffer.readUInt32LE(offset + 16));
  }
  if (end > buffer.length) throw new Error('Truncated PE image');
  return end;
}

async function setIcon(exePath, iconPath, options = {}) {
  const tools = options.tools || await ensureToolDependencies('build');
  const [ResEdit, PELibrary] = await Promise.all([
    import(pathToFileURL(tools.resolve('resedit')).href),
    import(pathToFileURL(tools.resolve('pe-library')).href),
  ]);
  const original = fs.readFileSync(exePath);
  const originalEnd = peEndOf(original);
  const executable = PELibrary.NtExecutable.from(original.subarray(0, originalEnd), { ignoreCert: true });
  const resources = PELibrary.NtExecutableResource.from(executable);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries, 1, 1033, icon.icons.map(item => item.data),
  );

  if (options.version) {
    const version = ResEdit.Resource.VersionInfo.create({
      lang: 1033,
      fixedInfo: { fileOS: 0x40004, fileType: 1 },
      strings: [{
        lang: 1033, codepage: 1200,
        values: {
          CompanyName: 'TokenX',
          FileDescription: 'TokenX',
          InternalName: 'tokenx',
          OriginalFilename: 'tokenx.exe',
          ProductName: 'TokenX',
        },
      }],
    });
    version.setFileVersion(options.version, 1033);
    version.setProductVersion(options.version, 1033);
    resources.entries = resources.entries.filter(entry => entry.type !== 16);
    version.outputToResourceEntries(resources.entries);
  }
  // Retain the original resource section allocation. A larger replacement must
  // fail instead of silently shifting the executable's absolute pkg offsets.
  resources.outputResource(executable, true, false);
  const modified = Buffer.from(executable.generate());
  const modifiedEnd = peEndOf(modified);
  if (modifiedEnd > originalEnd) {
    throw new Error('Windows resources exceed the original PE image; refusing to shift the pkg payload.');
  }
  const result = Buffer.concat([
    modified.subarray(0, modifiedEnd),
    Buffer.alloc(originalEnd - modifiedEnd),
    original.subarray(originalEnd),
  ]);
  if (!result.subarray(originalEnd).equals(original.subarray(originalEnd))) {
    throw new Error('Executable payload verification failed');
  }
  fs.writeFileSync(exePath, result);
  console.log('Set Windows icon and version resources; preserved pkg payload offsets.');
}

if (require.main === module) {
  const [, , exePath, iconPath, version] = process.argv;
  if (!exePath || !iconPath) {
    console.error('Usage: node scripts/set-icon.js <exe> <ico> [version]');
    process.exitCode = 1;
  } else {
    setIcon(exePath, iconPath, { version }).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { peEndOf, setIcon };
