const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const test = require("node:test");

// Exercise the real entry point with disposable client files. All network,
// process, timer and listener operations are replaced; no live bridge is used.
function runtime(t, session, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tokenx-runtime-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.resolve(__dirname, "..");
  const configPath = path.join(home, ".codex/config.toml");
  const baseline = options.configSource ?? 'model = "gpt-5.5"\n\n[mcp_servers.example]\ncommand = "example"\n';
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, baseline);
  if (options.backupSource !== undefined) fs.writeFileSync(configPath + '.bak', options.backupSource);
  const otherSettings = path.join(home, ".claude/settings.json");
  fs.mkdirSync(path.dirname(otherSettings), { recursive: true });
  fs.writeFileSync(otherSettings, '{"userOwned":true}\n');
  const sessionPath = path.join(home, ".tokenx/session.json");
  if (options.nativeAuth !== undefined) {
    fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
    fs.writeFileSync(path.join(home, ".tokenx/codex-native-auth.json"), JSON.stringify({ enabled: options.nativeAuth }));
  }
  const authPath = path.join(home, ".codex/auth.json");
  if (options.authSource !== undefined) fs.writeFileSync(authPath, options.authSource);
  if (options.authBackupSource !== undefined) fs.writeFileSync(authPath + ".bak", options.authBackupSource);
  if (session) {
    fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
    fs.writeFileSync(sessionPath, JSON.stringify({version:1,codexEnabled:session.codexEnabled,claudeEnabled:session.claudeEnabled}));
  }
  const servers = [], startup = [], calls = [], commands = [], timers = [], exits = [];
  let nextGatewayPort = 43001;
  let stored = session ? {licenseId:"test-license",session:"test-session"} : null;
  class MockLicenseClient {
    constructor({onServicesChanged}) { this.onServicesChanged=onServicesChanged;this.grant=null;this.session=stored;this.generation=0;this.serviceUrl='https://test.invalid'; }
    serviceStatus(){return this.session?(options.services||{codex:true,claude:false}):{codex:false,claude:false};}
    allowsService(service){return this.serviceStatus()[service]===true;}
    isCreditLimited(){return false;}
    serverNow(){return Math.floor(Date.now()/1000);}
    hasSession(){return !!this.session;}
    isAuthorized(){return !!this.grant;}
    async activate(code){if(!code.startsWith('TX-'))throw Object.assign(Error('invalid_code'),{code:'invalid_code'});this.generation++;this.session={licenseId:'test-license',session:'test-bound-session'};this.grant={usageReporting:true,copilotToken:'test-copilot-token',tokenExpiresAt:Date.now()/1000+3600,codexProviderIds:options.compatibilityProviderIds};}
    async restore(){if(!stored)return false;await this.activate('TX-test');return true;}
    async token(){if(!this.session)throw Error('not_activated');return 'test-copilot-token';}
    async tick(){}
    async request(url,payload){const report=JSON.parse(payload.message);calls.push(url+':'+report.event);return {ok:true};}
    disconnect(){this.generation++;this.session=null;this.grant=null;stored=null;}
  }
  const probe = new EventEmitter();
  probe.end = () => {};
  const blocked = () => { throw new Error("Unexpected external operation in isolated test"); };
  const network = new Proxy({}, { get: () => blocked });
  const catalog = require("../src/codex-model-catalog");
  const context = vm.createContext({
    Buffer, URL, console: { log() {} }, __dirname: root,
    process: {
      env: { HOME: home }, platform: options.platform || "darwin",
      argv: ["node", "index.js", ...(options.noOpen === false ? [] : ["--no-open"])],
      pid: process.pid, on() {},
      exit: options.fakeTimers ? code => exits.push(code) : blocked,
    },
    setInterval: () => ({ unref() {} }), clearInterval() {},
    setTimeout(callback, delay) {
      if (!options.fakeTimers) return blocked();
      const timer = { callback, delay, active: true, unref() {} };
      timers.push(timer); return timer;
    },
    clearTimeout(timer) { if (timer) timer.active = false; },
    require(name) {
      if (name === "http") return {
        createServer(handler) {
          const server = Object.assign(new EventEmitter(),{ handler,
            listen(port, host, callback) { assert.equal(host,"127.0.0.1"); server.port = port||nextGatewayPort++; server.listening=true; startup.push(Promise.resolve(callback())); },
            address(){return {port:server.port};}, close(){server.listening=false;}, closeAllConnections(){},
          });
          servers.push(server); return server;
        },
        get: () => probe, request: blocked,
      };
      if (["https", "net", "tls"].includes(name)) return network;
      if (name === "./src/license-client") return { LicenseClient: MockLicenseClient };
      if (name === "./src/codex-model-capabilities") {
        const { CodexModelCapabilities } = require("../src/codex-model-capabilities");
        return { CodexModelCapabilities: class extends CodexModelCapabilities {
          constructor(options) { super({ ...options, probe: async () => ({state:'verified',constraints:{}}) }); }
        } };
      }
      if (name === "./src/codex-client-lifecycle") return { CodexClientLifecycle: class {
        constructor(options) { Object.assign(this,options); }
        async start() {}
        stop() {}
      } };
      if (name === "./src/device-identity") return { createDeviceIdentity: () => ({sign:()=>'test-signature'}) };
      if (name === "./src/windows-dashboard") return {
        createWindowsDashboard: () => ({open: async url => {calls.push('dashboard:'+url);}}),
      };
      if (name === "./src/claude-desktop-launcher") return {
        CLAUDE_LAUNCH_ERRORS:new Set(['unsupported_platform','desktop_not_found','launch_failed']),
        createClaudeDesktopLauncher:()=>({supported:true,async open(){calls.push('claude:open');return {state:'opened'};}}),
      };
      if (name === "./src/grok-bridge-lifecycle") return {
        createGrokBridge:settings=>require('../src/grok-bridge-lifecycle').createGrokBridge({...settings,
          launcherFactory:({prepareProfile})=>({supported:true,async open(){
            await prepareProfile();calls.push('grok:open');return {state:'opened'};
          }}),
        }),
      };
      if (name === "./src/codex-desktop-launcher") return {
        createCodexOpenHandler: require("../src/codex-desktop-launcher").createCodexOpenHandler,
        createCodexDesktopLauncher: settings => {
          assert.equal(settings.codexHome, path.dirname(configPath));
          return { supported: true, async open() {
            assert.equal(settings.nativeAccount(), options.nativeAuth ?? true);
            calls.push('desktop:open');
            return { state: 'opened' };
          } };
        },
      };
      if (name === "child_process") return {
        execSync(command, settings) { commands.push({ command, settings }); return Buffer.from(options.commandOutput?.(command) || ""); },
        execFileSync(command, args, settings) { commands.push({ command, args, settings }); return Buffer.from(""); },
        spawn: blocked,
      };
      if (name === "./src/windows-environment") return {
        createWindowsEnvironment: settings => {
          assert.equal(settings.manageCredentials, false, 'Windows credentials must not depend on or modify process environment');
          return {
          enable: () => {
            calls.push("environment:enable");
            if (options.environmentFailure) throw new Error("disposable environment failure");
          },
          restore: () => calls.push("environment:restore"),
          };
        },
        powershellExecutable: () => "test-powershell.exe",
      };
      if (name === "node:sea") return { isSea: () => false };
      if (name === "./src/codex-model-catalog") return {
        ...catalog,
        getTokenXModelCatalogPath: () => path.join(home, ".tokenx/codex-models.json"),
        loadBundledCodexModelCatalog: () => ({models:[]}),
        ensureTokenXModelCatalog: blocked,
      };
      if (name.startsWith("./src/")) return require(path.join(root, name));
      return require(name);
    },
    async mockHttps(options) {
      calls.push(options.path);
      const body = options.path === "/user" ? { login: "test-account" }

        : { token: "test-copilot-token", expires_at: Date.now() / 1000 + 3600 };
      return { status: 200, body };
    },
    async mockModels() { return [{id:'gpt-test',vendor:'OpenAI',supported_endpoints:['/responses'],
      capabilities:{type:'chat',supports:{streaming:true,tool_calls:true,reasoning_effort:['low','high']}}},
      {id:'grok-4.7',vendor:'xAI',supported_endpoints:['/responses'],
        capabilities:{type:'chat',supports:{streaming:true,tool_calls:true}}}]; },
  });
  // Match Node's CommonJS function scope, including the stdio entry's early return.
  const entry = fs.readFileSync(path.join(root, "index.js"), "utf8");
  const evaluate = vm.compileFunction(entry + "\nreturn expression => eval(expression);", [], { parsingContext: context })();
  evaluate("httpsRequest = mockHttps; getCopilotModelsRaw = mockModels; requestCopilotModels = async (token,headers) => { if (!headers || !headers['User-Agent'].startsWith('TokenX')) throw Error('Wrong Claude catalog identity'); return {status:200,raw:JSON.stringify({data:await mockModels()})}; };");
  if (options.noOpen === false) evaluate("openBrowser = () => {};");
  return {
    servers, calls, commands, timers, exits, configPath, authPath, baseline, sessionPath, otherSettings,
    evaluate,
    async fireTimers(delay) {
      for (const timer of timers.slice()) {
        if (timer.active && timer.delay === delay) { timer.active = false; timer.callback(); }
      }
      await new Promise(setImmediate);
    },
    async start() { probe.emit("error", new Error("No existing instance")); await Promise.all(startup); },
    async request(url, body, port = 18922, headers = {}) {
      const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
        url, method: body === undefined ? "GET" : "POST",
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
      });
      const result = {};
      await servers.find(s => s.port === port).handler(request, {
        writeHead(status) { result.status = status; },
        end(body) { result.body = JSON.parse(body); },
      });
      return result;
    },
    checkOtherSettings() { assert.equal(fs.readFileSync(otherSettings, "utf8"), '{"userOwned":true}\n'); },
  };
}

test("explicit enabled requests are idempotent and a verification pause does not prevent user disable", async t => {
  const app = runtime(t, {codexEnabled:true});
  await app.start();
  app.evaluate('licenseClient.grant = null');
  const paused = await app.request('/api/status');
  assert.equal(paused.body.codexEnabled,true);
  assert.equal(paused.body.verified,false);
  assert.equal(paused.body.effectiveActive,false);
  const first = await app.request('/api/codex/enabled',{enabled:false});
  assert.equal(first.status,200);
  assert.equal(first.body.codexEnabled,false);
  const count = app.calls.filter(call=>call==='/v1/usage:stop').length;
  assert.equal((await app.request('/api/codex/enabled',{enabled:false})).status,200);
  assert.equal(app.calls.filter(call=>call==='/v1/usage:stop').length,count);
  assert.equal(JSON.parse(fs.readFileSync(app.sessionPath,'utf8')).codexEnabled,false);
  assert.equal(fs.readFileSync(app.configPath,'utf8'),app.baseline);
  assert.equal((await app.request('/api/toggle-codex',{},18922,{host:'other.invalid'})).status,403);
});

test("desktop launch uses the configured route and stays separate from verification, quota and user preference", async t => {
  const app=runtime(t,{codexEnabled:true});
  await app.start();
  assert.equal((await app.request('/api/status')).body.desktopLaunchSupported,true);
  const config=fs.readFileSync(app.configPath,'utf8'),session=fs.readFileSync(app.sessionPath,'utf8');
  assert.deepEqual(await app.request('/api/codex/open',{}),{status:200,body:{ok:true,state:'opened'}});
  app.evaluate('licenseClient.grant=null');
  const paused=await app.request('/api/status');
  assert.equal(paused.body.verified,false);assert.equal(paused.body.codexEnabled,true);
  assert.equal((await app.request('/api/codex/open',{})).status,200);
  assert.equal((await app.request('/api/status')).body.verified,false);
  assert.equal(fs.readFileSync(app.configPath,'utf8'),config);
  assert.equal(fs.readFileSync(app.sessionPath,'utf8'),session);
  assert.equal(app.calls.filter(x=>x==='desktop:open').length,2);
});

test("desktop launch blocks unconfigured, disabled, disconnected and shutting-down states", async t => {
  for(const state of ['activationConfigured=false','codexEnabled=false','licenseClient.disconnect()','shuttingDown=true']) {
    const app=runtime(t,{codexEnabled:true});await app.start();app.evaluate(state);
    const response=await app.request('/api/codex/open',{});
    assert.equal(response.status,503,state);assert.equal(response.body.error,'bridge_not_ready');
    assert.equal(app.calls.includes('desktop:open'),false);
  }
});

test("existing activations restore Codex and leave unassigned Claude unavailable", async t => {
  const app = runtime(t, {codexEnabled:true});
  await app.start();
  assert.deepEqual(app.servers.map(s => s.port), [18921, 18922]);
  const status = await app.request("/api/status");
  assert.equal(status.body.connected, true);
  assert.equal(status.body.codexEnabled, true);
  assert.equal("username" in status.body, false);
  assert.equal(status.body.claudeEnabled, false);
  assert.equal(status.body.services.claude,false);
  assert.equal((await app.request("/api/toggle-claude", {enabled:true})).body.error, 'service_not_enabled');
  assert.match(fs.readFileSync(app.configPath, "utf8"), /model_provider = "tokenx"/);
  assert.equal((await app.request("/api/disconnect", {})).body.next, "token");
  assert.equal(fs.readFileSync(app.configPath, "utf8"), app.baseline);
  assert.equal(JSON.parse(fs.readFileSync(app.sessionPath,"utf8")).codexEnabled, false);
  app.checkOtherSettings();
});

test('two services use one timer per device and pausing one leaves its sibling running', async t => {
  const options={services:{codex:true,claude:true}};
  const app=runtime(t,{codexEnabled:true},options);
  await app.start();
  const state=async()=> (await app.request('/api/status')).body;
  const bridge=async enabled=>app.request('/api/toggle-claude',{enabled});
  assert.equal((await state()).claudeEnabled,false);
  assert.equal((await bridge(true)).status,200);
  const profile=JSON.parse(fs.readFileSync(app.otherSettings,'utf8'));
  assert.equal(profile.env.ANTHROPIC_BASE_URL,'http://127.0.0.1:43001');
  assert.equal((await state()).claudeEffectiveActive,true);
  assert.equal(app.calls.filter(op=>op==='/v1/usage:start').length,1);
  assert.equal((await app.request('/api/codex/enabled',{enabled:false})).status,200);
  assert.equal(fs.readFileSync(app.configPath,'utf8'),app.baseline);
  assert.equal((await state()).claudeEffectiveActive,true);
  assert.equal(app.calls.filter(op=>op==='/v1/usage:stop').length,0);
  assert.equal((await bridge(false)).status,200);
  await app.evaluate('usageReporter.queue');
  assert.equal(app.calls.filter(op=>op==='/v1/usage:stop').length,1);
  assert.equal(JSON.parse(fs.readFileSync(app.otherSettings,'utf8')).userOwned,true);
  assert.equal(JSON.parse(fs.readFileSync(app.otherSettings,'utf8')).env,undefined);
});

test('three services share one device timer and app icons follow their service permissions', async t => {
  const options={services:{codex:true,claude:true,grok:true}};
  const app=runtime(t,{codexEnabled:true},options);
  await app.start();
  assert.equal((await app.request('/api/toggle-claude',{enabled:true})).status,200);
  assert.equal((await app.request('/api/toggle-grok',{enabled:true})).status,200);
  assert.equal((await app.request('/api/claude/open',{})).body.state,'opened');
  assert.equal((await app.request('/api/grok/open',{})).body.state,'opened');
  assert.equal(app.calls.filter(op=>op==='/v1/usage:start').length,1);
  await app.request('/api/codex/enabled',{enabled:false});
  await app.request('/api/toggle-claude',{enabled:false});
  assert.equal((await app.request('/api/status')).body.grokEffectiveActive,true);
  assert.equal(app.calls.filter(op=>op==='/v1/usage:stop').length,0);
  options.services={codex:true,claude:true,grok:false};
  app.evaluate('licenseClient.onServicesChanged(licenseClient.serviceStatus())');
  await app.evaluate('usageReporter.queue');
  assert.equal((await app.request('/api/status')).body.grokEnabled,false);
  assert.equal((await app.request('/api/grok/open',{})).status,503);
  assert.equal((await app.request('/api/toggle-grok',{enabled:true})).body.error,'service_not_enabled');
  assert.equal(app.calls.filter(op=>op==='/v1/usage:stop').length,1);
  assert.equal(app.calls.filter(op=>op==='grok:open').length,1);
});

test('Claude-only and empty subscriptions expose no Codex route; a Claude revoke undoes the installed profile', async t => {
  const options={services:{codex:false,claude:true}};
  const app=runtime(t,null,options);
  await app.start();
  assert.equal((await app.request('/api/token-login',{token:'TX-test'})).body.ok,true);
  assert.equal(fs.readFileSync(app.configPath,'utf8'),app.baseline);
  assert.equal((await app.request('/api/codex/enabled',{enabled:true})).body.error,'service_not_enabled');
  assert.equal((await app.request('/v1/models',undefined,18921)).status,403);
  assert.equal((await app.request('/api/toggle-claude',{enabled:true})).status,200);
  options.services={codex:false,claude:false};
  app.evaluate('licenseClient.onServicesChanged(licenseClient.serviceStatus())');
  const noServices=(await app.request('/api/status')).body;
  assert.equal(noServices.connected,true);
  assert.deepEqual(noServices.services,{codex:false,claude:false});
  assert.equal(noServices.claudeEffectiveActive,false);
  assert.equal(app.servers.at(-1).listening,false);
  assert.equal((await app.request('/api/toggle-claude',{enabled:true})).body.error,'service_not_enabled');
  assert.equal(JSON.parse(fs.readFileSync(app.otherSettings,'utf8')).env,undefined);
  options.services={codex:false,claude:true};
  app.evaluate('licenseClient.onServicesChanged(licenseClient.serviceStatus())');
  assert.equal((await app.request('/api/toggle-claude',{enabled:true})).status,200);
  assert.equal((await app.request('/api/disconnect',{})).body.ok,true);
  assert.equal(app.servers.at(-1).listening,false);
});

test("token sign-in, pause, resume and disconnect preserve Codex settings", async t => {
  const app = runtime(t);
  await app.start();
  assert.equal((await app.request("/api/toggle-codex", {})).status, 400);
  await app.request("/api/token-login", { token: "TX-test" });
  assert.equal((await app.request("/api/status")).body.connected, true);
  const saved = JSON.parse(fs.readFileSync(app.sessionPath, "utf8"));
  assert.deepEqual(Object.keys(saved).sort(), ["codexEnabled","version"]);
  assert.equal("claudeEnabled" in saved, false);
  assert.equal((await app.request("/api/toggle-codex", {})).body.codexEnabled, false);
  assert.equal(fs.readFileSync(app.configPath, "utf8"), app.baseline);
  assert.equal((await app.request("/v1/models", undefined, 18921)).status, 401);
  assert.equal((await app.request("/api/toggle-codex", {})).body.codexEnabled, true);
  const disconnected = await app.request("/api/disconnect", {});
  assert.equal(disconnected.body.next, "token");
  assert.equal((await app.request("/api/status")).body.connected, false);
  assert.equal(fs.readFileSync(app.configPath, "utf8"), app.baseline);
  assert.equal(app.calls.includes("/copilot_internal/user"), false);
  assert.deepEqual(app.calls.filter(p=>p.startsWith('/v1/usage:')),['/v1/usage:start','/v1/usage:stop','/v1/usage:start','/v1/usage:stop']);
  app.checkOtherSettings();
});

test("removed GitHub device login routes cannot initiate authorization", async t => {
  const app = runtime(t);
  await app.start();
  for (const url of ["/api/start", "/api/poll"]) {
    assert.equal((await app.request(url, { device_code: "test-device" })).status, 404);
  }
  assert.deepEqual(app.calls.filter(route => route !== "/v1/releases/latest"), []);
  assert.equal((await app.request("/api/status")).body.connected, false);
  assert.equal(fs.existsSync(app.sessionPath), false);
  assert.equal(fs.readFileSync(app.configPath, "utf8"), app.baseline);
});

test("Windows activation, pause, resume and disconnect use managed environment restoration", async t => {
  const app = runtime(t, undefined, { platform: "win32" });
  await app.start();
  await app.request("/api/token-login", { token: "TX-test" });
  const windowsConfig = fs.readFileSync(app.configPath, 'utf8');
  assert.match(windowsConfig, /^requires_openai_auth = true$/m);
  assert.doesNotMatch(windowsConfig, /^(?:env_key|experimental_bearer_token)\s*=/m);
  await app.request("/api/toggle-codex", {});
  await app.request("/api/toggle-codex", {});
  await app.request("/api/disconnect", {});
  assert.deepEqual(app.calls.filter(value => value.startsWith("environment:")), [
    "environment:enable", "environment:restore", "environment:enable", "environment:restore",
  ]);
  assert.equal(app.commands.some(({ command }) => /\bsetx\b|\bREG DELETE\b/i.test(command)), false);
  assert.equal(fs.readFileSync(app.configPath, "utf8"), app.baseline);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform} cold upgrade repairs saved provider IDs without old config or backup`, async t => {
    // 2.3.0 already removed the old provider; only a saved selector carries it.
    const { injectCodexConfig } = require('../src/codex-config');
    const baseline = 'model = "gpt-user-choice"\n\n[mcp_servers.example]\ncommand = "example"\n';
    const app = runtime(t, {codexEnabled:true}, {
      platform, configSource: injectCodexConfig(baseline, 18921, {platform}),
      compatibilityProviderIds: ['kobashi', 'copilot-bridge'],
    });
    assert.equal(fs.existsSync(app.configPath + '.bak'), false);
    await app.start();
    const check = () => {
      const text = fs.readFileSync(app.configPath, 'utf8');
      assert.match(text, /^model_provider = "tokenx"$/m);
      const blocks = new Map();
      for (const block of text.split(/(?=^\[)/m)) {
        const match = block.match(/^\[model_providers\.(?:"([A-Za-z0-9_-]+)"|([A-Za-z0-9_-]+))\]/);
        if (!match) continue;
        const id = match[1] || match[2];
        assert.equal(blocks.has(id), false, 'no duplicate provider definitions');
        blocks.set(id, block);
      }
      for (const id of ['tokenx', 'kobashi', 'copilot-bridge']) {
        const block = blocks.get(id);
        assert.ok(block, `saved provider ${id} remains resolvable`);
        assert.match(block, /^name = "TokenX"$/m);
        assert.match(block, /^base_url = "http:\/\/127\.0\.0\.1:18921\/v1"$/m);
        assert.match(block, /^requires_openai_auth = true$/m);
        assert.doesNotMatch(block, /env_key|experimental_bearer_token/);
      }
      assert.match(text, /\[mcp_servers\.example\]\ncommand = "example"/);
      assert.match(text, /model = "gpt-user-choice"/);
    };
    check();
    await app.evaluate('writeCodexConfig()');
    check();
    await app.request('/api/toggle-codex', {});
    assert.doesNotMatch(fs.readFileSync(app.configPath, 'utf8'), /model_providers/);
    await app.request('/api/toggle-codex', {});
    check();
    await app.request('/api/disconnect', {});
    await app.request('/api/token-login', {token:'TX-test'});
    check();
    app.checkOtherSettings();
  });
}

test('runtime recovers owned provider evidence before replacing the config backup', async t => {
  const old = 'model_provider = "previous-client"\n\n[model_providers.previous-client]\nname = "TokenX"\nbase_url = "http://127.0.0.1:18921/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n';
  const app = runtime(t, {codexEnabled:true}, {backupSource:old});
  await app.start();
  assert.match(fs.readFileSync(app.configPath, 'utf8'), /\[model_providers\.(?:"previous-client"|previous-client)\]/);
  assert.equal(fs.readFileSync(app.configPath + '.bak', 'utf8'), app.baseline);
});

test("Windows environment setup failure restores configuration instead of reporting a ready bridge", async t => {
  const app = runtime(t, undefined, { platform: "win32", environmentFailure: true });
  await app.start();
  const result = await app.request('/api/token-login', { token: 'TX-test' });
  assert.equal(result.body.ok, false);
  assert.equal(result.body.reason, 'codex_environment_unavailable');
  const status = await app.request('/api/status');
  assert.equal(status.body.codexEnabled, false);
  assert.equal(fs.readFileSync(app.configPath, 'utf8'), app.baseline);
  assert.equal(JSON.parse(fs.readFileSync(app.sessionPath, 'utf8')).codexEnabled, false);
  assert.ok(app.calls.includes('environment:restore'));
});

test("Windows resume failure answers the UI, stops usage, and allows a later retry", async t => {
  const options = { platform: "win32", environmentFailure: true };
  const app = runtime(t, { codexEnabled: false }, options);
  await app.start();
  const failed = await app.request('/api/toggle-codex', {});
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, 'codex_environment_unavailable');
  assert.equal(failed.body.codexEnabled, false);
  await app.evaluate('usageReporter.queue');
  const status = await app.request('/api/status');
  assert.equal(status.body.connected, true);
  assert.equal(status.body.codexEnabled, false);
  assert.equal(status.body.authError, 'codex_environment_unavailable');
  assert.equal(fs.readFileSync(app.configPath, 'utf8'), app.baseline);
  assert.equal(JSON.parse(fs.readFileSync(app.sessionPath, 'utf8')).codexEnabled, false);
  assert.deepEqual(app.calls.filter(value => value.startsWith('/v1/usage:')), [
    '/v1/usage:start', '/v1/usage:stop',
  ]);
  assert.equal((await app.request('/v1/models', undefined, 18921)).status, 401);

  options.environmentFailure = false;
  const retried = await app.request('/api/toggle-codex', {});
  assert.equal(retried.status, 200);
  assert.equal(retried.body.codexEnabled, true);
  assert.equal((await app.request('/api/status')).body.authError, null);
  assert.match(fs.readFileSync(app.configPath, 'utf8'), /^requires_openai_auth = true$/m);
});

test("a packaged-style clean profile opens the desktop in native mode without a manually provisioned preference", async t => {
  const app = runtime(t, { codexEnabled: true });
  await app.start();
  assert.equal(fs.existsSync(path.join(path.dirname(app.sessionPath), 'codex-native-auth.json')), false);
  assert.equal(fs.existsSync(app.authPath), false, 'activation does not invent account credentials');
  assert.match(fs.readFileSync(app.configPath, 'utf8'), /^requires_openai_auth = true$/m);
  assert.equal((await app.request('/api/codex/open', {})).body.state, 'opened');
  assert.equal(app.commands.some(({command}) => /OPENAI_(API_KEY|BASE_URL)/.test(command)), false);
  await app.request('/api/disconnect', {});
  assert.equal(fs.readFileSync(app.configPath, 'utf8'), app.baseline);
  assert.equal(fs.existsSync(app.authPath), false);
});

test("an upgraded runtime restores the native backup before opening and keeps later account changes on disconnect", async t => {
  const native = JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null,
    tokens: { access_token: 'FAKE-ACCESS', id_token: 'FAKE-ID', refresh_token: 'FAKE-REFRESH' } });
  const app = runtime(t, { codexEnabled: true }, {
    authSource: '{"OPENAI_API_KEY":"PROXY_MANAGED"}', authBackupSource: native,
  });
  await app.start();
  assert.equal(fs.readFileSync(app.authPath, 'utf8'), native);
  assert.equal(fs.readFileSync(app.authPath + '.bak', 'utf8'), native);
  assert.equal((await app.request('/api/codex/open', {})).body.state, 'opened');
  const refreshed = native.replace('FAKE-ACCESS', 'FAKE-REFRESHED-ACCESS');
  fs.writeFileSync(app.authPath, refreshed);
  await app.request('/api/disconnect', {});
  assert.equal(fs.readFileSync(app.authPath, 'utf8'), refreshed);
  assert.equal(fs.readFileSync(app.authPath + '.bak', 'utf8'), native);
});

test("an explicit legacy preference still configures and opens the API-key route", async t => {
  const app = runtime(t, { codexEnabled: true }, { nativeAuth: false });
  await app.start();
  assert.match(fs.readFileSync(app.configPath, 'utf8'), /^env_key = "OPENAI_API_KEY"$/m);
  assert.equal(JSON.parse(fs.readFileSync(app.authPath, 'utf8')).OPENAI_API_KEY, 'PROXY_MANAGED');
  assert.equal((await app.request('/api/codex/open', {})).body.state, 'opened');
});

test("a resume error after partial configuration rolls back and returns a safe configuration error", async t => {
  const app = runtime(t, { codexEnabled: false }, { platform: "win32" });
  await app.start();
  app.evaluate(`
    const configureBeforeFailure = writeCodexConfig;
    writeCodexConfig = async () => {
      await configureBeforeFailure();
      throw Object.assign(new Error('fixture-only settings failure'), { code: 'EACCES' });
    };
  `);
  const result = await app.request('/api/toggle-codex', {});
  await app.evaluate('usageReporter.queue');
  assert.equal(result.status, 503);
  assert.equal(result.body.error, 'codex_configuration_unavailable');
  assert.equal(result.body.codexEnabled, false);
  assert.equal(fs.readFileSync(app.configPath, 'utf8'), app.baseline);
  assert.equal(fs.existsSync(path.join(path.dirname(app.configPath), 'auth.json')), false);
  assert.deepEqual(app.calls.filter(value => value.startsWith('environment:')), [
    'environment:enable', 'environment:restore',
  ]);
  assert.equal((await app.request('/api/status')).body.usageDiagnostics.reporting, false);
  app.checkOtherSettings();
});

test("Windows system proxy query reads the entire key and prefers the HTTPS proxy", t => {
  const app = runtime(t, undefined, {
    platform: "win32",
    commandOutput(command) {
      if (!command.startsWith("reg query ")) return "";
      assert.doesNotMatch(command, /\/v\b/i);
      return "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:8123;https=127.0.0.1:8443;socks=127.0.0.1:1080\r\n";
    },
  });
  assert.equal(app.evaluate("detectSystemProxy().href"), "http://127.0.0.1:8443/");
});

test("Windows focus uses its isolated dashboard controller", t => {
  const app = runtime(t, undefined, { platform: "win32" });
  app.evaluate("focusAppWindow()");
  assert.equal(app.calls.at(-1),'dashboard:http://127.0.0.1:18922');
});

test("unused URL-opening control cannot pass request data to a Windows shell", async t => {
  const app = runtime(t, undefined, { platform: "win32" });
  await app.start();
  const count = app.commands.length;
  const response = await app.request("/api/open-url", { url: 'https://example.invalid/" & unexpected-command & "' });
  assert.equal(response.status, 404);
  assert.equal(app.commands.length, count);
});

test("window close waits for reloads or another active page before shutting down", async t => {
  const app = runtime(t, undefined, { platform: "win32", noOpen: false, fakeTimers: true });
  await app.start();
  await app.request("/api/closing", {});
  const delay = app.timers.at(-1).delay;
  assert.ok(delay >= 3000 && delay <= 10000);
  assert.equal(app.exits.length, 0);
  await app.request("/api/status");
  await app.fireTimers(delay);
  assert.deepEqual(app.exits, []);
  await app.request("/api/closing", {});
  await app.request("/api/heartbeat", {});
  await app.fireTimers(delay);
  assert.deepEqual(app.exits, []);
  await app.request("/api/closing", {});
  await app.fireTimers(delay);
  assert.deepEqual(app.exits, [0]);
});

test("a no-open native owner does not shut down when web content navigates", async t => {
  const app = runtime(t, undefined, { fakeTimers: true });
  await app.start();
  await app.request("/api/closing", {});
  assert.deepEqual(app.timers, []);
  assert.deepEqual(app.exits, []);
});


test("the exact daily lease timer stops in-flight requests while retaining the activation for reset", async t => {
  const app = runtime(t, { codexEnabled: true }, { fakeTimers: true });
  await app.start();
  app.evaluate(`
    globalThis.testUsageNow = 100; globalThis.testDestroyed = false;
    licenseClient.isLimited = () => true;
    licenseClient.monotonic = () => testUsageNow;
    licenseClient.usageDeadline = 112.5;
    licenseClient.isAuthorized = () => testUsageNow < licenseClient.usageDeadline;
    activeCodexRequests.add({ destroy() { testDestroyed = true; } });
    scheduleUsageDeadline();
  `);
  assert.equal(app.timers.at(-1).delay, 12500);
  app.evaluate('testUsageNow = 112.5');
  await app.fireTimers(12500);
  assert.equal(app.evaluate('testDestroyed'), true);
  const status = await app.request('/api/status');
  assert.equal(status.body.connected, true);
  assert.equal(status.body.codexEnabled, true);
  assert.equal(status.body.verified, false);
});
