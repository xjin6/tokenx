const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createClaudeSettings } = require("../src/claude-settings");

const baseUrl = "http://127.0.0.1:18924";
const routes = [{ id: "claude-sonnet-5", name: "Sonnet", behavesAs: "claude-sonnet-5", maxEffort: "high" }];
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tokenx-claude-settings-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const settingsFile = path.join(home, ".claude", "settings.json");
  const config = (env = {}) => createClaudeSettings({ home, platform: "darwin", env });
  const support = path.join(home, "Library", "Application Support");
  const normal = path.join(support, "Claude", "claude_desktop_config.json");
  const library = path.join(support, "Claude-3p", "configLibrary");
  const meta = path.join(library, "_meta.json");
  return { home, settingsFile, config, normal, library, meta };
}

test("explicit activation uses a persistent local bearer on CLI and Desktop and keeps unrelated settings", t => {
  const f = fixture(t), config = f.config();
  assert.deepEqual(fs.readdirSync(f.home), []);
  assert.equal(config.restore(), false);
  const token = config.getGatewayToken();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(f.config().getGatewayToken(), token);
  const original = { theme: "dark", env: { SENTRY_DISABLED: "1", ANTHROPIC_API_KEY: "dummy-old-key",
    ANTHROPIC_BASE_URL: "https://example.invalid", ANTHROPIC_DEFAULT_OPUS_MODEL: "original-model" } };
  write(f.settingsFile, original);
  write(f.normal, { deploymentMode: "1p", preferences: { spellcheck: true } });
  config.apply({ baseUrl, token, models: routes });
  const cli = read(f.settingsFile);
  assert.deepEqual(cli, { theme: "dark", env: { SENTRY_DISABLED: "1", ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: token } });
  const profileFile = path.join(f.library, read(f.meta).appliedId + ".json");
  const profile = read(profileFile);
  assert.equal(profile.inferenceGatewayApiKey, token);
  assert.equal(profile.inferenceGatewayBaseUrl, baseUrl + "/claude-desktop");
  assert.equal(profile.inferenceModels[0].maxEffort, "high");
  if (process.platform !== "win32") {
    for (const file of [f.settingsFile, profileFile, path.join(f.home, ".tokenx", "claude-code-state.json"),
      path.join(f.home, ".tokenx", "claude-gateway-key")]) assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  write(f.settingsFile, { ...cli, theme: "light", env: { ...cli.env, ANTHROPIC_DEFAULT_OPUS_MODEL: "user-edit", NEW_KEY: "keep" } });
  assert.equal(f.config().restore(), true);
  const restored = read(f.settingsFile);
  assert.deepEqual(restored, { theme: "light", env: { ...original.env, ANTHROPIC_DEFAULT_OPUS_MODEL: "user-edit", NEW_KEY: "keep" } });
  assert.deepEqual(read(f.normal), { deploymentMode: "1p", preferences: { spellcheck: true } });
  assert.equal(fs.existsSync(f.meta), false);
  assert.equal(read(f.settingsFile).env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(f.config().restore(), false);
});

test("a fresh CLI file is removed on disable, but pre-existing empty env or user edits survive", t => {
  const f = fixture(t), config = f.config(), token = config.getGatewayToken();
  config.apply({ baseUrl, token }); config.restore();
  assert.equal(fs.existsSync(f.settingsFile), false);
  write(f.settingsFile, { env: {} });
  config.apply({ baseUrl, token }); config.restore();
  assert.deepEqual(read(f.settingsFile), { env: {} });
  config.apply({ baseUrl, token });
  write(f.settingsFile, { ...read(f.settingsFile), language: "zh-CN" });
  config.restore();
  assert.deepEqual(read(f.settingsFile), { env: {}, language: "zh-CN" });
});

test("no edits to another active local bridge, invalid JSON, malformed env or symlink target", t => {
  const f = fixture(t), config = f.config(), token = config.getGatewayToken();
  const original = { env: { ANTHROPIC_AUTH_TOKEN: "PROXY_MANAGED", ANTHROPIC_BASE_URL: "http://127.0.0.1:18923" } };
  write(f.settingsFile, original);
  assert.throws(() => config.apply({ baseUrl, token }), { code: 'claude_configuration_conflict' });
  assert.deepEqual(read(f.settingsFile), original);
  assert.equal(fs.existsSync(f.meta), false);
  fs.writeFileSync(f.settingsFile, "{ malformed json");
  assert.throws(() => config.apply({ baseUrl, token }), /Invalid JSON/);
  assert.equal(fs.readFileSync(f.settingsFile, "utf8"), "{ malformed json");
  write(f.settingsFile, { env: [] });
  assert.throws(() => config.apply({ baseUrl, token }), /env object/);
  assert.deepEqual(read(f.settingsFile), { env: [] });
  if (process.platform !== "win32") {
    const external = path.join(f.home, "other.json");
    write(external, { untouched: true }); fs.unlinkSync(f.settingsFile); fs.symlinkSync(external, f.settingsFile);
    assert.throws(() => config.apply({ baseUrl, token }), /regular file/);
    assert.deepEqual(read(external), { untouched: true });
  }
});

test("Desktop validation failure restores the CLI and can be retried", t => {
  const f = fixture(t), config = f.config(), token = config.getGatewayToken(), original = { env: { ANTHROPIC_BASE_URL: "https://original.invalid" } };
  write(f.settingsFile, original); write(f.normal, {}); write(f.meta, { entries: {} });
  assert.throws(() => config.apply({ baseUrl, token }), /entries array/);
  assert.deepEqual(read(f.settingsFile), original);
  write(f.meta, { entries: [] });
  config.apply({ baseUrl, token }); config.restore();
  assert.deepEqual(read(f.settingsFile), original);
});

test("an external switch never receives credentials saved for the previous gateway", t => {
  const f = fixture(t), config = f.config(), token = config.getGatewayToken();
  write(f.settingsFile, { env: { ANTHROPIC_BASE_URL: "https://original.invalid",
    ANTHROPIC_AUTH_TOKEN: "original-bearer", ANTHROPIC_CUSTOM_HEADERS: "original-header" } });
  write(f.normal, {});
  config.apply({ baseUrl, token });
  const managed = path.join(f.library, read(f.meta).appliedId + ".json");
  config.restore();
  write(managed, { inferenceGatewayBaseUrl: "https://original.invalid", inferenceGatewayApiKey: "original-key" });
  config.apply({ baseUrl, token });
  write(managed, { ...read(managed), inferenceGatewayBaseUrl: "https://external.invalid" });
  write(f.settingsFile, { env: { ...read(f.settingsFile).env, ANTHROPIC_BASE_URL: "https://external.invalid" } });
  config.restore();
  assert.deepEqual(read(f.settingsFile).env, { ANTHROPIC_BASE_URL: "https://external.invalid" });
  assert.equal(read(managed).inferenceGatewayBaseUrl, "https://external.invalid");
  assert.equal(Object.hasOwn(read(managed), "inferenceGatewayApiKey"), false);
});

test("local transport validation and relocated CLI journals survive a changed configuration directory", t => {
  const f = fixture(t), relocated = path.join(f.home,"custom"), config = f.config({ CLAUDE_CONFIG_DIR: relocated });
  const token = config.getGatewayToken();
  for (const endpoint of ["https://example.invalid", "http://127.0.0.1.evil.invalid:18924",
    "http://user@127.0.0.1:18924", baseUrl + "?x=1", baseUrl + "/unexpected"]) {
    assert.throws(() => config.apply({ baseUrl: endpoint, token }), /local Claude gateway/);
  }
  assert.throws(() => config.apply({ baseUrl, token: "tiny" }), /gateway key/);
  const actual = path.join(relocated,"settings.json");
  write(actual, { theme: "custom" }); write(f.settingsFile, { untouched: true });
  config.apply({ baseUrl, token });
  assert.equal(read(actual).env.ANTHROPIC_BASE_URL, baseUrl);
  f.config().restore();
  assert.deepEqual(read(actual), { theme: "custom" });
  assert.deepEqual(read(f.settingsFile), { untouched: true });
});
