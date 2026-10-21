const assert = require("assert/strict");
const test = require("node:test");
const {
  injectCodexConfig,
  restoreCodexConfigContents,
  isTokenXManagedConfig,
  isTokenXManagedAuth,
} = require("../lib/codex-config");

test("injects the TokenX catalog without unsafe global context overrides", () => {
  const result = injectCodexConfig("[desktop]\nshow-context-window-usage = true\n", 18921, {
    modelCatalogPath: "C:\\Users\\me\\.tokenx\\codex-models.json",
  });

  assert.match(result, /^model_provider = "tokenx"$/m);
  assert.match(result, /^name = "TokenX"$/m);
  assert.match(result, /^model_catalog_json = "C:\\\\Users\\\\me\\\\\.tokenx\\\\codex-models\.json" # TokenX default$/m);
  assert.doesNotMatch(result, /^model_context_window\s*=/m);
  assert.doesNotMatch(result, /^model_auto_compact_token_limit\s*=/m);
});

test("macOS retains TokenX's existing provider authentication configuration", () => {
  const result = injectCodexConfig('', 18921, { platform: 'darwin' });
  assert.match(result, /^base_url = "http:\/\/127\.0\.0\.1:18921\/v1"$/m);
  assert.match(result, /^env_key = "OPENAI_API_KEY"$/m);
  assert.doesNotMatch(result, /^(?:requires_openai_auth|experimental_bearer_token|api_key)\s*=/m);
});

test("Windows supplies the same public bridge bearer without an environment dependency", () => {
  const result = injectCodexConfig('', 18921, { platform: 'win32' });
  assert.match(result, /^experimental_bearer_token = "PROXY_MANAGED"$/m);
  assert.match(result, /^requires_openai_auth = false$/m);
  assert.doesNotMatch(result, /^env_key\s*=/m);
  assert.doesNotMatch(result, /OPENAI_API_KEY/);
});

test("Windows migrates the legacy env key without changing user-owned providers", () => {
  const source = `model_provider = "tokenx"
model = "user-chosen-model"

[model_providers.tokenx]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"

[model_providers.other]
name = "User provider"
base_url = "https://example.invalid/v1"
env_key = "MY_PROVIDER_KEY"
`;
  const updated = injectCodexConfig(source, 18921, { platform: 'win32' });
  assert.doesNotMatch(updated, /OPENAI_API_KEY/);
  assert.match(updated, /^experimental_bearer_token = "PROXY_MANAGED"$/m);
  assert.match(updated, /^env_key = "MY_PROVIDER_KEY"$/m);
  assert.match(updated, /^model = "user-chosen-model"$/m);
  assert.equal((updated.match(/\[model_providers\.tokenx\]/g) || []).length, 1);
  const restored = restoreCodexConfigContents(updated);
  assert.doesNotMatch(restored, /OPENAI_API_KEY|model_providers\.tokenx/);
  assert.match(restored, /^env_key = "MY_PROVIDER_KEY"$/m);
});

test("1M defaults never replace user-supplied context settings", () => {
  const source = `model_context_window = 320000
model_auto_compact_token_limit = 280000
`;
  const result = injectCodexConfig(source, 18921, { modelCatalogPath: "/tmp/tokenx-models.json" });

  assert.match(result, /^model_context_window = 320000$/m);
  assert.match(result, /^model_auto_compact_token_limit = 280000$/m);
  assert.doesNotMatch(result, /1000000 # TokenX default/);
  assert.doesNotMatch(result, /900000 # TokenX default/);
});

test("TokenX migrates a previous provider identifier and its exact owned catalog", () => {
  for (const nextPath of ['/Users/me/.tokenx/codex-model-catalog.json','C:\\Users\\me\\.tokenx\\codex-model-catalog.json']) {
    const oldPath = nextPath.replace('.tokenx', '.previous-client');
    const old = `model_provider = "previous-client"
model = "gpt-user-choice"
model_catalog_json = ${JSON.stringify(oldPath)} # Previous-Client default
model_context_window = 1000000 # Previous-Client default
model_auto_compact_token_limit = 900000 # Previous-Client default

[model_providers.previous-client]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
    const options = { modelCatalogPath: nextPath };
    assert.equal(isTokenXManagedConfig(old, 18921), true);
    assert.equal(isTokenXManagedConfig(old, 4141), false);
    const next = injectCodexConfig(old, 18921, options);
    assert.ok(next.includes(JSON.stringify(nextPath)));
    assert.doesNotMatch(next, /previous-client/i);
    assert.match(next, /^model_provider = "tokenx"$/m);
    assert.match(next, /^model_catalog_json = .* # TokenX default$/m);
    assert.doesNotMatch(next, /^model_(?:context_window|auto_compact_token_limit)/m);
    assert.equal(restoreCodexConfigContents(old, '', options), 'model = "gpt-user-choice"\n\n');
    const edited = old.replace(JSON.stringify(oldPath), '"/my/custom-models.json"');
    assert.ok(injectCodexConfig(edited, 18921, options).includes('"/my/custom-models.json"'));
    assert.ok(restoreCodexConfigContents(edited, '', options).includes('"/my/custom-models.json"'));
    const currentPath = old.replace(JSON.stringify(oldPath), JSON.stringify(nextPath));
    assert.doesNotMatch(injectCodexConfig(currentPath, 18921, options), /previous-client/i);
  }
});

test("provider migration requires a complete same-product local signature", () => {
  const owned = `model_provider = "previous-client"
model_catalog_json = "/Users/me/.previous-client/codex-model-catalog.json" # Previous-Client default

[model_providers.previous-client]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
experimental_bearer_token = "PROXY_MANAGED"
wire_api = "responses"
`;
  assert.equal(isTokenXManagedConfig(owned), true);
  for (const unrelated of [
    owned.replace('name = "TokenX"', 'name = "Independent app"'),
    owned.replace('http://127.0.0.1:18921/v1', 'https://example.invalid/v1'),
    owned.replace('http://127.0.0.1:18921/v1', 'http://127.0.0.1:18921/other'),
    owned.replace('"PROXY_MANAGED"', '"USER_VALUE"'),
    owned.replace('wire_api = "responses"', 'wire_api = "chat"'),
  ]) {
    assert.equal(isTokenXManagedConfig(unrelated), false);
    assert.equal(restoreCodexConfigContents(unrelated), unrelated);
    const updated = injectCodexConfig(unrelated, 18921, { modelCatalogPath: '/Users/me/.tokenx/codex-model-catalog.json' });
    assert.match(updated, /\[model_providers\.previous-client\]/);
    assert.match(updated, /# Previous-Client default/);
  }
});

test("a stale backup with a previous TokenX identifier cannot restore that provider", () => {
  const stale = injectCodexConfig('', 18921).replaceAll('tokenx', 'previous-client');
  assert.equal(isTokenXManagedConfig(stale), true);
  const live = injectCodexConfig('model_reasoning_effort = "high"\n', 18921);
  const restored = restoreCodexConfigContents(live, stale);
  assert.doesNotMatch(restored, /previous-client|model_provider/);
  assert.match(restored, /model_reasoning_effort = "high"/);
});

test("an existing user catalog is preserved through inject and restore", () => {
  const backup = `model_catalog_json = "D:\\\\mine.json"

[desktop]
show-context-window-usage = true
`;
  const options = {
    modelCatalogPath: "C:\\Users\\me\\.tokenx\\codex-models.json",
  };
  const live = injectCodexConfig(backup, 18921, options);
  const result = restoreCodexConfigContents(live, backup, options);

  assert.match(result, /^model_catalog_json = "D:\\\\mine\.json"$/m);
  assert.doesNotMatch(result, /model_context_window/);
  assert.doesNotMatch(result, /model_auto_compact_token_limit/);
  assert.doesNotMatch(result, /model_providers\.tokenx/);
});

test("restore removes a TokenX catalog default when the user had none", () => {
  const options = { modelCatalogPath: "C:\\Users\\me\\.tokenx\\codex-models.json" };
  const live = injectCodexConfig("", 18921, options);
  const result = restoreCodexConfigContents(live, "", options);

  assert.doesNotMatch(result, /model_catalog_json/);
});

test("restore preserves a context setting the user added while TokenX was running", () => {
  const live = `model_context_window = 600000 # user changed this\n${injectCodexConfig("", 18921)}`;
  const result = restoreCodexConfigContents(live);

  assert.match(result, /^model_context_window = 600000 # user changed this$/m);
  assert.doesNotMatch(result, /model_auto_compact_token_limit/);
});

test("reinjection migrates only exact legacy TokenX 1M defaults", () => {
  const source = `model_provider = "tokenx"
model_context_window = 1000000 # TokenX default
model_auto_compact_token_limit = 900000 # TokenX default

[model_providers.tokenx]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
  const result = injectCodexConfig(source, 18921, { modelCatalogPath: "/tmp/models.json" });

  assert.doesNotMatch(result, /^model_context_window\s*=/m);
  assert.doesNotMatch(result, /^model_auto_compact_token_limit\s*=/m);
  assert.match(result, /^model_catalog_json = "\/tmp\/models\.json" # TokenX default$/m);
});

test("an unmarked global context override is always preserved", () => {
  const source = `model_provider = "tokenx"
model_catalog_json = "/tmp/models.json" # TokenX default
model_context_window = 1000000

[model_providers.tokenx]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
  const result = injectCodexConfig(source, 18921, { modelCatalogPath: "/tmp/models.json" });

  assert.match(result, /^model_context_window = 1000000$/m);
});

test("recognizes only a complete TokenX-managed provider config", () => {
  const managed = injectCodexConfig("", 18921);
  assert.equal(isTokenXManagedConfig(managed, 18921), true);
  assert.equal(isTokenXManagedConfig(managed), true);
  assert.equal(isTokenXManagedConfig('model_provider = "tokenx"\n', 18921), false);
  assert.equal(isTokenXManagedConfig(managed, 4141), false);

  const legacy = `model_provider = "copilot-bridge"

[model_providers.copilot-bridge]
base_url = "http://127.0.0.1:4141/v1"
`;
  assert.equal(isTokenXManagedConfig(legacy), true);
  assert.equal(isTokenXManagedConfig(legacy, 18921), false);
});

test("recognizes only TokenX-managed Codex auth contents", () => {
  assert.equal(isTokenXManagedAuth('{"OPENAI_API_KEY":"PROXY_MANAGED"}'), true);
  assert.equal(isTokenXManagedAuth({ OPENAI_API_KEY: "PROXY_MANAGED" }), true);
  assert.equal(isTokenXManagedAuth('{"OPENAI_API_KEY":"real-user-value"}'), false);
  assert.equal(isTokenXManagedAuth("not json"), false);
});

test("restore ignores a stale backup that already contains TokenX", () => {
  const staleBackup = injectCodexConfig("", 18921);
  const live = `${staleBackup}\n[desktop]\nshow-context-window-usage = true\n`;
  const result = restoreCodexConfigContents(live, staleBackup);

  assert.doesNotMatch(result, /model_provider/);
  assert.doesNotMatch(result, /model_providers\.tokenx/);
  assert.match(result, /show-context-window-usage = true/);
});

test("reinjection preserves settings added after the backup was created", () => {
  const live = `model_provider = "tokenx"
model = "gpt-5.6-sol"
model_context_window = 1050000
model_auto_compact_token_limit = 900000
model_reasoning_effort = "ultra"

[model_providers.tokenx]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"

[desktop]
show-context-window-usage = true
`;

  const result = injectCodexConfig(live, 18921);
  assert.match(result, /^model_provider = "tokenx"/);
  assert.match(result, /^model_context_window = 1050000$/m);
  assert.match(result, /^model_reasoning_effort = "ultra"$/m);
  assert.equal((result.match(/\[model_providers\.tokenx\]/g) || []).length, 1);
});

test("restore merges the old provider with live user settings", () => {
  const backup = `model_provider = "openai"

[desktop]
show-context-window-usage = false
`;
  const live = `model_provider = "tokenx"
model_context_window = 1000000

[model_providers.tokenx]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"

[desktop]
show-context-window-usage = true
`;

  const result = restoreCodexConfigContents(live, backup);
  assert.match(result, /^model_provider = "openai"$/m);
  assert.match(result, /^model_context_window = 1000000$/m);
  assert.match(result, /^show-context-window-usage = true$/m);
  assert.doesNotMatch(result, /model_providers\.tokenx/);
});

test("restore ignores a stale legacy TokenX provider backup", () => {
  const backup = `model_provider = "copilot-bridge"

[model_providers.copilot-bridge]
name = "Old bridge"
base_url = "http://127.0.0.1:4141/v1"
`;
  const live = `${injectCodexConfig("model_context_window = 1000000\n", 18921)}
[plugins.example]
enabled = true
`;

  const result = restoreCodexConfigContents(live, backup);
  assert.doesNotMatch(result, /^model_provider\s*=/m);
  assert.doesNotMatch(result, /\[model_providers\.copilot-bridge\]/);
  assert.match(result, /^model_context_window = 1000000$/m);
  assert.match(result, /\[plugins\.example\]/);
});

test("multiline strings, arrays, and blank lines survive inject and restore byte-for-byte", () => {
  const source = `developer_instructions = """
Keep these bytes:

[model_providers.tokenx]
model_provider = "tokenx"

"""
literal_instructions = '''
[model_providers.copilot-bridge]
'''
allowed = [
  "alpha",
  "[model_providers.tokenx]",
]



[desktop]
show-context-window-usage = true
`;
  const options = { modelCatalogPath: "/tmp/models.json" };

  const live = injectCodexConfig(source, 18921, options);
  assert.match(live, /Keep these bytes:\n\n\[model_providers\.tokenx\]\nmodel_provider = "tokenx"\n\n"""/);
  assert.match(live, /literal_instructions = '''\n\[model_providers\.copilot-bridge\]\n'''/);
  assert.match(live, /\]\n\n\n\n\[model_providers\.tokenx\]/);

  const restored = restoreCodexConfigContents(live, source, options);
  assert.equal(restored, source);
});

test("CRLF and UTF-8 BOM are retained without introducing lone LF characters", () => {
  const source = "\uFEFFmodel_context_window = 1000000\r\n\r\n\r\n" +
    "[desktop]\r\nshow-context-window-usage = true\r\n";
  const options = { modelCatalogPath: "C:\\Users\\me\\models.json" };

  const live = injectCodexConfig(source, 18921, options);
  assert.equal(live.startsWith("\uFEFF"), true);
  assert.equal(/(^|[^\r])\n/.test(live), false);

  const restored = restoreCodexConfigContents(live, source, options);
  assert.equal(restored, source);
});

test("restore is idempotent and retains a non-TokenX model provider", () => {
  const backup = `model_provider = "openai"

[model_providers.custom]
name = "Custom"
base_url = "https://example.test/v1"

[desktop]
show-context-window-usage = true
`;
  const live = injectCodexConfig(backup, 18921);

  const restoredOnce = restoreCodexConfigContents(live, backup);
  const restoredTwice = restoreCodexConfigContents(restoredOnce, backup);

  assert.equal(restoredTwice, restoredOnce);
  assert.equal((restoredTwice.match(/^model_provider = "openai"$/gm) || []).length, 1);
  assert.match(restoredTwice, /\[model_providers\.custom\]/);
  assert.doesNotMatch(restoredTwice, /\[model_providers\.tokenx\]/);
});

test("restore does not claim a same-named provider that is not the local TokenX bridge", () => {
  const userConfig = `model_provider = "tokenx"

[model_providers.tokenx]
name = "User provider"
base_url = "https://example.test/v1"
`;

  assert.equal(restoreCodexConfigContents(userConfig), userConfig);
});
