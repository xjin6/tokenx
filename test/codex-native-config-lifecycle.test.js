const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const config = require("../src/codex-config");
const { migrateNativeAuth } = require("../src/codex-native-auth");

const source = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const lifecycleSource = source.slice(source.indexOf("async function writeCodexConfig()"),
  source.indexOf("// ─── Device-bound activation and session preferences"));
const preferenceSource = source.slice(source.indexOf("function readCodexNativeAuthPreference()"),
  source.indexOf("const proxyDiagnostics ="));

function fixture(preference, platform = "darwin") {
  const home = "/fixture/codex", preferencePath = "/fixture/tokenx/codex-native-auth.json";
  const authPath = home + "/auth.json", configPath = home + "/config.toml";
  const originalAuth = JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null,
    tokens: { access_token: "FAKE-ACCESS", id_token: "FAKE-ID", refresh_token: "FAKE-REFRESH" } });
  const files = new Map([
    [authPath, originalAuth], [authPath + ".bak", "FAKE-OLDER-AUTH"],
    [configPath, 'cli_auth_credentials_store="keyring"\nmodel_provider="openai"\n'],
  ]);
  if (preference !== undefined) files.set(preferencePath, preference);
  const touches = [], commands = [], events = [];
  let authorized = true, generation = 0;
  const context = vm.createContext({
    ...config, migrateNativeAuth, CODEX_DIR: home, CODEX_AUTH: authPath, CODEX_CONFIG: configPath,
    CODEX_MODEL_CATALOG: "/fixture/catalog.json", CODEX_NATIVE_AUTH_PREFERENCE: preferencePath,
    PROXY_PORT: 18921, codexEnabled: true, codexConfigGeneration: 0,
    currentCodexAccount: () => "FAKE-ACTIVATION-IDENTITY",
    licenseClient: { get generation() { return generation; }, isAuthorized: () => authorized,
      grant: { codexProviderIds: ["PreviousClient"] } },
    process: { platform },
    fs: {
      mkdirSync(p) { touches.push(["mkdir", p]); },
      existsSync(p) { touches.push(["exists", p]); return files.has(p); },
      readFileSync(p) {
        touches.push(["read", p]);
        if (!files.has(p)) throw Object.assign(new Error("fixture file missing"), { code: "ENOENT" });
        return files.get(p);
      },
      unlinkSync(p) { touches.push(["unlink", p]); files.delete(p); },
    },
    writeTextAtomic(p, text) { touches.push(["write", p]); files.set(p, text); },
    execSync(command) { commands.push(command); },
    windowsEnvironment: { enable() { events.push("proxy-bypass-enable"); }, restore() { events.push("proxy-bypass-restore"); } },
    codexImageMcpLaunchConfig: () => ({ command: "/fixture/TokenX", args: ["--image-mcp"] }),
    codexCapabilities: { setAccount() {}, async idle() {} },
    publishCodexModelCatalog: () => ({ catalogPath: "/fixture/catalog.json", catalog: { models: [{}] } }),
    async ensureCodexModelSession() {}, startCodexClientWatch() { events.push("watch-start"); },
    stopCodexClientWatch() { events.push("watch-stop"); }, saveSession() { events.push("save-session"); },
    log() {}, dbg() {},
  });
  vm.runInContext(`${preferenceSource}\n${lifecycleSource}`, context);
  return { context, files, touches, commands, events, authPath, configPath, originalAuth, preferencePath,
    revoke: () => { authorized = false; }, changeActivation: () => { generation++; } };
}

for (const platform of ["darwin", "win32"]) {
  test(`native ${platform} start/exit/restart preserves account files and restores the provider`, async () => {
    const f = fixture('{"enabled":true}', platform), originalConfig = f.files.get(f.configPath);
    await f.context.writeCodexConfig();
    assert.equal(f.files.get(f.configPath + ".bak"), originalConfig);
    assert.match(f.files.get(f.configPath), /^\[mcp_servers\.tokenx_image\]$/m);
    assert.equal((f.files.get(f.configPath).match(/^requires_openai_auth = true$/gm) || []).length, 2);
    assert.doesNotMatch(f.files.get(f.configPath), /env_key|experimental_bearer_token/);
    await f.context.writeCodexConfig();
    assert.equal(f.files.get(f.configPath + ".bak"), originalConfig);
    f.files.set(f.configPath, f.files.get(f.configPath) + '\n[desktop]\nuser_edit="keep"\n');
    f.context.restoreCodexConfig();
    const restored = f.files.get(f.configPath);
    assert.match(restored, /^model_provider="openai"$/m);
    assert.match(restored, /user_edit="keep"/);
    assert.doesNotMatch(restored, /model_providers\.(?:tokenx|PreviousClient)|mcp_servers\.tokenx_image/);
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.equal(f.files.get(f.authPath + ".bak"), "FAKE-OLDER-AUTH");
    assert.deepEqual(f.touches.filter(([action, p]) => p.startsWith(f.authPath) && ["write", "unlink"].includes(action)), []);
    assert.deepEqual(f.commands.filter(command => /OPENAI_(API_KEY|BASE_URL)/.test(command)), []);
    assert.equal(f.files.get(f.preferencePath), '{"enabled":true}');
    await f.context.writeCodexConfig();
    assert.equal((f.files.get(f.configPath).match(/^requires_openai_auth = true$/gm) || []).length, 2);
    assert.match(f.files.get(f.configPath), /^\[mcp_servers\.tokenx_image\]$/m);
    if (platform === "win32") assert.ok(f.events.includes("proxy-bypass-restore"));
  });
}

test("explicit legacy override retains placeholder authentication and normal account restoration", async () => {
  const f = fixture('{"enabled":false}');
  await f.context.writeCodexConfig();
  assert.equal(JSON.parse(f.files.get(f.authPath)).OPENAI_API_KEY, "PROXY_MANAGED");
  assert.match(f.files.get(f.configPath), /env_key = "OPENAI_API_KEY"/);
  f.context.restoreCodexConfig();
  assert.equal(f.files.get(f.authPath), f.originalAuth);
});

for (const platform of ["darwin", "win32"]) {
  test(`clean ${platform} installation defaults to native account mode without a preference file`, async () => {
    const f = fixture(undefined, platform);
    await f.context.writeCodexConfig();
    assert.equal(f.context.readCodexNativeAuthPreference(), true);
    assert.match(f.files.get(f.configPath), /^requires_openai_auth = true$/m);
    assert.doesNotMatch(f.files.get(f.configPath), /env_key|experimental_bearer_token/);
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.equal(f.files.has(f.preferencePath), false);
    assert.deepEqual(f.commands.filter(command => /OPENAI_(API_KEY|BASE_URL)/.test(command)), []);
  });

  test(`${platform} legacy upgrade restores a native backup without reviving the old auth on exit`, async () => {
    const f = fixture(undefined, platform);
    f.files.set(f.authPath, '{"OPENAI_API_KEY":"PROXY_MANAGED"}');
    f.files.set(f.authPath + ".bak", f.originalAuth);
    await f.context.writeCodexConfig();
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.equal(f.files.get(f.authPath + ".bak"), f.originalAuth);
    assert.match(f.files.get(f.configPath), /^requires_openai_auth = true$/m);
    f.context.restoreCodexConfig();
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.equal(f.files.get(f.authPath + ".bak"), f.originalAuth);
    await f.context.writeCodexConfig();
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.deepEqual(f.commands.filter(command => /OPENAI_(API_KEY|BASE_URL)/.test(command)), []);
  });
}

test("legacy upgrade without a native backup removes only its placeholder so official sign-in can proceed", async () => {
  const f = fixture();
  f.files.set(f.authPath, '{"OPENAI_API_KEY":"PROXY_MANAGED"}');
  const savedBackup = f.files.get(f.authPath + ".bak");
  await f.context.writeCodexConfig();
  assert.equal(f.files.has(f.authPath), false);
  assert.equal(f.files.get(f.authPath + ".bak"), savedBackup);
  f.context.restoreCodexConfig();
  assert.equal(f.files.has(f.authPath), false);
  assert.equal(f.files.get(f.authPath + ".bak"), savedBackup);
});

test("a user logout is preserved even when a recoverable native backup exists", async () => {
  const f = fixture();
  f.files.delete(f.authPath);
  f.files.set(f.authPath + ".bak", f.originalAuth);
  await f.context.writeCodexConfig();
  assert.equal(f.files.has(f.authPath), false);
  assert.equal(f.files.get(f.authPath + ".bak"), f.originalAuth);
});

test("native migration cannot modify authentication after activation or configuration is invalidated", async () => {
  for (const cancel of [f => f.revoke(), f => f.changeActivation(), f => { f.context.codexConfigGeneration++; },
    f => { f.context.codexEnabled = false; }]) {
    const f = fixture(), placeholder = '{"OPENAI_API_KEY":"PROXY_MANAGED"}';
    f.files.set(f.authPath, placeholder); f.files.set(f.authPath + ".bak", f.originalAuth);
    let finish;
    f.context.publishCodexModelCatalog = () => ({ catalogPath: "/fixture/catalog.json", catalog: { models: [] } });
    f.context.ensureCodexModelSession = () => new Promise(resolve => { finish = resolve; });
    const pending = f.context.writeCodexConfig();
    await new Promise(setImmediate);
    cancel(f); finish(); await pending;
    assert.equal(f.files.get(f.authPath), placeholder);
    assert.equal(f.files.get(f.authPath + ".bak"), f.originalAuth);
    assert.equal(f.events.includes("watch-start"), false);
  }
});

test("invalid native preference fails before configuration, auth, or environment mutation", async () => {
  const f = fixture('{"enabled":"true"}'), before = new Map(f.files);
  await assert.rejects(f.context.writeCodexConfig());
  assert.deepEqual(f.files, before);
  assert.deepEqual(f.touches, [["read", f.preferencePath]]);
  assert.deepEqual(f.commands, []);
  assert.equal(f.context.codexConfigGeneration, 1);
});

test("a malformed newer preference cancels pending native auth migration", async () => {
  const f = fixture();
  const placeholder = '{"OPENAI_API_KEY":"PROXY_MANAGED"}';
  f.files.set(f.authPath, placeholder);
  f.files.set(f.authPath + ".bak", f.originalAuth);
  let finish;
  f.context.publishCodexModelCatalog = () => ({ catalogPath: "/fixture/catalog.json", catalog: { models: [] } });
  f.context.ensureCodexModelSession = () => new Promise(resolve => { finish = resolve; });
  const pending = f.context.writeCodexConfig();
  await new Promise(setImmediate);
  f.files.set(f.preferencePath, '{malformed');
  await assert.rejects(f.context.writeCodexConfig());
  finish(); await pending;
  assert.equal(f.files.get(f.authPath), placeholder);
  assert.equal(f.events.includes("watch-start"), false);
});

test("native preference does not bypass TokenX authorization or activation generation", async () => {
  for (const interrupt of ["revoke", "changeActivation"]) {
    const f = fixture('{"enabled":true}'), before = f.files.get(f.configPath);
    let finish;
    f.context.publishCodexModelCatalog = () => ({ catalogPath: "/fixture/catalog.json", catalog: { models: [] } });
    f.context.ensureCodexModelSession = () => new Promise(resolve => { finish = resolve; });
    const pending = f.context.writeCodexConfig();
    await new Promise(setImmediate);
    f[interrupt](); finish(); await pending;
    assert.equal(f.files.get(f.configPath), before);
    assert.equal(f.files.get(f.authPath), f.originalAuth);
    assert.deepEqual(f.commands, []);
    assert.equal(f.events.includes("watch-start"), false);
  }
});

test("native exit does not overwrite a provider the user selected after activation", async () => {
  const f = fixture('{"enabled":true}');
  await f.context.writeCodexConfig();
  f.files.set(f.configPath, f.files.get(f.configPath).replace('model_provider = "tokenx"', 'model_provider = "user-service"'));
  f.context.restoreCodexConfig();
  assert.match(f.files.get(f.configPath), /^model_provider = "user-service"$/m);
  assert.equal(f.files.get(f.authPath), f.originalAuth);
});
