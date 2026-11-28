const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsageObserver, normalizeUsage, sanitizeRecord } = require('../src/ai-credit-usage');

function observed(options = {}) {
  const records = [];
  const observer = createUsageObserver({ model: 'gpt-6-astra', contentType: 'text/event-stream',
    clock: () => 1000, onUsage: record => records.push(record), ...options });
  return { observer, records };
}
const usage = { input_tokens: 1000, output_tokens: 80,
  input_tokens_details: { cached_tokens: 200, cache_creation_tokens: 300 },
  output_tokens_details: { reasoning_tokens: 60 } };
const final = value => 'data: ' + JSON.stringify({ type: 'response.completed', response: { model: 'gpt-6-astra', usage: value } }) + '\n\n';

test('image cache measurements survive sanitizing and reloading even without an aggregate cache count', () => {
  const sample = cached => sanitizeRecord({
    model: 'future-image-alias',
    ...normalizeUsage({input_tokens:100, output_tokens:10,
      input_tokens_details:{image_tokens:80, text_tokens:20, cached_tokens_details:cached}}, {image:true}),
  }, () => 10);
  const partial = sample({image_tokens:12});
  assert.equal(partial.cachedImageInputTokens,12);
  assert.equal(partial.cachedInputTokens,null);
  assert.deepEqual(sanitizeRecord(JSON.parse(JSON.stringify(partial))),partial);
  const complete = sample({image_tokens:12,text_tokens:3});
  assert.equal(complete.cachedInputTokens,15);
  assert.equal(complete.cachedImageInputTokens,12);
  assert.equal(sample({image_tokens:81}).cachedImageInputTokens,null);
});

test('fragmented UTF-8 SSE captures total output once, without adding reasoning tokens', () => {
  const f = observed();
  const bytes = Buffer.from('data: {"type":"response.output_text.delta","delta":"你好"}\r\n\r\n' + final(usage));
  for (let i = 0; i < bytes.length; i++) f.observer.write(bytes.subarray(i, i + 1));
  f.observer.finish(); f.observer.finish();
  assert.deepEqual(f.records, [{ model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 80,
    cachedInputTokens: 200, cacheWriteTokens: 300, completedAt: 1000 }]);
  assert.ok(!JSON.stringify(f.records).includes('你好'));
});

test('duplicate terminals, deltas, and DONE do not double count', () => {
  const f = observed();
  f.observer.write(final(usage) + final(usage) + 'data: [DONE]\n\n');
  f.observer.finish();
  assert.equal(f.records.length, 1); assert.equal(f.records[0].outputTokens, 80);
});

test('JSON responses and chat completion usage are recognized', () => {
  for (const contentType of ['application/json', 'application/vnd.api+json; charset=utf-8']) {
    const f = observed({ contentType });
    f.observer.write(JSON.stringify({ model: 'gpt-5.3-codex', usage: {
      prompt_tokens: 456, completion_tokens: 78, prompt_tokens_details: { cached_tokens: 123 },
      completion_tokens_details: { reasoning_tokens: 50 },
    }, choices: [{ message: { content: 'private text' } }] }));
    f.observer.finish();
    assert.equal(f.records[0].inputTokens, 456); assert.equal(f.records[0].outputTokens, 78);
    assert.equal(f.records[0].cachedInputTokens, 123); assert.equal(f.records[0].cacheWriteTokens, null);
    assert.equal(f.records[0].model, 'gpt-5.3-codex');
    assert.ok(!JSON.stringify(f.records).includes('private text'));
  }
});

test('chat streaming usage-only final chunk counts once', () => {
  const f = observed();
  f.observer.write('data: ' + JSON.stringify({ object: 'chat.completion.chunk', choices: [],
    usage: { prompt_tokens: 400, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } } }) + '\n\n');
  f.observer.finish();
  assert.equal(f.records[0].inputTokens, 400); assert.equal(f.records[0].outputTokens, 20);
});

test('truncated, unsupported encoding, and no-usage responses produce unknown coverage', () => {
  for (const options of [{}, { contentType: 'application/json' }, { contentEncoding: 'gzip' }, { contentType: 'text/plain' }]) {
    const f = observed(options); f.observer.write('data: {"unclosed":'); f.observer.finish();
    assert.equal(f.records.length, 1); assert.equal(f.records[0].inputTokens, null);
    assert.equal(f.records[0].outputTokens, null); assert.equal(f.records[0].cacheWriteTokens, null);
  }
});

test('completed incomplete Responses preserves reported usage', () => {
  const f = observed();
  f.observer.write('data: ' + JSON.stringify({ type: 'response.incomplete', response: { usage } }) + '\n\n');
  f.observer.finish(); assert.equal(f.records[0].outputTokens, 80);
});

test('missing cache fields stay unknown; malformed counts never become zeros', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 2, output_tokens: 0 }), {
    inputTokens: 2, outputTokens: 0, cachedInputTokens: null, cacheWriteTokens: null,
  });
  for (const value of [-1, 1.5, Infinity, '100', true, 100_000_001]) {
    assert.equal(normalizeUsage({ input_tokens: value }).inputTokens, null);
  }
  const bad = normalizeUsage({ input_tokens: 100, output_tokens: 1, input_tokens_details: { cached_tokens: 80, cache_write_tokens: 30 } });
  assert.equal(bad.cachedInputTokens, null); assert.equal(bad.cacheWriteTokens, null);
});

test('oversized events are bounded and a later final event can still be captured', () => {
  const f = observed({ maxBytes: 1024 });
  for (let i = 0; i < 1000; i++) f.observer.write('a'.repeat(1000));
  f.observer.write('\n\n' + final(usage)); f.observer.finish();
  assert.equal(f.records[0].inputTokens, 1000);
  assert.ok(f.observer.diagnostics().peakBytes <= 2048);
  const json = observed({ contentType: 'application/json', maxBytes: 1024 });
  json.observer.write('{"output":"' + 'a'.repeat(1000000) + '"}'); json.observer.finish();
  assert.equal(json.records[0].inputTokens, null); assert.ok(json.observer.diagnostics().peakBytes <= 1024);
});

test('observer callback failures cannot throw into the response pipeline', () => {
  const f = observed({ onUsage: () => { throw Error('storage down'); } });
  f.observer.write(final(usage)); assert.doesNotThrow(f.observer.finish);
});
