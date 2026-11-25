'use strict';

const { promisify } = require('node:util');
const { gzip, gunzip } = require('node:zlib');
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

// A local memory guard, NOT an assertion about the upstream provider's limit.
const MAX_REQUEST_BYTES = 128 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;

function payloadError(code, status, extra = {}) {
  return Object.assign(new Error(code), { code, status, ...extra });
}

function drainRejectedRequest(req) {
  req.once('error', () => {});
  req.resume();
}

function collectRequest(req, limit) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    drainRejectedRequest(req);
    return Promise.reject(payloadError('request_body_too_large', 413,
      { receivedBytes: 0, declaredBytes: declared, limitBytes: limit }));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        chunks.length = 0;
        // A rejected HTTP body may still be draining when its client closes.
        drainRejectedRequest(req); reject(error);
      }
      else { const result = Buffer.concat(chunks, size); chunks.length = 0; resolve(result); }
    };
    const onData = chunk => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) finish(payloadError('request_body_too_large', 413,
        { receivedBytes: size, limitBytes: limit }));
      else chunks.push(bytes);
    };
    const onEnd = () => finish();
    const onError = () => finish(payloadError('request_interrupted', 400));
    const onAborted = () => finish(payloadError('request_interrupted', 400));
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', onError);
    req.once('aborted', onAborted);
  });
}

async function readProxyBody(req, limit = MAX_REQUEST_BYTES) {
  const encoding = String(req.headers?.['content-encoding'] || 'identity').trim().toLowerCase();
  if (!['identity', 'gzip'].includes(encoding)) {
    drainRejectedRequest(req);
    throw payloadError('unsupported_request_encoding', 415);
  }
  const received = await collectRequest(req, limit);
  if (encoding === 'identity') return { bytes: received, receivedBytes: received.length };
  try {
    const bytes = await gunzipAsync(received, { maxOutputLength: limit });
    return { bytes, receivedBytes: received.length };
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') throw payloadError('request_body_too_large', 413,
      { receivedBytes: received.length, limitBytes: limit });
    throw payloadError('invalid_compressed_request', 400);
  }
}

// Recovery is only attempted AFTER a definite HTTP 413, before any response has
// been delivered to Codex. Gzip preserves every byte, including images, history,
// tools and instructions. Never replay a timeout or interrupted inference.
async function smallerGzip(bytes) {
  const compressed = await gzipAsync(bytes);
  return compressed.length < bytes.length ? compressed : null;
}

// Let socket backpressure and an early HTTP rejection stop a large upload.
// Queueing the entire body in one write can race a gateway's 413 with EPIPE.
async function writeProxyBody(request, bytes, shouldStop = () => false) {
  let offset = 0;
  while (offset < bytes.length) {
    if (request.destroyed || request.writableEnded || shouldStop()) return;
    const end = Math.min(offset + 64 * 1024, bytes.length);
    const writable = request.write(bytes.subarray(offset, end));
    offset = end;
    if (!writable) await new Promise(resolve => {
      const finish = () => {
        for (const event of ['drain', 'close', 'error', 'response']) request.removeListener(event, finish);
        resolve();
      };
      for (const event of ['drain', 'close', 'error', 'response']) request.once(event, finish);
      if (request.destroyed || request.writableEnded || shouldStop()) finish();
    });
  }
  if (!request.destroyed && !request.writableEnded) request.end();
}

function payloadComposition(body) {
  const result = { inlineImages: 0, inlineImageBytes: 0, toolOutputBytes: 0, scannedCompletely: true };
  const stack = [body];
  let visited = 0;
  while (stack.length) {
    if (++visited > 100000) { result.scannedCompletely = false; break; }
    const value = stack.pop();
    if (typeof value === 'string') {
      if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) {
        result.inlineImages++;
        result.inlineImageBytes += Buffer.byteLength(value);
      }
    } else if (Array.isArray(value)) {
      const count = Math.min(value.length, Math.max(0, 100000 - visited - stack.length));
      if (count < value.length) result.scannedCompletely = false;
      for (let i = count - 1; i >= 0; i--) stack.push(value[i]);
    } else if (value && typeof value === 'object') {
      if (value.type === 'function_call_output' && typeof value.output === 'string') {
        result.toolOutputBytes += Buffer.byteLength(value.output);
      } else if (value.role === 'tool' && typeof value.content === 'string') {
        result.toolOutputBytes += Buffer.byteLength(value.content);
      }
      for (const key of Object.keys(value)) {
        if (visited + stack.length >= 100000) { result.scannedCompletely = false; break; }
        stack.push(value[key]);
      }
    }
  }
  return result;
}

function isCompressionRejection(status, raw) {
  if (status === 415) return true;
  if (status !== 400) return false;
  let message = '';
  try { const data = JSON.parse(raw); message = data?.error?.message || data?.message || ''; } catch {}
  return typeof message === 'string' && (
    /(?:unsupported|invalid|unrecognized|not supported)[^\n]{0,80}(?:content.encoding|gzip)/i.test(message) ||
    /(?:content.encoding|gzip)[^\n]{0,80}(?:unsupported|invalid|unrecognized|not supported)/i.test(message) ||
    /invalid character ['"]\\x1f['"] looking for beginning of value/i.test(message)
  );
}

function payloadTooLargeResponse({ source = 'upstream', requestBytes = 0, wireBytes = requestBytes,
  limitBytes = null, receivedBytes = null, declaredBytes = null, recovery = 'unavailable', requestId } = {}) {
  const mib = bytes => (bytes / (1024 * 1024)).toFixed(2) + ' MiB';
  const message = source === 'local'
    ? 'TokenX stopped this request at its local ' + mib(limitBytes || MAX_REQUEST_BYTES) +
      ' memory limit. Reduce large attachments or continue in a new conversation.'
    : 'The model service rejected the ' + mib(requestBytes) + ' request (HTTP 413: payload too large). ' +
      (recovery === 'rejected' ? 'A lossless gzip retry (' + mib(wireBytes) + ') was also too large. '
        : recovery === 'unsupported' ? 'The service did not accept the lossless gzip retry. '
          : recovery === 'not_smaller' ? 'Lossless gzip could not make this request smaller. '
            : 'Automatic lossless recovery was unavailable. ') +
      'Reduce large attachments or continue in a new conversation. No conversation content was removed.';
  return { error: { type: 'invalid_request_error', code: 'request_body_too_large', message,
    source, requestBytes, wireBytes, limitBytes, recovery,
    ...(source === 'local' ? { receivedBytes, declaredBytes } : {}),
    ...(requestId ? { requestId } : {}) } };
}

module.exports = { MAX_REQUEST_BYTES, MAX_ERROR_BYTES, readProxyBody, writeProxyBody, smallerGzip,
  payloadComposition, isCompressionRejection, payloadTooLargeResponse };
