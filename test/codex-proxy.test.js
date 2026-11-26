const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { Readable, Writable } = require("node:stream");
const vm = require("node:vm");
const test = require("node:test");
const { selectCopilotOpenAIModels } = require("../src/codex-model-catalog");
const { normalizeCodexRequest, retryCodexRequest } = require("../src/codex-request-compat");
const { createResponsesSseNormalizer } = require("../src/responses-sse-normalizer");
const { createUsageObserver } = require("../src/ai-credit-usage");
const payload = require("../src/proxy-payload");
const { createProxyDiagnostics } = require("../src/proxy-diagnostics");
const { gunzipSync, gzipSync } = require("node:zlib");

const { CodexModelCapabilities } = require("../src/codex-model-capabilities");

const source = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const proxySource = source.slice(source.indexOf("function isAuthFailureBody(body)"),
  source.indexOf("// ─── UI server"));

function model(id, overrides = {}) {
  return {
    id, vendor: "OpenAI", model_picker_enabled: true,
    supported_endpoints: ["/responses"],
    capabilities: { type: "chat", supports: {
      streaming: true, tool_calls: true, reasoning_effort: ["low", "medium", "high"],
    } },
    ...overrides,
  };
}

async function setup(t, options = {}) {
  const requests = [], creditRecords = [], creditChecks = [];
  const diagnostics = createProxyDiagnostics({ version: '2.3.2' });
  let tokenRequests = 0;
  let refreshes = 0;
  const models = options.models || [model("gpt-5-mini")];
  const codexCapabilities = new CodexModelCapabilities({ probe: async () => ({ state: "verified", constraints: {} }) });
  codexCapabilities.setAccount("test-account");
  codexCapabilities.update(models, {});
  await codexCapabilities.idle();
  if (options.constraints) codexCapabilities.learn(models[0].id, codexCapabilities.token(models[0].id), options.constraints);
  const context = vm.createContext({
    codexCapabilities, codexBundledCatalog: { models: [] },
    http, Buffer, licenseClient:{hasSession:()=>true,isAuthorized:()=>options.authorized!==false,isCreditLimited:()=>options.creditMode===true,
      allowsService:service=>service==='codex'&&options.codexAllowed!==false, get servicesVersion(){return options.servicesVersion??null;},
      get quota(){return {settingsVersion:options.policyVersion??1};},clock:()=>Date.now()/1000,serverNow:()=>Date.now()/1000}, codexEnabled: true, activeCodexRequests: new Set(),
    copilotToken: null, copilotTokenExpiry: 0, COPILOT_API: "mock.invalid",
    log() {}, dbg() {}, normalizeCodexRequest, retryCodexRequest, selectCopilotOpenAIModels,
    ...payload, proxyDiagnostics: diagnostics,
    readProxyBody: req => payload.readProxyBody(req, options.maxRequestBytes),
    createResponsesSseNormalizer, createUsageObserver,
    aiCreditReporter: { capture: () => ({ licenseId: "test-license", deviceHash: "test-device-hash" }), record: (identity, usage) => creditRecords.push({ identity, usage }), beforeInference: async model => { creditChecks.push(model); await options.preflight?.(model); } },
    getCopilotModelsRaw: async () => models,
    ensureCodexModelSession: async () => { refreshes++; },
    readCodexModelCatalog: () => null,
    ensureCopilotToken: async () => { tokenRequests++; await options.onToken?.(tokenRequests); return "test-only"; },
    upstreamHttpsRequest: options.upstreamRequest || (async (request, receive) => {
      options.beforeUpstream?.();
      const chunks = [];
      return new Writable({
        write(chunk, encoding, done) { chunks.push(chunk); done(); },
        final(done) {
          const bytes = Buffer.concat(chunks);
          const decoded = request.headers['Content-Encoding'] === 'gzip' ? gunzipSync(bytes) : bytes;
          requests.push({ ...request, body: JSON.parse(decoded), bytes, decoded });
          if (options.networkError) { done(options.networkError); return; }
          const response = options.respond?.(requests.at(-1), requests.length) || {
            status: 200, body: { status: "completed", output: [] },
          };
          const upstream = Readable.from(response.chunks || [Buffer.from(response.raw ?? JSON.stringify(response.body))]);
          upstream.statusCode = response.status;
          upstream.headers = { "content-type": "application/json", ...response.headers };
          receive(upstream);
          done(options.errorAfterResponse?.(requests.length));
        },
      });
    }),
  });
  // Run only the real Codex HTTP handler, with a mock upstream and a random
  // loopback port. Never start the app or load its session/config files.
  const server = vm.runInContext(`${proxySource}\nproxy;`, context);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    requests, creditRecords, creditChecks, codexCapabilities, diagnostics,
    counts: () => ({ tokenRequests, refreshes }),
    getModels: () => fetch(`${base}/v1/models`),
    post: (body, route = '/v1/responses') => fetch(base + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    postBytes: (bytes, headers = {}) => fetch(base + '/v1/responses', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: bytes,
    }),
  };
}

test("native ChatGPT credentials remain local while the upstream uses the licensed provider token", async t => {
  const bridge = await setup(t);
  const response = await bridge.postBytes(JSON.stringify({model:'gpt-5-mini',input:'fixture'}),{
    Authorization:'Bearer fixture-native-account', 'ChatGPT-Account-Id':'fixture-account-id',
    'OpenAI-Organization':'fixture-org', 'OpenAI-Project':'fixture-project',
  });
  assert.equal(response.status,200);await response.json();
  assert.equal(bridge.requests.length,1);
  assert.equal(bridge.requests[0].headers.Authorization,'Bearer test-only');
  assert.equal(Object.keys(bridge.requests[0].headers).some(key=>key.toLowerCase()==='chatgpt-account-id'),false);
  for (const header of ['openai-organization', 'openai-project']) {
    assert.equal(Object.keys(bridge.requests[0].headers).some(key=>key.toLowerCase()===header),false);
  }
  assert.equal(JSON.stringify(bridge.diagnostics.snapshot()).includes('fixture-native-account'),false);
});

test("proxy applies verified context support and forwards correct bytes without retrying", async t => {
  const bridge = await setup(t, { constraints: { "reasoning.context": ["auto", "current_turn"] } });
  const body = {
    model: "gpt-5-mini", input: [{ role: "user", content: "你好" }],
    reasoning: { effort: "medium", context: "all_turns" }, stream: false,
  };
  const response = await bridge.post(body);
  assert.equal(response.status, 200);
  await response.json();
  assert.equal(bridge.requests.length, 1);
  const sent = bridge.requests[0];
  assert.deepEqual(sent.body, { ...body, reasoning: { effort: "medium", context: "current_turn" } });
  assert.equal(sent.headers["Content-Length"], sent.bytes.length);
  assert.equal(bridge.counts().tokenRequests, 2);
  assert.equal(bridge.creditChecks.length, 0, 'time/unlimited requests retain their existing flow');
});

test("a Codex-disabled grant or a revoke during connection setup never sends model bytes", async t => {
  const options = {servicesVersion:1,codexAllowed:false};
  const app = await setup(t,options);
  assert.equal((await app.post({model:'gpt-test'})).status,403);
  options.codexAllowed=true;
  options.beforeUpstream=()=>{options.codexAllowed=false;options.servicesVersion++;};
  const denied=await app.post({model:'gpt-test'});
  assert.equal(denied.status,403);
  assert.equal(app.requests.length,0);
  assert.ok(app.creditChecks.includes('gpt-test'));
});

test('credit preflight rejects exhausted, unverifiable or unpriced requests before forwarding model bytes', async t => {
  for (const [code,status] of [['credit_limit_reached',429],['credit_usage_unavailable',503],['model_pricing_unavailable',400]]) {
    const bridge = await setup(t, { creditMode:true, authorized:false,
      preflight:async()=>{throw Object.assign(Error(code),{code});} });
    const response = await bridge.post({model:'gpt-6-astra',input:'fixture'});
    assert.equal(response.status,status);assert.equal((await response.json()).error,code);
    assert.deepEqual(bridge.creditChecks,['gpt-6-astra']);assert.equal(bridge.requests.length,0);
    assert.equal(bridge.counts().tokenRequests,0);
  }
});

test('credit preflight can refresh stale access before obtaining the model credential', async t => {
  const options={creditMode:true,authorized:false};
  options.preflight=async()=>{options.authorized=true;};
  const bridge=await setup(t,options),response=await bridge.post({model:'gpt-6-astra',input:'fixture'});
  assert.equal(response.status,200);await response.json();
  assert.equal(bridge.requests.length,1);assert.deepEqual(bridge.creditChecks,['gpt-6-astra']);
});

test('token refresh discovering credit mode validates the model before forwarding', async t => {
  const options={creditMode:false,onToken(count){if(count===2)options.creditMode=true;},
    preflight(){throw Object.assign(Error('model_pricing_unavailable'),{code:'model_pricing_unavailable'});}};
  const bridge=await setup(t,options),response=await bridge.post({model:'unpriced-model',input:'fixture'});
  assert.equal(response.status,400);assert.equal((await response.json()).error,'model_pricing_unavailable');
  assert.equal(bridge.counts().tokenRequests,2);assert.deepEqual(bridge.creditChecks,['unpriced-model']);
  assert.equal(bridge.requests.length,0);
});

test('Codex rejects unrelated endpoints before requesting upstream credentials', async t => {
  const options={creditMode:false,onToken(count){if(count===2)options.creditMode=true;}};
  const bridge=await setup(t,options);
  for (const route of ['/v1/embeddings','/v1/messages']) {
    const response=await bridge.post({model:'gpt-6-astra'},route);
    assert.equal(response.status,404);assert.equal((await response.json()).error,'route_unavailable');
  }
  assert.equal(bridge.counts().tokenRequests,0);
  assert.equal(bridge.creditChecks.length,0);assert.equal(bridge.requests.length,0);
});

test('a priced request proceeds once after token refresh discovers credit mode', async t => {
  const options={creditMode:false,onToken(count){if(count===2)options.creditMode=true;}};
  const bridge=await setup(t,options),response=await bridge.post({model:'gpt-6-astra',input:'fixture'});
  assert.equal(response.status,200);await response.json();
  assert.deepEqual(bridge.creditChecks,['gpt-6-astra']);assert.equal(bridge.requests.length,1);
});

test('a credit policy change during upstream connection setup is checked before writing bytes', async t => {
  const options={creditMode:false,beforeUpstream(){options.creditMode=true;},
    preflight(){throw Object.assign(Error('model_pricing_unavailable'),{code:'model_pricing_unavailable'});}};
  const bridge=await setup(t,options),response=await bridge.post({model:'unpriced-model',input:'fixture'});
  assert.equal(response.status,400);assert.equal((await response.json()).error,'model_pricing_unavailable');
  assert.deepEqual(bridge.creditChecks,['unpriced-model']);assert.equal(bridge.requests.length,0);
});

test('a new credit policy version during token refresh requires a fresh preflight', async t => {
  let checks=0;
  const options={creditMode:true,policyVersion:1,onToken(){options.policyVersion=2;},
    preflight(){if(++checks===2)throw Object.assign(Error('credit_limit_reached'),{code:'credit_limit_reached'});}};
  const bridge=await setup(t,options),response=await bridge.post({model:'gpt-6-astra',input:'fixture'});
  assert.equal(response.status,429);assert.equal((await response.json()).error,'credit_limit_reached');
  assert.equal(bridge.creditChecks.length,2);assert.equal(bridge.requests.length,0);
});

test("proxy records JSON inference counters without retaining prompts or response text", async t => {
  const bridge = await setup(t, { respond: () => ({ status: 200, body: {
    model: "gpt-6-astra", usage: { input_tokens: 5000, output_tokens: 200,
      input_tokens_details: { cached_tokens: 1000, cache_creation_tokens: 500 },
      output_tokens_details: { reasoning_tokens: 150 } }, output: [{ text: "private response" }],
  } }) });
  const response = await bridge.post({ model: "gpt-6-astra", input: "private prompt" });
  await response.text();
  assert.equal(bridge.creditRecords.length, 1);
  assert.equal(bridge.creditRecords[0].usage.outputTokens, 200);
  assert.equal(bridge.creditRecords[0].usage.cachedInputTokens, 1000);
  assert.ok(!JSON.stringify(bridge.creditRecords).includes("private"));
  await bridge.getModels(); assert.equal(bridge.creditRecords.length, 1);
});

test("proxy credit observer leaves SSE bytes and terminal handling unchanged", async t => {
  const raw = 'data: {"type":"response.output_text.delta","delta":"hello"}\n\n' +
    'data: {"type":"response.completed","response":{"usage":{"input_tokens":300,"output_tokens":20}}}\n\n' +
    'data: [DONE]\n\n';
  const bytes = Buffer.from(raw);
  const bridge = await setup(t, { respond: () => ({ status: 200, headers: { "content-type": "text/event-stream" },
    chunks: [bytes.subarray(0, 7), bytes.subarray(7, 63), bytes.subarray(63)],
  }) });
  const response = await bridge.post({ model: "gpt-5-mini", stream: true });
  assert.equal(await response.text(), raw);
  assert.equal(bridge.creditRecords.length, 1); assert.equal(bridge.creditRecords[0].usage.inputTokens, 300);
});

test("auth retries and compatibility failures do not create duplicate credit observations", async t => {
  const bridge = await setup(t, { respond: (_, attempt) => attempt === 1 ? { status: 401, body: { error: "bad credentials" } } :
    { status: 200, body: { usage: { input_tokens: 100, output_tokens: 10 } } } });
  const response = await bridge.post({ model: "gpt-5-mini" }); await response.text();
  assert.equal(bridge.requests.length, 2); assert.equal(bridge.creditRecords.length, 1);
});

test("native Ultra's xhigh request passes through with its delegation instructions", async t => {
  const bridge = await setup(t, { models: [model("gpt-6.1-sol", {
    capabilities: { type: "chat", supports: {
      streaming: true, tool_calls: true, reasoning_effort: ["low", "medium", "high", "xhigh", "max"],
    } },
  })] });
  const body = {
    model: "gpt-6.1-sol", reasoning: { effort: "xhigh", context: "all_turns" },
    input: [{ role: "developer", content: "Proactively delegate work to subagents." }],
  };
  const response = await bridge.post(body);
  await response.json();
  assert.deepEqual(bridge.requests[0].body, body);
});

test("models endpoint excludes chat-only, disabled, and unsupported tool models", async t => {
  const bridge = await setup(t, { models: [
    model("gpt-5-mini"),
    model("gpt-chat-only", { supported_endpoints: ["/chat/completions"] }),
    model("gpt-disabled", { policy: { state: "disabled" } }),
    model("gpt-no-tools", { capabilities: { type: "chat", supports: { streaming: true } } }),
  ] });
  const response = await bridge.getModels();
  assert.deepEqual((await response.json()).data.map(item => item.id), ["gpt-5-mini"]);
  assert.equal(bridge.counts().refreshes, 1);
  assert.equal(bridge.requests.length, 0);
});

test("unrelated parameter errors are passed through once without token refresh", async t => {
  const error = { error: { message: "Unsupported value for another parameter", code: "invalid_request_body" } };
  const bridge = await setup(t, { respond: () => ({ status: 400, body: error }) });
  const response = await bridge.post({ model: "gpt-5-mini", input: "OK" });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), error);
  assert.equal(bridge.requests.length, 1);
  assert.equal(bridge.counts().tokenRequests, 2);
});

const contextError = { error: {
  message: "Unsupported value: 'all_turns' is not supported with the 'gpt-future' model. Supported values are: 'auto' and 'current_turn'.",
  code: "invalid_request_body",
} };

test("a precise upstream context error is repaired once and remembered for subsequent turns", async t => {
  const bridge = await setup(t, {
    models: [model("gpt-future")],
    respond: request => request.body.reasoning.context === "all_turns"
      ? { status: 400, body: contextError } : undefined,
  });
  const body = { model: "gpt-future", input: "OK", reasoning: { effort: "high", context: "all_turns" } };
  const first = await bridge.post(body);
  assert.equal(first.status, 200);
  await first.json();
  assert.equal(bridge.requests.length, 2);
  assert.deepEqual(bridge.requests.map(request => request.body.reasoning.context), ["all_turns", "current_turn"]);
  const second = await bridge.post(body);
  assert.equal(second.status, 200);
  await second.json();
  assert.equal(bridge.requests.length, 3, "known compatibility must avoid another failing attempt");
  assert.equal(bridge.requests[2].body.reasoning.context, "current_turn");
});

test("context and token retries have separate bounds and never loop", async t => {
  const bridge = await setup(t, {
    models: [model("gpt-future")],
    respond: (request, attempt) => attempt === 1
      ? { status: 401, body: { error: "unauthorized" } }
      : { status: 400, body: contextError },
  });
  const response = await bridge.post({
    model: "gpt-future", input: "OK", reasoning: { context: "all_turns" },
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), contextError);
  assert.equal(bridge.requests.length, 3, "one token retry plus one context retry only");
});

test("real model-access rejection removes a model from the models endpoint", async t => {
  const bridge = await setup(t, { respond: () => ({ status: 404, body: { error: { code: "model_not_found", message: "Model removed" } } }) });
  const rejected = await bridge.post({ model: "gpt-5-mini", input: "OK" });
  assert.equal(rejected.status, 404); await rejected.json();
  const listing = await bridge.getModels();
  assert.deepEqual((await listing.json()).data, []);
});

test("runtime effort corrections update the same registry used by the picker", async t => {
  const bridge = await setup(t, { models: [model("gpt-future", { capabilities: { type: "chat", supports: {
    streaming: true, tool_calls: true, reasoning_effort: ["low", "high", "max"],
  } } })], respond: request => request.body.reasoning.effort === "max"
    ? { status: 400, body: { error: { param: "reasoning.effort", message: "Unsupported value: 'max' is not supported with the 'gpt-future' model. Supported values are: 'low' and 'high'." } } }
    : undefined });
  const response = await bridge.post({ model: "gpt-future", input: "OK", reasoning: { effort: "max" } });
  assert.equal(response.status, 200); await response.json();
  assert.deepEqual(bridge.codexCapabilities.models()[0].capabilities.supports.reasoning_effort, ["low", "high"]);
  assert.equal(bridge.requests[1].body.reasoning.effort, "high");
});


test("a quota lease expiring during upstream connection setup prevents sending model bytes", async t => {
  const options = { beforeUpstream() { options.authorized = false; } };
  const bridge = await setup(t, options);
  const response = await bridge.post({ model: 'gpt-5-mini', input: 'test', stream: false });
  assert.equal(response.status, 500);
  assert.equal(bridge.requests.length, 0);
});

const largeTextRequest = () => ({ model: 'gpt-5-mini', input: 'private conversation '.repeat(4000), stream: false });

test('413 recovery losslessly forwards a 28 MiB image/tool conversation and counts only the successful request', async t => {
  const image = 'data:image/png;base64,' + require('node:crypto').randomBytes(12 * 1024 * 1024).toString('base64');
  const body = { model: 'gpt-5-mini', stream: false, instructions: 'Keep every instruction.', tools: [{ type: 'function', name: 'read_file', parameters: { type: 'object' } }],
    input: [{ role: 'user', content: [{ type: 'input_text', text: '逐字保留图片与工具内容。' }, { type: 'input_image', image_url: image, detail: 'high' }] },
      { type: 'function_call', call_id: 'call-test', name: 'read_file', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call-test', output: 'tool output '.repeat(1024 * 1024) }] };
  const bridge = await setup(t, { respond: request => request.bytes.length > 20 * 1024 * 1024
    ? { status: 413, raw: '<h1>Payload Too Large</h1>', headers: { server: 'nginx' } }
    : { status: 200, body: { output: [], usage: { input_tokens: 300, output_tokens: 20 } } } });
  const response = await bridge.post(body);
  assert.equal(response.status, 200); await response.json();
  assert.equal(bridge.requests.length, 2);
  const [first, retry] = bridge.requests;
  assert.ok(first.bytes.length > 27 * 1024 * 1024 && first.bytes.length < 29 * 1024 * 1024);
  assert.equal(first.headers['Content-Encoding'], undefined);
  assert.equal(retry.headers['Content-Encoding'], 'gzip');
  assert.equal(retry.headers['Content-Length'], retry.bytes.length);
  assert.ok(retry.bytes.length < 20 * 1024 * 1024);
  assert.ok(first.bytes.equals(retry.decoded), 'all image, text, history, tools and instructions survive byte-for-byte');
  assert.equal(bridge.creditRecords.length, 1);
  const records = bridge.diagnostics.snapshot().records;
  assert.deepEqual(records.filter(r => r.kind === 'upstream_response').map(r => r.status), [413, 200]);
  assert.equal(records[0].inlineImageBytes, Buffer.byteLength(image));
  assert.equal(records[0].inlineImages, 1);
  assert.equal(records[0].toolOutputBytes, 12 * 1024 * 1024);
  assert.ok(!JSON.stringify(records).includes('逐字') && !JSON.stringify(records).includes('tool output'));
});

test('a late write failure from an upload rejected with 413 cannot overwrite its recovery response', async t => {
  const bridge = await setup(t, {
    respond: (_, attempt) => attempt === 1 ? { status: 413, raw: 'too large' } : undefined,
    errorAfterResponse: attempt => attempt === 1 ? Object.assign(Error('write EPIPE'), { code: 'EPIPE' }) : undefined,
  });
  const response = await bridge.post(largeTextRequest());
  assert.equal(response.status, 200); await response.json();
  assert.equal(bridge.requests.length, 2);
});

test('a real HTTP gateway can reject an unfinished upload and accept the recovered request', async t => {
  let attempts = 0, recoveredBytes;
  const gateway = http.createServer((req, res) => {
    if (++attempts === 1) {
      // Deliver a complete HTTP rejection before closing the transport. If a
      // gateway resets TCP before its headers arrive, no definite 413 exists
      // at the client and the separate network-failure test forbids a replay.
      req.resume();
      res.writeHead(413, { 'Content-Type': 'text/html' });
      res.end('Payload Too Large');
      return;
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const wire = Buffer.concat(chunks);
      assert.equal(req.headers['content-encoding'], 'gzip');
      assert.equal(Number(req.headers['content-length']), wire.length);
      recoveredBytes = gunzipSync(wire);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ output: [], usage: { input_tokens: 10, output_tokens: 1 } }));
    });
  });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { gateway.closeAllConnections(); gateway.close(resolve); }));
  const bridge = await setup(t, { upstreamRequest: async (request, receive) => http.request({
    hostname: '127.0.0.1', port: gateway.address().port, path: request.path,
    method: request.method, headers: request.headers,
  }, receive) });
  const body = { model: 'gpt-5-mini', input: 'early rejection '.repeat(500000) };
  const response = await bridge.post(body);
  const reply = await response.text();
  assert.equal(response.status, 200, JSON.stringify({ reply, attempts, diagnostics: bridge.diagnostics.snapshot() }));
  assert.equal(attempts, 2);
  assert.ok(recoveredBytes.equals(Buffer.from(JSON.stringify(body))));
  assert.equal(bridge.creditRecords.length, 1);
});

test('gzip retry keeps streaming response bytes unchanged', async t => {
  const raw = 'data: {"type":"response.output_text.delta","delta":"hello"}\n\n' +
    'data: {"type":"response.completed","response":{"usage":{"input_tokens":20,"output_tokens":2}}}\n\n';
  const bridge = await setup(t, { respond: (_, attempt) => attempt === 1 ? { status: 413, raw: 'too large' }
    : { status: 200, raw, headers: { 'content-type': 'text/event-stream' } } });
  const response = await bridge.post({ ...largeTextRequest(), stream: true });
  assert.equal(response.status, 200); assert.equal(await response.text(), raw);
  assert.equal(bridge.creditRecords.length, 1);
});

test('Chat Completions uses the same lossless recovery without changing image messages', async t => {
  const body = { model: 'gpt-5-mini', messages: [{ role: 'user', content: [
    { type: 'text', text: 'Read this picture.' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'AAAA'.repeat(20000), detail: 'high' } },
  ] }] };
  const bridge = await setup(t, { respond: (_, attempt) => attempt === 1 ? { status: 413, raw: 'too large' } : undefined });
  const response = await bridge.post(body, '/v1/chat/completions');
  assert.equal(response.status, 200); await response.json();
  assert.equal(bridge.requests.length, 2);
  assert.ok(bridge.requests[0].bytes.equals(bridge.requests[1].decoded));
});

test('413 for a tiny request that cannot be reduced is returned once without gzip overhead', async t => {
  const bridge = await setup(t, { respond: () => ({ status: 413, raw: 'too large' }) });
  const response = await bridge.post({});
  assert.equal(response.status, 413); assert.equal((await response.json()).error.recovery, 'not_smaller');
  assert.equal(bridge.requests.length, 1);
});

test('a provider decoded-size limit produces a useful 413 after exactly one gzip retry', async t => {
  const bridge = await setup(t, { respond: () => ({ status: 413, raw: 'PRIVATE UPSTREAM HTML', headers: { 'cf-ray': '0123456789abcdef-HKG' } }) });
  const response = await bridge.post(largeTextRequest());
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('x-tokenx-error-source'), 'upstream');
  const data = await response.json();
  assert.equal(data.error.code, 'request_body_too_large');
  assert.equal(data.error.limitBytes, null, 'the upstream limit is unknown');
  assert.equal(data.error.recovery, 'rejected');
  assert.ok(data.error.wireBytes < data.error.requestBytes);
  assert.equal(bridge.requests.length, 2); assert.equal(bridge.creditRecords.length, 0);
  assert.equal(bridge.codexCapabilities.models().length, 1, 'payload size does not revoke model access');
  assert.ok(!JSON.stringify(data).includes('PRIVATE') && !JSON.stringify(bridge.diagnostics.snapshot()).includes('PRIVATE'));
  assert.equal(bridge.diagnostics.snapshot().records[0].cfRay, '0123456789abcdef-HKG');
});

test('a provider refusing gzip returns the original payload problem without replaying the rejected body again', async t => {
  for (const rejection of [{ status: 415, raw: 'Unsupported Media Type' },
    { status: 400, body: { error: { message: 'Unsupported Content-Encoding: gzip' } } }]) {
    const bridge = await setup(t, { respond: (_, attempt) => attempt === 1 ? { status: 413, raw: 'large' } : rejection });
    const response = await bridge.post(largeTextRequest());
    assert.equal(response.status, 413); assert.equal((await response.json()).error.recovery, 'unsupported');
    assert.equal(bridge.requests.length, 2); assert.equal(bridge.creditRecords.length, 0);
  }
});

test('gzip recovery rechecks a credit limit changed after the first rejection', async t => {
  let preflights = 0;
  const bridge = await setup(t, { creditMode: true,
    preflight() { if (++preflights > 1) throw Object.assign(Error('credit_limit_reached'), { code: 'credit_limit_reached' }); },
    respond: () => ({ status: 413, raw: 'too large' }) });
  const response = await bridge.post(largeTextRequest());
  assert.equal(response.status, 429); assert.equal((await response.json()).error, 'credit_limit_reached');
  assert.equal(bridge.requests.length, 1); assert.equal(bridge.creditRecords.length, 0);
});

test('authentication, optional-parameter and payload retries stay bounded and preserve corrected bytes', async t => {
  const bridge = await setup(t, { models: [model('gpt-future')], respond: (_, attempt) => {
    if (attempt === 1) return { status: 401, body: { error: 'unauthorized' } };
    if (attempt === 2) return { status: 400, body: contextError };
    if (attempt === 3) return { status: 413, raw: 'too large' };
    return { status: 200, body: { output: [] } };
  } });
  const response = await bridge.post({ ...largeTextRequest(), model: 'gpt-future', reasoning: { context: 'all_turns' } });
  assert.equal(response.status, 200); await response.json();
  assert.equal(bridge.requests.length, 4);
  assert.ok(bridge.requests[2].bytes.equals(bridge.requests[3].decoded));
  assert.equal(bridge.requests[3].body.reasoning.context, 'current_turn');
});

test('a compatibility correction after gzip recovery recalculates both the compressed body and its length', async t => {
  const bridge = await setup(t, { models: [model('gpt-future')], respond: (_, attempt) =>
    attempt === 1 ? { status: 413, raw: 'too large' } : attempt === 2 ? { status: 400, body: contextError } : undefined });
  const response = await bridge.post({ ...largeTextRequest(), model: 'gpt-future', reasoning: { context: 'all_turns' } });
  assert.equal(response.status, 200); await response.json();
  assert.equal(bridge.requests.length, 3);
  const last = bridge.requests[2];
  assert.equal(last.headers['Content-Encoding'], 'gzip');
  assert.equal(last.headers['Content-Length'], last.bytes.length);
  assert.equal(last.body.reasoning.context, 'current_turn');
});

test('network failures and 500 responses never trigger a compressed inference replay', async t => {
  for (const options of [{ networkError: Object.assign(Error('timeout'), { code: 'ETIMEDOUT' }) },
    { respond: () => ({ status: 500, body: { error: 'temporary problem' } }) }]) {
    const bridge = await setup(t, options), response = await bridge.post(largeTextRequest());
    assert.ok(response.status >= 500); await response.text();
    assert.equal(bridge.requests.length, 1);
    assert.equal(bridge.requests[0].headers['Content-Encoding'], undefined);
  }
});

test('incoming gzip is bounded and decoded before normal JSON forwarding', async t => {
  const bridge = await setup(t), body = { model: 'gpt-5-mini', input: '你好🙂'.repeat(50) };
  const bytes = gzipSync(Buffer.from(JSON.stringify(body)));
  const response = await bridge.postBytes(bytes, { 'content-encoding': 'gzip' });
  assert.equal(response.status, 200); await response.json();
  assert.deepEqual(bridge.requests[0].body, body);
  assert.equal(bridge.requests[0].headers['Content-Encoding'], undefined);
  assert.equal(bridge.requests[0].headers['Content-Length'], bridge.requests[0].bytes.length);
  assert.equal(bridge.diagnostics.snapshot().records[0].receivedBytes, bytes.length);
});

test('local memory limit and gzip expansion limit report local 413 without forwarding', async t => {
  const bridge = await setup(t, { maxRequestBytes: 4096 });
  for (const response of [await bridge.post(largeTextRequest()),
    await bridge.postBytes(gzipSync(Buffer.from(JSON.stringify(largeTextRequest()))), { 'content-encoding': 'gzip' })]) {
    assert.equal(response.status, 413);
    assert.equal(response.headers.get('x-tokenx-error-source'), 'local');
    assert.equal((await response.json()).error.limitBytes, 4096);
  }
  assert.equal(bridge.requests.length, 0);
});

test('unreadable compression and oversized upstream error bodies are bounded and do not replay', async t => {
  const bridge = await setup(t, { respond: () => ({ status: 400, raw: 'x'.repeat(payload.MAX_ERROR_BYTES + 1) }) });
  const invalid = await bridge.postBytes(Buffer.from('not gzip'), { 'content-encoding': 'gzip' });
  assert.equal(invalid.status, 400); assert.equal((await invalid.json()).error.code, 'invalid_compressed_request');
  const unsupported = await bridge.postBytes(Buffer.from('{}'), { 'content-encoding': 'unknown' });
  assert.equal(unsupported.status, 415); await unsupported.json();
  assert.equal(bridge.requests.length, 0);
  const response = await bridge.post(largeTextRequest());
  assert.equal(response.status, 502); assert.equal((await response.json()).error.code, 'upstream_error_too_large');
  assert.equal(bridge.requests.length, 1);
});
