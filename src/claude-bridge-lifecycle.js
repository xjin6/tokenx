'use strict';

const http = require('node:http');
const { buildClaudeRoutes } = require('./claude-routes');
const { createClaudeGateway, createClaudeProviderHeaders } = require('./claude-gateway');

function bridgeError(code, status = 503) {
  return Object.assign(new Error(code), { code, status });
}

// The host owns activation, time reservations, and the upstream credential.
// This object owns the optional Claude listener, its local key, and its profile.
function createClaudeBridge({ client, reporter, settings, version, syncUsage, persist,
  catalogToken, fetchCatalog, modelToken, invalidateToken, request, isAuthFailure,
  createServer = http.createServer, clock = Date.now }) {
  let enabled = false, current = null, epoch = 0, lastError = null;
  const activeRequests = new Set();
  const providerIdentity = { version };
  const providerHeaders = createClaudeProviderHeaders(providerIdentity);

  function owns(state) {
    return !!state && current === state && enabled && state.generation === client.generation
      && state.licenseId === client.session?.licenseId && client.allowsService('claude');
  }
  function identity() {
    if (!owns(current) || !current.ready || !client.hasSession()) return null;
    const authorized = client.isCreditLimited?.()
      ? (client.hasAuthorization?.() ?? client.isAuthorized()) : client.isAuthorized();
    return authorized ? current.epoch : null;
  }
  function ensureCurrent(state) {
    if (!owns(state)) throw bridgeError('operation_cancelled', 401);
  }
  function interrupt() {
    for (const upstream of activeRequests) upstream.destroy();
    activeRequests.clear();
  }
  function stop() {
    const state = current;
    current = null;
    enabled = false;
    epoch++;
    interrupt();
    if (state?.server) {
      if (state.server.listening) state.server.close();
      state.server.closeAllConnections?.();
    }
    try {
      settings.restore();
      lastError = null;
    } catch {
      lastError = 'claude_configuration_unavailable';
      throw bridgeError(lastError);
    }
  }
  async function routes() {
    const state = current;
    ensureCurrent(state);
    const token = await catalogToken();
    ensureCurrent(state);
    if (state.catalog?.token === token && state.catalog.expires > clock()) return state.catalog.routes;
    if (state.loading?.token === token) return state.loading.promise;
    const load = { token };
    state.loading = load;
    load.promise = (async () => {
      const models = await fetchCatalog(token, providerHeaders);
      ensureCurrent(state);
      if (state.loading !== load || client.grant?.copilotToken !== token) throw bridgeError('operation_cancelled', 401);
      const available = buildClaudeRoutes(models);
      const profiles = available.slice(0, 200).map(({ id, name, supports1m, behavesAs, maxEffort }) =>
        ({ id, name, supports1m, behavesAs, maxEffort }));
      const signature = JSON.stringify(profiles);
      if (state.ready && signature !== state.profileSignature) {
        settings.refreshModels({ baseUrl: state.baseUrl, token: state.key, models: profiles });
      }
      state.profileSignature = signature;
      state.profiles = profiles;
      state.catalog = { token, routes: available, expires: clock() + 60000 };
      return available;
    })();
    try { return await load.promise; }
    finally { if (state.loading === load) state.loading = null; }
  }
  async function beforeSend(model) {
    const state = current;
    ensureCurrent(state);
    const policyKey = () => [client.servicesVersion, client.quota?.settingsVersion, client.quota?.mode].join('/');
    // The signed permission check is per inference (including search helpers).
    // A retry after the handshake only needs another round trip if policy changed.
    await reporter.beforeInference(model, 'claude');
    ensureCurrent(state);
    let policy = policyKey();
    const check = async () => {
      if (policy !== policyKey() || !client.isAuthorized()) {
        await reporter.beforeInference(model, 'claude');
        policy = policyKey();
      }
      ensureCurrent(state);
      if (!client.isAuthorized()) {
        const reason = client.pauseReason?.() || 'verification_unavailable';
        throw bridgeError(reason, ['daily_limit_reached', 'credit_limit_reached'].includes(reason) ? 429 : 503);
      }
    };
    await check();
    return check;
  }
  const handler = createClaudeGateway({
    active: identity, gatewayToken: () => current?.key, routes, token: modelToken,
    invalidateToken, isAuthFailure, beforeSend, reporter, request, activeRequests,
    providerIdentity, clock: () => client.serverNow(),
  });
  async function start() {
    if (!client.hasSession()) throw bridgeError('not_connected', 401);
    if (!client.allowsService('claude')) throw bridgeError('service_not_enabled', 403);
    const state = { epoch: ++epoch, generation: client.generation, licenseId: client.session.licenseId, ready: false };
    current = state;
    enabled = true;
    try {
      await syncUsage();
      ensureCurrent(state);
      state.key = settings.getGatewayToken();
      const server = createServer(handler);
      state.server = server;
      await new Promise((resolve, reject) => {
        const failed = () => reject(bridgeError('claude_gateway_unavailable'));
        server.once('error', failed);
        // Claude reads the URL from the managed profile. Let the OS select
        // a free loopback port even when a separate local gateway is running.
        server.listen(0, '127.0.0.1', () => {
          server.removeListener('error', failed);
          if (!owns(state)) { server.close(); reject(bridgeError('operation_cancelled', 401)); return; }
          state.baseUrl = 'http://127.0.0.1:' + server.address().port;
          resolve();
        });
      });
      const available = await routes();
      ensureCurrent(state);
      if (!available.length) throw bridgeError('claude_models_unavailable');
      settings.apply({ baseUrl: state.baseUrl, token: state.key, models: state.profiles });
      state.ready = true;
      lastError = null;
      persist();
    } catch (error) {
      if (current !== state) throw bridgeError('operation_cancelled', 401);
      stop();
      // Recompute the single shared timer if Claude was the only client.
      void syncUsage().catch(() => {});
      lastError = /^[a-z_]{1,80}$/.test(error.code || '') ? error.code : 'claude_configuration_unavailable';
      persist();
      throw bridgeError(lastError, error.status);
    }
  }
  async function applyEnabled(value) {
    if (value) return start();
    try { stop(); }
    finally { void syncUsage().catch(() => {}); persist(); }
  }
  return {
    enabled: () => enabled,
    status: () => ({ claudeAvailable: client.allowsService('claude'), claudeEnabled: enabled,
      claudeEffectiveActive: !!identity() && client.isAuthorized(), claudeError: lastError }),
    applyEnabled, interrupt, stop,
  };
}

module.exports = { createClaudeBridge };
