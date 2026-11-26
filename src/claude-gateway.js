const { timingSafeEqual } = require("node:crypto");
const { resolveClaudeRoute, listClaudeModels } = require("./claude-routes");
const { translateRequest } = require("./claude-input");
const { translateResponse, createStreamTranslator } = require("./claude-output");
const { planWebSearch, runWebSearch, webSearchEvents, modelLacksSearch } = require("./claude-web-search");
const { MAX_REQUEST_BYTES, MAX_ERROR_BYTES, readProxyBody } = require("./proxy-payload");
const { observeClaudeUsage } = require("./claude-billing");

function estimateInputTokens(body) {
  let chars = 0;
  if (typeof body.system === "string") chars += body.system.length;
  else if (Array.isArray(body.system)) chars += body.system.reduce((n, b) => n + (b.text || "").length, 0);
  if (Array.isArray(body.tools)) {
    for (const t of body.tools) {
      chars += (t.name || "").length + (t.description || "").length;
      if (t.input_schema) chars += JSON.stringify(t.input_schema).length;
    }
  }
  for (const m of body.messages || []) {
    if (typeof m.content === "string") chars += m.content.length;
    else for (const b of m.content || []) {
      if (b.type === "text") chars += (b.text || "").length;
      else if (b.type === "image") chars += 4000;
      else if (b.type === "tool_use") chars += JSON.stringify(b.input || {}).length + (b.name || "").length;
      else if (b.type === "tool_result") chars += (typeof b.content === "string" ? b.content : JSON.stringify(b.content || "")).length;
    }
  }
  return Math.max(1, Math.ceil(chars / 2.5));
}

function statusError(status, message) {
  return Object.assign(new Error(message), { status });
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function errorBody(status, message) {
  const types = { 400: "invalid_request_error", 401: "authentication_error", 403: "permission_error",
    404: "not_found_error", 413: "request_too_large", 429: "rate_limit_error", 529: "overloaded_error" };
  return { type: "error", error: { type: types[status] || "api_error", message } };
}

function validToken(headers, token) {
  const provided = /^Bearer ([^\s]+)$/i.exec(headers.authorization || "")?.[1] || headers["x-api-key"];
  if (!token || typeof provided !== "string") return false;
  const key = Buffer.from(token);
  const other = Buffer.from(provided);
  return key.length === other.length && timingSafeEqual(key, other);
}

async function readBody(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw statusError(502, "The model service response exceeded the local limit");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Catalog discovery and inference use the same TokenX identity. Only configure
// an integration ID if the provider has granted it for this application.
function createClaudeProviderHeaders({ version, integrationId } = {}) {
  if (integrationId != null && integrationId !== "tokenx") throw new Error("Expected a TokenX integration ID");
  const label = typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? "TokenX/" + version : "TokenX";
  return { "User-Agent": label, "X-GitHub-Api-Version": "2025-10-01",
    ...(integrationId && { "Copilot-Integration-Id": integrationId }) };
}

function requestHeaders(bearer, route, body, clientHeaders, stream, providerHeaders) {
  const headers = {
    "Content-Type": "application/json", Authorization: "Bearer " + bearer,
    ...providerHeaders, "X-Initiator": "user",
    Accept: stream ? "text/event-stream" : "application/json",
  };
  if (body.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === "image" ||
    (b.type === "tool_result" && Array.isArray(b.content) && b.content.some(p => p.type === "image"))))) {
    headers["Copilot-Vision-Request"] = "true";
  }
  if (route.format === "messages") {
    headers["anthropic-version"] = clientHeaders["anthropic-version"] || "2023-06-01";
    if (clientHeaders["anthropic-beta"]) headers["anthropic-beta"] = clientHeaders["anthropic-beta"];
  }
  return headers;
}

function openRequest(request, options, bytes, signal, validate, checkSession, activeRequests) {
  return new Promise((resolve, reject) => {
    const received = response => {
      if (signal.aborted) { response.destroy(); reject(statusError(401, "Claude bridge session changed")); return; }
      activeRequests.add(response);
      const done = () => activeRequests.delete(response);
      response.once("close", done);
      response.once("end", done);
      // Cover the brief gap from receipt until the consumer's iterator is installed.
      response.on("error", reject);
      resolve(response);
    };
    request(options, received).then(async outgoing => {
      const cancel = () => outgoing.destroy(new Error("Claude client disconnected"));
      outgoing.on("error", reject);
      activeRequests.add(outgoing);
      outgoing.once("close", () => {
        activeRequests.delete(outgoing);
        signal.removeEventListener("abort", cancel);
        reject(statusError(502, "Upstream connection closed before a response"));
      });
      if (signal.aborted) { cancel(); return; }
      signal.addEventListener("abort", cancel, { once: true });
      try {
        checkSession();
        await validate();
        checkSession();
        if (outgoing.destroyed || signal.aborted) throw statusError(401, "Claude bridge session changed");
        outgoing.end(bytes);
      } catch (error) { reject(error); outgoing.destroy(); }
    }).catch(reject);
  });
}

function waitForDrain(res) {
  if (!res.writableNeedDrain || res.destroyed) return;
  return new Promise(resolve => {
    const finish = () => { res.off("close", finish); res.off("drain", finish); resolve(); };
    res.once("drain", finish);
    res.once("close", finish);
  });
}

function createClaudeGateway({ active, gatewayToken, routes, request, token, invalidateToken, isAuthFailure,
  beforeSend, reporter, clock = () => Date.now() / 1000, activeRequests = new Set(), providerIdentity }) {
  const providerHeaders = createClaudeProviderHeaders(providerIdentity);
  if (typeof beforeSend !== "function" || !reporter?.capture || !reporter?.record) {
    throw new Error("Claude gateway requires activation and usage accounting");
  }
  return async (req, res) => {
    const session = active();
    const abort = new AbortController();
    let incoming, translator, usage;
    res.once("close", () => {
      if (res.writableEnded) return;
      abort.abort();
      incoming?.destroy();
    });
    const checkSession = () => {
      if (abort.signal.aborted || active() !== session) throw statusError(401, "Claude bridge session changed");
    };
    try {
      if (!session) throw statusError(401, "Claude bridge not active");
      const port = req.socket.localPort, host = req.headers.host;
      const local = host === "localhost:" + port || host === "127.0.0.1:" + port;
      if (!local || (req.headers.origin && req.headers.origin !== "http://" + host) || req.headers["sec-fetch-site"] === "cross-site") {
        throw statusError(403, "Invalid local gateway origin");
      }
      if (!validToken(req.headers, gatewayToken())) throw statusError(401, "Invalid Claude gateway token");
      let path = req.url.split("?")[0];
      const desktop = path.startsWith("/claude-desktop/");
      if (desktop) path = path.slice("/claude-desktop".length);
      if (req.method === "GET" && path === "/v1/models") {
        const catalog = await routes();
        checkSession();
        json(res, 200, listClaudeModels(desktop ? catalog.slice(0, 200) : catalog, desktop));
        return;
      }
      if (req.method !== "POST" || !["/v1/messages", "/v1/messages/count_tokens"].includes(path)) {
        throw statusError(404, "Unknown Claude gateway endpoint");
      }
      let body;
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) throw statusError(415, "Expected application/json");
      const { bytes } = await readProxyBody(req);
      try { body = JSON.parse(bytes.toString("utf8")); } catch { throw statusError(400, "Invalid Messages JSON"); }
      checkSession();
      if (!Array.isArray(body?.messages)) throw statusError(400, "Expected a Messages request with a messages array");
      if (path.endsWith("/count_tokens")) {
        json(res, 200, { input_tokens: estimateInputTokens(body) });
        return;
      }
      if (typeof body.model !== "string" || !body.model.trim()) throw statusError(400, "Missing model");
      const catalog = await routes();
      checkSession();
      const route = resolveClaudeRoute(catalog, body.model);
      if (!route) throw statusError(404, catalog.length ? "Copilot model route is unavailable: " + body.model
        : "This Copilot account has no enabled chat model with streaming and tool calls");
      let refreshedToken = false;
      async function forward(target, payload) {
        const bytes = Buffer.from(JSON.stringify(payload));
        if (bytes.length > MAX_REQUEST_BYTES) throw statusError(413, "Translated request exceeds the local size limit");
        for (;;) {
          checkSession();
          const validate = await beforeSend(target.model.id);
          if (typeof validate !== "function") throw statusError(503, "Claude gateway authorization unavailable");
          checkSession();
          const bearer = await token();
          checkSession();
          const headers = requestHeaders(bearer, target, body, req.headers, payload.stream, providerHeaders);
          headers["Content-Length"] = bytes.length;
          const identity = reporter.capture();
          if (!identity) throw statusError(403, "The activation does not have a reporting identity");
          incoming = await openRequest(request, { hostname: "api.githubcopilot.com", path: target.path, method: "POST", headers },
            bytes, abort.signal, validate, checkSession, activeRequests);
          if (incoming.statusCode === 200) {
            usage = observeClaudeUsage({ route: target, stream: payload.stream, headers: incoming.headers, reporter, identity, clock });
            checkSession();
            return;
          }
          checkSession();
          const status = incoming.statusCode || 502;
          const raw = (await readBody(incoming, MAX_ERROR_BYTES)).replaceAll(bearer, "[redacted]");
          checkSession();
          if (status === 401 || (status === 400 && isAuthFailure(raw))) {
            invalidateToken(bearer);
            if (!refreshedToken) {
              refreshedToken = true;
              continue;
            }
          }
          let detail, parameter;
          try {
            const parsed = JSON.parse(raw);
            detail = parsed.error?.message || parsed.message;
            parameter = parsed.error?.param;
          } catch {}
          throw Object.assign(statusError(status, detail || raw || "Copilot returned HTTP " + status), { upstreamParameter: parameter });
        }
      }
      async function readReply() {
        try {
          const upstream = JSON.parse(await readBody(incoming, MAX_REQUEST_BYTES));
          usage.json(upstream);
          checkSession();
          return upstream;
        } finally { usage?.finish(); }
      }
      let plan, payload;
      try {
        if (route.format !== "messages") plan = planWebSearch(body, route, catalog, req.headers);
        if (!plan) payload = translateRequest(route.format, body, route.model);
      } catch (error) { throw statusError(400, error.message); }
      if (!plan) {
        try { await forward(route, payload); }
        catch (error) {
          // Preserve native Anthropic events and signatures when Copilot can
          // run the tool directly. An explicit pre-response tool rejection is
          // the only native failure on which we try one Responses alternative.
          if (route.format !== "messages" || !modelLacksSearch(error)) throw error;
          try { plan = planWebSearch(body, route, catalog, req.headers); }
          catch { throw error; }
          if (!plan) throw error;
          plan.routes = plan.routes.slice(0, 1);
        }
      }
      if (plan) {
        const answer = await runWebSearch(plan, body, async (target, searchPayload) => {
          await forward(target, searchPayload);
          return readReply();
        });
        checkSession();
        if (body.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          res.end(webSearchEvents(answer));
        } else json(res, 200, answer);
        return;
      }
      if (!body.stream) {
        const upstream = await readReply();
        json(res, 200, route.format === "messages" ? upstream : translateResponse(route.format, upstream, body.model, route.model.id));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (route.format !== "messages") {
        translator = createStreamTranslator(route.format, body.model, chunk => res.write(chunk), estimateInputTokens(body), route.model.id);
      }
      for await (const chunk of incoming) {
        usage.write(chunk);
        if (res.destroyed) return;
        checkSession();
        if (translator) translator.feed(chunk);
        else res.write(chunk);
        if (res.writableNeedDrain) await waitForDrain(res);
      }
      checkSession();
      translator?.end();
      res.end();
    } catch (error) {
      incoming?.destroy();
      if (res.destroyed || res.writableEnded) return;
      const status = error.status || ({ service_not_enabled: 403, credit_limit_reached: 429, model_pricing_unavailable: 403,
        license_expired: 403, license_disabled: 403, credit_usage_unavailable: 503,
        verification_unavailable: 503, credit_verification_unavailable: 503 })[error.code] || 502;
      if (!res.headersSent) json(res, status, errorBody(status, error.message));
      else {
        if (translator) translator.fail(error);
        else res.write("event: error\ndata: " + JSON.stringify(errorBody(status, error.message)) + "\n\n");
        res.end();
      }
    } finally { usage?.finish(); }
  };
}

module.exports = { createClaudeGateway, createClaudeProviderHeaders };
