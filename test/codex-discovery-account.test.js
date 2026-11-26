const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const source = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));

test("late model discovery from a previous account cannot populate or clear the new account cache", async () => {
  const context = vm.createContext({
    ensureCopilotToken: async () => "test", isAuthFailureBody: () => false,
    codexCapabilities: { setAccount() {} }, stopCodexClientWatch() {}, dbg() {}, copilotToken: null, copilotTokenExpiry: 0,
  });
  vm.runInContext(source.slice(source.indexOf("let copilotModelsCache ="), source.indexOf("// ─── Codex proxy server")), context);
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
