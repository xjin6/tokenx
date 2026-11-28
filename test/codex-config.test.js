const assert = require("assert/strict");
const test = require("node:test");
const {
  injectCodexConfig,
  restoreCodexConfigContents,
  isTokenXManagedConfig,
  isTokenXManagedAuth,
  parseCodexNativeAuthPreference,
} = require("../src/codex-config");

const imageMcp = {
  command: "C:\\Program Files\\TokenX\\TokenX.exe",
  args: ["--image-mcp", "quoted value"],
  startupTimeoutSec: 20,
  toolTimeoutSec: 700,
};

test("injects the managed image MCP idempotently with safely quoted command arguments", () => {
  const baseline = `[mcp_servers.other]
command = "other-server"
`;
  const live = injectCodexConfig(baseline, 18921, { imageMcp });
  assert.match(live, /^\[mcp_servers\.tokenx_image\]$/m);
  assert.match(live, /^# TokenX managed image tool$/m);
  assert.match(live, /^command = "C:\\\\Program Files\\\\TokenX\\\\TokenX\.exe"$/m);
  assert.match(live, /^args = \["--image-mcp", "quoted value"\]$/m);
  assert.match(live, /^startup_timeout_sec = 20$/m);
  assert.match(live, /^tool_timeout_sec = 700$/m);
  assert.match(live, /^\[mcp_servers\.other\]$/m);
  assert.equal((live.match(/\[mcp_servers\.tokenx_image\]/g) || []).length, 1);
  assert.equal(injectCodexConfig(live, 18921, { imageMcp }), live);
  assert.equal(isTokenXManagedConfig(`[mcp_servers.tokenx_image]\n` +
    `# TokenX managed image tool\ncommand = "fixture"\n`), true,
  "a surviving managed MCP still identifies a TokenX-owned live config");
});

test("an existing user image MCP section is preserved and blocks managed injection", () => {
  const baseline = `[mcp_servers.tokenx_image]
command = "user-owned-image-server"
args = ["--keep"]

[mcp_servers.other]
command = "other-server"
`;
  const live = injectCodexConfig(baseline, 18921, { imageMcp });
  assert.equal((live.match(/\[mcp_servers\.tokenx_image\]/g) || []).length, 1);
  assert.match(live, /^command = "user-owned-image-server"$/m);
  assert.match(live, /^args = \["--keep"\]$/m);
  assert.doesNotMatch(live, /TokenX managed image tool/);
});

test("restore removes only the managed image MCP and preserves other live MCP changes", () => {
  const backup = `[mcp_servers.original]
command = "original-server"
`;
  const injected = injectCodexConfig(backup, 18921, { imageMcp });
  const live = `${injected.trimEnd()}

[mcp_servers.added_while_running]
command = "new-server"
`;
  const restored = restoreCodexConfigContents(live, backup, { imageMcp });
  assert.doesNotMatch(restored, /mcp_servers\.tokenx_image|TokenX managed image tool/);
  assert.match(restored, /^\[mcp_servers\.original\]$/m);
  assert.match(restored, /^\[mcp_servers\.added_while_running\]$/m);
  assert.match(restored, /^command = "new-server"$/m);
  assert.equal(restoreCodexConfigContents(restored, backup, { imageMcp }), restored);
});

test("restore without a backup removes a managed image MCP but retains user configuration", () => {
  const live = injectCodexConfig("theme = \"dark\"\n", 18921, { imageMcp });
  const restored = restoreCodexConfigContents(live, "", { imageMcp });
  assert.match(restored, /^theme = "dark"$/m);
  assert.doesNotMatch(restored, /mcp_servers\.tokenx_image|TokenX managed image tool/);
});

test("quoted, dotted, inline and nested image server definitions belong to the user", () => {
  for (const baseline of [
    'mcp_servers = { tokenx_image = { command = "keep" } }\n',
    'mcp_servers."tokenx_image".command = "keep"\n',
    '[mcp_servers]\ntokenx_image = { command = "keep" }\n',
    '[mcp_servers."tokenx_image".env]\nSETTING = "keep"\n',
    '[mcp_servers."tokenx_image"]\ncommand = "keep"\nnotes = """\n# TokenX managed image tool\n"""\n',
  ]) {
    const live = injectCodexConfig(baseline, 18921, { imageMcp });
    assert.ok(live.includes(baseline));
    assert.doesNotMatch(live, /^args = \["--image-mcp"/m);
    assert.ok(restoreCodexConfigContents(live, baseline).includes(baseline));
  }
});

test("live custom settings keep their image server definition and unrelated comments survive cleanup", () => {
  const initial = injectCodexConfig("", 18921, { imageMcp });
  for (const edit of ['enabled = false\n', '[mcp_servers.tokenx_image.env]\nUSER_SETTING = "keep"\n']) {
    const customized = initial + edit;
    const reinjected = injectCodexConfig(customized, 18921, { imageMcp });
    const restored = restoreCodexConfigContents(reinjected);
    assert.match(restored, /^\[mcp_servers\.tokenx_image\]$/m);
    assert.ok(restored.includes('args = ["--image-mcp", "quoted value"]'));
    assert.ok(restored.includes(edit));
  }
  const next = '# My other server\n[mcp_servers.other]\ncommand = "keep"\n';
  assert.ok(restoreCodexConfigContents(initial + next).includes(next));
});

test("native ChatGPT authentication applies to every owned provider alias", () => {
  for (const platform of ["darwin", "win32"]) {
    const options = { platform, chatgptAuth: true, compatibilityProviderIds: ["PreviousClient"] };
    const result = injectCodexConfig('model_provider="openai"\n', 18921, options);
    for (const name of ["tokenx", "PreviousClient"]) {
      const block = providerBlock(result, name);
      assert.match(block, /^name = "TokenX"$/m);
      assert.match(block, /^base_url = "http:\/\/127\.0\.0\.1:18921\/v1"$/m);
      assert.match(block, /^requires_openai_auth = true$/m);
      assert.doesNotMatch(block, /^(?:env_key|experimental_bearer_token)\s*=/m);
    }
    assert.equal(injectCodexConfig(result, 18921, { platform, chatgptAuth: true }), result,
      "native aliases remain owned and survive reinjection even without repeated grant IDs");
    const restored = restoreCodexConfigContents(result, 'model_provider="openai"\n');
    assert.match(restored, /^model_provider="openai"$/m);
    assert.doesNotMatch(restored, /model_providers\.(?:tokenx|PreviousClient)/);
  }
  assert.match(injectCodexConfig("", 18921, { platform: "darwin", chatgptAuth: "true" }), /env_key/);
});

test("native alias recognition preserves unrelated provider definitions", () => {
  for (const extra of ['requires_openai_auth="true"', 'requires_openai_auth=false',
    'requires_openai_auth=true\nenv_key="PERSONAL_KEY"']) {
    const source = `[model_providers.Personal]\nname="TokenX"\nbase_url="http://127.0.0.1:18921/v1"\nwire_api="responses"\n${extra}\n`;
    const result = injectCodexConfig(source, 18921, { chatgptAuth: true, compatibilityProviderIds: ["Personal"] });
    assert.ok(result.includes(source), "an ambiguous native-looking definition must not be replaced");
    assert.equal((result.match(/\[model_providers\.Personal\]/g) || []).length, 1);
  }
});

test("native auth preference requires an explicit boolean", () => {
  assert.equal(parseCodexNativeAuthPreference('{"enabled":true}'), true);
  assert.equal(parseCodexNativeAuthPreference('{"enabled":false}'), false);
  for (const value of ['', '{}', 'null', 'true', '[]', '{"enabled":"true"}', '{"enabled":1}']) {
    assert.throws(() => parseCodexNativeAuthPreference(value));
  }
});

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
    assert.match(next, /\[model_providers\.previous-client\]/);
    assert.doesNotMatch(next, /# Previous-Client default|\.previous-client[/\\]/);
    assert.match(next, /^model_provider = "tokenx"$/m);
    assert.match(next, /^model_catalog_json = .* # TokenX default$/m);
    assert.doesNotMatch(next, /^model_(?:context_window|auto_compact_token_limit)/m);
    assert.equal(restoreCodexConfigContents(old, '', options), 'model = "gpt-user-choice"\n\n');
    const edited = old.replace(JSON.stringify(oldPath), '"/my/custom-models.json"');
    assert.ok(injectCodexConfig(edited, 18921, options).includes('"/my/custom-models.json"'));
    assert.ok(restoreCodexConfigContents(edited, '', options).includes('"/my/custom-models.json"'));
    const currentPath = old.replace(JSON.stringify(oldPath), JSON.stringify(nextPath));
    const migratedCurrentPath = injectCodexConfig(currentPath, 18921, options);
    assert.match(migratedCurrentPath, /\[model_providers\.previous-client\]/);
    assert.doesNotMatch(migratedCurrentPath, /# Previous-Client default/);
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
  const options = { modelCatalogPath: "C:\\Users\\me\\models.json", imageMcp };

  const live = injectCodexConfig(source, 18921, options);
  assert.equal(live.startsWith("\uFEFF"), true);
  assert.equal(/(^|[^\r])\n/.test(live), false);
  assert.match(live, /\[mcp_servers\.tokenx_image\]\r\n# TokenX managed image tool\r\n/);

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

function providerBlock(source, id) {
  const marker = [`[model_providers.${id}]`, `[model_providers.${JSON.stringify(id)}]`, `[model_providers.'${id}']`]
    .find(value => source.startsWith(value) || source.includes(`\n${value}`));
  if (!marker) return null;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  return source.slice(start + marker.length).split(/\r?\n\[/)[0];
}

function previousProviderConfig(id = 'previous-client') {
  return `model_provider = ${JSON.stringify(id)}

[model_providers.${JSON.stringify(id)}]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
}

test('upgrade keeps saved provider selections resolvable on macOS and Windows', () => {
  for (const platform of ['darwin', 'win32']) {
    const before = previousProviderConfig('Previous-Client') + `
[profiles.work]
model_provider = "Previous-Client"

[mcp_servers.personal]
command = "my-tool"
`;
    const result = injectCodexConfig(before, 18921, { platform });
    assert.match(result, /^model_provider = "tokenx"$/m);
    assert.ok(providerBlock(result, 'Previous-Client'));
    assert.equal(providerBlock(result, 'Previous-Client').trim(), providerBlock(result, 'tokenx').trim());
    assert.match(result, /\[profiles\.work\]\nmodel_provider = "Previous-Client"/);
    assert.match(result, /\[mcp_servers\.personal\]\ncommand = "my-tool"/);
    if (platform === 'win32') {
      assert.match(providerBlock(result, 'Previous-Client'), /experimental_bearer_token = "PROXY_MANAGED"/);
      assert.match(providerBlock(result, 'Previous-Client'), /requires_openai_auth = false/);
      assert.doesNotMatch(providerBlock(result, 'Previous-Client'), /env_key/);
    } else assert.match(providerBlock(result, 'Previous-Client'), /env_key = "OPENAI_API_KEY"/);
    const repeated = injectCodexConfig(result, 18921, { platform });
    assert.equal(repeated, result);
    assert.equal((repeated.match(/\[model_providers\.Previous-Client\]/g) || []).length, 1);
    assert.equal(isTokenXManagedConfig(previousProviderConfig('Previous-Client')), true);
  }
});

test('backup evidence and trusted policy both recover an already-migrated configuration', () => {
  const current = injectCodexConfig('model_reasoning_effort = "ultra"\n', 18921);
  for (const platform of ['darwin', 'win32']) {
    const fromBackup = injectCodexConfig(current, 18921, {
      platform, compatibilitySources: [previousProviderConfig('FromBackup')],
    });
    assert.ok(providerBlock(fromBackup, 'FromBackup'));
    assert.match(fromBackup, /^model_reasoning_effort = "ultra"$/m);
    const fromPolicy = injectCodexConfig(current, 18921, {
      platform, compatibilityProviderIds: ['FromPolicy', 'FromPolicy'],
    });
    assert.ok(providerBlock(fromPolicy, 'FromPolicy'));
    assert.equal((fromPolicy.match(/\[model_providers\.FromPolicy\]/g) || []).length, 1);
    assert.equal(restoreCodexConfigContents(fromPolicy), 'model_reasoning_effort = "ultra"\n\n');
  }
});

test('unowned backup tables and current alias collisions cannot be claimed', () => {
  const unowned = previousProviderConfig('Independent').replace('name = "TokenX"', 'name = "Another app"');
  const current = `model = "custom-model"

[model_providers.FromPolicy]
name = "My hosted provider"
base_url = "https://user.example/v1"
env_key = "PERSONAL_KEY"
wire_api = "responses"
`;
  const result = injectCodexConfig(current, 18921, {
    compatibilityProviderIds: ['FromPolicy'],
    compatibilitySources: [unowned, previousProviderConfig('FromPolicy')],
  });
  assert.equal(providerBlock(result, 'Independent'), null);
  assert.equal((result.match(/\[model_providers\.FromPolicy\]/g) || []).length, 1);
  assert.match(providerBlock(result, 'FromPolicy'), /https:\/\/user\.example\/v1/);
  assert.match(providerBlock(result, 'FromPolicy'), /PERSONAL_KEY/);
  assert.doesNotMatch(providerBlock(result, 'FromPolicy'), /127\.0\.0\.1/);
  const sameLocalName = previousProviderConfig('LocalOther').replace('"TokenX"', '"Another app"');
  const localResult = injectCodexConfig(sameLocalName, 18921, { compatibilityProviderIds: ['LocalOther'] });
  assert.match(providerBlock(localResult, 'LocalOther'), /name = "Another app"/);
});

test('compatibility policy ignores reserved, malformed and excessive provider identifiers', () => {
  const forbidden = ['openai', 'OpenAI', 'ollama', 'lmstudio', 'amazon-bedrock', '__proto__', 'prototype', 'constructor',
    '', 'two words', 'a.b', 'line\nbreak', 'x]\\n[profiles.injected', 'x'.repeat(81), null, {}, 1];
  const result = injectCodexConfig('', 18921, { compatibilityProviderIds: [...forbidden, 'Accepted'] });
  assert.ok(providerBlock(result, 'Accepted'));
  assert.equal((result.match(/^\[model_providers\./gm) || []).length, 2);
  const limited = injectCodexConfig('', 18921, { compatibilityProviderIds: Array.from({ length: 20 }, (_, i) => `old-${i}`) });
  assert.equal((limited.match(/^\[model_providers\./gm) || []).length, 9);
});

test('quoted provider IDs keep their case, BOM and CRLF through compatibility injection', () => {
  const original = '\uFEFF' + previousProviderConfig('Old_CLIENT').replaceAll('\n', '\r\n');
  const injected = injectCodexConfig(original, 18921, {
    platform: 'win32', compatibilityProviderIds: ['old_client'],
  });
  assert.equal(injected.startsWith('\uFEFF'), true);
  assert.equal(/(^|[^\r])\n/.test(injected), false);
  assert.ok(providerBlock(injected, 'Old_CLIENT'));
  assert.ok(providerBlock(injected, 'old_client'));
  assert.equal((injected.match(/^\[model_providers\./gm) || []).length, 3);
  assert.equal(injectCodexConfig(injected, 18921, { platform: 'win32' }), injected);
});

test('fake provider definitions in arrays, nested tables and multiline text are not alias evidence', () => {
  const source = `developer_instructions = '''
[model_providers.text_only]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
'''

[[model_providers.array_only]]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"

[model_providers.nested_only.http_headers]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
`;
  const result = injectCodexConfig('', 18921, { compatibilitySources: [source] });
  assert.equal((result.match(/^\[model_providers\./gm) || []).length, 1);
  assert.doesNotMatch(result, /text_only|array_only|nested_only/);
});

test('restore retains only owned definitions needed by preserved profiles', () => {
  for (const platform of ['darwin', 'win32']) {
    const before = previousProviderConfig('Prior') + `
[profiles."My work"]
model_provider = "Prior"

[profiles.idle]
model = "user-choice"
`;
    const running = injectCodexConfig(before, 18921, { platform, compatibilityProviderIds: ['UnusedAlias'] });
    const restored = restoreCodexConfigContents(running);
    assert.ok(providerBlock(restored, 'Prior'));
    assert.equal(providerBlock(restored, 'UnusedAlias'), null);
    assert.equal(providerBlock(restored, 'tokenx'), null);
    assert.match(restored, /\[profiles\."My work"\]\nmodel_provider = "Prior"/);
    assert.doesNotMatch(restored.split('[model_providers.')[0], /^model_provider\s*=/m);
    assert.equal(restoreCodexConfigContents(restored), restored);
    const next = injectCodexConfig(restored, 18921, { platform });
    assert.ok(providerBlock(next, 'Prior'));
    const changed = running.replace('model_provider = "Prior"', 'model_provider = "openai"');
    assert.equal(providerBlock(restoreCodexConfigContents(changed), 'Prior'), null);
  }
});

test('restore chooses the original user provider over an injected definition needed by a profile', () => {
  const before = `model_provider = "openai"

[model_providers.tokenx]
name = "My actual service"
base_url = "https://user.example/v1"
env_key = "PERSONAL_KEY"

[profiles.work]
model_provider = "tokenx"
`;
  const running = injectCodexConfig(before, 18921, { compatibilityProviderIds: ['Prior'] });
  const restored = restoreCodexConfigContents(running, before);
  assert.match(providerBlock(restored, 'tokenx'), /https:\/\/user\.example\/v1/);
  assert.doesNotMatch(providerBlock(restored, 'tokenx'), /127\.0\.0\.1/);
  assert.equal(providerBlock(restored, 'Prior'), null);
  assert.equal((restored.match(/\[model_providers\.tokenx\]/g) || []).length, 1);
  assert.equal(restoreCodexConfigContents(restored, before), restored);
});

test('alternate TOML provider definitions are occupied and never duplicated by an alias', () => {
  const variants = [
    '[model_providers]\nPrior = { name = "Independent", base_url = "https://user.example/v1", wire_api = "responses" }\n',
    '[model_providers]\n"Prior" = { name = "Independent", base_url = "https://user.example/v1" }\n',
    'model_providers.Prior.name = "Independent"\nmodel_providers.Prior.base_url = "https://user.example/v1"\n',
    '[model_providers.Prior.http_headers]\nx-user-setting = "preserve"\n',
    '[[model_providers.Prior]]\nname = "Independent"\nbase_url = "https://user.example/v1"\n',
  ];
  for (const source of variants) {
    const result = injectCodexConfig(source, 18921, {
      compatibilityProviderIds: ['Prior'], compatibilitySources: [previousProviderConfig('Prior')],
    });
    assert.ok(result.includes(source));
    assert.equal(providerBlock(result, 'Prior'), null);
    assert.ok(providerBlock(result, 'tokenx'));
  }
  const caseSensitive = injectCodexConfig('[Model_Providers.Prior]\nname = "Independent"\n', 18921, {
    compatibilityProviderIds: ['Prior'],
  });
  assert.ok(caseSensitive.includes('[Model_Providers.Prior]\nname = "Independent"'));
  assert.ok(providerBlock(caseSensitive, 'Prior'));
});

test('quoted fields and dotted profile selectors remain valid during restore', () => {
  const before = previousProviderConfig('Prior').replace('name =', '"name" =').replace('base_url =', "'base_url' =") + `
[profiles]
work.model_provider = "Prior"
`;
  const running = injectCodexConfig(before, 18921);
  assert.ok(providerBlock(running, 'Prior'));
  assert.equal((running.match(/\[model_providers\.(?:Prior|"Prior")\]/g) || []).length, 1);
  const restored = restoreCodexConfigContents(running);
  assert.ok(providerBlock(restored, 'Prior'));
  assert.match(restored, /work\.model_provider = "Prior"/);
  assert.equal(restoreCodexConfigContents(restored), restored);
});
