const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { gunzipSync } = require('node:zlib');
const { readProxyBody, smallerGzip, payloadComposition, isCompressionRejection } = require('../src/proxy-payload');

test('chunked requests enforce actual bytes without requiring Content-Length', async () => {
  const input = Readable.from([Buffer.alloc(10), Buffer.alloc(20), Buffer.alloc(30)]);
  input.headers = {};
  await assert.rejects(readProxyBody(input, 25), error => error.status === 413 && error.receivedBytes === 30);
  const valid = Readable.from([Buffer.from('你'), Buffer.from('好')]);
  valid.headers = {};
  const result = await readProxyBody(valid, 6);
  assert.equal(result.bytes.toString(), '你好'); assert.equal(result.receivedBytes, 6);
});

test('lossless recovery declines expanding a tiny body and preserves a large body exactly', async () => {
  assert.equal(await smallerGzip(Buffer.from('{}')), null);
  const bytes = Buffer.from('你好\r\n\u0000'.repeat(10000));
  const compressed = await smallerGzip(bytes);
  assert.ok(compressed.length < bytes.length);
  assert.ok(gunzipSync(compressed).equals(bytes));
});

test('composition includes multimodal Chat Completions and Responses without retaining content', () => {
  const image = 'data:image/jpeg;base64,AABBCCDD';
  const stats = payloadComposition({ messages: [
    { role: 'user', content: [{ type: 'image_url', image_url: { url: image } }] },
    { role: 'tool', content: '私人内容' },
  ] });
  assert.equal(stats.inlineImages, 1); assert.equal(stats.inlineImageBytes, Buffer.byteLength(image));
  assert.equal(stats.toolOutputBytes, Buffer.byteLength('私人内容'));
  assert.ok(!JSON.stringify(stats).includes('私人'));
});

test('only explicit encoding failures are classified as an unsupported gzip retry', () => {
  assert.equal(isCompressionRejection(415, ''), true);
  assert.equal(isCompressionRejection(400, JSON.stringify({ error: { message: 'gzip content encoding is not supported' } })), true);
  assert.equal(isCompressionRejection(400, JSON.stringify({ error: { message: 'Unsupported reasoning.effort' } })), false);
  assert.equal(isCompressionRejection(401, JSON.stringify({ error: { message: 'gzip unsupported' } })), false);
});
