'use strict';

const { StringDecoder } = require('node:string_decoder');
const { createUsageObserver, normalizeUsage, sanitizeRecord, modelName, MAX_EVENT_BYTES } = require('./ai-credit-usage');

// Native Messages reports ordinary input, cache creation and cache reads
// separately. TokenX's billing contract expects total input including caches.
function nativeCounts(usage, output) {
  const ordinary = usage?.input_tokens;
  const reads = usage?.cache_read_input_tokens;
  const writes = usage?.cache_creation_input_tokens;
  const optionalCount = n => n == null || (Number.isSafeInteger(n) && n >= 0);
  const validInput = Number.isSafeInteger(ordinary) && ordinary >= 0 && optionalCount(reads) && optionalCount(writes);
  return {
    inputTokens: validInput ? ordinary + (reads ?? 0) + (writes ?? 0) : null,
    outputTokens: output ?? null,
    cachedInputTokens: reads ?? null,
    cacheWriteTokens: writes ?? null,
  };
}

// Called only for an accepted upstream inference, independently of translation
// and delivery to the caller. Requests, message text and tool content are never
// passed to reporter.record(). Capture identity at admission, not at completion.
function observeClaudeUsage({ route, stream, headers, identity, reporter, clock }) {
  let finished = false;
  let model = route.model.id, counts;
  function emit(record) {
    if (finished) return;
    finished = true;
    reporter.record(identity, sanitizeRecord({ ...record, completedAt: Math.floor(clock()) }, clock));
  }
  function noteModel(value) {
    if (modelName(value) !== 'unknown') model = value;
  }
  function json(value) {
    noteModel(value?.model);
    counts = route.format === 'messages' ? nativeCounts(value?.usage, value?.usage?.output_tokens) : normalizeUsage(value?.usage);
  }
  if (!stream) return { json, write() {}, finish() { emit({ model, ...counts }); } };
  if (route.format !== 'messages') {
    const observer = createUsageObserver({ model, clock, contentType: headers?.['content-type'] || 'text/event-stream',
      contentEncoding: headers?.['content-encoding'] || '', onUsage: emit });
    return { write: chunk => observer.write(chunk), finish: () => observer.finish() };
  }
  const decoder = new StringDecoder('utf8');
  let line = '', lines = [], size = 0, skip = false, input, output;
  function complete() {
    if (!skip && lines.length) {
      try {
        const event = JSON.parse(lines.join('\n'));
        if (event.type === 'message_start') {
          const usage = event.message?.usage;
          input = usage && { input_tokens: usage.input_tokens, cache_read_input_tokens: usage.cache_read_input_tokens,
            cache_creation_input_tokens: usage.cache_creation_input_tokens };
          noteModel(event.message?.model);
        } else if (event.type === 'message_delta' && Number.isSafeInteger(event.usage?.output_tokens)) {
          output = event.usage.output_tokens;
        }
      } catch { /* An invalid usage frame earns no fabricated counts. */ }
    }
    lines = []; size = 0; skip = false;
  }
  let discardedLine = false;
  function consume(text) {
    for (let i = 0; i < text.length;) {
      const newline = text.indexOf('\n', i), end = newline < 0 ? text.length : newline;
      const piece = text.slice(i, end);
      size += Buffer.byteLength(piece);
      if (size > MAX_EVENT_BYTES) { skip = true; lines = []; }
      if (!skip) line += piece;
      else if (piece && piece !== '\r') discardedLine = true;
      if (newline < 0) break;
      if (!discardedLine && (line === '' || line === '\r')) complete();
      else if (!skip && line.startsWith('data:')) lines.push(line.slice(5).trimStart());
      line = ''; discardedLine = false; i = newline + 1;
    }
  }
  return {
    write(chunk) { if (!finished) consume(decoder.write(chunk)); },
    finish() {
      if (finished) return;
      consume(decoder.end() + '\n\n');
      emit({ model, ...nativeCounts(input, output) });
    },
  };
}

module.exports = { observeClaudeUsage };
