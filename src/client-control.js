'use strict';

const ROUTES = new Set(['/api/inbox','/api/inbox/refresh','/api/inbox/read','/api/update/check','/api/update/download','/api/update/install','/api/diagnostics','/api/codex/enabled','/api/toggle-claude','/api/toggle-grok']);
function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
  res.end(JSON.stringify(body));
}
async function jsonBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw Object.assign(new Error('invalid_request'), {code:'invalid_request'});
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw Object.assign(new Error('invalid_request'), {code:'invalid_request'});
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error();
    return value;
  } catch { throw Object.assign(new Error('invalid_request'), {code:'invalid_request'}); }
}

// Serialize both the explicit state API and the compatibility toggle endpoint.
// This controls user intent only. The application callbacks retain all device,
// license and quota checks and own configuration rollback on a failed change.
function createCodexPreferenceController({ getEnabled, applyEnabled, validate = () => {}, captureContext = () => undefined,
  preference = 'codexEnabled' }) {
  let pending = Promise.resolve();
  const snapshot = () => ({ [preference]: !!getEnabled() });
  function enqueue(desired) {
    const context = captureContext();
    const operation = pending.then(async () => {
      await validate(context);
      const enabled = typeof desired === 'function' ? desired() : desired;
      if (enabled !== !!getEnabled()) await applyEnabled(enabled);
      return snapshot();
    });
    // A failed enable must not strand a later user-requested disable.
    pending = operation.catch(() => {});
    return operation;
  }
  return {
    snapshot,
    setEnabled(enabled) {
      if (typeof enabled !== 'boolean') return Promise.reject(Object.assign(new Error('invalid_request'), {code:'invalid_request'}));
      return enqueue(enabled);
    },
    toggle() { return enqueue(() => !getEnabled()); },
  };
}

function createClientControl({ inbox, updater, diagnostics, codexControl, claudeControl, grokControl, port, onInstallReady }) {
  let installing = false;
  return async function handle(req, res) {
    if (!ROUTES.has(req.url)) return false;
    const host = req.headers.host;
    const origin = req.headers.origin;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(host) || origin && !hosts.some(value => origin === 'http://' + value) || req.headers['sec-fetch-site'] === 'cross-site') {
      reply(res,403,{ok:false,error:'invalid_origin'}); return true;
    }
    if (req.url === '/api/inbox' && req.method === 'GET') { reply(res,200,{ok:true,...inbox.snapshot()}); return true; }
    if (req.url === '/api/diagnostics') {
      if (req.method !== 'GET') { reply(res,405,{ok:false,error:'method_not_allowed'}); return true; }
      reply(res,200,{ok:true,...(diagnostics?.snapshot() || {schema:1,records:[]})}); return true;
    }
    if (req.method !== 'POST' || req.url === '/api/inbox') { reply(res,405,{ok:false,error:'method_not_allowed'}); return true; }
    try {
      const body = await jsonBody(req);
      if (['/api/codex/enabled','/api/toggle-claude','/api/toggle-grok'].includes(req.url)) {
        if (Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') throw Object.assign(new Error('invalid_request'), {code:'invalid_request'});
        const control = req.url === '/api/toggle-grok' ? grokControl : req.url === '/api/toggle-claude' ? claudeControl : codexControl;
        if (!control) throw Object.assign(new Error('control_unavailable'), {code:'control_unavailable'});
        reply(res,200,{ok:true,...await control.setEnabled(body.enabled)}); return true;
      }
      if (req.url === '/api/inbox/refresh') { reply(res,200,{ok:true,...await inbox.refresh({before:body.before??null})}); return true; }
      if (req.url === '/api/inbox/read') { reply(res,200,{ok:true,...await inbox.read(body.ids)}); return true; }
      if (req.url === '/api/update/check') { await updater.check(); reply(res,200,{ok:true,update:updater.status()}); return true; }
      if (req.url === '/api/update/download') {
        if (!['available','error'].includes(updater.status().state)) throw Object.assign(new Error('update_not_available'),{code:'update_not_available'});
        // The status poll owns progress reporting; keep the local action quick.
        void updater.download().catch(() => {});
        reply(res,202,{ok:true,update:updater.status()}); return true;
      }
      if (installing) throw Object.assign(new Error('update_busy'),{code:'update_busy'});
      if (body.confirm !== true || typeof body.version !== 'string' || body.version !== updater.status().version || updater.status().state !== 'ready') {
        throw Object.assign(new Error('update_confirmation_required'),{code:'update_confirmation_required'});
      }
      installing = true;
      try {
        await updater.prepareInstall();
        res.once('finish', () => { setImmediate(onInstallReady); });
        reply(res,200,{ok:true,update:updater.status(),restartRequired:true});
      } catch (error) { installing = false; throw error; }
    } catch (error) {
      const code = typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code) ? error.code : 'operation_failed';
      const bridgeControl = req.url === '/api/codex/enabled' ? codexControl : req.url === '/api/toggle-claude' ? claudeControl : req.url === '/api/toggle-grok' ? grokControl : null;
      const status = bridgeControl && !['invalid_request','not_connected','not_activated'].includes(code) ? 503 : 400;
      reply(res,status,{ok:false,error:code,
        ...bridgeControl?.snapshot(),
        ...(req.url.startsWith('/api/update/')?{update:updater.status()}:{})});
    }
    return true;
  };
}

module.exports = { createClientControl, createCodexPreferenceController };
