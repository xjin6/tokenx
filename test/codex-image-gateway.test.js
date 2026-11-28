const assert = require("node:assert/strict");
const http = require("node:http");
const { PassThrough, Readable, Writable } = require("node:stream");
const test = require("node:test");
const { createCodexImageGateway } = require("../src/codex-image-gateway");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function imageModel(id = "gpt-image-2.5-flare") {
  return {
    id,
    vendor: "Experimental",
    model_picker_enabled: false,
    policy: { state: "enabled" },
    supported_endpoints: ["/v1/images/generations", "/v1/images/edits"],
    capabilities: { type: "image", family: id, limits: { max_prompt_tokens: 32000 }, supports: {} },
  };
}

async function harness(t, options = {}) {
  const state = { session: "account-a/1", token: 0, modelReads: 0, invalidations: [] };
  const calls = [];
  const streams = [];
  const request = async (requestOptions, receive) => {
    const chunks = [];
    const outgoing = new Writable({
      write(chunk, encoding, done) { chunks.push(chunk); done(); },
      final(done) {
        const call = { ...requestOptions, body: Buffer.concat(chunks), outgoing };
        calls.push(call);
        const reply = options.reply?.(calls.length, call, state) || {
          status: 200,
          body: Buffer.from('{"data":[{"b64_json":"fixture"}]}'),
          headers: { "content-type": "application/json" },
        };
        if (reply.manual) {
          const incoming = new PassThrough();
          incoming.statusCode = reply.status || 200;
          incoming.headers = reply.headers || { "content-type": "application/json" };
          streams.push(incoming);
          receive(incoming);
          reply.start?.(incoming, state);
        } else {
          const parts = reply.parts || [Buffer.from(reply.body || "")];
          const incoming = Readable.from(parts);
          incoming.statusCode = reply.status;
          incoming.headers = reply.headers || { "content-type": "application/json" };
          streams.push(incoming);
          receive(incoming);
        }
        done();
      },
    });
    return outgoing;
  };
  const gateway = createCodexImageGateway({
    hostname: "mock.invalid",
    active: () => state.session,
    models: async () => {
      state.modelReads++;
      if (options.onModels) return options.onModels(state);
      return options.models || [imageModel()];
    },
    token: async model => {
      if (options.onToken) await options.onToken(state, model);
      return `token-${state.token}`;
    },
    invalidateToken: rejected => { state.invalidations.push(rejected); state.token++; },
    isAuthFailure: body => /expired token/i.test(body),
    request: options.request || request,
    requestMaxBytes: options.requestMaxBytes,
    responseMaxBytes: options.responseMaxBytes,
    timeoutMs: options.timeoutMs || 1000,
    activeRequests: options.activeRequests,
    captureUsage: options.captureUsage,
    clock: () => 1234567890,
  });
  const server = http.createServer((req, res) => gateway(req, res));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { base, calls, gateway, post, state, streams };
}

test("routes the native image alias with isolated auth and preserves response bytes and headers", async t => {
  const raw = Buffer.from('{ "data": [ { "b64_json": "opaque" } ], "created": 1 }');
  const h = await harness(t, { reply: () => ({ status: 200, body: raw, headers: {
    "content-type": "application/json; charset=utf-8",
    "retry-after": "7",
    "x-codex-imagegen-request-id": "image-request-fixture",
    "x-tokenx-image-model": "spoofed-by-upstream",
  } }) });
  const response = await h.post("/v1/images/generations", {
    model: "gpt-image-2", prompt: "fixture", quality: "auto", size: "auto",
    background: "transparent", future: { keep: true },
  }, { authorization: "Bearer native-chatgpt-secret", "x-codex-image-turn-id": "turn-fixture" });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), raw);
  assert.equal(response.headers.get("retry-after"), "7");
  assert.equal(response.headers.get("x-codex-imagegen-request-id"), "image-request-fixture");
  assert.equal(response.headers.get("x-tokenx-image-model"), "gpt-image-2.5-flare");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].path, "/v1/images/generations");
  assert.equal(h.calls[0].headers.Authorization, "Bearer token-0");
  assert.equal(h.calls[0].headers["X-Codex-Image-Turn-Id"], "turn-fixture");
  assert.ok(!JSON.stringify(h.calls[0].headers).includes("native-chatgpt-secret"));
  const sent = JSON.parse(h.calls[0].body);
  assert.deepEqual(sent, {
    model: "gpt-image-2.5-flare", prompt: "fixture", quality: "auto", size: "auto",
    background: "transparent", future: { keep: true },
  });
  assert.equal(h.calls[0].headers["Content-Length"], h.calls[0].body.length);
});

test("preserves Codex JSON edit image references while changing only the model", async t => {
  const h = await harness(t);
  const body = {
    model: "gpt-image-2", prompt: "add a hat", quality: "auto", size: "auto",
    images: [{ image_url: "data:image/png;base64,Zm9v" }, { file_id: "file-image" }],
  };
  assert.equal((await h.post("/images/edits?client=codex", body)).status, 200);
  assert.deepEqual(JSON.parse(h.calls[0].body), { ...body, model: "gpt-image-2.5-flare" });
  assert.equal(h.calls[0].path, "/v1/images/edits");
});

test("bounds request and response memory before forwarding bytes", async t => {
  const requestLimited = await harness(t, { requestMaxBytes: 16 });
  const tooLarge = await requestLimited.post("/v1/images/generations", {
    model: "gpt-image-2", prompt: "x".repeat(64),
  });
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).error.code, "request_too_large");
  assert.equal(requestLimited.state.modelReads, 0);
  assert.equal(requestLimited.calls.length, 0);

  const responseLimited = await harness(t, { responseMaxBytes: 4,
    reply: () => ({ status: 200, body: "12345" }) });
  const tooLargeResponse = await responseLimited.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture" });
  assert.equal(tooLargeResponse.status, 502);
  assert.equal((await tooLargeResponse.json()).error.code, "image_response_too_large");
});

test("accepts only JSON POST requests on the dedicated image endpoints", async t => {
  const h = await harness(t);
  const get = await fetch(h.base + "/v1/images/generations");
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  const text = await fetch(h.base + "/v1/images/generations", {
    method: "POST", headers: { "content-type": "text/plain" }, body: "fixture",
  });
  assert.equal(text.status, 415);
  const jsonp = await h.post("/v1/images/generations", { model: "gpt-image-2" },
    { "content-type": "application/jsonp" });
  assert.equal(jsonp.status, 415);
  const malformed = await h.post("/v1/images/generations", "{invalid");
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "invalid_request_body");
  assert.equal(h.state.modelReads, 0);
  assert.equal(h.calls.length, 0);
});

test("retries only authentication failures once with a newly issued token", async t => {
  for (const first of [
    { status: 401, body: '{"error":"unauthorized"}' },
    { status: 400, body: '{"error":"expired token"}' },
  ]) {
    const h = await harness(t, { reply: attempt => attempt === 1 ? first : {
      status: 200, body: '{"data":[{"b64_json":"ok"}]}',
    } });
    const response = await h.post("/v1/images/generations",
      { model: "gpt-image-2", prompt: "fixture" });
    assert.equal(response.status, 200);
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[0].headers.Authorization, "Bearer token-0");
    assert.equal(h.calls[1].headers.Authorization, "Bearer token-1");
    assert.deepEqual(h.state.invalidations, ["token-0"]);
  }

  const nonAuth = await harness(t, { reply: () => ({
    status: 400, body: '{"error":{"code":"invalid_value"}}',
    headers: { "content-type": "application/json" },
  }) });
  const rejected = await nonAuth.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture", quality: "invalid" });
  assert.equal(rejected.status, 400);
  assert.equal(nonAuth.calls.length, 1);
  assert.deepEqual(nonAuth.state.invalidations, []);
  assert.deepEqual(await rejected.json(), { error: { code: "invalid_value" } });

  const stillExpired = await harness(t, { reply: () => ({
    status: 400, body: '{"error":"expired token"}',
    headers: { "content-type": "application/json" },
  }) });
  const twiceRejected = await stillExpired.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture" });
  assert.equal(twiceRejected.status, 400);
  assert.equal(stillExpired.calls.length, 2, "authentication retry remains bounded to one replay");
  assert.deepEqual(stillExpired.state.invalidations, ["token-0", "token-1"],
    "the final rejected credential is not cached for the next request");
});

test("account changes before transport or during the response cannot return old image bytes", async t => {
  const before = await harness(t, { onToken: async state => { state.session = "account-b/2"; } });
  const early = await before.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture" });
  assert.equal(early.status, 409);
  assert.equal((await early.json()).error.code, "image_session_changed");
  assert.equal(before.calls.length, 0);

  const during = await harness(t, { reply: () => ({
    status: 200, manual: true,
    start(stream, state) {
      stream.write('{"data":[{"b64_json":"old');
      setTimeout(() => {
        state.session = "account-b/2";
        stream.end('-account"}]}');
      }, 5);
    },
  }) });
  const stale = await during.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture" });
  assert.equal(stale.status, 409);
  const payload = await stale.text();
  assert.match(payload, /image_session_changed/);
  assert.doesNotMatch(payload, /old-account/);
});

test("unknown models and unavailable image capability fail locally without upstream traffic", async t => {
  const h = await harness(t);
  const unknown = await h.post("/v1/images/generations",
    { model: "gpt-image-unavailable", prompt: "fixture" });
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error.code, "model_not_supported");
  assert.equal(h.calls.length, 0);

  const unavailable = await harness(t, { models: [] });
  const missing = await unavailable.post("/v1/images/generations",
    { model: "gpt-image-2", prompt: "fixture" });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error.code, "image_generation_unavailable");
  assert.equal(unavailable.calls.length, 0);
});

test("client disconnect destroys an in-flight image response", async t => {
  const h = await harness(t, { reply: () => ({ status: 200, manual: true }) });
  const request = http.request(h.base + "/v1/images/generations", {
    method: "POST", headers: { "content-type": "application/json" },
  });
  request.on("error", () => {});
  request.end(JSON.stringify({ model: "gpt-image-2", prompt: "fixture" }));
  for (let count = 0; count < 50 && !h.streams.length; count++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(h.streams.length, 1);
  request.destroy();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(h.streams[0].destroyed, true);
});

test("per-attempt credit checks use the actual image model; only the final success reports sanitized usage", async t => {
  const model = "gpt-image-2.5-flare";
  const checked = [], records = [];
  // Image replies routinely exceed the 1 MiB event limit used by chat SSE.
  const payload = JSON.stringify({
    model: "different-model-in-response",
    data: [{ b64_json: "A".repeat(2 * 1024 * 1024), revised_prompt: "private revised prompt" }],
    usage: { input_tokens: 120, output_tokens: 72, total_tokens: 192,
      input_tokens_details: { image_tokens: 80, text_tokens: 40, cached_tokens: 30,
        cached_tokens_details: { image_tokens: 20, text_tokens: 10 } } },
  });
  const h = await harness(t, {
    onToken(state, target) { checked.push(target); },
    captureUsage: () => record => records.push(record),
    reply: attempt => attempt === 1 ? { status: 401, body: '{"usage":{"input_tokens":999}}' }
      : { status: 200, body: payload },
  });
  const response = await h.post("/images/edits", { model: "gpt-image-2", prompt: "private input",
    images: [{ image_url: "data:image/png;base64,reference" }] });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), payload);
  assert.deepEqual(checked, [model, model]);
  assert.deepEqual(records, [{ model, inputTokens: 120, outputTokens: 72,
    cachedInputTokens: 30, cacheWriteTokens: null, imageInputTokens: 80, cachedImageInputTokens: 20,
    completedAt: 1234567890 }]);
});

test("missing or malformed usage still reports a successful request with unknown counters", async t => {
  const records = [];
  const h = await harness(t, {
    captureUsage: () => record => records.push(record),
    reply: attempt => ({ status: 200, body: attempt === 1 ? '{"data":[]}' : '{invalid' }),
  });
  for (const body of ['{"data":[]}', '{invalid']) {
    const response = await h.post("/images/generations", { model: "gpt-image-2" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
  }
  assert.equal(records.length, 2);
  for (const record of records) {
    assert.deepEqual(record, { model: "gpt-image-2.5-flare", completedAt: 1234567890,
      inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteTokens: null,
      imageInputTokens: null, cachedImageInputTokens: null });
  }
});

test("entitlement and quota failures deny transport and cannot leak raw verifier errors", async t => {
  for (const [code, status] of [["service_not_enabled", 403], ["model_pricing_unavailable", 400],
    ["credit_limit_reached", 429], ["credit_usage_unavailable", 503]]) {
    const records = [], checked = [];
    const h = await harness(t, { onToken(state, model) {
      checked.push(model);
      throw Object.assign(new Error("private verification details"), { code });
    }, captureUsage: () => record => records.push(record) });
    const response = await h.post("/images/generations", { model: "gpt-image-2" });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("x-tokenx-image-model"), null);
    const payload = await response.json();
    assert.equal(payload.error.code, code);
    assert.doesNotMatch(JSON.stringify(payload), /private verification details/);
    assert.deepEqual(checked, ["gpt-image-2.5-flare"]);
    assert.equal(records.length, 0);
    assert.equal(h.calls.length, 0);
  }
});

test("an auth replay must still pass access checks before a second upload", async t => {
  const records = [];
  const h = await harness(t, {
    onToken(state) { if (state.token) throw Object.assign(Error(), { code: "credit_limit_reached" }); },
    reply: () => ({ status: 401, body: "expired" }),
    captureUsage: () => record => records.push(record),
  });
  const response = await h.post("/images/generations", { model: "gpt-image-2" });
  assert.equal(response.status, 429);
  assert.equal(h.calls.length, 1);
  assert.equal(records.length, 0);
});

test("entitlement revocation cancels a quiet response before any more bytes arrive", async t => {
  const activeRequests = new Set(), started = deferred(), records = [];
  const h = await harness(t, {
    activeRequests, captureUsage: () => record => records.push(record),
    reply: () => ({ status: 200, manual: true, start(stream) {
      stream.write('{"data":[{"b64_json":"old-account-secret');
      started.resolve();
    } }),
  });
  const pending = h.post("/images/edits", { model: "gpt-image-2" });
  await started.promise;
  assert.equal(activeRequests.size, 1);
  for (const operation of activeRequests) operation.destroy();
  const response = await pending;
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "image_session_changed");
  assert.ok(h.streams[0].destroyed);
  assert.equal(activeRequests.size, 0);
  assert.equal(records.length, 1, "the accepted upstream inference is recorded against its original identity");
  assert.equal(records[0].model, "gpt-image-2.5-flare");
  assert.equal(records[0].outputTokens, null);
});

test("cancellation during catalog or auth lookups releases the request and a late grant never uploads", async t => {
  for (const key of ["onModels", "onToken"]) {
    const activeRequests = new Set(), pending = deferred(), started = deferred();
    const h = await harness(t, { activeRequests, [key]: () => {
      started.resolve();
      return pending.promise;
    } });
    const waiting = h.post("/images/generations", { model: "gpt-image-2" });
    await started.promise;
    assert.equal(activeRequests.size, 1);
    for (const operation of activeRequests) operation.destroy();
    const response = await waiting;
    assert.equal(response.status, 409);
    assert.equal(activeRequests.size, 0);
    pending.resolve([imageModel()]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 0);
  }
});

test("the full request deadline includes catalog, token and transport setup", async t => {
  for (const key of ["onModels", "onToken", "request"]) {
    const activeRequests = new Set(), late = deferred();
    let uploaded = false;
    const h = await harness(t, { activeRequests, timeoutMs: 20, [key]: () => late.promise });
    const response = await h.post("/images/generations", { model: "gpt-image-2" });
    assert.equal(response.status, 504);
    assert.equal((await response.json()).error.code, "image_request_timeout");
    const outgoing = new Writable({ write(chunk, encoding, done) { uploaded = true; done(); } });
    late.resolve(key === "request" ? outgoing : [imageModel()]);
    await new Promise(resolve => setImmediate(resolve));
    if (key === "request") assert.ok(outgoing.destroyed);
    assert.equal(uploaded, false);
    assert.equal(activeRequests.size, 0);
    assert.equal(h.calls.length, 0);
  }
});

test("a client disconnect while the proxy connects destroys late streams without an upload or charge", async t => {
  const activeRequests = new Set(), started = deferred(), late = deferred(), records = [];
  let uploaded = false;
  const h = await harness(t, {
    activeRequests, captureUsage: () => record => records.push(record),
    request(options, receive) { started.resolve(receive); return late.promise; },
  });
  const controller = new AbortController();
  const pending = fetch(h.base + "/images/generations", {
    method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
    body: '{"model":"gpt-image-2"}',
  });
  const receive = await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  for (let count = 0; count < 50 && activeRequests.size; count++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(activeRequests.size, 0);
  const outgoing = new Writable({ write(chunk, encoding, done) { uploaded = true; done(); } });
  late.resolve(outgoing);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(outgoing.destroyed);
  assert.equal(uploaded, false);
  const incoming = new PassThrough();
  incoming.statusCode = 200;
  receive(incoming);
  assert.ok(incoming.destroyed);
  assert.equal(records.length, 0);
});
