const { imageEndpointForPath, resolveCodexImageRequest } = require("./codex-image-generation");
const { normalizeUsage, sanitizeRecord } = require("./ai-credit-usage");

const DEFAULT_REQUEST_MAX_BYTES = 128 * 1024 * 1024;
const DEFAULT_RESPONSE_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

function sendJson(res, status, error, headers = {}) {
  if (res.destroyed || res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify({ error }));
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": bytes.length,
    ...headers,
  });
  res.end(bytes);
}

function publicError(code, message, param = null) {
  return { type: "invalid_request_error", code, param, message };
}

const SESSION_CHANGED = "The connected account or image bridge changed during the request.";
const ACCESS_STATUS = new Map([
  ["not_activated", 401], ["invalid_session", 401],
  ["license_disabled", 403], ["license_expired", 403], ["service_not_enabled", 403],
  ["daily_limit_reached", 429], ["credit_limit_reached", 429],
  ["model_pricing_unavailable", 400], ["unsupported_credit_request", 400],
  ["credit_usage_unavailable", 503], ["credit_verification_unavailable", 503],
  ["verification_timeout", 503], ["verification_unavailable", 503], ["usage_unavailable", 503],
]);

function sendAccessError(res, error) {
  const status = ACCESS_STATUS.get(error?.code);
  if (!status) return false;
  sendJson(res, status, publicError(error.code, "TokenX could not authorize this image request."));
  return true;
}

function collectRequest(req, maxBytes, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onAborted);
      signal.removeEventListener("abort", onCancel);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      error ? reject(error) : resolve(value);
    };
    const onData = chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error("Image request exceeds limit");
        error.code = "request_too_large";
        // Drain any remaining client bytes without retaining them so a local
        // oversized request cannot keep growing bridge memory.
        req.resume();
        finish(error);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks));
    const onError = error => finish(error);
    const onAborted = () => finish(new Error("Image request interrupted"));
    const onCancel = () => { req.resume(); finish(signal.reason); };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    signal.addEventListener("abort", onCancel, { once: true });
  });
}

// Catalog and auth refresh can be shared with other callers. Release this
// request on cancellation while allowing a shared refresh to finish.
function untilCancelled(pending, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(pending).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function responseHeaders(headers, length) {
  const source = headers || {};
  return {
    "Content-Type": source["content-type"] || "application/json",
    "Content-Length": length,
    ...(source["retry-after"] && { "Retry-After": source["retry-after"] }),
    ...(source["x-codex-imagegen-request-id"] && {
      "X-Codex-Imagegen-Request-Id": source["x-codex-imagegen-request-id"],
    }),
  };
}

function reportImageUsage(report, model, bytes, clock) {
  // The buffer has already passed the image response size limit. Images API
  // counters sit beside data[], which can contain many MiB of base64.
  let usage;
  if (bytes) {
    try { usage = JSON.parse(bytes.toString("utf8"))?.usage; } catch {}
  }
  try { report(sanitizeRecord({ model, ...normalizeUsage(usage, { image: true }) }, clock)); } catch {}
}

function createCodexImageGateway({ active, models, request, token, invalidateToken,
  isAuthFailure, hostname, requestMaxBytes = DEFAULT_REQUEST_MAX_BYTES,
  responseMaxBytes = DEFAULT_RESPONSE_MAX_BYTES, timeoutMs = DEFAULT_TIMEOUT_MS,
  activeRequests, captureUsage, clock, onRoute = () => {} }) {
  return async function codexImageGateway(req, res) {
    const endpoint = imageEndpointForPath(req.url);
    if (!endpoint) {
      sendJson(res, 404, publicError("not_found", "Image endpoint not found."));
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, publicError("method_not_allowed", "Image endpoints require POST."),
        { Allow: "POST" });
      return;
    }
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (contentType.split(";", 1)[0].trim() !== "application/json") {
      sendJson(res, 415, publicError("unsupported_media_type",
        "Codex image requests must use application/json."));
      return;
    }

    const session = active();
    if (!session) {
      sendJson(res, 401, publicError("image_gateway_inactive", "Codex image generation is not active."));
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const sessionCurrent = () => !signal.aborted && active() === session;
    const changed = () => Object.assign(new Error(SESSION_CHANGED), { code: "image_session_changed" });
    const abort = (status, error) => {
      if (signal.aborted) return;
      controller.abort(error);
      sendJson(res, status, publicError(error.code, error.message));
    };
    const operation = { destroy: () => abort(409, changed()) };
    const timer = setTimeout(() => abort(504, Object.assign(new Error("Image generation timed out."), {
      code: "image_request_timeout",
    })), timeoutMs);
    activeRequests?.add(operation);
    const release = () => { clearTimeout(timer); activeRequests?.delete(operation); };
    res.once("finish", release);
    res.once("close", () => {
      release();
      if (!res.writableEnded) controller.abort(Object.assign(new Error("Client closed"), { code: "client_closed" }));
    });

    let clientBytes;
    try {
      clientBytes = await collectRequest(req, requestMaxBytes, signal);
    } catch (error) {
      if (error.code === "request_too_large") {
        sendJson(res, 413, publicError("request_too_large", "Image request exceeds the local size limit."));
      } else if (!signal.aborted) {
        sendJson(res, 400, publicError("invalid_request_body", "Unable to read the image request."));
      }
      return;
    }
    if (signal.aborted) return;
    if (!sessionCurrent()) {
      operation.destroy();
      return;
    }

    let body;
    try {
      body = JSON.parse(clientBytes.toString("utf8"));
    } catch {
      sendJson(res, 400, publicError("invalid_request_body", "Image request body must be valid JSON."));
      return;
    }

    let catalog;
    try {
      catalog = await untilCancelled(models(), signal);
    } catch (error) {
      if (signal.aborted) return;
      if (!sessionCurrent()) operation.destroy();
      else if (!sendAccessError(res, error)) sendJson(res, 503, publicError("image_catalog_unavailable",
        "Unable to read image availability for the current Copilot account."));
      return;
    }
    if (!sessionCurrent()) {
      operation.destroy();
      return;
    }

    const resolved = resolveCodexImageRequest(endpoint, body, catalog);
    if (resolved.error) {
      sendJson(res, 400, resolved.error);
      return;
    }
    let upstreamBytes;
    try { upstreamBytes = Buffer.from(JSON.stringify(resolved.body)); }
    catch {
      sendJson(res, 400, publicError("invalid_request_body", "Unable to serialize the image request."));
      return;
    }
    for (const change of resolved.changes) {
      try { onRoute(change); } catch {}
    }

    const model = resolved.imageModel.id;
    const once = async () => {
      if (!sessionCurrent()) throw changed();
      const bearer = await untilCancelled(token(model), signal);
      if (!sessionCurrent()) throw changed();
      const reportUsage = captureUsage?.(model);

      return new Promise((resolve, reject) => {
        let settled = false, outgoing = null, incoming = null;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          // A 2xx means Copilot accepted the inference. If completion bytes
          // are lost, record unknown counters against the captured identity.
          if (reportUsage && incoming?.statusCode >= 200 && incoming.statusCode < 300) {
            reportImageUsage(reportUsage, model, value?.body, clock);
          }
          if (error) {
            try { outgoing?.destroy(); } catch {}
            try { incoming?.destroy(); } catch {}
            reject(error);
          } else resolve(value);
        };
        const onAbort = () => finish(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve().then(async () => {
          if (!sessionCurrent()) throw changed();
          const turnId = req.headers["x-codex-image-turn-id"];
          outgoing = await request({
            hostname,
            path: endpoint,
            method: "POST",
            headers: {
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
              "Content-Length": upstreamBytes.length,
              Accept: "application/json",
              "Editor-Version": "vscode/1.110.1",
              "Editor-Plugin-Version": "copilot-chat/0.38.2",
              "User-Agent": "GitHubCopilotChat/0.38.2",
              "Copilot-Integration-Id": "vscode-chat",
              "X-GitHub-Api-Version": "2025-10-01",
              ...(typeof turnId === "string" && turnId ? { "X-Codex-Image-Turn-Id": turnId } : {}),
            },
          }, response => {
            incoming = response;
            response.on("error", finish);
            if (settled || !sessionCurrent()) {
              response.destroy();
              finish(changed());
              return;
            }
            const chunks = [];
            let size = 0;
            response.on("data", chunk => {
              if (!sessionCurrent()) {
                finish(changed());
                return;
              }
              size += chunk.length;
              if (size > responseMaxBytes) {
                finish(Object.assign(new Error("Image response exceeds limit"), {
                  code: "image_response_too_large",
                }));
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => finish(null, {
              status: response.statusCode,
              headers: response.headers,
              body: Buffer.concat(chunks),
              bearer,
            }));
            response.on("aborted", () => finish(new Error("Image response interrupted")));
            response.on("close", () => finish(new Error("Image response interrupted")));
          });
          outgoing.on("error", finish);
          // A proxy tunnel may finish connecting after cancellation or timeout.
          if (settled || !sessionCurrent()) {
            outgoing.destroy();
            finish(changed());
            return;
          }
          outgoing.end(upstreamBytes);
        }).catch(finish);
      });
    };

    let result;
    try {
      result = await once();
      if (!sessionCurrent()) throw changed();
      const authRejected = result.status === 401 ||
        (result.status === 400 && isAuthFailure(result.body.toString("utf8")));
      if (authRejected) {
        invalidateToken(result.bearer);
        result = await once();
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!sessionCurrent() || ["image_session_changed", "operation_cancelled"].includes(error.code)) {
        operation.destroy();
      } else if (error.code === "image_response_too_large") {
        sendJson(res, 502, publicError("image_response_too_large",
          "The image response exceeded the local size limit."));
      } else if (!sendAccessError(res, error)) {
        sendJson(res, 502, publicError("image_gateway_error", "Unable to complete image generation."));
      }
      return;
    }

    if (signal.aborted) return;
    if (!sessionCurrent()) {
      operation.destroy();
      return;
    }
    if (result.status === 401 ||
        (result.status === 400 && isAuthFailure(result.body.toString("utf8")))) {
      // The one replay is the hard bound. Leave a second rejected token
      // invalidated so the next independent request mints a fresh credential.
      invalidateToken(result.bearer);
    }
    if (res.destroyed || res.writableEnded) return;
    const headers = responseHeaders(result.headers, result.body.length);
    if (result.status >= 200 && result.status < 300) headers["X-TokenX-Image-Model"] = model;
    res.writeHead(result.status || 502, headers);
    res.end(result.body);
  };
}

module.exports = {
  DEFAULT_REQUEST_MAX_BYTES,
  DEFAULT_RESPONSE_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  createCodexImageGateway,
};
