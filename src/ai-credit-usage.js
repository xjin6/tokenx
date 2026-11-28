const { StringDecoder } = require('node:string_decoder');

const MAX_EVENT_BYTES = 1024 * 1024;
const MAX_TOKENS = 100_000_000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKENS ? value : null;
function modelName(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value) ? value : 'unknown';
}
function firstCount(...values) {
  for (const value of values) if (value !== undefined) return count(value);
  return null;
}

// Only counters are retained. Neither prompts nor generated text leave the
// inference stream or enter the durable reporting queue.
function normalizeUsage(usage, { image = false } = {}) {
  if (!object(usage)) usage = {};
  const inputTokens = firstCount(usage.input_tokens, usage.prompt_tokens);
  const outputTokens = firstCount(usage.output_tokens, usage.completion_tokens);
  const details = object(usage.input_tokens_details) ? usage.input_tokens_details : usage.prompt_tokens_details;
  let cachedInputTokens = firstCount(details?.cached_tokens, usage.cache_read_input_tokens, usage.cached_input_tokens);
  const cachedDetails = details?.cached_tokens_details;
  if (image && details?.cached_tokens === undefined && usage.cache_read_input_tokens === undefined &&
      usage.cached_input_tokens === undefined && count(cachedDetails?.image_tokens) !== null &&
      count(cachedDetails?.text_tokens) !== null) {
    cachedInputTokens = count(cachedDetails.image_tokens + cachedDetails.text_tokens);
  }
  let cacheWriteTokens = firstCount(details?.cache_creation_tokens, details?.cache_write_tokens,
    usage.cache_creation_input_tokens, usage.cache_write_input_tokens);
  // Invalid cache subsets must never become a plausible-looking zero cost.
  if (inputTokens !== null && cachedInputTokens !== null && cachedInputTokens > inputTokens) cachedInputTokens = null;
  if (inputTokens !== null && cacheWriteTokens !== null && cacheWriteTokens > inputTokens) cacheWriteTokens = null;
  if (inputTokens !== null && cachedInputTokens !== null && cacheWriteTokens !== null && cachedInputTokens + cacheWriteTokens > inputTokens) {
    cachedInputTokens = null; cacheWriteTokens = null;
  }
  // reasoning_tokens is a subset of output/completion tokens, not an addition.
  const record = { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens };
  if (image) {
    record.imageInputTokens = modalityCount(inputTokens, details);
    record.cachedImageInputTokens = modalityCount(cachedInputTokens, cachedDetails);
  }
  return record;
}

// A provider may give both counts or just one. Only fill the complement
// when the reported total determines it uniquely.
function modalityCount(total, details) {
  if (!object(details)) return null;
  const images = count(details.image_tokens), text = count(details.text_tokens);
  if (details.image_tokens !== undefined && images === null ||
      details.text_tokens !== undefined && text === null) return null;
  if (total === null) return images;
  if (images !== null && text !== null && images + text !== total) return null;
  if (images !== null) return images <= total ? images : null;
  return text !== null && text <= total ? total - text : null;
}

function sanitizeRecord(record, clock = () => Math.floor(Date.now() / 1000)) {
  const result = {
    model: modelName(record?.model),
    inputTokens: count(record?.inputTokens), outputTokens: count(record?.outputTokens),
    cachedInputTokens: count(record?.cachedInputTokens), cacheWriteTokens: count(record?.cacheWriteTokens),
    completedAt: Number.isSafeInteger(record?.completedAt) ? record.completedAt : Math.floor(clock()),
  };
  if (record && (Object.hasOwn(record, 'imageInputTokens') || Object.hasOwn(record, 'cachedImageInputTokens'))) {
    const images = count(record.imageInputTokens), cachedImages = count(record.cachedImageInputTokens);
    const total = result.inputTokens, cached = result.cachedInputTokens;
    result.imageInputTokens = total !== null && images > total ? null : images;
    const text = total !== null && result.imageInputTokens !== null ? total - result.imageInputTokens : null;
    const invalidSplit = (result.imageInputTokens !== null && cachedImages > result.imageInputTokens) ||
      (cached !== null && cachedImages > cached) || (text !== null && cached !== null && cached - cachedImages > text) ||
      (total !== null && cachedImages > total - (result.cacheWriteTokens ?? 0));
    result.cachedImageInputTokens = invalidSplit ? null : cachedImages;
  }
  return result;
}

// A bounded observer: bytes continue through the existing pipe unchanged and
// an overlarge/malformed event only loses accounting coverage, never inference.
function createUsageObserver({ model, contentType = '', contentEncoding = '', onUsage = () => {},
  clock = () => Math.floor(Date.now() / 1000), maxBytes = MAX_EVENT_BYTES } = {}) {
  const decoder = new StringDecoder('utf8');
  const sse = /text\/event-stream/i.test(contentType);
  const json = /(?:application\/(?:[a-z0-9.+-]*\+)?json)/i.test(contentType);
  const supported = (!contentEncoding || contentEncoding.toLowerCase() === 'identity') && (sse || json);
  let buffer = '', eventLines = [], eventBytes = 0, skipping = false, ended = false, observed = null;
  let selectedModel = modelName(model), peakBytes = 0;
  const measure = () => { peakBytes = Math.max(peakBytes, Buffer.byteLength(buffer) + eventBytes); };

  function inspect(value) {
    if (!object(value)) return;
    const response = object(value.response) ? value.response : value;
    const terminal = !sse || ['response.completed', 'response.incomplete', 'response.failed'].includes(value.type);
    const chat = sse && object(value.usage) && (Array.isArray(value.choices) || value.object === 'chat.completion.chunk');
    if (!(terminal || chat) || !object(response.usage)) return;
    // Duplicate terminal events describe the same request, not extra usage.
    if (observed) return;
    observed = normalizeUsage(response.usage);
    if (modelName(response.model) !== 'unknown') selectedModel = modelName(response.model);
  }
  function event() {
    if (!skipping && eventLines.length) {
      const raw = eventLines.join('\n');
      if (raw !== '[DONE]') { try { inspect(JSON.parse(raw)); } catch {} }
    }
    eventLines = []; eventBytes = 0; skipping = false;
  }
  function line(value) {
    if (value.endsWith('\r')) value = value.slice(0, -1);
    if (!value) { event(); return; }
    if (skipping || !value.startsWith('data:')) return;
    const text = value.slice(value[5] === ' ' ? 6 : 5);
    const size = Buffer.byteLength(text) + 1;
    if (eventBytes + size > maxBytes) { eventLines = []; eventBytes = 0; skipping = true; return; }
    eventLines.push(text); eventBytes += size; measure();
  }
  function consume(text) {
    if (!supported || ended || !text) return;
    if (!sse) {
      if (skipping) return;
      if (Buffer.byteLength(buffer) + Buffer.byteLength(text) > maxBytes) { buffer = ''; skipping = true; return; }
      buffer += text; measure(); return;
    }
    // Process line pieces independently so even a single huge incoming chunk
    // cannot turn into a second unbounded retained copy of the stream.
    let cursor = 0;
    while (cursor < text.length) {
      const newline = text.indexOf('\n', cursor);
      const end = newline < 0 ? text.length : newline;
      const piece = text.slice(cursor, end);
      if (Buffer.byteLength(buffer) + Buffer.byteLength(piece) + eventBytes > maxBytes) {
        buffer = ''; eventLines = []; eventBytes = 0; skipping = true;
      } else if (!skipping) { buffer += piece; measure(); }
      if (newline < 0) break;
      // While dropping an oversized event, only a truly empty line resyncs.
      if (skipping) {
        if (piece === '' || piece === '\r') event();
      } else { line(buffer); }
      buffer = ''; cursor = newline + 1;
    }
  }
  function finish() {
    if (ended) return;
    try {
      consume(decoder.end());
      if (supported && !skipping) {
        if (sse) { if (buffer) line(buffer); event(); }
        else if (buffer) { try { inspect(JSON.parse(buffer)); } catch {} }
      }
    } finally {
      ended = true; buffer = ''; eventLines = []; eventBytes = 0;
      const record = sanitizeRecord({ model: selectedModel, ...(observed || normalizeUsage(null)), completedAt: Math.floor(clock()) }, clock);
      try { onUsage(record); } catch { /* Accounting must never break a response. */ }
    }
  }
  return {
    write(chunk) { if (ended || !supported) return; try { consume(decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))); } catch { buffer = ''; eventLines = []; eventBytes = 0; skipping = true; } },
    finish,
    diagnostics() { return { supported, ended, peakBytes, observed: !!observed }; },
  };
}

module.exports = { createUsageObserver, normalizeUsage, sanitizeRecord, modelName, MAX_EVENT_BYTES, MAX_TOKENS };
