const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const source = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));

function discovery(overrides = {}) {
  const context = vm.createContext({
    ensureCopilotToken: async () => "test", isAuthFailureBody: () => false,
    codexCapabilities: { setAccount() {} }, stopCodexRequests() {}, stopCodexClientWatch() {}, dbg() {}, copilotToken: null, copilotTokenExpiry: 0,
    currentCodexAccount: () => "fixture-account", ...overrides,
  });
  vm.runInContext(source.slice(source.indexOf("let copilotModelsCache ="), source.indexOf("// ─── Codex proxy server")), context);
  return context;
}

test("late model discovery from a previous account cannot populate or clear the new account cache", async () => {
  const context = discovery();
  const replies = [];
  context.requestCopilotModels = () => new Promise(resolve => replies.push(resolve));
  const old = context.getCopilotModelsRaw();
  const rejected = assert.rejects(old, /account changed/);
  await tick(); context.clearCopilotModelCache();
  const fresh = context.getCopilotModelsRaw(); await tick();
  replies[0]({ status: 200, raw: JSON.stringify({ data: [{ id: "old" }] }) });
  await rejected;
  const deduped = context.getCopilotModelsRaw(); await tick();
  assert.equal(replies.length, 2, "old request must not clear the new in-flight promise");
  replies[1]({ status: 200, raw: JSON.stringify({ data: [{ id: "new" }] }) });
  assert.equal((await fresh)[0].id, "new");
  assert.equal((await deduped)[0].id, "new");
  assert.equal((await context.getCopilotModelsRaw())[0].id, "new");
});

test("strict and stale-permitted callers share only the live fetch, in either joining order", async () => {
  for (const strictFirst of [true, false]) {
    const context = discovery();
    context.requestCopilotModels = async () => ({ status: 200, raw: '{"data":[{"id":"known"}]}' });
    await context.getCopilotModelsRaw();
    let fail, calls = 0;
    context.requestCopilotModels = () => { calls++; return new Promise((resolve, reject) => { fail = reject; }); };
    const first = context.getCopilotModelsRaw({ force: true, allowStale: !strictFirst });
    const second = context.getCopilotModelsRaw({ allowStale: strictFirst });
    const rejected = assert.rejects(strictFirst ? first : second, /lookup failed/);
    await tick(); fail(new Error("lookup failed"));
    await rejected;
    assert.equal((await (strictFirst ? second : first))[0].id, "known");
    assert.equal(calls, 1);
  }
});

test("a same-license source switch cancels old work, clears the picker, and preserves the local process watcher", async () => {
  let scope = "source-a", stopped = 0, reset = 0, watchersStopped = 0, discoveryCalls = 0;
  const scopes = [];
  const context = discovery({
    currentCodexAccount: () => scope, codexEnabled: true,
    licenseClient: { allowsService: () => true, grant: { copilotToken: "new-grant", tokenExpiresAt: 123 } },
    stopCodexRequests() { stopped++; }, resetCodexModelSession() { reset++; },
    stopCodexClientWatch() { watchersStopped++; }, codexCapabilities: { setAccount(value) { scopes.push(value); } },
  });
  context.requestCopilotModels = async () => { discoveryCalls++; return { status: 200, raw: '{"data":[{"id":"old"}]}' }; };
  await context.getCopilotModelsRaw();
  let release;
  context.ensureCopilotToken = () => new Promise(resolve => { release = resolve; });
  const pending = context.getCopilotModelsRaw({ force: true });
  const staleRejected = assert.rejects(pending, /account changed/);
  await tick();
  scope = "source-b";
  context.clearCopilotModelCache({ sourceChanged: true });
  release("late-grant");
  await staleRejected;
  assert.equal(discoveryCalls, 1, "an old token completing late must not start discovery");
  assert.equal(stopped, 1); assert.equal(reset, 1); assert.equal(watchersStopped, 0);
  assert.deepEqual(scopes, ["source-b"]);
  assert.equal(context.copilotToken, "new-grant");
  context.ensureCopilotToken = async () => "new-grant";
  context.requestCopilotModels = async () => { throw Error("offline"); };
  await assert.rejects(context.getCopilotModelsRaw(), /offline/);
  scope = null;
  await assert.rejects(context.getCopilotModelsRaw(), /No active/);
});

test("late upstream tokens cannot overwrite a newer TokenX activation", async () => {
  let reply;
  const licenseClient = { generation:1, isAuthorized:()=>true, allowsService:()=>true, tick:async()=>{},
    token:()=>new Promise(resolve=>{reply=resolve;}), grant:{tokenExpiresAt:123} };
  const context = vm.createContext({ licenseClient,codexEnabled:true,syncUsage:async()=>{},copilotToken:'old-token',copilotTokenExpiry:123 });
  vm.runInContext(source.slice(source.indexOf('async function ensureCopilotToken()'),
    source.indexOf('// This timer checks local deadlines')),context);
  const pending=context.ensureCopilotToken();
  await tick();
  licenseClient.generation++;context.copilotToken='new-token';context.copilotTokenExpiry=456;
  reply('late-old-token');await assert.rejects(pending,/Activation changed/);
  assert.equal(context.copilotToken,'new-token');assert.equal(context.copilotTokenExpiry,456);
});

test("a concurrent renewal on the same license cannot reinstall an older returned bearer", async () => {
  let release;
  const client = {
    generation: 1, grant: {copilotToken:"old",tokenExpiresAt:123}, allowsService:()=>true,
    isAuthorized:()=>true, tick:async()=>{}, token:()=>new Promise(resolve=>{release=resolve;}),
  };
  const context = vm.createContext({licenseClient:client,codexEnabled:true,syncUsage:async()=>{},copilotToken:"old",copilotTokenExpiry:123});
  vm.runInContext(source.slice(source.indexOf("async function ensureCopilotToken()"),source.indexOf("// This timer checks local deadlines")),context);
  const pending = context.ensureCopilotToken();
  await tick();
  client.grant={copilotToken:"new",tokenExpiresAt:456};context.copilotToken="new";context.copilotTokenExpiry=456;
  release("old");
  await assert.rejects(pending,{code:"operation_cancelled"});
  assert.equal(context.copilotToken,"new");
});
