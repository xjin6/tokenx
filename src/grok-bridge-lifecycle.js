"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createGrokGateway, selectGrokModels, listGrokModels } = require("./grok-gateway");
const { createGrokDesktopLauncher } = require("./grok-desktop-launcher");
const { createClaudeProviderHeaders } = require("./claude-gateway");
const { loadGrokGatewayKey } = require("./grok-local");
const { ensureGrokLaunchProfile } = require("./grok-launch-profile");

function failure(code, status = 503) { return Object.assign(new Error(code), { code, status }); }

function createGrokBridge({ client, reporter, stateDir = path.join(os.homedir(), ".tokenx"),
  userHome = os.homedir(), platform = process.platform, version, syncUsage, persist,
  catalogToken, fetchCatalog, modelToken, invalidateToken, request, isAuthFailure,
  createServer = http.createServer, launcherFactory = createGrokDesktopLauncher, launcherOptions = {}, clock = Date.now }) {
  const profileRoot = path.join(stateDir, "grok-desktop");
  const activeRequests = new Set();
  const providerIdentity = { version };
  const providerHeaders = createClaudeProviderHeaders(providerIdentity);
  let enabled = false, current = null, epoch = 0, lastError = null, assignedPort = 0;

  function owns(state) {
    return !!state && current === state && enabled && state.generation === client.generation &&
      state.licenseId === client.session?.licenseId && client.allowsService("grok");
  }
  function check(state) { if (!owns(state)) throw failure("operation_cancelled", 401); }
  function identity() {
    if (!owns(current) || !current.ready || !client.hasSession()) return null;
    const authorized = client.isCreditLimited?.()
      ? (client.hasAuthorization?.() ?? client.isAuthorized()) : client.isAuthorized();
    return authorized ? current.epoch : null;
  }
  function launchIdentity() { return identity() && client.isAuthorized() ? current.epoch : null; }
  function interrupt() {
    for (const upstream of activeRequests) { try { upstream.destroy(); } catch {} }
    activeRequests.clear();
  }
  function stop() {
    const old = current;
    current = null; enabled = false; epoch++;
    interrupt();
    if (old?.server) {
      if (old.server.listening) old.server.close();
      old.server.closeAllConnections?.();
    }
    lastError = null;
  }
  async function models() {
    const state = current;
    check(state);
    const bearer = await catalogToken();
    check(state);
    if (state.catalog?.bearer === bearer && state.catalog.expires > clock()) return state.catalog.models;
    if (state.loading?.bearer === bearer) return state.loading.promise;
    const loading = { bearer };
    state.loading = loading;
    loading.promise = (async () => {
      const raw = await fetchCatalog(bearer, providerHeaders);
      check(state);
      if (state.loading !== loading || client.grant?.copilotToken !== bearer) throw failure("operation_cancelled", 401);
      const selected = selectGrokModels(raw);
      state.catalog = { bearer, models: selected, expires: clock() + 60000 };
      return selected;
    })();
    try { return await loading.promise; }
    finally { if (state.loading === loading) state.loading = null; }
  }
  async function beforeSend(model) {
    const state = current;
    check(state);
    await reporter.beforeInference(model, "grok");
    check(state);
    const policyKey = () => [client.servicesVersion, client.quota?.settingsVersion, client.quota?.mode].join("/");
    let checkedPolicy = policyKey();
    async function validate() {
      if (checkedPolicy !== policyKey() || !client.isAuthorized()) {
        await reporter.beforeInference(model, "grok");
        checkedPolicy = policyKey();
      }
      check(state);
      if (!client.isAuthorized()) {
        const reason = client.pauseReason?.() || "verification_unavailable";
        throw failure(reason, ["daily_limit_reached", "credit_limit_reached"].includes(reason) ? 429 : 503);
      }
    }
    await validate();
    return validate;
  }
  const handler = createGrokGateway({ active: identity, gatewayToken: () => current?.key, models,
    token: modelToken, invalidateToken, isAuthFailure, beforeSend, reporter, request, activeRequests,
    providerIdentity, clock: () => client.serverNow() });

  async function prepareProfile() {
    const state = current;
    if (!launchIdentity()) throw failure("bridge_not_ready");
    const catalog = listGrokModels(await models());
    check(state);
    if (!launchIdentity()) throw failure("bridge_not_ready");
    return ensureGrokLaunchProfile(profileRoot, catalog, state.baseUrl, state.key);
  }
  const launcher = launcherFactory({ ...launcherOptions, platform, profileRoot,
    appPaths: launcherOptions.appPaths || ["/Applications/Grok.app", path.join(userHome, "Applications", "Grok.app")],
    ready: launchIdentity, prepareProfile });

  async function start() {
    if (!client.hasSession()) throw failure("not_connected", 401);
    if (!client.allowsService("grok")) throw failure("service_not_enabled", 403);
    const state = { epoch: ++epoch, generation: client.generation, licenseId: client.session.licenseId, ready: false };
    current = state; enabled = true;
    try {
      await syncUsage();
      check(state);
      state.key = loadGrokGatewayKey(path.join(stateDir, "grok-gateway.key"));
      state.server = createServer(handler);
      await new Promise((resolve, reject) => {
        const failed = () => reject(failure("grok_gateway_unavailable"));
        const closed = () => reject(failure("operation_cancelled", 401));
        state.server.once("error", failed);
        state.server.once("close", closed);
        // Remember this process's first free port so an open Grok profile can
        // resume after a toggle. A later process validates its own desktop launch.
        state.server.listen(assignedPort, "127.0.0.1", () => {
          state.server.removeListener("error", failed);
          state.server.removeListener("close", closed);
          if (!owns(state)) { state.server.close(); reject(failure("operation_cancelled", 401)); return; }
          assignedPort = state.server.address().port;
          state.baseUrl = "http://127.0.0.1:" + assignedPort + "/v1";
          resolve();
        });
      });
      const selected = await models();
      check(state);
      if (!selected.length) throw failure("no_grok_models");
      // Refresh only our already-created private profile when re-enabling.
      if (fs.existsSync(profileRoot)) ensureGrokLaunchProfile(profileRoot, listGrokModels(selected), state.baseUrl, state.key);
      state.ready = true; lastError = null; persist();
    } catch (err) {
      if (current !== state) throw failure("operation_cancelled", 401);
      stop();
      void syncUsage().catch(() => {});
      lastError = /^[a-z_]{1,80}$/.test(err.code || "") ? err.code : "grok_gateway_unavailable";
      persist();
      throw failure(lastError, err.status);
    }
  }
  async function applyEnabled(value) {
    if (typeof value !== "boolean") throw failure("invalid_request", 400);
    if (value === enabled && (!value || current?.ready)) return;
    if (value) return start();
    stop(); void syncUsage().catch(() => {}); persist();
  }
  return {
    enabled: () => enabled,
    status: () => ({ grokAvailable: client.allowsService("grok"), grokEnabled: enabled,
      grokEffectiveActive: Boolean(identity() && client.isAuthorized()), grokError: lastError,
      grokDesktopLaunchSupported: launcher.supported }),
    launcher, applyEnabled, interrupt, stop,
  };
}

module.exports = { createGrokBridge };
