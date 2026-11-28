// A transport-only entry point. The existing Worker remains the sole authority
// for credentials, device binding, revocation and usage. No secrets live here.
export const ORIGIN = 'https://tokenx-licenses.tokenx-access-5934.workers.dev';
const MAX_BODY = 8192;
const SUPPORT_MAX_BODY = 16384;
const CREDIT_MAX_BODY = 65536;
const RECORD_MAX_BODY = 256 * 1024;
const RELEASE_MAX_BODY = 32768;
const MAX_RESPONSE = 2 * 1024 * 1024;
const TRANSIENT_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const STATIC_PATHS = new Set(['/admin', '/admin/', '/admin.js', '/admin.css', '/admin-support.js', '/admin-support.css', '/support', '/support/', '/support.html', '/support.js', '/support.css', '/support-embed.css', '/tokenx.svg', '/tokenx-wordmark.svg', '/tokenx-app-icon.png', '/site.webmanifest']);
const LICENSE_PATH = /^\/admin\/api\/licenses\/[a-f0-9-]{36}$/;
const ACTION_PATH = /^\/admin\/api\/licenses\/[a-f0-9-]{36}\/(disable|enable|replace|renew|store-code)$/;
const SUPPORT_TICKET = /^\/(support\/api|admin\/api\/support)\/tickets(?:\/TXS-[a-f0-9-]{36})?$/;
const SUPPORT_ACTION = /^\/support\/api\/tickets\/TXS-[a-f0-9-]{36}\/(messages|resolve|reopen|reset|withdraw)$/;
const ADMIN_SUPPORT_ACTION = /^\/admin\/api\/support\/tickets\/TXS-[a-f0-9-]{36}\/(messages|resolve|reopen|approve|decline)$/;
const ADMIN_LICENSE_RECORDS = /^\/admin\/api\/licenses\/[a-f0-9-]{36}\/records$/;
const ADMIN_RECORD = /^\/admin\/api\/records\/[a-f0-9-]{36}(?:\/markdown)?$/;

function allowed(method, path) {
  if (['GET', 'HEAD'].includes(method)) {
    return path === '/health' || STATIC_PATHS.has(path) || path === '/admin/api/licenses' || path === '/admin/api/capabilities' || path === '/support/api/profile'
      || path === '/admin/api/support/recipients' || path === '/v1/releases/latest' || path === '/admin/api/releases'
      || ADMIN_LICENSE_RECORDS.test(path) || ADMIN_RECORD.test(path) || SUPPORT_TICKET.test(path);
  }
  if (method === 'DELETE') return LICENSE_PATH.test(path) || path === '/support/api/session';
  if (method !== 'POST') return false;
  return ['/v1/challenge', '/v1/activate', '/v1/renew', '/v1/usage', '/v1/credits', '/v1/inbox', '/v1/records', '/admin/api/releases', '/admin/api/support/outbound',
    '/admin/api/licenses', '/admin/api/upstream-check', '/support/api/session', '/support/api/tickets'].includes(path) || ACTION_PATH.test(path) || SUPPORT_ACTION.test(path) || ADMIN_SUPPORT_ACTION.test(path);
}

function responseHeaders(initial) {
  const headers = new Headers(initial || {});
  // Session and administrative responses must never be reused for another user.
  headers.set('Cache-Control', 'no-store, private');
  headers.set('CDN-Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-TokenX-Entry', 'edgeone-v1');
  headers.set('X-TokenX-Relay-Version', '2');
  return headers;
}

function failure(error, status, attempts) {
  const headers = responseHeaders({ 'Content-Type': 'application/json' });
  if (attempts) headers.set('X-TokenX-Entry-Attempts', String(attempts));
  if (status === 503) headers.set('Retry-After', '2');
  return new Response(JSON.stringify({ ok: false, error }), {
    status, headers,
  });
}

function discard(response) {
  try { response.body?.cancel?.()?.catch?.(() => {}); } catch {}
}

function replaySafe(method, path, body) {
  if (method === 'GET' || method === 'HEAD') return true;
  if (method !== 'POST') return false;
  // Both usage protocols deduplicate signed reports by run ID and sequence.
  // Activation/renewal proofs are single-use and MUST NOT be replayed here.
  if (path === '/v1/usage' || path === '/v1/credits' || path === '/v1/inbox' || path === '/v1/records') return true;
  if (path !== '/admin/api/upstream-check') return false;
  try {
    const action = JSON.parse(new TextDecoder().decode(body)).action;
    return ['list-sources', 'source-usage', 'license-usage-history', 'license-credit-history'].includes(action);
  } catch { return false; }
}

async function readBody(request,maxBytes=MAX_BODY) {
  if (Number(request.headers.get('content-length') || 0) > maxBytes) return null;
  // EdgeOne enforces a 1 MiB request limit before invoking an edge function.
  // Use its documented Request.arrayBuffer API: the deployed runtime's body
  // stream does not expose the same reader interface as Node's Request.
  // Enforce the Worker's bounded payload limit before any upstream request.
  const bytes = await request.arrayBuffer();
  return bytes.byteLength > maxBytes ? null : bytes;
}

export async function relay(request, { fetchImpl = (url, options) => globalThis.fetch(url, options), timeoutMs = 25000, retryDelayMs = 200 } = {}) {
  const url = new URL(request.url);
  if (!allowed(request.method, url.pathname)) return failure('not_found', 404);
  // Check the public entry's origin before translating it for the Worker.
  // Never turn a cross-site browser request into a trusted same-origin request.
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return failure('invalid_origin', 403);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site' && (url.pathname.startsWith('/admin/api/') || url.pathname.startsWith('/support/api/'))) {
    return failure('invalid_origin', 403);
  }
  const headers = new Headers({ 'Accept': request.headers.get('Accept') || 'application/json', 'Cache-Control': 'no-store' });
  if (origin) headers.set('Origin', ORIGIN);
  // Credentials are passed only to the fixed original Worker, never arbitrary URLs.
  if ((url.pathname.startsWith('/admin/api/') || url.pathname.startsWith('/support/api/')) && request.headers.has('Authorization')) {
    headers.set('Authorization', request.headers.get('Authorization'));
  }
  let body;
  if (request.method === 'POST') {
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return failure('invalid_request', 415);
    const supportApi=url.pathname.startsWith('/support/api/')||url.pathname.startsWith('/admin/api/support/');
    try { body = await readBody(request,url.pathname==='/v1/records'?RECORD_MAX_BODY:url.pathname==='/v1/credits'?CREDIT_MAX_BODY:url.pathname==='/admin/api/releases'?RELEASE_MAX_BODY:supportApi?SUPPORT_MAX_BODY:MAX_BODY); } catch { return failure('invalid_request', 400); }
    if (body === null) return failure('invalid_request', 413);
    headers.set('Content-Type', 'application/json');
  }
  const upstreamUrl = new URL(ORIGIN);
  upstreamUrl.pathname = url.pathname;
  upstreamUrl.search = url.search;
  const controller = new AbortController();
  const started = Date.now();
  let timer, attempts = 0;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('entry_upstream_timeout')); }, timeoutMs);
  });
  const maxAttempts = replaySafe(request.method, url.pathname, body) ? 3 : 1;
  const markdown = ADMIN_RECORD.test(url.pathname) && url.pathname.endsWith('/markdown');
  const api = !markdown && (url.pathname === '/health' || url.pathname.startsWith('/v1/') || url.pathname.includes('/api/'));
  try {
    while (attempts < maxAttempts) {
      attempts++;
      let result, errorCode = 'entry_upstream_unavailable';
      try {
        result = await Promise.race([deadline, (async () => {
          const remaining = Math.max(1, timeoutMs - (Date.now() - started));
          const upstream = await fetchImpl(upstreamUrl.href, {
            method: request.method, headers, ...(body === undefined ? {} : { body }),
            redirect: 'manual', signal: controller.signal,
            // EdgeOne fetch has its own 15-second default. An AbortSignal alone
            // does not raise that limit; credential + usage queries can take
            // longer. Keep native timeouts within the total request budget.
            eo: { timeoutSetting: {
              connectTimeout: Math.min(5000, remaining),
              writeTimeout: Math.min(5000, remaining),
              readTimeout: remaining,
            } },
          });
          if (upstream.status >= 300 && upstream.status < 400) {
            // Do not follow redirects or send credentials to another host.
            discard(upstream);
            return { blocked: true };
          }
          const type = upstream.headers.get('Content-Type') || '';
          const json = /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|\s*$)/i.test(type);
          if (TRANSIENT_STATUS.has(upstream.status) && !json) {
            discard(upstream);
            return { transient: true, timeout: [504, 524].includes(upstream.status) };
          }
          if (Number(upstream.headers.get('Content-Length') || 0) > MAX_RESPONSE) {
            discard(upstream);
            throw new Error('entry_upstream_invalid_response');
          }
          // These are bounded control-plane responses, never model streams.
          // Read them before returning so body errors/deadlines can be handled
          // and safe reads can be retried instead of delivering truncated JSON.
          const bytes = request.method === 'HEAD' ? null : await upstream.arrayBuffer();
          if (bytes && bytes.byteLength > MAX_RESPONSE) throw new Error('entry_upstream_invalid_response');
          if (api && request.method !== 'HEAD') {
            if (!json) throw new Error('entry_upstream_invalid_response');
            try { JSON.parse(new TextDecoder().decode(bytes)); }
            catch { throw new Error('entry_upstream_invalid_response'); }
          }
          return { upstream, bytes };
        })()]);
        if (result.blocked) return failure('entry_upstream_redirect', 502, attempts);
        if (result.timeout) errorCode = 'entry_upstream_timeout';
      } catch (error) {
        if (controller.signal.aborted) return failure('entry_upstream_timeout', 503, attempts);
        if (error.message === 'entry_upstream_invalid_response') errorCode = error.message;
      }
      if (result?.upstream) {
        const { upstream, bytes } = result;
        // Copy only representation/security headers, never cookies or CORS.
        const outgoing = responseHeaders();
        outgoing.set('X-TokenX-Entry-Attempts', String(attempts));
        if(['/support','/support/','/support.html'].includes(url.pathname))outgoing.set('X-Frame-Options','SAMEORIGIN');
        for (const name of ['Content-Type', 'Content-Disposition', 'Content-Security-Policy', 'Retry-After']) {
          if (upstream.headers.has(name)) outgoing.set(name, upstream.headers.get(name));
        }
        return new Response(bytes, { status: upstream.status, headers: outgoing });
      }
      if (attempts === maxAttempts || Date.now() - started + retryDelayMs >= timeoutMs) {
        return failure(errorCode, 503, attempts);
      }
      if (retryDelayMs) await Promise.race([deadline, new Promise(resolve => setTimeout(resolve, retryDelayMs))]);
    }
  } catch {
    return failure(controller.signal.aborted ? 'entry_upstream_timeout' : 'entry_upstream_unavailable', 503, attempts);
  } finally {
    clearTimeout(timer);
  }
}
