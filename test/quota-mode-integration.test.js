const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { LicenseClient } = require('../src/license-client');
const { UsageReporter } = require('../src/usage-reporter');
const { AiCreditReporter } = require('../src/ai-credit-reporter');
const { createUsageObserver } = require('../src/ai-credit-usage');

async function fixture(t) {
  const { default: worker } = await import('../services/cloudflare/src/worker.js');
  const { relay } = await import('../services/edgeone/src/relay.mjs');
  const raw = new DatabaseSync(':memory:');
  const migrations = path.join(__dirname, '../services/cloudflare/migrations');
  for (const file of fs.readdirSync(migrations).filter(x => x.endsWith('.sql')).sort()) raw.exec(fs.readFileSync(path.join(migrations, file), 'utf8'));
  function prepare(sql, args = []) {
    return { bind(...values) { return prepare(sql, values); },
      async first() { return raw.prepare(sql).get(...args) || null; },
      async all() { return { results: raw.prepare(sql).all(...args) }; },
      async run() { return this._run(); },
      _run() {
        const statement = raw.prepare(sql);
        if (statement.columns().length) return { results: statement.all(...args), meta: { changes: 0 } };
        const result = statement.run(...args);
        return { results: [], meta: { changes: Number(result.changes) } };
      } };
  }
  const DB = { prepare, async batch(statements) {
    raw.exec('BEGIN');
    try { const results = statements.map(x => x._run()); raw.exec('COMMIT'); return results; }
    catch (e) { raw.exec('ROLLBACK'); throw e; }
  } };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenx-quota-mode-test-'));
  t.after(() => { raw.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  let now = Date.parse('2026-10-21T03:59:10+08:00') / 1000, mono = 100;
  t.mock.method(Date, 'now', () => now * 1000);
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://api.github.com/copilot_internal/v2/token');
    return Response.json({ token: 'temporary-integration-fixture', expires_at: now + 1800 });
  });
  const env = { DB, ADMIN_SECRET: 'fixture-admin-'.repeat(4), LICENSE_SECRET: 'fixture-license-'.repeat(4), SESSION_SECRET: 'fixture-session-'.repeat(4), COPILOT_GITHUB_TOKEN: 'not-real' };
  async function api(route, body, admin = false, method = 'POST') {
    const response = await relay(new Request('https://fixture-entry.invalid' + route, {
      method, headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer ' + env.ADMIN_SECRET } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { fetchImpl: (url, options) => worker.fetch(new Request(url, options), env) });
    return { status: response.status, body: await response.json() };
  }
  const issued = await api('/admin/api/licenses', { note: 'Quota fixture', deviceLimit: 2, quotaMode: 'credits', dailyLimit: null, creditLimit: 10 }, true);
  assert.equal(issued.status, 201); const license = issued.body.codes[0];
  const clients = [];
  async function make() {
    const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); let stored = null;
    const device = { identity: () => ({ publicKey: key.publicKey.export({ format: 'jwk' }) }),
      sign: value => crypto.sign('sha256', Buffer.from(value), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
      readSession: () => stored, writeSession: value => { stored = value; }, deleteSession: () => { stored = null; } };
    const events = [];
    const client = new LicenseClient({ serviceUrl: 'https://fixture-entry.invalid', device, clock: () => now + 10800,
      monotonicClock: () => mono, transport: (url, body) => {
        if (new URL(url).pathname === '/v1/usage') events.push(JSON.parse(body.message).event);
        return api(new URL(url).pathname, body);
      } });
    const usage = new UsageReporter({ client, device });
    const credits = new AiCreditReporter({ client, device, directory: path.join(directory, String(clients.length)), clock: () => now });
    raw.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').run(license.id);
    await client.activate(license.code);
    const value = { client, device, usage, credits, events }; clients.push(value); return value;
  }
  async function observe(c, { count = 1, known = true, completedAt = now } = {}) {
    for (let i = 0; i < count; i++) {
      const observer = createUsageObserver({ model: 'gpt-6-astra', contentType: 'text/event-stream', clock: () => completedAt,
        onUsage: record => c.credits.record(c.credits.capture(), record) });
      observer.write(Buffer.from('data: ' + JSON.stringify({ type: 'response.completed', response: {
        model: 'gpt-6-astra', usage: known ? { input_tokens: 1000, output_tokens: 100,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } : null } }) + '\n\n'));
      observer.finish();
    }
    await c.credits.flush({ force: true }); await c.credits.settle();
    assert.equal(c.credits.diagnostics().pendingRequests, 0);
  }
  async function policy(mode, limit, resetTime = '04:00') {
    const result = await api('/admin/api/licenses', { action: 'set-daily-limit', id: license.id, quotaMode: mode,
      dailyLimit: mode === 'time' ? limit : null, creditLimit: mode === 'credits' ? limit : null, ...(mode === 'time' ? { resetTime } : {}) }, true);
    assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body;
  }
  async function status(c) {
    const message = JSON.stringify({ domain: 'tokenx-usage-v2', session: c.client.session.session,
      runId: crypto.randomUUID(), sequence: 1, event: 'status', creditQuotaProtocol: 2 });
    const result = await c.client.request('/v1/usage', { message, signature: c.device.sign(message) });
    c.client.applyUsage(result, { event: 'status' }); return result;
  }
  return { api, raw, license, make, observe, policy, status, get now() { return now; }, advance(seconds) { now += seconds; mono += seconds; } };
}

test('assigned credits remain exhausted across reset boundaries until the administrator raises the total allowance', async t => {
  const f = await fixture(t), a = await f.make(), b = await f.make();
  await a.client.checkCreditAccess('gpt-6-astra');
  await f.observe(a, { count: 5 }); // 7.5 credits
  const first = await f.status(b);
  assert.equal(first.quota.mode, 'credits'); assert.equal(first.quota.usedCredits, 7.5); assert.equal(first.quota.remainingCredits, 2.5);
  f.advance(10); const unchanged = await f.status(a);
  assert.equal(unchanged.quota.usedCredits, 7.5, 'idle seconds are not AI credits');
  await b.client.checkCreditAccess('gpt-6-astra');
  await f.observe(b, { count: 2 }); // completed requests can overrun by their actual cost
  assert.equal((await f.status(a)).quota.usedCredits, 10.5);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /credit_limit_reached/);
  await assert.rejects(b.client.checkCreditAccess('gpt-6-astra'), /credit_limit_reached/);
  assert.equal(a.client.hasSession(), true); assert.equal(b.client.hasSession(), true);
  f.advance(41); // 04:00:01 Beijing
  const reset = await f.status(a);
  assert.equal(reset.quota.scope, 'lifetime'); assert.equal(reset.quota.nextResetAt, null);
  assert.equal(reset.quota.usedCredits, 10.5); assert.equal(reset.quota.remainingCredits, 0);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /credit_limit_reached/);
  const extended = await f.api('/admin/api/licenses/' + f.license.id + '/renew', { expiresAt: f.now + 86400 * 10 }, true);
  assert.equal(extended.status, 200);
  assert.equal((await f.status(a)).quota.exhausted, true, 'expiry renewal is not a credit refill');
  await f.policy('credits', 20); await a.client.checkCreditAccess('gpt-6-astra');
  assert.equal(a.client.quota.usedCredits, 10.5); assert.equal(a.client.quota.remainingCredits, 9.5);
  const history = await f.api('/admin/api/upstream-check', { action: 'license-credit-history', id: f.license.id, days: 7 }, true);
  assert.equal(history.body.total.estimatedCredits, 10.5);
});

test('Codex and Claude share one license and credit ledger, and an Admin service edit gates the next Claude request',async t=>{
  const http=require('node:http');
  const {Readable,Writable}=require('node:stream');
  const {createClaudeBridge}=require('../src/claude-bridge-lifecycle');
  const {createClaudeSettings}=require('../src/claude-settings');
  const f=await fixture(t);
  const services=(codex,claude,expectedServicesVersion)=>f.api('/admin/api/licenses',{
    action:'set-services',id:f.license.id,expectedServicesVersion,services:{codex,claude},
  },true);
  assert.equal((await services(true,true,0)).status,200);
  const a=await f.make();
  assert.deepEqual(a.client.serviceStatus(),{codex:true,claude:true,grok:false});
  // This observer is the one attached to the Codex upstream reply.
  await f.observe(a); // 1000 ordinary input, 100 output at the Astra rate = 1.5 credits
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'tokenx-services-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const settings=createClaudeSettings({home,env:{},platform:'linux'});
  let sent=0;
  const bridge=createClaudeBridge({
    client:a.client,reporter:a.credits,settings,version:'2.4.3',
    syncUsage:()=>a.usage.update(true),persist(){},
    catalogToken:()=>a.client.token({service:'claude'}),modelToken:()=>a.client.token({service:'claude'}),
    invalidateToken(){},isAuthFailure:()=>false,
    fetchCatalog:async()=>[{id:'claude-sonnet-4.6',name:'Claude Sonnet 4.6',vendor:'Anthropic',
      supported_endpoints:['/v1/messages'],capabilities:{type:'chat',supports:{streaming:true,tool_calls:true}}}],
    request:async(options,receive)=>new Writable({write(chunk,encoding,done){
      assert.equal(options.hostname,'api.githubcopilot.com');
      assert.equal(options.headers.Authorization,'Bearer temporary-integration-fixture');
      assert.equal(JSON.parse(chunk).model,'claude-sonnet-4.6');
      sent++;done();
    },final(done){
      const upstream=Readable.from([Buffer.from(JSON.stringify({id:'fixture',role:'assistant',type:'message',model:'claude-sonnet-4.6',
        content:[{type:'text',text:'ok'}],usage:{input_tokens:1000,output_tokens:100,cache_read_input_tokens:0,cache_creation_input_tokens:0}}))]);
      upstream.statusCode=200;upstream.headers={'content-type':'application/json'};receive(upstream);done();
    }}),
  });
  t.after(()=>bridge.stop());
  await bridge.applyEnabled(true);
  const cli=JSON.parse(fs.readFileSync(path.join(home,'.claude/settings.json'))).env;
  function message(){
    return new Promise((resolve,reject)=>{
      const req=http.request(cli.ANTHROPIC_BASE_URL+'/v1/messages',{method:'POST',headers:{'content-type':'application/json',
        Authorization:'Bearer '+cli.ANTHROPIC_AUTH_TOKEN}},res=>{
        const parts=[];res.on('data',p=>parts.push(p));res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(parts))}));
      });req.on('error',reject);req.end(JSON.stringify({model:'claude-sonnet-4.6',max_tokens:32,messages:[{role:'user',content:'hello'}]}));
    });
  }
  const first=await message();assert.equal(first.status,200,JSON.stringify(first.body));
  await a.credits.flush({force:true});await a.credits.settle();
  const history=await f.api('/admin/api/upstream-check',{action:'license-credit-history',id:f.license.id,days:7},true);
  assert.equal(history.body.total.pricedRequests,2);
  assert.equal(history.body.quota.usedCredits,1.95);
  assert.equal(history.body.quota.remainingCredits,8.05);
  assert.equal((await services(true,false,1)).status,200);
  const denied=await message();assert.equal(denied.status,403,JSON.stringify(denied));
  assert.equal(sent,1);assert.equal(a.client.hasSession(),true);
  await a.credits.beforeInference('gpt-6-astra','codex');
  assert.deepEqual(a.client.serviceStatus(),{codex:true,claude:false,grok:false});
  const grokGrant=await f.api('/admin/api/licenses',{action:'set-services',id:f.license.id,
    expectedServicesVersion:2,services:{codex:true,claude:false,grok:true}},true);
  assert.equal(grokGrant.status,200);
  await f.status(a);
  await a.credits.beforeInference('grok-4.7','grok');
  const grokUsage=createUsageObserver({model:'grok-4.7',contentType:'application/json',clock:()=>f.now,
    onUsage:record=>a.credits.record(a.credits.capture(),record)});
  grokUsage.write(Buffer.from(JSON.stringify({model:'grok-4.7',usage:{input_tokens:1000,output_tokens:100,
    input_tokens_details:{cached_tokens:0,cache_write_tokens:0}}})));
  grokUsage.finish();
  await a.credits.flush({force:true});await a.credits.settle();
  const combined=await f.api('/admin/api/upstream-check',{action:'license-credit-history',id:f.license.id,days:7},true);
  assert.equal(combined.body.total.pricedRequests,3);
  assert.equal(combined.body.quota.usedCredits,2.21);
  assert.equal(combined.body.quota.remainingCredits,7.79);
});

test('exclusive mode switches and limit changes retain measured use instead of resetting the budget', async t => {
  const f = await fixture(t), a = await f.make(); await f.observe(a, { count: 2 });
  await f.policy('none', null); assert.equal((await f.status(a)).quota.mode, 'none');
  await f.observe(a); // usage while unlimited is still recorded
  await f.policy('credits', 4);
  const low = await f.status(a); assert.equal(low.quota.usedCredits, 4.5); assert.equal(low.quota.exhausted, true);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /credit_limit_reached/);
  await f.policy('credits', 20); await a.client.checkCreditAccess('gpt-6-astra');
  assert.equal((await f.status(a)).quota.usedCredits, 4.5);
  await f.policy('time', 2);
  const time = await f.status(a); assert.equal(time.quota.mode, 'time'); assert.equal(time.usage.limitSeconds, 120);
  assert.equal(time.quota.creditLimit, null);
  const invalid = await f.api('/admin/api/licenses', { action: 'set-daily-limit', id: f.license.id,
    quotaMode: 'credits', dailyLimit: 1, creditLimit: 10 }, true);
  assert.equal(invalid.status, 400);
  assert.equal((await f.status(a)).quota.mode, 'time');
});

test('unknown and late reported usage remains part of the lifetime allowance after a day boundary', async t => {
  const f = await fixture(t), a = await f.make();
  await assert.rejects(a.client.checkCreditAccess('model-with-no-price'), /model_pricing_unavailable/);
  await f.observe(a, { known: false });
  const missing = await f.status(a); assert.equal(missing.quota.accountingBlocked, true);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /credit_usage_unavailable/);
  assert.equal(a.client.hasSession(), true);
  const previous = f.now; f.advance(51);
  await f.observe(a, { completedAt: previous });
  const current = await f.status(a);
  assert.equal(current.quota.accountingBlocked, true); assert.equal(current.quota.usedCredits, 1.5);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /credit_usage_unavailable/);
  await f.policy('credits', 100);
  assert.equal((await f.status(a)).quota.accountingBlocked, true, 'adding credit does not invent missing usage');
});

test('old clients cannot silently use a newly credit-limited code as unlimited time', async t => {
  const f = await fixture(t), a = await f.make();
  const oldChallenge = await f.api('/v1/challenge', { purpose: 'activate', code: f.license.code,
    publicKey: a.device.identity().publicKey, usageProtocol: 2 });
  assert.equal(oldChallenge.body.error, 'client_update_required');
  const message = JSON.stringify({ domain: 'tokenx-usage-v2', session: a.client.session.session,
    runId: crypto.randomUUID(), sequence: 1, event: 'status' });
  const oldReport = await f.api('/v1/usage', { message, signature: a.device.sign(message) });
  assert.equal(oldReport.body.error, 'authorization_changed');
  const invalidated = await f.api('/admin/api/licenses/' + f.license.id + '/disable', {}, true);
  assert.equal(invalidated.status, 200);
  f.advance(51); // resets must not undo a manual disable
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /license_disabled|authorization_changed|device_mismatch/);
});

test('a completed request can be accounted for after plan expiry without issuing new access or sticking its acknowledgement', async t => {
  const f = await fixture(t), a = await f.make();
  const expiry = await f.api('/admin/api/licenses/' + f.license.id + '/renew', { expiresAt: f.now + 5 }, true);
  assert.equal(expiry.status, 200);
  f.advance(6);
  await f.observe(a);
  assert.equal(a.credits.diagnostics().pendingRequests, 0);
  await assert.rejects(a.client.checkCreditAccess('gpt-6-astra'), /license_expired/);
  assert.equal(a.client.hasSession(), false);
});

test('a credit acknowledgement revealing a new time limit cannot reuse an unlimited time snapshot', async t => {
  const f = await fixture(t), a = await f.make();
  assert.equal(a.client.usage.limitSeconds, null);
  await f.policy('time', 1);
  await f.observe(a); // ACK supplies the new policy before the next time report.
  assert.equal(a.client.quota.mode, 'time');
  assert.equal(a.client.isAuthorized(), false, 'time mode needs usage/lease for the same policy version');
  await f.status(a); await a.usage.update(true);
  assert.equal(a.client.usage.limitSeconds, 60);
  assert.equal(a.client.isAuthorized(), true);
});

test('multiple calendar days contribute to one cumulative credit allowance after token renewal', async t => {
  const f = await fixture(t), a = await f.make();
  await f.observe(a, { count: 2 });
  f.advance(86400 + 2);
  // A new token lease does not represent a new credit grant.
  await a.client.renew(); await f.observe(a);
  const snapshot = await f.status(a);
  assert.equal(snapshot.quota.usedCredits, 4.5); assert.equal(snapshot.quota.remainingCredits, 5.5);
  assert.equal(snapshot.quota.nextResetAt, null);
  const history = await f.api('/admin/api/upstream-check', { action: 'license-credit-history', id: f.license.id, days: 7 }, true);
  assert.equal(history.body.total.estimatedCredits, 4.5);
  assert.equal(history.body.quota.usedCredits, history.body.total.estimatedCredits);
  assert.equal(history.body.history.filter(day => day.reportedRequests > 0).length, 2);
});

test('an exhausted credit account polls for an administrator refill rather than starting a daily allowance', async t => {
  const f = await fixture(t), a = await f.make();
  await a.usage.update(true); await f.observe(a, { count: 7 });
  f.advance(50); await a.usage.update(true);
  assert.equal(a.events.at(-1), 'status'); assert.equal(a.client.quota.exhausted, true);
  f.advance(86400); await a.client.renew(); await a.usage.update(true);
  assert.equal(a.events.at(-1), 'status'); assert.equal(a.client.quota.usedCredits, 10.5);
  assert.equal(a.client.isAuthorized(), false);
  await f.policy('credits', 20); f.advance(51); await a.usage.update(true);
  assert.equal(a.client.quota.exhausted, false); assert.equal(a.client.quota.remainingCredits, 9.5);
  await a.client.checkCreditAccess('gpt-6-astra');
});
