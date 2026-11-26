const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { createClaudeDesktopConfig } = require("./claude-desktop-config");
const { readObject, writeObject, writeChange, pick, restoreKeys, revertMatchingKeys, validateGateway } = require("./claude-config-files");

const CLI_KEYS = [
  "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS",
];

function settingsEnv(settings) {
  if (!settings || !Object.hasOwn(settings, "env")) return {};
  const value = settings.env;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an env object in Claude Code settings");
  return value;
}

function otherLocalBridge(env, baseUrl) {
  if (env.ANTHROPIC_AUTH_TOKEN !== "PROXY_MANAGED") return false;
  try {
    const url = new URL(env.ANTHROPIC_BASE_URL);
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.origin !== baseUrl;
  } catch { return false; }
}

function createClaudeSettings(options = {}) {
  const { home = os.homedir(), env = process.env, platform = process.platform,
    stateDir = path.join(home, ".tokenx") } = options;
  const desktop = options.desktop || createClaudeDesktopConfig({ home, platform, env, stateDir });
  const configDir = path.isAbsolute(env.CLAUDE_CONFIG_DIR || "") ? env.CLAUDE_CONFIG_DIR : path.join(home, ".claude");
  const settingsFile = path.join(configDir, "settings.json");
  const journal = path.join(stateDir, "claude-code-state.json");
  const keyFile = path.join(stateDir, "claude-gateway-key");

  function getGatewayToken() {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(keyFile)) {
      try { fs.writeFileSync(keyFile, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    const stat = fs.lstatSync(keyFile);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128) throw new Error("Invalid local Claude gateway key file");
    if (platform !== "win32" && stat.mode & 0o077) fs.chmodSync(keyFile, 0o600);
    const token = fs.readFileSync(keyFile, "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid local Claude gateway key file");
    return token;
  }

  function restoreCli() {
    const state = readObject(journal);
    if (!state) return false;
    // The CLI allows relocating its directory. A later launch with a
    // different CLAUDE_CONFIG_DIR must clean up the file actually patched.
    if (typeof state.settingsFile !== "string" || !path.isAbsolute(state.settingsFile) ||
        path.basename(state.settingsFile) !== "settings.json") throw new Error("Invalid Claude Code settings journal");
    const current = readObject(state.settingsFile);
    if (current && Object.hasOwn(current, "env")) {
      const currentEnv = settingsEnv(current);
      if (isDeepStrictEqual(pick(currentEnv, CLI_KEYS), state.fields)) {
        fs.unlinkSync(journal);
        return true;
      }
      const stillOurRoute = currentEnv.ANTHROPIC_BASE_URL === state.expected.ANTHROPIC_BASE_URL &&
        currentEnv.ANTHROPIC_AUTH_TOKEN === state.expected.ANTHROPIC_AUTH_TOKEN;
      // An external switch owns its own routing and credentials. Never pair a
      // previous upstream's bearer, API key or custom headers with a new URL.
      const remaining = stillOurRoute
        ? revertMatchingKeys(currentEnv, CLI_KEYS, state.fields, state.expected)
        : revertMatchingKeys(currentEnv, Object.keys(state.expected), {}, state.expected);
      const next = { ...current };
      if (Object.keys(remaining).length || state.hadEnv) next.env = remaining;
      else delete next.env;
      writeChange(state.settingsFile, current, next, !state.existed);
    }
    fs.unlinkSync(journal);
    return true;
  }

  function applyCli(baseUrl, token) {
    const expected = { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: token };
    let state = readObject(journal);
    let current = readObject(settingsFile);
    let currentEnv = settingsEnv(current);
    if (otherLocalBridge(currentEnv, baseUrl)) {
      throw Object.assign(new Error("Another local bridge is configuring Claude Code."), { code: "claude_configuration_conflict" });
    }
    if (state) {
      if (settingsFile === state.settingsFile && isDeepStrictEqual(expected, state.expected) &&
          isDeepStrictEqual(pick(currentEnv, CLI_KEYS), expected)) return;
      // An external edit or a changed local port starts a fresh ownership
      // baseline. Undo only fields we still own before taking that baseline.
      restoreCli();
      current = readObject(settingsFile);
      currentEnv = settingsEnv(current);
    }
    state = { settingsFile, existed: current !== null, hadEnv: !!current && Object.hasOwn(current, "env"),
      fields: pick(currentEnv, CLI_KEYS), expected };
    writeObject(journal, state);
    try {
      writeChange(settingsFile, current, { ...current, env: { ...restoreKeys(currentEnv, CLI_KEYS, {}), ...expected } });
    } catch (error) {
      restoreCli();
      throw error;
    }
  }

  function restore() {
    let desktopChanged, failure;
    try { desktopChanged = desktop.restore(); } catch (error) { failure = error; }
    const cliChanged = restoreCli();
    if (failure) throw failure;
    return !!(desktopChanged || cliChanged);
  }

  function apply({ baseUrl, token, models }) {
    const origin = validateGateway(baseUrl, token);
    applyCli(origin, token);
    try {
      desktop.apply({ baseUrl: origin + "/claude-desktop", token, models });
    } catch (error) {
      restore();
      throw error;
    }
    return true;
  }

  function refreshModels({ baseUrl, token, models }) {
    const origin = validateGateway(baseUrl, token);
    return desktop.apply({ baseUrl: origin + "/claude-desktop", token, models, refreshOnly: true });
  }

  return { getGatewayToken, apply, refreshModels, restore };
}

module.exports = { createClaudeSettings };
