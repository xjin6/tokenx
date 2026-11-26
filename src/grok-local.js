"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

function isGrokLoopbackUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && Boolean(url.port) &&
      ["/v1", "/grok/v1"].includes(url.pathname) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function loadGrokGatewayKey(keyPath) {
  if (typeof keyPath !== "string" || !path.isAbsolute(keyPath)) throw new Error("Expected an absolute Grok key path");
  const directory = path.dirname(keyPath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const parent = fs.lstatSync(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("Invalid local Grok key directory");
  try { fs.writeFileSync(keyPath, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const stat = fs.lstatSync(keyPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 128) throw new Error("Invalid local Grok key file");
  const key = fs.readFileSync(keyPath, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid local Grok gateway key file");
  if (process.platform !== "win32" && stat.mode & 0o077) fs.chmodSync(keyPath, 0o600);
  return key;
}

function isLocalGrokControl(req, port) {
  const host = req.headers.host;
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress) &&
    [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host) &&
    (req.headers.origin === undefined || req.headers.origin === "http://" + host) &&
    [undefined, "none", "same-origin"].includes(req.headers["sec-fetch-site"]);
}

module.exports = { isGrokLoopbackUrl, loadGrokGatewayKey, isLocalGrokControl };
