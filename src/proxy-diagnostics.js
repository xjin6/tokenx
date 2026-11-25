'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_LOG_BYTES = 1024 * 1024;
const MAX_RECENT = 60;
const MAX_PENDING = 64;
const ROUTES = new Set(['/v1/responses', '/v1/responses/compact', '/v1/chat/completions']);
const KINDS = new Set(['upstream_response', 'transport_error', 'local_rejection', 'payload_recovery']);
const RECOVERIES = new Set(['gzip_retry', 'rejected', 'unsupported', 'not_smaller', 'unavailable']);
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

// Keep a fixed schema. Neither request/response bodies nor arbitrary headers,
// errors, query parameters, account identifiers or credentials enter this log.
function cleanEvent(event, version, clock) {
  const headers = event.headers || {};
  const record = {
    time: new Date(clock()).toISOString(), version,
    requestId: /^[a-f0-9-]{36}$/i.test(event.requestId || '') ? event.requestId : null,
    kind: KINDS.has(event.kind) ? event.kind : 'transport_error',
    source: event.source === 'upstream' ? 'upstream' : 'local',
    path: ROUTES.has(String(event.path).split('?')[0]) ? String(event.path).split('?')[0] : 'other',
    model: /^(?:gpt[-.][a-z0-9._-]{1,90}|o[1-9][a-z0-9._-]{0,90})$/i.test(event.model || '') ? event.model : 'other',
    upstreamHost: 'api.githubcopilot.com',
    attempt: integer(event.attempt), status: integer(event.status),
    receivedBytes: integer(event.receivedBytes), declaredBytes: integer(event.declaredBytes), requestBytes: integer(event.requestBytes),
    wireBytes: integer(event.wireBytes), encoding: event.encoding === 'gzip' ? 'gzip' : 'identity',
    elapsedMs: integer(event.elapsedMs),
    inlineImages: integer(event.inlineImages), inlineImageBytes: integer(event.inlineImageBytes),
    toolOutputBytes: integer(event.toolOutputBytes), scannedCompletely: event.scannedCompletely !== false,
  };
  if (RECOVERIES.has(event.recovery)) record.recovery = event.recovery;
  const server = headers.server;
  if (typeof server === 'string' && /^(?:cloudflare|nginx|envoy|istio-envoy|Microsoft-IIS|Apache)(?:\/[0-9.]+)?$/i.test(server)) record.server = server;
  const ray = headers['cf-ray'];
  if (typeof ray === 'string' && /^[a-f0-9]{12,32}-[a-z]{3}$/i.test(ray)) record.cfRay = ray;
  for (const key of ['x-request-id', 'x-github-request-id', 'request-id']) {
    const value = headers[key];
    if (typeof value === 'string' && /^[a-f0-9:-]{8,100}$/i.test(value)) record[key] = value;
  }
  return record;
}

function createProxyDiagnostics({ directory = null, version = 'unknown', clock = Date.now,
  maxBytes = MAX_LOG_BYTES } = {}) {
  if (directory && (!path.isAbsolute(directory) || path.resolve(directory) === path.parse(directory).root)) {
    throw new Error('Expected a dedicated absolute diagnostics directory.');
  }
  const buildVersion = /^\d+\.\d+\.\d+(?:[-.][a-z0-9]+)*$/i.test(version) ? version : 'unknown';
  const recent = [];
  let pending = Promise.resolve(), queued = 0, dropped = 0, writeFailures = 0;
  async function regular(filename) {
    let stat;
    try { stat = await fs.promises.lstat(filename); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('Unsafe diagnostics file.');
    return stat;
  }
  async function append(record) {
    const parent = path.dirname(directory);
    await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
    const parentStat = await fs.promises.lstat(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('Unsafe diagnostics parent.');
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
    const dirStat = await fs.promises.lstat(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('Unsafe diagnostics directory.');
    const current = path.join(directory, 'proxy.jsonl'), previous = path.join(directory, 'proxy.previous.jsonl');
    const line = JSON.stringify(record) + '\n';
    if (Buffer.byteLength(line) > maxBytes) throw new Error('Diagnostics entry exceeds its budget.');
    const stat = await regular(current);
    if (stat && stat.size + Buffer.byteLength(line) > maxBytes) {
      await regular(previous);
      await fs.promises.rename(current, previous);
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0);
    const handle = await fs.promises.open(current, flags, 0o600);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) throw new Error('Unsafe diagnostics handle.');
      await handle.writeFile(line);
    } finally { await handle.close(); }
  }
  return {
    id: randomUUID,
    record(event) {
      const record = cleanEvent(event, buildVersion, clock);
      recent.push(record);
      if (recent.length > MAX_RECENT) recent.shift();
      if (!directory) return;
      if (queued >= MAX_PENDING) { dropped++; return; }
      queued++;
      pending = pending.then(() => append(record)).catch(() => { writeFailures++; }).finally(() => { queued--; });
    },
    snapshot() { return { schema: 1, version: buildVersion, dropped, writeFailures,
      records: recent.map(record => ({ ...record })) }; },
    idle() { return pending; },
  };
}

module.exports = { createProxyDiagnostics, MAX_LOG_BYTES };
