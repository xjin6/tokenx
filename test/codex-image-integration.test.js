const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const {createCodexImageGateway} = require('../src/codex-image-gateway');
const {imageEndpointForPath} = require('../src/codex-image-generation');
const {createImageTool} = require('../src/codex-image-mcp');

const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
const imageAndProxy = source.slice(source.indexOf('const codexImageGateway ='), source.indexOf('// ─── UI server'));
const model = 'gpt-image-2.5-flare';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.closeAllConnections();server.close(resolve);}));
  return server.address().port;
}

async function fixture(t) {
  const requests = [], checks = [], records = [];
  const client = {
    session: {licenseId:'fixture'}, generation:1, servicesVersion:1, quota:{settingsVersion:1},
    grant:{imageUsageReporting:1}, hasSession:() => true, allowsService:() => true,
    isCreditLimited:() => true, serverNow:() => 100,
  };
  const token = { async get() { return 'fixture-upstream'; } };
  const upstreamPort = await listen(t, http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({path:req.url, headers:req.headers, body:JSON.parse(Buffer.concat(chunks))});
    const imageTokens = req.url.endsWith('/edits') ? 1024 : 0;
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({data:[{b64_json:png}],usage:{input_tokens:30 + imageTokens,
      input_tokens_details:{text_tokens:30, image_tokens:imageTokens}, output_tokens:196}}));
  }));
  const reporter = { accessBlocked:() => false, capture:() => ({licenseId:client.session.licenseId}),
    record:(identity, record) => records.push({identity, record}),
    beforeInference:async (target, service) => { checks.push([target, service]); } };
  const context = vm.createContext({http, Buffer, createCodexImageGateway, imageEndpointForPath,
    COPILOT_API:'fixture.invalid', codexEnabled:true, shuttingDown:false,
    currentCodexAccount:() => client.session.licenseId, codexConfigGeneration:1, copilotModelsGeneration:1,
    activeCodexRequests:new Set(), licenseClient:client, aiCreditReporter:reporter,
    ensureCopilotToken:() => token.get(), getCopilotModelsRaw:opts => {
      assert.equal(opts.allowStale, false);
      return [{id:model, capabilities:{type:'image'}, supported_endpoints:['/v1/images/generations','/v1/images/edits']}];
    },
    upstreamHttpsRequest:async (options, receive) => {
      assert.equal(options.hostname, 'fixture.invalid');
      return http.request({...options, hostname:'127.0.0.1',port:upstreamPort}, receive);
    }});
  const port = await listen(t, vm.runInContext(imageAndProxy + '\nproxy;', context));
  const url = 'http://127.0.0.1:' + port + '/v1';
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-image-integration-'));
  t.after(() => fs.rmSync(homeDir,{recursive:true,force:true}));
  return {tool:createImageTool({homeDir,gatewayBaseUrl:url}), url, requests, checks, records, client, reporter, token};
}

test('TokenX image tool generates and edits original bytes under one licensed Codex session', async t => {
  const f = await fixture(t);
  const generated = await f.tool({prompt:'fixture generate'});
  assert.equal(generated.isError, false);
  assert.equal(generated.structuredContent.model, model);
  assert.deepEqual(fs.readFileSync(generated.structuredContent.saved_path), Buffer.from(png,'base64'));
  const edited = await f.tool({prompt:'fixture edit',referenced_image_paths:[generated.structuredContent.saved_path]});
  assert.equal(edited.isError, false);
  assert.equal(edited.content[1].data,png);
  assert.deepEqual(f.requests.map(r => [r.path,r.body.model,r.headers.authorization]), [
    ['/v1/images/generations',model,'Bearer fixture-upstream'], ['/v1/images/edits',model,'Bearer fixture-upstream'],
  ]);
  assert.equal(f.requests[1].body.images[0].image_url,'data:image/png;base64,' + png);
  assert.deepEqual(f.checks,[[model,'codex'],[model,'codex']]);
  assert.deepEqual(f.records.map(({identity,record}) =>
    [identity.licenseId,record.model,record.inputTokens,record.imageInputTokens,record.outputTokens]),
    [['fixture',model,30,0,196],['fixture',model,1054,1024,196]]);
});

test('older servers receive their supported counter schema and policy changes during renewal recheck the resolved model', async t => {
  const f = await fixture(t);
  f.client.grant = {};
  f.token.get = async () => { f.client.quota.settingsVersion++; return 'fixture-upstream'; };
  assert.equal((await f.tool({prompt:'fixture'})).isError,false);
  assert.deepEqual(f.checks,[[model,'codex'],[model,'codex']]);
  assert.deepEqual(Object.keys(f.records[0].record).sort(),
    ['cachedInputTokens','cacheWriteTokens','completedAt','inputTokens','model','outputTokens'].sort());
});

test('denied Codex grants, an exhausted allowance and foreign browser origins never start an image request', async t => {
  const f = await fixture(t);
  f.client.allowsService = () => false;
  assert.equal((await f.tool({prompt:'disabled'})).isError,true);
  f.client.allowsService = () => true;
  f.reporter.beforeInference = async () => { throw Object.assign(Error(),{code:'credit_limit_reached'}); };
  const post = headers => fetch(f.url + '/images/generations',{method:'POST',
    headers:{'content-type':'application/json',...headers}, body:JSON.stringify({model:'gpt-image-2',prompt:'fixture'})});
  const rejected = await post({});
  assert.equal(rejected.status,429);
  assert.equal((await rejected.json()).error.code,'credit_limit_reached');
  const wrongOrigin = await post({origin:'https://example.invalid'});
  assert.equal(wrongOrigin.status,403);
  assert.equal((await wrongOrigin.json()).error,'invalid_origin');
  assert.equal(f.requests.length,0);
  assert.equal(f.records.length,0);
});
