const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

function readObject(file) {
  let text;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error(`Expected a regular file at ${file}`);
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let object;
  try { object = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error(`Invalid JSON in ${file}`); }
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new Error(`Expected a JSON object in ${file}`);
  return object;
}

// These settings and their rollback journal may contain a bearer, so new
// files are private even when the old settings file was created public.
function writeObject(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function writeChange(file, before, after, removeIfEmpty = false) {
  if (removeIfEmpty && !Object.keys(after).length) {
    if (before !== null) fs.unlinkSync(file);
  } else if (!isDeepStrictEqual(before, after)) writeObject(file, after);
}

function pick(object, keys) {
  return Object.fromEntries(keys.filter(key => object && Object.hasOwn(object, key)).map(key => [key, object[key]]));
}

function restoreKeys(object, keys, saved) {
  const result = { ...object };
  for (const key of keys) delete result[key];
  return Object.assign(result, saved);
}

function revertMatchingKeys(object, keys, saved, expected) {
  const matching = keys.filter(key => Object.hasOwn(object, key) === Object.hasOwn(expected, key) &&
    isDeepStrictEqual(object[key], expected[key]));
  return restoreKeys(object, matching, pick(saved, matching));
}

function validateGateway(baseUrl, token, pathname = "/") {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port ||
    parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== pathname) {
    throw new Error("Expected a local Claude gateway URL");
  }
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error("Invalid local Claude gateway key");
  return parsed.origin;
}

module.exports = { readObject, writeObject, writeChange, pick, restoreKeys, revertMatchingKeys, validateGateway };
