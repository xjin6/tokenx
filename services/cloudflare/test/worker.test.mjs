import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import worker,{getUpstream} from '../src/worker.js';
import {dailyPeriod} from '../src/daily-usage.js';

function database() {
  const db=new DatabaseSync(':memory:');for(const migration of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  let writes=0;
  function run(sql,args){
    const before=db.prepare('SELECT total_changes() AS total').get().total;
    const result=db.prepare(sql).run(...args);writes+=Number(result.changes);
    return {meta:{changes:Number(db.prepare('SELECT total_changes() AS total').get().total-before)}};
  }
  function prepare(sql,args=[]) {return {
    bind(...v){return prepare(sql,v);},
    async first(){return db.prepare(sql).get(...args)||null;},
    async all(){return {results:db.prepare(sql).all(...args)};},
    async run(){return run(sql,args);},
    _run(){return run(sql,args);}
  };}
  return {prepare,async batch(statements){db.exec('BEGIN');try{const out=statements.map(s=>s._run());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}},close(){db.close();},get writes(){return writes;}};
}
async function device(){const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);return {publicKey:await crypto.subtle.exportKey('jwk',keys.publicKey),async sign(message){return Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,new TextEncoder().encode(message))).toString('base64url');}};}
function setup(t) {
  const DB=database();t.after(()=>DB.close());let upstreamCalls=0;
  const env={DB,ADMIN_SECRET:'admin-secret-'.repeat(4),LICENSE_SECRET:'license-secret-'.repeat(4),SESSION_SECRET:'session-secret-'.repeat(4),COPILOT_GITHUB_TOKEN:'test-long-lived-secret'};
  t.mock.method(globalThis,'fetch',async request=>{upstreamCalls++;assert.equal(request,'https://api.github.com/copilot_internal/v2/token');return Response.json({token:'temporary-test-token',expires_at:Math.floor(Date.now()/1000)+1800});});
  async function call(path,body,admin=false,extra={},method=body===undefined?'GET':'POST'){const response=await worker.fetch(new Request('https://test.workers.dev'+path,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);return {status:response.status,body:await response.json()};}
  async function issue(){return (await call('/admin/api/licenses',{note:'Test person'},true)).body.codes[0];}
  async function challenge(dev,code,purpose='activate',session){return (await call('/v1/challenge',{purpose,code,session,publicKey:dev.publicKey})).body;}
  async function prove(dev,c,purpose='activate'){return call('/v1/'+purpose,{challengeId:c.challengeId,signature:await dev.sign(c.message)});}
  async function resetRate(id){await DB.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(id).run();await DB.prepare('UPDATE license_devices SET last_challenge_at=0 WHERE license_id=?').bind(id).run();}
  return {env,call,issue,challenge,prove,resetRate,get upstreamCalls(){return upstreamCalls;}};
}

test('administrator authentication, encrypted code retrieval, secret redaction and input boundaries',async t=>{
  const app=setup(t);
  assert.equal((await app.call('/admin/api/licenses',undefined)).status,401);
  assert.equal((await app.call('/admin/api/licenses',{note:'x'},true,{Origin:'https://evil.test'})).status,403);
  const code=await app.issue();assert.match(code.code,/^TX-(?:[A-F0-9]{5}-){7}[A-F0-9]{5}$/);
  const list=await app.call('/admin/api/licenses',undefined,true);
  assert.equal(list.body.licenses.length,1);
  const text=JSON.stringify(list);assert.equal(list.body.licenses[0].code,code.code);assert.ok(!text.includes('code_digest'));assert.ok(!text.includes('code_ciphertext'));assert.ok(!text.includes(app.env.COPILOT_GITHUB_TOKEN));
  assert.equal((await app.call('/admin/api/licenses',{note:'x'.repeat(9000)},true)).status,413);
});

const codexOnly = {codex:true,claude:false}, claudeOnly = {codex:false,claude:true};
const allServices = {codex:true,claude:true}, noServices = {codex:false,claude:false};
const adminServices = services => ({grok:false,antigravity:false,workbuddy:false,...services});

async function serviceGrant(app, dev, issued, options = {}) {
  await app.resetRate(issued.id);
  const purpose = options.session ? 'renew' : 'activate';
  const challenge = await app.call('/v1/challenge', {
    purpose, publicKey:dev.publicKey, usageProtocol:2, creditQuotaProtocol:2,
    ...(options.legacy ? {} : {serviceProtocol:options.serviceProtocol??1}),
    ...(options.session ? {session:options.session} : {code:issued.code}),
  });
  if(challenge.status!==200)return challenge;
  assert.equal(JSON.parse(challenge.body.message).serviceProtocol,options.legacy?undefined:options.serviceProtocol??1);
  return app.prove(dev,challenge.body,purpose);
}
const editServices = (app,id,services,expectedServicesVersion) =>
  app.call('/admin/api/licenses',{action:'set-services',id,services,expectedServicesVersion},true);
async function serviceReport(app,dev,grant,fields={}){
  const message=JSON.stringify({domain:'tokenx-usage-v2',session:grant.session,runId:crypto.randomUUID(),sequence:1,
    creditQuotaProtocol:2,event:'status',...fields});
  return app.call('/v1/usage',{message,signature:await dev.sign(message)});
}

test('service masks default to Codex, support any subset, are versioned and survive replacement',async t=>{
  const app=setup(t),issued=await app.issue();
  assert.deepEqual(issued.services,adminServices(codexOnly));assert.equal(issued.servicesVersion,0);
  for(const invalid of [null,[],{}, {codex:true},{codex:1,claude:false},{...allServices,other:false}]){
    assert.equal((await app.call('/admin/api/licenses',{note:'Invalid',services:invalid},true)).body.error,'invalid_services');
  }
  const bulk=await app.call('/admin/api/licenses',{note:'Bulk',count:2,services:claudeOnly},true);
  assert.equal(bulk.status,201);assert.deepEqual(bulk.body.codes.map(c=>c.services),[adminServices(claudeOnly),adminServices(claudeOnly)]);
  assert.equal((await app.call('/admin/api/licenses',{action:'set-services',id:issued.id,services:allServices,expectedServicesVersion:0})).status,401);
  const [a,b]=await Promise.all([editServices(app,issued.id,allServices,0),editServices(app,issued.id,claudeOnly,0)]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const winner=a.status===200?a:b, other=a.status===409?a:b;
  assert.equal(other.body.error,'services_changed');
  assert.deepEqual(other.body.services,winner.body.services);
  const retry=await editServices(app,issued.id,winner.body.services,0);
  assert.equal(retry.body.changed,false);assert.equal(retry.body.servicesVersion,1);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM admin_events WHERE action='set-services' AND license_id=?").bind(issued.id).first()).n,1);
  const codeRow=(await app.call('/admin/api/licenses',undefined,true)).body.licenses.find(row=>row.id===issued.id);
  assert.deepEqual(codeRow.services,winner.body.services);assert.equal(codeRow.servicesVersion,1);
  const replaced=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.equal(replaced.status,200);assert.deepEqual(replaced.body.services,winner.body.services);
  assert.equal((await editServices(app,issued.id,noServices,1)).body.error,'already_replaced');
});

test('a metadata-only session can connect offline upstream, receive a grant edit, and settle shared time',async t=>{
  const app=setup(t),dev=await device(),issued=(await app.call('/admin/api/licenses',{note:'No services',services:noServices},true)).body.codes[0];
  const first=await serviceGrant(app,dev,issued);assert.equal(first.status,200);
  assert.equal(first.body.copilotToken,null);assert.deepEqual(first.body.services,noServices);
  assert.ok(first.body.session);assert.equal(app.upstreamCalls,0);
  const plain=await serviceReport(app,dev,first.body);
  assert.equal(plain.status,200);assert.deepEqual(plain.body.services,noServices);
  const denied=await serviceReport(app,dev,first.body,{service:'claude'});
  assert.equal(denied.status,403);assert.equal(denied.body.error,'service_not_enabled');
  assert.deepEqual(denied.body.services,noServices);assert.equal(denied.body.servicesVersion,0);
  assert.equal((await serviceReport(app,dev,first.body,{event:'start'})).body.error,'service_not_enabled');
  assert.equal(app.upstreamCalls,0);
  assert.equal((await editServices(app,issued.id,claudeOnly,0)).status,200);
  const refreshed=await serviceReport(app,dev,first.body);
  assert.deepEqual(refreshed.body.services,claudeOnly);assert.equal(refreshed.body.servicesVersion,1);
  const granted=await serviceGrant(app,dev,issued,{session:first.body.session});assert.equal(granted.body.copilotToken,'temporary-test-token');
  const run=crypto.randomUUID();
  const start=await serviceReport(app,dev,granted.body,{runId:run,event:'start'});
  assert.equal(start.status,200);assert.equal(start.body.usage.active,true);
  assert.equal((await editServices(app,issued.id,noServices,1)).status,200);
  assert.equal((await serviceReport(app,dev,granted.body,{runId:run,event:'heartbeat',sequence:2})).status,403);
  const stopped=await serviceReport(app,dev,granted.body,{runId:run,event:'stop',sequence:3});
  assert.equal(stopped.status,200);assert.equal(stopped.body.usage.active,false);assert.deepEqual(stopped.body.services,noServices);
  assert.equal((await serviceGrant(app,dev,issued,{session:granted.body.session})).body.copilotToken,null);
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM license_devices WHERE license_id=?').bind(issued.id).first()).n,1);
});

test('legacy proofs cannot grant removed Codex on activation, renewal or after an edit during the challenge',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();
  const first=await serviceGrant(app,dev,issued,{legacy:true});assert.equal(first.status,200);
  assert.equal((await serviceReport(app,dev,first.body,{service:'claude',serviceProtocol:1})).body.error,'invalid_request');
  await app.resetRate(issued.id);
  const pending=await app.call('/v1/challenge',{purpose:'renew',session:first.body.session,publicKey:dev.publicKey,usageProtocol:2});
  assert.equal((await editServices(app,issued.id,claudeOnly,0)).status,200);
  assert.equal((await app.prove(dev,pending.body,'renew')).body.error,'authorization_changed');
  assert.equal((await serviceGrant(app,dev,issued,{legacy:true,session:first.body.session})).body.error,'authorization_changed');
  assert.equal((await serviceGrant(app,dev,issued,{legacy:true})).status,426);
  assert.equal((await serviceReport(app,dev,first.body)).body.error,'authorization_changed');
  const updated=await serviceGrant(app,dev,issued,{session:first.body.session});assert.equal(updated.status,200);
  assert.deepEqual(updated.body.services,claudeOnly);
});

test('service preflights enforce the current code in all quota modes without adding a run or credits',async t=>{
  const app=setup(t),dev=await device();
  for(const policy of [{},{dailyLimit:30},{quotaMode:'credits',creditLimit:50}]){
    const issued=(await app.call('/admin/api/licenses',{note:'Preflight',services:claudeOnly,...policy},true)).body.codes[0];
    const g=(await serviceGrant(app,dev,issued)).body;
    const args={serviceProtocol:1,model:'gpt-6-astra'};
    assert.equal((await serviceReport(app,dev,g,{...args,service:'codex'})).body.error,'service_not_enabled');
    const allowed=await serviceReport(app,dev,g,{...args,service:'claude'});
    assert.equal(allowed.status,200);assert.deepEqual(allowed.body.services,claudeOnly);
    assert.equal(allowed.body.usage.totalSeconds,0);assert.equal(allowed.body.quota.usedCredits,0);
    assert.equal((await serviceReport(app,dev,g,{...args,service:'invalid'})).status,400);
    assert.equal((await serviceReport(app,dev,g,args)).status,400);
    const changed=await editServices(app,issued.id,allServices,0);assert.equal(changed.status,200);
    assert.equal((await serviceReport(app,dev,g,{...args,service:'codex'})).body.servicesVersion,1);
    assert.equal((await editServices(app,issued.id,codexOnly,1)).status,200);
    assert.equal((await serviceReport(app,dev,g,{...args,service:'claude'})).status,403);
  }
});

test('an upstream token arriving after both services were turned off is withheld',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();
  t.mock.method(globalThis,'fetch',async()=>{
    assert.equal((await editServices(app,issued.id,noServices,0)).status,200);
    return Response.json({token:'must-not-escape',expires_at:Math.floor(Date.now()/1000)+1800});
  });
  const grant=await serviceGrant(app,dev,issued);
  assert.equal(grant.status,200);assert.equal(grant.body.copilotToken,null);
  assert.deepEqual(grant.body.services,noServices);assert.equal(grant.body.servicesVersion,1);
});

test('Grok uses negotiated v2 grants while a v1 client sees its original two services',async t=>{
  const app=setup(t),dev=await device(),onlyGrok={codex:false,claude:false,grok:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Grok',services:onlyGrok},true)).body.codes[0];
  assert.deepEqual(issued.services,adminServices(onlyGrok));
  const old=(await serviceGrant(app,dev,issued)).body;
  assert.equal(old.serviceProtocol,1);assert.deepEqual(old.services,noServices);
  assert.equal(old.copilotToken,null);assert.equal(app.upstreamCalls,0);
  assert.equal((await serviceReport(app,dev,old,{service:'grok',serviceProtocol:1})).status,400);
  assert.equal((await serviceReport(app,dev,old,{service:'grok',serviceProtocol:2})).status,400);
  const fresh=(await serviceGrant(app,dev,issued,{session:old.session,serviceProtocol:2})).body;
  assert.equal(fresh.serviceProtocol,2);assert.deepEqual(fresh.services,onlyGrok);
  assert.equal(fresh.copilotToken,'temporary-test-token');
  const status=await serviceReport(app,dev,fresh,{service:'grok',serviceProtocol:2,model:'grok-4.7'});
  assert.equal(status.status,200);assert.deepEqual(status.body.services,onlyGrok);
  const denied=await serviceReport(app,dev,fresh,{service:'codex',serviceProtocol:2});
  assert.equal(denied.status,403);assert.equal(denied.body.serviceProtocol,2);assert.deepEqual(denied.body.services,onlyGrok);
  const legacy=await serviceGrant(app,dev,issued,{legacy:true});
  assert.equal(legacy.status,426);
});

test('an older Admin edit preserves Grok and code replacement inherits all three rights',async t=>{
  const app=setup(t),all={codex:true,claude:true,grok:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Three services',services:all},true)).body.codes[0];
  const changed=await editServices(app,issued.id,claudeOnly,0);
  assert.equal(changed.status,200);assert.deepEqual(changed.body.services,adminServices({...claudeOnly,grok:true}));
  const retry=await editServices(app,issued.id,claudeOnly,0);
  assert.equal(retry.body.changed,false);assert.equal(retry.body.servicesVersion,1);
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.deepEqual(replacement.body.services,adminServices({...claudeOnly,grok:true}));
  const full=await editServices(app,replacement.body.id,{...noServices,grok:false},0);
  assert.equal(full.status,200);assert.deepEqual(full.body.services,adminServices(noServices));
});

test('a Grok grant revoked while its upstream credential is minted returns only metadata',async t=>{
  const app=setup(t),dev=await device();
  const issued=(await app.call('/admin/api/licenses',{note:'Grok race',services:{...noServices,grok:true}},true)).body.codes[0];
  t.mock.method(globalThis,'fetch',async()=>{
    assert.equal((await editServices(app,issued.id,{...noServices,grok:false},0)).status,200);
    return Response.json({token:'must-not-escape',expires_at:Math.floor(Date.now()/1000)+1800});
  });
  const grant=await serviceGrant(app,dev,issued,{serviceProtocol:2});
  assert.equal(grant.status,200);assert.equal(grant.body.copilotToken,null);
  assert.deepEqual(grant.body.services,{...noServices,grok:false});
});

test('Grok migration adds a disabled service without rewriting the existing mask or license data',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const dir=new URL('../migrations/',import.meta.url),target='0024_grok_service.sql';
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')&&f<target).sort())db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,status,service_mask,services_version,daily_limit_seconds) VALUES('old','old','old','Existing','default',10,'disabled',3,7,7200)").run();
  const before={...db.prepare("SELECT * FROM licenses WHERE id='old'").get()};
  db.exec(readFileSync(new URL(target,dir),'utf8'));
  const {grok_enabled,...after}=db.prepare("SELECT * FROM licenses WHERE id='old'").get();
  assert.equal(grok_enabled,0);assert.deepEqual(after,before);
  assert.throws(()=>db.prepare("UPDATE licenses SET grok_enabled=2 WHERE id='old'").run(),/CHECK/);
  assert.throws(()=>db.prepare("UPDATE licenses SET service_mask=4 WHERE id='old'").run(),/CHECK/);
});

test('Antigravity is a v3 grant; old clients retain their original shapes and cannot request it',async t=>{
  const app=setup(t),dev=await device(),onlyAntigravity={codex:false,claude:false,grok:false,antigravity:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Antigravity',services:onlyAntigravity},true)).body.codes[0];
  assert.deepEqual(issued.services,adminServices(onlyAntigravity));assert.equal(issued.serviceProtocol,4);
  for(const protocol of [1,2]){
    const old=(await serviceGrant(app,dev,issued,{serviceProtocol:protocol})).body;
    assert.equal(old.serviceProtocol,protocol);assert.equal(old.copilotToken,null);
    assert.equal(Object.hasOwn(old.services,'antigravity'),false);assert.equal(Object.keys(old.services).length,protocol+1);
    assert.equal((await serviceReport(app,dev,old,{service:'antigravity',serviceProtocol:protocol})).status,400);
    assert.equal((await serviceReport(app,dev,old,{service:'antigravity',serviceProtocol:3})).status,400);
    assert.equal((await serviceReport(app,dev,old,{event:'start'})).status,403);
  }
  const fresh=(await serviceGrant(app,dev,issued,{serviceProtocol:3})).body;
  assert.equal(fresh.copilotToken,'temporary-test-token');assert.deepEqual(fresh.services,onlyAntigravity);
  assert.equal((await serviceReport(app,dev,fresh,{service:'antigravity',serviceProtocol:3,model:'gemini-4-neon'})).status,200);
  assert.equal((await serviceReport(app,dev,fresh,{service:'grok',serviceProtocol:3})).status,403);
  assert.equal((await serviceGrant(app,dev,issued,{legacy:true})).status,426);
});

test('Antigravity grants survive old Admin edits and replacement while stale conflicting edits are rejected',async t=>{
  const app=setup(t),services={codex:true,claude:true,grok:true,antigravity:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Four services',services},true)).body.codes[0];
  const changed=await editServices(app,issued.id,{codex:false,claude:true,grok:false},0);
  assert.equal(changed.status,200);assert.deepEqual(changed.body.services,adminServices({codex:false,claude:true,grok:false,antigravity:true}));
  const denied=await editServices(app,issued.id,{...services,antigravity:false},0);
  assert.equal(denied.status,409);assert.equal(denied.body.error,'services_changed');assert.equal(denied.body.services.antigravity,true);
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.deepEqual(replacement.body.services,changed.body.services);
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  assert.equal(list.find(r=>r.id===replacement.body.id).services.antigravity,true);
  assert.equal(list.find(r=>r.id===replacement.body.id).antigravity_enabled,undefined,'internal flags stay behind the service snapshot');
});

test('Gemini inference and hosted search share one Antigravity quota and revocation boundary',async t=>{
  const app=setup(t),dev=await device(),services={codex:false,claude:false,grok:false,antigravity:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Gemini credits',services,quotaMode:'credits',creditLimit:1000},true)).body.codes[0];
  const grant=(await serviceGrant(app,dev,issued,{serviceProtocol:3})).body;
  for(const model of ['gemini-4-neon','gpt-6-sol']){
    const preflight=await serviceReport(app,dev,grant,{service:'antigravity',serviceProtocol:3,model});
    assert.equal(preflight.status,200);assert.equal(preflight.body.quota.usedCredits,0);
  }
  assert.equal((await serviceReport(app,dev,grant,{service:'antigravity',serviceProtocol:3,model:'unknown-model'})).body.error,'model_pricing_unavailable');
  const batchId=crypto.randomUUID(),message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:grant.session,batchId,records:[
    {model:'gemini-4-neon',inputTokens:100000,outputTokens:1000,cachedInputTokens:10000,cacheWriteTokens:0,completedAt:Math.floor(Date.now()/1000)},
    {model:'gpt-6-sol',inputTokens:1000,outputTokens:100,cachedInputTokens:0,cacheWriteTokens:0,completedAt:Math.floor(Date.now()/1000)},
  ]});
  const body={message,signature:await dev.sign(message)};
  const reported=await app.call('/v1/credits',body);
  assert.equal(reported.status,200);assert.equal(reported.body.quota.usedCredits,28.95);assert.equal(reported.body.quota.remainingCredits,971.05);
  const replay=await app.call('/v1/credits',body);assert.equal(replay.body.quota.usedCredits,28.95);
  assert.equal((await editServices(app,issued.id,{...services,antigravity:false},0)).status,200);
  const denied=await serviceReport(app,dev,grant,{service:'antigravity',serviceProtocol:3,model:'gemini-4-neon'});
  assert.equal(denied.status,403);assert.equal(denied.body.services.antigravity,false);assert.equal(denied.body.servicesVersion,1);
  const renewed=(await serviceGrant(app,dev,issued,{serviceProtocol:3,session:grant.session})).body;
  assert.equal(renewed.copilotToken,null);assert.equal(renewed.quota.usedCredits,28.95);
});

test('Antigravity migration starts disabled and preserves every existing license field',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const dir=new URL('../migrations/',import.meta.url),target='0027_antigravity_service.sql';
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')&&f<target).sort())db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,status,service_mask,grok_enabled,services_version,daily_limit_seconds) VALUES('old','old','old','Existing','default',10,'disabled',3,1,7,7200)").run();
  const before={...db.prepare("SELECT * FROM licenses WHERE id='old'").get()};
  db.exec(readFileSync(new URL(target,dir),'utf8'));
  const {antigravity_enabled,...after}=db.prepare("SELECT * FROM licenses WHERE id='old'").get();
  assert.equal(antigravity_enabled,0);assert.deepEqual(after,before);
  assert.throws(()=>db.prepare("UPDATE licenses SET antigravity_enabled=2 WHERE id='old'").run(),/CHECK/);
});

test('a signed model preflight rechecks an admin service change during upstream verification',async t=>{
  const app=setup(t),dev=await device(),issued=(await app.call('/admin/api/licenses',{note:'Race',services:claudeOnly},true)).body.codes[0];
  const grant=(await serviceGrant(app,dev,issued)).body;
  let now=Date.now();t.mock.method(Date,'now',()=>now);now+=61000;
  t.mock.method(globalThis,'fetch',async()=>{
    await editServices(app,issued.id,codexOnly,0);
    return Response.json({token:'fresh-upstream-token',expires_at:now/1000+1800});
  });
  const check=await serviceReport(app,dev,grant,{service:'claude',model:'gpt-6-astra',serviceProtocol:1});
  assert.equal(check.status,403);assert.equal(check.body.error,'service_not_enabled');
  assert.deepEqual(check.body.services,codexOnly);assert.equal(check.body.servicesVersion,1);
});

test('service migration preserves previously issued IDs, bindings, counters and quota mode',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const dir=new URL('../migrations/',import.meta.url),target='0023_license_services.sql';
  for(const name of readdirSync(dir).filter(n=>n.endsWith('.sql')&&n<target).sort())db.exec(readFileSync(new URL(name,dir),'utf8'));
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,device_hash,device_key,credit_limit_microcredits) VALUES('legacy','digest','pre','Existing','default',1,'hash','key',12000000)").run();
  db.prepare("INSERT INTO license_usage(license_id,total_seconds,active,run_id,sequence,binding_version,last_seen_at,sent_at) VALUES('legacy',345,0,'run',5,1,1000,1000)").run();
  const originalLicense=db.prepare("SELECT * FROM licenses WHERE id='legacy'").get();
  const originalUsage=db.prepare("SELECT * FROM license_usage WHERE license_id='legacy'").get();
  db.exec(readFileSync(new URL(target,dir),'utf8'));
  const {service_mask,services_version,...migrated}=db.prepare("SELECT * FROM licenses WHERE id='legacy'").get();
  assert.deepEqual(migrated,{...originalLicense});assert.equal(service_mask,1);assert.equal(services_version,0);
  assert.deepEqual(db.prepare("SELECT * FROM license_usage WHERE license_id='legacy'").get(),originalUsage);
});

test('only the first device binds; a replay or copied session cannot authorize another device',async t=>{
  const app=setup(t),a=await device(),b=await device(),issued=await app.issue();
  const c=await app.challenge(a,issued.code);const first=await app.prove(a,c);
  assert.equal(first.status,200);assert.equal(first.body.copilotToken,'temporary-test-token');
  assert.equal((await app.prove(a,c)).body.error,'challenge_expired');
  assert.equal((await app.challenge(b,issued.code)).error,'device_mismatch');
  assert.equal((await app.challenge(b,undefined,'renew',first.body.session)).error,'device_mismatch');
  await app.resetRate(issued.id);
  const renewal=await app.prove(a,await app.challenge(a,undefined,'renew',first.body.session),'renew');
  assert.equal(renewal.status,200);assert.equal(app.upstreamCalls,1,'shared upstream cache avoids repeated token minting');
  assert.ok(!JSON.stringify(first).includes(app.env.COPILOT_GITHUB_TOKEN));
  const source=await app.env.DB.prepare('SELECT cached_token FROM source_credential_cache WHERE source_id=?').bind('default').first();
  assert.ok(!source.cached_token.includes('temporary-test-token'));
});

test('successful activation and renewal publish fixed provider compatibility policy, never caller input',async t=>{
  const app=setup(t),expected=['kobashi','copilot-bridge'];
  assert.equal(Object.hasOwn((await app.call('/health')).body,'codexProviderIds'),false);
  for(const usageProtocol of [undefined,2]){
    const dev=await device(),other=await device(),issued=await app.issue();
    const requested=['openai','caller-provider','https://example.invalid/v1'];
    const activationChallenge=await app.call('/v1/challenge',{
      purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol,
      creditQuotaProtocol:2,codexProviderIds:requested,
    });
    assert.equal(activationChallenge.status,200);
    assert.equal(Object.hasOwn(activationChallenge.body,'codexProviderIds'),false);
    assert.equal(Object.hasOwn(JSON.parse(activationChallenge.body.message),'codexProviderIds'),false);
    const failed=await app.prove(other,activationChallenge.body);
    assert.equal(failed.body.error,'invalid_device_proof');
    assert.equal(Object.hasOwn(failed.body,'codexProviderIds'),false);
    const granted=await app.call('/v1/activate',{
      challengeId:activationChallenge.body.challengeId,
      signature:await dev.sign(activationChallenge.body.message),codexProviderIds:requested,
    });
    assert.equal(granted.status,200);
    assert.deepEqual(granted.body.codexProviderIds,expected);
    assert.equal(granted.body.copilotToken,'temporary-test-token');
    await app.resetRate(issued.id);
    const renewalChallenge=await app.call('/v1/challenge',{
      purpose:'renew',session:granted.body.session,publicKey:dev.publicKey,usageProtocol,
      creditQuotaProtocol:2,codexProviderIds:[],
    });
    assert.equal(renewalChallenge.status,200);
    assert.equal(Object.hasOwn(renewalChallenge.body,'codexProviderIds'),false);
    const renewed=await app.call('/v1/renew',{
      challengeId:renewalChallenge.body.challengeId,
      signature:await dev.sign(renewalChallenge.body.message),codexProviderIds:['caller-provider'],
    });
    assert.equal(renewed.status,200);
    assert.deepEqual(renewed.body.codexProviderIds,expected);
    const replay=await app.prove(dev,renewalChallenge.body,'renew');
    assert.equal(replay.body.error,'challenge_expired');
    assert.equal(Object.hasOwn(replay.body,'codexProviderIds'),false);
  }
});

test('signed usage counts confirmed intervals, handles stop, duplicates, and long offline gaps',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);
  const app=setup(t),dev=await device(),issued=await app.issue();
  const granted=await app.prove(dev,await app.challenge(dev,issued.code));
  assert.equal(granted.body.usageReporting,true);
  const runId=crypto.randomUUID();
  async function report(event,sequence,run=runId){
    const message=JSON.stringify({domain:'tokenx-usage-v1',session:granted.body.session,runId:run,sequence,event,sentAt:Math.floor(time/1000)});
    return app.call('/v1/usage',{message,signature:await dev.sign(message)});
  }
  const stats=()=>app.env.DB.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first();
  assert.equal((await report('start',1)).status,200);assert.equal((await stats()).total_seconds,0);
  time+=300000;assert.equal((await report('heartbeat',2)).status,200);assert.equal((await stats()).total_seconds,300);
  const before=app.env.DB.writes;
  const duplicated=await Promise.all([report('heartbeat',2),report('heartbeat',2)]);
  assert.ok(duplicated.every(r=>r.status===200));assert.equal(app.env.DB.writes,before);
  const listed=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];
  assert.equal(listed.usage_online,1);assert.equal(listed.usage_seconds,300);assert.equal(listed.usage_tracked,1);
  time+=45000;await report('stop',3);assert.equal((await stats()).total_seconds,345);
  assert.equal((await report('heartbeat',4)).status,409);
  time+=600000;const nextRun=crypto.randomUUID();await report('start',1,nextRun);
  assert.equal((await stats()).total_seconds,345);
  time+=900000;await report('heartbeat',2,nextRun);assert.equal((await stats()).total_seconds,345);
  time+=300000;await report('heartbeat',3,nextRun);assert.equal((await stats()).total_seconds,645);
  time+=361000;
  assert.equal((await app.call('/admin/api/licenses',undefined,true)).body.licenses[0].usage_online,0);
});

test('usage needs the bound device proof; concurrent reports cannot double count or update disabled codes',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);
  const app=setup(t),dev=await device(),other=await device(),issued=await app.issue();
  const grant=await app.prove(dev,await app.challenge(dev,issued.code));
  const runId=crypto.randomUUID();
  async function payload(event,sequence,signer=dev){
    const message=JSON.stringify({domain:'tokenx-usage-v1',session:grant.body.session,runId,sequence,event,sentAt:Math.floor(time/1000)});
    return {message,signature:await signer.sign(message)};
  }
  assert.equal((await app.call('/v1/usage',await payload('start',1,other))).body.error,'invalid_device_proof');
  await app.call('/v1/usage',await payload('start',1));time+=300000;
  const body=await payload('heartbeat',2);
  await Promise.all([app.call('/v1/usage',body),app.call('/v1/usage',body)]);
  assert.equal((await app.env.DB.prepare('SELECT total_seconds FROM license_usage WHERE license_id=?').bind(issued.id).first()).total_seconds,300);
  await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true);
  assert.equal((await app.call('/v1/usage',await payload('heartbeat',3))).body.error,'license_disabled');
  assert.equal((await app.call('/admin/api/licenses',undefined,true)).body.licenses[0].usage_online,0);
  await app.call('/admin/api/licenses/'+issued.id,undefined,true,{},'DELETE');
  assert.equal((await app.call('/v1/usage',await payload('heartbeat',4))).body.error,'invalid_code');
});

test('simultaneous claims bind exactly one device; forged proof cannot consume a challenge',async t=>{
  const app=setup(t),a=await device(),b=await device(),issued=await app.issue();
  const ca=await app.challenge(a,issued.code);await app.resetRate(issued.id);const cb=await app.challenge(b,issued.code);
  assert.equal((await app.prove(b,ca)).body.error,'invalid_device_proof');
  const results=await Promise.all([app.prove(a,ca),app.prove(b,cb)]);
  assert.equal(results.filter(r=>r.status===200).length,1);
  assert.equal(results.filter(r=>r.status===403).length,1);
});

test('disable, expiry and replacement reject old credentials without releasing the old code',async t=>{
  const app=setup(t),a=await device(),issued=await app.issue();
  const initial=await app.prove(a,await app.challenge(a,issued.code));
  await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true);
  assert.equal((await app.challenge(a,undefined,'renew',initial.body.session)).error,'license_disabled');
  await app.call('/admin/api/licenses/'+issued.id+'/enable',{},true);
  assert.equal((await app.challenge(a,undefined,'renew',initial.body.session)).error,'device_mismatch');
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.equal(replacement.status,200);
  assert.equal((await app.challenge(a,issued.code)).error,'license_disabled');
  assert.equal((await app.call('/admin/api/licenses/'+issued.id+'/enable',{},true)).status,409);
  await app.env.DB.prepare('UPDATE licenses SET expires_at=? WHERE id=?').bind(1,replacement.body.id).run();
  assert.equal((await app.challenge(a,replacement.body.code)).error,'license_expired');
});

test('replacement inherits an omitted expiry and honors explicit null for active and expired codes',async t=>{
  const app=setup(t),expires=Math.floor(Date.now()/1000)+3600;
  const issued=(await app.call('/admin/api/licenses',{note:'Keep expiry',expiresAt:expires},true)).body.codes[0];
  const inherited=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.equal(inherited.status,200);
  assert.equal((await app.env.DB.prepare('SELECT expires_at FROM licenses WHERE id=?').bind(inherited.body.id).first()).expires_at,expires);
  for(const expired of [false,true]){
    const original=(await app.call('/admin/api/licenses',{note:'Remove expiry',expiresAt:expires},true)).body.codes[0];
    if(expired)await app.env.DB.prepare('UPDATE licenses SET expires_at=1 WHERE id=?').bind(original.id).run();
    const replaced=await app.call('/admin/api/licenses/'+original.id+'/replace',{expiresAt:null},true);
    assert.equal(replaced.status,200);
    assert.equal((await app.env.DB.prepare('SELECT expires_at FROM licenses WHERE id=?').bind(replaced.body.id).first()).expires_at,null);
    assert.equal((await app.env.DB.prepare('SELECT status FROM licenses WHERE id=?').bind(original.id).first()).status,'replaced');
    const dev=await device();
    assert.equal((await app.prove(dev,await app.challenge(dev,replaced.body.code))).status,200);
    assert.equal((await app.challenge(dev,original.code)).error,'license_disabled');
  }
});

test('admin can renew expiration and delete a license permanently with an audit event',async t=>{
  const app=setup(t),issued=await app.issue();
  const nextExpiry=Math.floor(Date.now()/1000)+86400;
  const renewed=await app.call('/admin/api/licenses/'+issued.id+'/renew',{expiresAt:nextExpiry},true);
  assert.equal(renewed.status,200);
  assert.equal((await app.env.DB.prepare('SELECT expires_at FROM licenses WHERE id=?').bind(issued.id).first()).expires_at,nextExpiry);
  assert.equal((await app.call('/admin/api/licenses/'+issued.id+'/renew',{expiresAt:1},true)).body.error,'invalid_expiry');
  assert.equal((await app.call('/admin/api/licenses/'+issued.id,undefined,false,{},'DELETE')).status,401);
  const deleted=await app.call('/admin/api/licenses/'+issued.id,undefined,true,{},'DELETE');
  assert.equal(deleted.status,200);
  assert.equal(await app.env.DB.prepare('SELECT id FROM licenses WHERE id=?').bind(issued.id).first(),null);
  assert.equal((await app.env.DB.prepare("SELECT action FROM admin_events WHERE license_id=? ORDER BY id DESC LIMIT 1").bind(issued.id).first()).action,'delete');
  assert.equal((await app.challenge(await device(),issued.code)).error,'invalid_code');
  assert.equal((await app.call('/admin/api/licenses/'+issued.id,undefined,true,{},'DELETE')).status,404);
});

test('deleting a license with usage succeeds, cascades usage and records one audit event',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();
  const grant=await app.prove(dev,await app.challenge(dev,issued.code));
  const message=JSON.stringify({domain:'tokenx-usage-v1',session:grant.body.session,runId:crypto.randomUUID(),sequence:1,event:'start',sentAt:Math.floor(Date.now()/1000)});
  assert.equal((await app.call('/v1/usage',{message,signature:await dev.sign(message)})).status,200);
  assert.ok(await app.env.DB.prepare('SELECT license_id FROM license_usage WHERE license_id=?').bind(issued.id).first());
  const removed=await app.call('/admin/api/licenses/'+issued.id,undefined,true,{},'DELETE');
  assert.equal(removed.status,200);assert.deepEqual(removed.body,{ok:true});
  assert.equal(await app.env.DB.prepare('SELECT id FROM licenses WHERE id=?').bind(issued.id).first(),null);
  assert.equal(await app.env.DB.prepare('SELECT license_id FROM license_usage WHERE license_id=?').bind(issued.id).first(),null);
  assert.equal((await app.call('/admin/api/licenses/'+issued.id,undefined,true,{},'DELETE')).status,404);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS count FROM admin_events WHERE license_id=? AND action='delete'").bind(issued.id).first()).count,1);
});

test('admin list supports stable name and first-activation sorting with unactivated codes last',async t=>{
  const app=setup(t);
  const z=(await app.call('/admin/api/licenses',{note:'Zulu'},true)).body.codes[0];
  const a=(await app.call('/admin/api/licenses',{note:'Alpha'},true)).body.codes[0];
  const empty=(await app.call('/admin/api/licenses',{note:''},true)).body.codes[0];
  await app.env.DB.prepare('UPDATE licenses SET first_activated_at=? WHERE id=?').bind(2000,z.id).run();
  await app.env.DB.prepare('UPDATE licenses SET first_activated_at=? WHERE id=?').bind(1000,a.id).run();
  const byName=await app.call('/admin/api/licenses?sort=name_asc',undefined,true);
  assert.deepEqual(byName.body.licenses.map(row=>row.id),[a.id,z.id,empty.id]);
  const byActivation=await app.call('/admin/api/licenses?sort=activated_asc',undefined,true);
  assert.deepEqual(byActivation.body.licenses.map(row=>row.id),[a.id,z.id,empty.id]);
  assert.equal(byActivation.body.licenses[0].activated_at,1000);
});

test('disabled during token mint cannot receive a new credential; source failures reveal no upstream body',async t=>{
  const app=setup(t),a=await device(),issued=await app.issue();
  t.mock.method(globalThis,'fetch',async()=>{await app.env.DB.prepare("UPDATE licenses SET status='disabled' WHERE id=?").bind(issued.id).run();return Response.json({token:'temporary',expires_at:Math.floor(Date.now()/1000)+1800});});
  const result=await app.prove(a,await app.challenge(a,issued.code));assert.equal(result.body.error,'license_disabled');assert.ok(!JSON.stringify(result).includes('temporary'));
  const other=await app.issue();await app.env.DB.prepare('UPDATE source_credential_cache SET cached_token=NULL,checked_at=0').run();
  t.mock.method(globalThis,'fetch',async()=>new Response('upstream-private-secret',{status:401}));
  const failed=await app.prove(a,await app.challenge(a,other.code));assert.equal(failed.body.error,'authorization_changed');
  assert.ok(!JSON.stringify(failed).includes('upstream-private-secret'));
});

test('100 issued licenses, renewal write budget and challenge cleanup',async t=>{
  const app=setup(t);const codes={body:{codes:[]}};for(let i=0;i<10;i++)codes.body.codes.push(...(await app.call('/admin/api/licenses',{note:'Batch',count:10},true)).body.codes);
  assert.equal(codes.body.codes.length,100);assert.equal(new Set(codes.body.codes.map(r=>r.code)).size,100);
  const a=await device(),issued=codes.body.codes[0];const initial=await app.prove(a,await app.challenge(a,issued.code));
  await app.resetRate(issued.id);const before=app.env.DB.writes;
  const renew=await app.prove(a,await app.challenge(a,undefined,'renew',initial.body.session),'renew');
  assert.equal(renew.status,200);
  // Renewal also updates the authenticated device membership timestamp.
  assert.equal(app.env.DB.writes-before,5);
  await app.env.DB.prepare('INSERT INTO challenges(id,payload,expires_at) VALUES(?,?,?)').bind('expired','{}',1).run();
  await worker.scheduled({},app.env);
  assert.equal(await app.env.DB.prepare('SELECT id FROM challenges WHERE id=?').bind('expired').first(),null);
});

test('desktop client and Worker integrate end to end; copied credentials fail on a new key',async t=>{
  const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
  const {LicenseClient}=require('../../../src/license-client');const nodeCrypto=await import('node:crypto');
  const app=setup(t),issued=await app.issue();
  function identity(copied=null){let saved=copied;const pair=nodeCrypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});return {
    identity(){return {publicKey:pair.publicKey.export({format:'jwk'})};},
    sign(message){return nodeCrypto.sign('sha256',Buffer.from(message),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');},
    readSession(){return saved;},writeSession(s){saved=s;},deleteSession(){saved=null;}
  };}
  const transport=async(url,body)=>app.call(new URL(url).pathname,body);
  const a=identity(),clientA=new LicenseClient({serviceUrl:'https://test.workers.dev',device:a,transport});
  await clientA.activate(issued.code);assert.equal(await clientA.token(),'temporary-test-token');
  const b=identity({...a.readSession()}),clientB=new LicenseClient({serviceUrl:'https://test.workers.dev',device:b,transport});
  await assert.rejects(clientB.restore(),/device_mismatch/);assert.equal(clientB.hasSession(),false);
  clientA.disconnect();await assert.rejects(clientB.activate(issued.code),/device_mismatch/);
  await app.resetRate(issued.id);await clientA.activate(issued.code);
  await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true);
  await assert.rejects(clientA.renew(),/license_disabled/);assert.equal(clientA.isAuthorized(),false);
});

const windowsHelper=fileURLToPath(new URL('../../output/native/tokenx-device-key.exe',import.meta.url));
test('Windows CNG device proofs integrate with issuance, renewal, usage, and revocation',{
  skip:process.platform!=='win32'?'Windows only':!existsSync(windowsHelper)?'Build the Windows device helper first':false
},async t=>{
  const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
  const {LicenseClient}=require('../../../src/license-client');
  const {createDeviceIdentity}=require('../../../src/device-identity');
  const {UsageReporter}=require('../../../src/usage-reporter');
  let time=Date.now();t.mock.method(Date,'now',()=>time);
  const app=setup(t),namespaces=['test-'+crypto.randomUUID(),'test-'+crypto.randomUUID()];
  // Each native invocation opens only these disposable keys and DPAPI sessions.
  // Register both cleanups before any identity can be created.
  for(const testNamespace of namespaces)t.after(()=>{
    const result=JSON.parse(execFileSync(windowsHelper,[],{
      input:JSON.stringify({action:'cleanup-test',testNamespace}),encoding:'utf8',
      timeout:20000,maxBuffer:16384,windowsHide:true,stdio:['pipe','pipe','pipe']
    }));
    assert.equal(result.ok,true);
  });
  const native=index=>createDeviceIdentity({helperPath:windowsHelper,testNamespace:namespaces[index]});
  const transport=async(url,body)=>app.call(new URL(url).pathname,body);
  // The v2 client deliberately uses a monotonic clock. Advance both clocks in
  // this native fixture so its heartbeat cadence follows simulated server time.
  const client=device=>new LicenseClient({serviceUrl:'https://test.workers.dev',device,transport,
    clock:()=>time/1000,monotonicClock:()=>time/1000});
  const issued=await app.issue(),a=native(0),b=native(1),clientA=client(a);
  assert.equal(await clientA.activate(issued.code),'temporary-test-token');
  const publicKeyA=a.identity(false).publicKey,stored=a.readSession();
  assert.equal(stored.licenseId,issued.id);
  assert.deepEqual(Object.keys(stored).sort(),['licenseId','serviceUrl','session']);

  const restartedDevice=native(0),restarted=client(restartedDevice);
  assert.deepEqual(restartedDevice.identity(false).publicKey,publicKeyA);
  await app.resetRate(issued.id);
  assert.equal(await restarted.restore(),true);
  await app.resetRate(issued.id);
  assert.equal(await restarted.renew(),'temporary-test-token');
  assert.equal(restarted.isAuthorized(),true);

  const usageErrors=[],usage=new UsageReporter({client:restarted,device:restartedDevice,onError:error=>usageErrors.push(error)});
  await usage.update(true);
  assert.equal(app.upstreamCalls,1,'fresh source validation is shared by activation, restore and usage start');
  time+=300000;await usage.update(true);
  assert.equal(app.upstreamCalls,2,'a five-minute heartbeat revalidates the source after its 60-second validation window');
  time+=45000;await usage.stop();
  assert.deepEqual(usageErrors,[]);
  const stats=await app.env.DB.prepare('SELECT total_seconds,active FROM license_usage WHERE license_id=?').bind(issued.id).first();
  assert.equal(stats.total_seconds,345);assert.equal(stats.active,0);

  const clientB=client(b);
  await assert.rejects(clientB.activate(issued.code),{code:'device_mismatch'});
  assert.notDeepEqual(b.identity(false).publicKey,publicKeyA);
  b.writeSession(stored);
  await assert.rejects(clientB.restore(),{code:'device_mismatch'});
  assert.equal(clientB.hasSession(),false);assert.equal(b.readSession(),null);

  restarted.disconnect();
  assert.equal(restartedDevice.readSession(),null);
  assert.deepEqual(restartedDevice.identity(false).publicKey,publicKeyA);
  await assert.rejects(clientB.activate(issued.code),{code:'device_mismatch'});
  await app.resetRate(issued.id);await restarted.activate(issued.code);

  assert.equal((await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true)).status,200);
  await assert.rejects(restarted.renew(),{code:'license_disabled'});
  assert.equal(restarted.isAuthorized(),false);assert.equal(restartedDevice.readSession(),null);
  assert.equal((await app.call('/admin/api/licenses/'+issued.id+'/enable',{},true)).status,200);
  await app.resetRate(issued.id);await restarted.activate(issued.code);
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.equal(replacement.status,200);
  await assert.rejects(restarted.renew(),{code:'license_disabled'});
  await assert.rejects(restarted.activate(issued.code),{code:'license_disabled'});
  assert.equal(await clientB.activate(replacement.body.code),'temporary-test-token');
  assert.equal(clientB.isAuthorized(),true);
  await assert.rejects(restarted.activate(replacement.body.code),{code:'device_mismatch'});
  assert.equal(app.upstreamCalls,2,'later operations reuse the refreshed mocked upstream credential');
});

test('Windows native daily limits survive pause, restart and reset despite a skewed system clock', {
  skip:process.platform!=='win32'?'Windows only':!existsSync(windowsHelper)?'Build the Windows device helper first':false
}, async t=>{
  const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
  const {LicenseClient}=require('../../../src/license-client');
  const {createDeviceIdentity}=require('../../../src/device-identity');
  const {UsageReporter}=require('../../../src/usage-reporter');
  let time=Date.parse('2026-10-07T15:40:00+08:00'),mono=100,skew=180;
  t.mock.method(Date,'now',()=>time);
  const app=setup(t),testNamespace='test-'+crypto.randomUUID();
  t.after(()=>{
    const result=JSON.parse(execFileSync(windowsHelper,[],{input:JSON.stringify({action:'cleanup-test',testNamespace}),
      encoding:'utf8',timeout:20000,windowsHide:true,stdio:['pipe','pipe','pipe']}));
    assert.equal(result.ok,true);
  });
  const advance=seconds=>{time+=seconds*1000;mono+=seconds;};
  const native=()=>createDeviceIdentity({helperPath:windowsHelper,testNamespace});
  const errors=[];
  const make=()=>{
    const device=native();
    const client=new LicenseClient({serviceUrl:'https://test.workers.dev',device,
      clock:()=>time/1000+skew,monotonicClock:()=>mono,transport:(url,body)=>app.call(new URL(url).pathname,body)});
    return {client,reporter:new UsageReporter({client,device,onError:error=>errors.push(error)})};
  };
  const response=await app.call('/admin/api/licenses',{note:'Disposable native daily-limit test',dailyLimit:1,resetTime:'16:00'},true);
  assert.equal(response.status,201);
  const issued=response.body.codes[0],first=make();
  await first.client.activate(issued.code);
  assert.equal(first.client.hasAuthorization(),true);
  assert.equal(first.client.isAuthorized(),false,'limited access needs a signed usage lease');
  await first.reporter.update(true);
  assert.equal(first.client.isAuthorized(),true);
  assert.equal(first.client.usageStatus().remainingSeconds,60);
  assert.equal(first.client.clockSkewSeconds,180);
  const identity=native().identity(false).publicKey;
  advance(20);await first.reporter.stop();
  assert.equal(first.client.usageStatus().usedSeconds,20);
  assert.equal(first.client.isAuthorized(),false);

  advance(5);skew=-86400;
  const restarted=make();
  await app.resetRate(issued.id);await restarted.client.restore();
  assert.deepEqual(native().identity(false).publicKey,identity);
  assert.equal(restarted.client.usageStatus().remainingSeconds,40);
  await restarted.reporter.update(true);
  assert.equal(restarted.client.isAuthorized(),true);
  advance(40);
  assert.equal(restarted.client.isAuthorized(),false);
  assert.equal(restarted.client.pauseReason(),'daily_limit_reached');
  await assert.rejects(restarted.client.token(),{code:'daily_limit_reached'});
  await restarted.reporter.update(true);
  assert.equal(restarted.client.usageStatus().usedSeconds,60);
  assert.ok(native().readSession(),'exhaustion keeps the device activation');

  await app.resetRate(issued.id);
  const exhausted=make();await exhausted.client.restore();
  assert.equal(exhausted.client.usageStatus().remainingSeconds,0);
  await exhausted.reporter.update(true);
  assert.equal(exhausted.client.isAuthorized(),false,'restarting cannot reset consumed allowance');
  advance(exhausted.client.usage.nextResetAt-time/1000+1);
  await exhausted.client.tick();await exhausted.reporter.update(true);
  assert.equal(exhausted.client.isAuthorized(),true);
  assert.equal(exhausted.client.usageStatus().remainingSeconds,60);
  assert.equal(exhausted.client.usageStatus().usedSeconds,0);
  assert.equal((await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true)).status,200);
  await assert.rejects(exhausted.client.renew(),{code:'license_disabled'});
  assert.equal(exhausted.client.hasSession(),false);
  assert.equal(native().readSession(),null);
  assert.deepEqual(errors,[]);
});

test('upstream check separates network, credential and response errors without leaking tokens',async t=>{
  const app=setup(t);
  t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('private-token-must-not-appear');});
  let result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'github_token_network_error');
  assert.ok(!JSON.stringify(result).includes('private-token-must-not-appear'));
  t.mock.method(globalThis,'fetch',async()=>new Response('<html>gateway</html>'));
  result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'github_token_invalid_response');
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:403}));
  result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'github_token_forbidden');
  app.env.COPILOT_GITHUB_TOKEN='fresh-credential-for-redirect-check';
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:302,headers:{Location:'https://unexpected.example/'}}));
  result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'github_token_redirect');
});

test('upstream check trims surrounding whitespace and validates the model-list shape',async t=>{
  const app=setup(t);app.env.COPILOT_GITHUB_TOKEN='  test-long-lived-secret\n';
  let invalidModels=true;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.redirect,'manual');
    if(url.includes('/models'))return Response.json(invalidModels?{data:{unexpected:true}}:{data:[null,{id:'test-openai',vendor:'OpenAI'},{id:'other',vendor:'Another vendor'}]});
    assert.equal(options.headers.Authorization,'token test-long-lived-secret');
    return Response.json({token:'temporary-test-token',expires_at:Math.floor(Date.now()/1000)+1800});
  });
  let result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'copilot_models_invalid_response');
  invalidModels=false;result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.status,200);assert.deepEqual(result.body.models,['test-openai']);
});

test('malformed source-token header is rejected before outbound network access',async t=>{
  const app=setup(t);app.env.COPILOT_GITHUB_TOKEN='Bearer test-token';
  const result=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(result.body.error,'source_token_format');assert.equal(app.upstreamCalls,0);
});

test('complete codes are encrypted at rest and remain available after listing and replacement',async t=>{
  const app=setup(t),issued=await app.issue();
  const stored=await app.env.DB.prepare('SELECT code_ciphertext FROM licenses WHERE id=?').bind(issued.id).first();
  assert.match(stored.code_ciphertext,/^v1\./);assert.ok(!stored.code_ciphertext.includes(issued.code));
  assert.equal((await app.call('/admin/api/licenses',undefined,true)).body.licenses[0].code,issued.code);
  assert.equal((await app.call('/admin/api/licenses',undefined)).status,401);
  const replaced=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);assert.equal(replaced.status,200);
  const listed=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  assert.equal(listed.find(r=>r.id===replaced.body.id).code,replaced.body.code);
  assert.equal(listed.find(r=>r.id===issued.id).code,issued.code);
});

test('legacy codes can be restored only by presenting the matching original, preserving bindings',async t=>{
  const app=setup(t),issued=await app.issue(),dev=await device();
  await app.prove(dev,await app.challenge(dev,issued.code));
  await app.env.DB.prepare('UPDATE licenses SET code_ciphertext=NULL WHERE id=?').bind(issued.id).run();
  const original=await app.env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(issued.id).first();
  let listed=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];
  assert.equal(listed.code,null);assert.equal(listed.codeAvailability,'legacy');
  const url='/admin/api/licenses/'+issued.id+'/store-code';
  assert.equal((await app.call(url,{code:issued.code})).status,401);
  assert.equal((await app.call(url,{code:'TX-'+ '0'.repeat(40)},true)).status,409);
  assert.equal((await app.call(url,{code:issued.code.toLowerCase()},true)).status,200);
  listed=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];assert.equal(listed.code,issued.code);
  const restored=await app.env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(issued.id).first();
  delete original.code_ciphertext;delete restored.code_ciphertext;assert.deepEqual(restored,original);
});

test('code ciphertext is bound to its license; one unreadable code does not break the list',async t=>{
  const app=setup(t),a=await app.issue(),b=await app.issue();
  const encrypted=await app.env.DB.prepare('SELECT code_ciphertext FROM licenses WHERE id=?').bind(a.id).first();
  await app.env.DB.prepare('UPDATE licenses SET code_ciphertext=? WHERE id=?').bind(encrypted.code_ciphertext,b.id).run();
  const rows=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  assert.equal(rows.find(r=>r.id===a.id).code,a.code);
  assert.equal(rows.find(r=>r.id===b.id).code,null);
  assert.equal(rows.find(r=>r.id===b.id).codeAvailability,'unavailable');
});

test('source discovery, renaming and explicit token reveal preserve secrets and access control',async t=>{
  const app=setup(t);app.env.COPILOT_GITHUB_TOKEN_2='second-account-secret';
  const cmd=(action,values={},admin=true,extra={})=>app.call('/admin/api/upstream-check',{action,...values},admin,extra);
  assert.equal((await cmd('list-sources',{},false)).status,401);
  const list=await cmd('list-sources');assert.equal(list.status,200);assert.equal(list.body.sources.length,2);
  const [a,b]=list.body.sources;assert.equal(a.id,'default');assert.equal(a.key,'A');assert.equal(b.key,'B');
  assert.ok(!JSON.stringify(list).includes('secret'));assert.equal(app.upstreamCalls,0);
  assert.equal((await cmd('rename-source',{sourceId:b.id,name:'Work account'})).status,200);
  assert.equal((await cmd('list-sources')).body.sources[1].name,'Work account');
  assert.equal((await cmd('reveal-source-token',{sourceId:b.id},false)).status,401);
  assert.equal((await cmd('reveal-source-token',{sourceId:b.id},true,{Origin:'https://evil.test'})).status,403);
  assert.equal((await cmd('reveal-source-token',{sourceId:b.id})).body.token,app.env.COPILOT_GITHUB_TOKEN_2);
  const stored=await app.env.DB.prepare('SELECT * FROM sources').all();assert.ok(!JSON.stringify(stored).includes('second-account-secret'));
  const events=await app.env.DB.prepare('SELECT * FROM admin_events').all();assert.ok(!JSON.stringify(events).includes('second-account-secret'));
  await app.env.DB.prepare('INSERT INTO sources(id,secret_name,source_number) VALUES(?,?,?)').bind('invalid','ADMIN_SECRET',3).run();
  assert.equal((await cmd('reveal-source-token',{sourceId:'invalid'})).body.error,'source_not_configured');
  assert.equal((await cmd('rename-source',{sourceId:a.id,name:'   '})).status,400);
  delete app.env.COPILOT_GITHUB_TOKEN_2;
  assert.equal((await cmd('list-sources')).body.sources[1].configured,false);
});

test('licenses mint and renew credentials only from their assigned source; renaming preserves identity',async t=>{
  const app=setup(t);app.env.COPILOT_GITHUB_TOKEN_B='second-secret';
  const list=await app.call('/admin/api/upstream-check',{action:'list-sources'},true);
  const b=list.body.sources.find(s=>s.id!=='default');
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://api.github.com/copilot_internal/v2/token');
    return Response.json({token:options.headers.Authorization.endsWith('second-secret')?'temp-b':'temp-a',expires_at:Math.floor(Date.now()/1000)+1800});
  });
  const a=await app.issue(),devA=await device(),devB=await device();
  const second=(await app.call('/admin/api/licenses',{note:'B user',sourceId:b.id},true)).body.codes[0];
  assert.equal((await app.prove(devA,await app.challenge(devA,a.code))).body.copilotToken,'temp-a');
  const grant=await app.prove(devB,await app.challenge(devB,second.code));assert.equal(grant.body.copilotToken,'temp-b');
  const before=await app.env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(second.id).first();
  assert.equal((await app.call('/admin/api/licenses',{action:'rename-user',id:second.id,note:'Changed'},false)).status,401);
  assert.equal((await app.call('/admin/api/licenses',{action:'rename-user',id:second.id,note:'Changed'},true)).status,200);
  const after=await app.env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(second.id).first();assert.equal(after.note,'Changed');delete before.note;delete after.note;assert.deepEqual(before,after);
  await app.resetRate(second.id);
  const renewal=await app.prove(devB,await app.challenge(devB,undefined,'renew',grant.body.session),'renew');assert.equal(renewal.body.copilotToken,'temp-b');
  const fresh=await app.call('/admin/api/licenses/'+second.id+'/replace',{},true);
  assert.equal((await app.env.DB.prepare('SELECT source_id FROM licenses WHERE id=?').bind(fresh.body.id).first()).source_id,b.id);
  assert.equal((await app.call('/admin/api/licenses',{action:'rename-user',id:second.id,note:' '},true)).status,400);
});

test('account usage caches for a minute and retains timestamped last-good data on failure',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const app=setup(t);let calls=0,broken=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/v2/token'))return Response.json({token:'usage-test-credential',expires_at:Math.floor(time/1000)+1800});
    calls++;assert.equal(url,'https://api.github.com/copilot_internal/user');assert.equal(options.headers.Authorization,'token '+app.env.COPILOT_GITHUB_TOKEN);
    if(broken)return new Response('private error body',{status:403});
    return Response.json({quota_snapshots:{premium_interactions:{credits_used:125,entitlement:1000}},quota_reset_date_utc:'2026-11-01T00:00:00Z'});
  });
  const cmd=()=>app.call('/admin/api/upstream-check',{action:'source-usage',sourceId:'default'},true);
  let result=await cmd();assert.equal(result.body.usage.creditsUsed,125);assert.equal(result.body.usage.resetDate,'2026-11-01');assert.equal(result.body.usageStale,false);
  const originalTime=result.body.usage.fetchedAt;await cmd();assert.equal(calls,1);
  time+=61000;broken=true;result=await cmd();assert.equal(result.body.usage.creditsUsed,125);assert.equal(result.body.usage.fetchedAt,originalTime);assert.equal(result.body.usageStale,true);assert.equal(result.body.usageError,'account_usage_forbidden');
  assert.ok(!JSON.stringify(result).includes('private error body'));await cmd();assert.equal(calls,2);
  // A failing account snapshot must not invalidate a user's license.
  const issued=await app.issue();assert.ok(issued.code);
});

test('unknown usage stays unavailable; unlimited requires an explicit upstream flag',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const app=setup(t);let snap={};
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('/v2/token')?Response.json({token:'usage-test-credential',expires_at:Math.floor(time/1000)+1800}):Response.json({quota_snapshots:{premium_interactions:snap}}));
  const cmd=()=>app.call('/admin/api/upstream-check',{action:'source-usage',sourceId:'default'},true);
  for(const invalid of [{},{credits_used:null,entitlement:100},{credits_used:20,entitlement:0},{credits_used:-1,entitlement:100}]){
    snap=invalid;time+=61000;const r=await cmd();assert.equal(r.body.usage,null);assert.equal(r.body.usageError,'usage_unavailable');
  }
  snap={credits_used:20,entitlement:0,unlimited:true};time+=61000;let r=await cmd();assert.equal(r.body.usage.unlimited,true);assert.equal(r.body.usage.entitlement,null);
  snap={credits_used:0,entitlement:100};time+=61000;r=await cmd();assert.equal(r.body.usage.creditsUsed,0);assert.equal(r.body.usage.unlimited,false);
});

async function dailyFixture(t,{dailyLimit=2,resetTime='00:00',at='2026-10-07T07:00:00Z'}={}){
  let clock=Date.parse(at);t.mock.method(Date,'now',()=>clock);
  const app=setup(t),dev=await device();
  const issued=(await app.call('/admin/api/licenses',{note:'Daily test',dailyLimit,resetTime},true)).body.codes[0];
  const c=(await app.call('/v1/challenge',{purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol:2})).body;
  const grant=await app.prove(dev,c);assert.equal(grant.status,200);
  let sequence=0,runId=crypto.randomUUID();
  async function payload(event,options={}){
    const report={domain:'tokenx-usage-v2',session:grant.body.session,runId,sequence:++sequence,event,...options};
    const message=JSON.stringify(report);return {message,signature:await dev.sign(message)};
  }
  return {...app,dev,issued,grant,payload,now:()=>Math.floor(clock/1000),advance:seconds=>{clock+=seconds*1000;},
    newRun:()=>{runId=crypto.randomUUID();sequence=0;},
    report:async(event,options)=>app.call('/v1/usage',await payload(event,options)),
    history:days=>app.call('/admin/api/upstream-check',{action:'license-usage-history',id:issued.id,days:days||7},true),
    edit:(dailyLimit,resetTime='00:00')=>app.call('/admin/api/licenses',{action:'set-daily-limit',id:issued.id,dailyLimit,resetTime},true)};
}

test('daily migration preserves license identity, settings and old totals without inventing history',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    for(const migration of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')&&n<'0006').sort())db.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
    db.prepare(`INSERT INTO licenses(id,code_digest,prefix,note,source_id,device_hash,binding_version,created_at)
      VALUES('old','old-digest','TX-OLD','Keep me','default','old-device',7,123)`).run();
    db.prepare(`INSERT INTO license_usage(license_id,total_seconds,run_id,sequence,sent_at,binding_version)
      VALUES('old',98765,'old-run',4,100,7)`).run();
    db.exec(readFileSync(new URL('../migrations/0006_daily_limits.sql',import.meta.url),'utf8'));
    const row=db.prepare('SELECT * FROM licenses').get();
    assert.equal(row.id,'old');assert.equal(row.code_digest,'old-digest');assert.equal(row.device_hash,'old-device');assert.equal(row.binding_version,7);
    assert.equal(row.daily_limit_seconds,null);assert.equal(row.daily_reset_minute,0);
    assert.equal(db.prepare('SELECT total_seconds FROM license_usage').get().total_seconds,98765);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM license_daily_periods').get().n,0);
  }finally{db.close();}
});

test('daily limits validate whole minutes and Beijing reset time; legacy clients cannot obtain finite grants',async t=>{
  const app=setup(t),dev=await device();
  for(const values of [{dailyLimit:0},{dailyLimit:-1},{dailyLimit:1.5},{dailyLimit:1441},{resetTime:'24:00'},{resetTime:'9:00'},{resetTime:'00:60'}]){
    assert.equal((await app.call('/admin/api/licenses',{note:'Invalid',...values},true)).status,400);
  }
  const issued=(await app.call('/admin/api/licenses',{note:'Limited',dailyLimit:60,resetTime:'04:30'},true)).body.codes[0];
  assert.equal((await app.challenge(dev,issued.code)).error,'client_update_required');
  assert.equal(app.upstreamCalls,0);
  const legacy=await app.issue(),challenge=await app.challenge(dev,legacy.code);
  await app.call('/admin/api/licenses',{action:'set-daily-limit',id:legacy.id,dailyLimit:1,resetTime:'00:00'},true);
  assert.equal((await app.prove(dev,challenge)).body.error,'client_update_required','changing a limit cannot race a legacy proof');
  assert.equal(app.upstreamCalls,0);
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  const row=list.find(row=>row.id===issued.id);assert.equal(row.daily_limit_minutes,60);assert.equal(row.usage.resetTime,'04:30');
  assert.equal(row.usage.tracked,false);assert.equal(row.usage.usedSeconds,0);
});

test('server reservations enforce exact remaining allowance, persist exhaustion and reset automatically',async t=>{
  const app=await dailyFixture(t);
  assert.equal(app.grant.body.usageProtocol,2);assert.equal(app.grant.body.usageLeaseExpiresAt,null);
  let r=await app.report('start');assert.equal(r.status,200);assert.equal(r.body.usageLeaseExpiresAt,app.now()+60);
  assert.equal(r.body.usage.usedSeconds,0);assert.equal(r.body.usage.remainingSeconds,120);assert.equal(r.body.usage.quotaExhausted,false);
  app.advance(50);r=await app.report('heartbeat');assert.equal(r.body.usage.usedSeconds,50);assert.equal(r.body.usageLeaseExpiresAt,app.now()+60);
  app.advance(50);r=await app.report('heartbeat');assert.equal(r.body.usage.usedSeconds,100);assert.equal(r.body.usageLeaseExpiresAt,app.now()+20);assert.equal(r.body.usage.quotaExhausted,false);
  app.advance(20);r=await app.report('heartbeat');assert.equal(r.body.usageLeaseExpiresAt,null);assert.equal(r.body.usage.usedSeconds,120);assert.equal(r.body.usage.quotaExhausted,true);
  const restart=await app.report('status');assert.equal(restart.body.usage.remainingSeconds,0);assert.equal(restart.body.usage.quotaExhausted,true);
  assert.equal((await app.history()).body.history[0].usedSeconds,120);
  app.advance(r.body.usage.nextResetAt-app.now());
  r=await app.report('status');assert.equal(r.body.usage.usedSeconds,0);assert.equal(r.body.usage.remainingSeconds,120);assert.equal(r.body.usage.tracked,false);
  r=await app.report('heartbeat');assert.equal(r.body.usageLeaseExpiresAt,app.now()+60);assert.equal(r.body.usage.totalSeconds,120);
  const row=await app.env.DB.prepare('SELECT status,binding_version FROM licenses WHERE id=?').bind(app.issued.id).first();
  assert.equal(row.status,'active');assert.equal(row.binding_version,1);
});

test('normal stop refunds unused server time while abandoned sessions charge only the granted minute',async t=>{
  const app=await dailyFixture(t,{dailyLimit:10});
  const start=await app.payload('start');await app.call('/v1/usage',start);
  app.advance(20);let r=await app.report('stop');assert.equal(r.body.usage.usedSeconds,20);assert.equal(r.body.usage.totalSeconds,20);
  app.advance(7200);r=await app.report('status');assert.equal(r.body.usage.usedSeconds,20);
  app.newRun();await app.report('start');app.advance(1800);
  r=await app.report('status');assert.equal(r.body.usage.usedSeconds,80);assert.equal(r.body.usage.totalSeconds,80);assert.equal(r.body.usageLeaseExpiresAt,null);
  app.newRun();const restart=await app.report('start');assert.equal(restart.body.usage.usedSeconds,80);
  const stale=await app.call('/v1/usage',start);assert.equal(stale.body.duplicate,true);assert.equal(stale.body.usageLeaseExpiresAt,null);
  assert.equal((await app.report('status')).body.usage.usedSeconds,80,'old signed starts cannot reopen/refund a new run');
  app.advance(10);await app.report('stop');assert.equal((await app.history()).body.usage.totalSeconds,90);
});

test('lost start responses and simultaneous replay are idempotent; stale stops cannot refund current reservations',async t=>{
  const app=await dailyFixture(t);
  const start=await app.payload('start');
  const starts=await Promise.all(Array.from({length:8},()=>app.call('/v1/usage',start)));
  assert.ok(starts.every(r=>r.status===200));assert.ok(starts.every(r=>r.body.usageLeaseExpiresAt===app.now()+60));
  let stored=await app.env.DB.prepare('SELECT used_seconds FROM license_daily_periods WHERE license_id=?').bind(app.issued.id).first();assert.equal(stored.used_seconds,60);
  app.advance(40);const heartbeat=await app.payload('heartbeat');
  const replies=await Promise.all(Array.from({length:8},()=>app.call('/v1/usage',heartbeat)));
  assert.ok(replies.every(r=>r.status===200));
  stored=await app.env.DB.prepare('SELECT used_seconds FROM license_daily_periods WHERE license_id=?').bind(app.issued.id).first();assert.equal(stored.used_seconds,100);
  const oldStop=await app.payload('stop');app.newRun();await app.report('start');
  assert.equal((await app.call('/v1/usage',oldStop)).body.error,'usage_run_closed');
  const after=await app.env.DB.prepare('SELECT used_seconds FROM license_daily_periods WHERE license_id=?').bind(app.issued.id).first();assert.equal(after.used_seconds,120);
});

test('restarting before a previous lease expires cannot refund that outstanding authorization',async t=>{
  const app=await dailyFixture(t,{dailyLimit:2});
  const first=await app.report('start');assert.equal(first.body.usageLeaseExpiresAt,app.now()+60);
  app.advance(10);app.newRun();const second=await app.report('start');
  assert.equal(second.body.usage.usedSeconds,60,'unacknowledged old lease stays charged');
  assert.equal(second.body.usage.remainingSeconds,60);assert.equal(second.body.usageLeaseExpiresAt,app.now()+60);
  await app.report('stop');app.newRun();await app.report('start');app.advance(60);
  const exhausted=await app.report('heartbeat');assert.equal(exhausted.body.usage.quotaExhausted,true);assert.equal(exhausted.body.usage.totalSeconds,120);
});

test('daily reports ignore client clock skew and read-only status requires the device signature',async t=>{
  const app=await dailyFixture(t),other=await device();
  let r=await app.report('start',{sentAt:1});assert.equal(r.status,200);
  app.advance(17);r=await app.report('heartbeat',{sentAt:999999999999});assert.equal(r.status,200);assert.equal(r.body.usage.usedSeconds,17);
  const status=await app.payload('status');status.signature=await other.sign(status.message);
  assert.equal((await app.call('/v1/usage',status)).body.error,'invalid_device_proof');
  const before=app.env.DB.writes;
  r=await app.report('status',{days:7});assert.equal(r.status,200);assert.equal(r.body.history.length,1);assert.equal(app.env.DB.writes,before);
  const history=await app.call('/admin/api/upstream-check',{action:'license-usage-history',id:app.issued.id,days:7});assert.equal(history.status,401);
});

test('daily reset never restores disabled, expired or replaced licenses',async t=>{
  const app=await dailyFixture(t,{dailyLimit:1});await app.report('start');app.advance(60);await app.report('heartbeat');
  await app.call('/admin/api/licenses/'+app.issued.id+'/disable',{},true);app.advance(86400);
  assert.equal((await app.report('status')).body.error,'license_disabled');
  let history=await app.history();assert.equal(history.body.usage.quotaExhausted,false);assert.equal(history.body.usage.active,false);
  assert.equal((await app.env.DB.prepare('SELECT status FROM licenses WHERE id=?').bind(app.issued.id).first()).status,'disabled');
  const replacement=await app.call('/admin/api/licenses/'+app.issued.id+'/replace',{},true);
  assert.equal(replacement.status,200);assert.equal((await app.report('heartbeat')).body.error,'license_disabled');
  const fresh=await app.env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(replacement.body.id).first();assert.equal(fresh.daily_limit_seconds,60);
  await app.env.DB.prepare('UPDATE licenses SET expires_at=? WHERE id=?').bind(app.now()-1,replacement.body.id).run();
  const c=await app.call('/v1/challenge',{purpose:'activate',code:replacement.body.code,publicKey:app.dev.publicKey,usageProtocol:2});
  assert.equal(c.body.error,'license_expired');
});

test('limits change immediately without clearing usage; reset clock changes at the old boundary',async t=>{
  const app=await dailyFixture(t,{dailyLimit:2,at:'2026-10-07T15:50:00Z'});
  await app.report('start');app.advance(50);await app.report('heartbeat');
  let edited=await app.edit(1,'04:00');assert.equal(edited.body.usage.usedSeconds,50);assert.equal(edited.body.usage.remainingSeconds,10);
  assert.equal(edited.body.usage.resetTime,'00:00');assert.equal(edited.body.usage.pendingResetTime,'04:00');
  let r=await app.report('heartbeat');assert.equal(r.body.usageLeaseExpiresAt,app.now()+10);
  app.advance(10);r=await app.report('heartbeat');assert.equal(r.body.usage.quotaExhausted,true);
  edited=await app.edit(2,'04:00');assert.equal(edited.body.usage.remainingSeconds,60);assert.equal(edited.body.usage.usedSeconds,60);
  app.advance(edited.body.usage.nextResetAt-app.now());
  r=await app.report('heartbeat');assert.equal(r.body.usage.resetTime,'04:00');assert.equal(r.body.usage.periodEnd-r.body.usage.periodStart,4*3600);
  assert.equal(r.body.usage.usedSeconds,0);
  const history=(await app.history()).body.history;
  assert.equal(history.length,2);assert.equal(history[0].limitSeconds,120);assert.equal(history[1].usedSeconds,60);
});

test('leases end exactly at reset and expiry; history keeps each period limit snapshot',async t=>{
  const app=await dailyFixture(t,{dailyLimit:1,at:'2026-10-07T15:59:55Z'});
  let r=await app.report('start');assert.equal(r.body.usageLeaseExpiresAt,app.now()+5);
  app.advance(5);r=await app.report('heartbeat');assert.equal(r.body.usage.usedSeconds,0);assert.equal(r.body.usage.totalSeconds,5);
  await app.edit(2);app.advance(15);await app.report('stop');
  const history=(await app.history()).body.history;assert.equal(history.length,2);
  assert.equal(history[0].limitSeconds,120);assert.equal(history[0].usedSeconds,15);assert.equal(history[1].limitSeconds,60);assert.equal(history[1].usedSeconds,5);
  await app.env.DB.prepare('UPDATE licenses SET expires_at=? WHERE id=?').bind(app.now()+7,app.issued.id).run();
  app.newRun();r=await app.report('start');assert.equal(r.body.usageLeaseExpiresAt,app.now()+7);
  app.advance(7);assert.equal((await app.report('heartbeat')).body.error,'license_expired');
});

test('unlimited v2 daily history starts with new reports and preserves legacy cumulative usage',async t=>{
  const app=await dailyFixture(t,{dailyLimit:null});
  await app.env.DB.prepare(`INSERT INTO license_usage(license_id,total_seconds,run_id,sequence,sent_at,binding_version)
    VALUES(?,98765,'old',1,0,1)`).bind(app.issued.id).run();
  let history=await app.history();assert.equal(history.body.usage.totalSeconds,98765);assert.equal(history.body.usage.tracked,false);assert.deepEqual(history.body.history,[]);
  await app.report('start');app.advance(30);await app.report('stop');history=await app.history();
  assert.equal(history.body.usage.limitSeconds,null);assert.equal(history.body.usage.remainingSeconds,null);assert.equal(history.body.usage.totalSeconds,98795);
  assert.equal(history.body.history.length,1);assert.equal(history.body.history[0].usedSeconds,30);assert.equal(history.body.history[0].limitSeconds,null);
});

test('Beijing period arithmetic handles a later reset, an earlier reset and long offline gaps',()=>{
  const at=Date.parse('2026-10-07T16:00:00Z')/1000;
  const later={daily_reset_minute:0,daily_pending_reset_minute:240,daily_reset_effective_at:at};
  assert.equal(dailyPeriod(later,at-1).end,at);assert.equal(dailyPeriod(later,at).start,at);assert.equal(dailyPeriod(later,at).end,at+4*3600);
  assert.equal(dailyPeriod(later,at+4*3600).start,at+4*3600);
  const earlier={daily_reset_minute:240,daily_pending_reset_minute:0,daily_reset_effective_at:at+4*3600};
  assert.equal(dailyPeriod(earlier,at+4*3600).end,at+86400);
  const late=dailyPeriod(later,at+100*86400+5*3600);assert.equal(late.end-late.start,86400);assert.equal(late.minute,240);
});

test('editing limits during a reset transition preserves that short period and its consumed time',async t=>{
  const app=await dailyFixture(t,{dailyLimit:10,at:'2026-10-07T15:59:00Z'});
  await app.edit(10,'04:00');app.advance(60);await app.report('start');app.advance(30);await app.report('stop');
  const before=(await app.history()).body.usage;
  assert.equal(before.periodEnd-before.periodStart,4*3600);assert.equal(before.usedSeconds,30);
  let edit=await app.edit(20,'04:00');assert.equal(edit.body.usage.periodStart,before.periodStart);assert.equal(edit.body.usage.usedSeconds,30);
  let current=(await app.history()).body.usage;assert.equal(current.periodStart,before.periodStart);assert.equal(current.usedSeconds,30);
  edit=await app.edit(20,'05:00');assert.equal(edit.body.usage.periodStart,before.periodStart);assert.equal(edit.body.usage.nextResetAt,before.periodEnd);
  current=(await app.history()).body.usage;assert.equal(current.periodStart,before.periodStart);assert.equal(current.usedSeconds,30);assert.equal(current.pendingResetTime,'05:00');
  app.advance(before.periodEnd-app.now());app.newRun();const grant=await app.report('start');
  assert.equal(grant.body.usage.periodEnd-grant.body.usage.periodStart,3600);assert.equal(grant.body.usage.resetTime,'05:00');assert.equal(grant.body.usage.usedSeconds,0);
});

test('unlimited reporting retains its cadence and credential validation adds two shared writes per minute',async t=>{
  const app=await dailyFixture(t,{dailyLimit:null});
  let report=await app.report('start');assert.equal(report.body.usageLeaseExpiresAt,app.now()+300);assert.equal(report.body.reportAfter,290);
  app.advance(290);const before=app.env.DB.writes,payload=await app.payload('heartbeat');
  report=await app.call('/v1/usage',payload);assert.equal(report.body.usage.usedSeconds,290);assert.equal(report.body.usageLeaseExpiresAt,app.now()+300);
  assert.equal(app.env.DB.writes-before,5);
  const after=app.env.DB.writes;assert.equal((await app.call('/v1/usage',payload)).body.duplicate,true);assert.equal(app.env.DB.writes,after);
  app.advance(3600);report=await app.report('status');assert.equal(report.body.usage.usedSeconds,590,'only the granted five minutes are charged after an abandoned unlimited session');
  await app.edit(20);report=await app.report('heartbeat');assert.equal(report.body.usageLeaseExpiresAt,app.now()+60);assert.equal(report.body.reportAfter,50);
  app.advance(50);const limitedBefore=app.env.DB.writes;await app.report('heartbeat');assert.equal(app.env.DB.writes-limitedBefore,3);
});

async function multiFixture(t,{limit=2,dailyLimit=2}={}){
  let time=Date.parse('2026-10-08T04:00:00Z');t.mock.method(Date,'now',()=>time);
  const app=setup(t),issued=(await app.call('/admin/api/licenses',{note:'Multi',deviceLimit:limit,dailyLimit},true)).body.codes[0];
  async function connect(dev){await app.resetRate(issued.id);const c=await app.call('/v1/challenge',{purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol:2});if(c.status!==200)return c;return app.prove(dev,c.body);}
  function reporter(dev,grant){let sequence=0;const runId=crypto.randomUUID();return async(event,overrides={})=>{
    const message=JSON.stringify({domain:'tokenx-usage-v2',session:grant.body.session,runId,sequence:++sequence,event,...overrides});
    return app.call('/v1/usage',{message,signature:await dev.sign(message)});
  };}
  return {...app,issued,connect,reporter,advance:s=>time+=s*1000};
}
test('two independent devices retain sessions and share summed daily time and per-device leases',async t=>{
  const app=await multiFixture(t),a=await device(),b=await device(),c=await device();
  const ga=await app.connect(a),gb=await app.connect(b);assert.equal(ga.status,200);assert.equal(gb.status,200);
  assert.equal((await app.connect(c)).body.error,'device_limit_reached');
  const ra=app.reporter(a,ga),rb=app.reporter(b,gb);
  const starts=await Promise.all([ra('start'),rb('start')]);assert.ok(starts.every(r=>r.status===200));
  app.advance(30);const sa=await ra('status'),sb=await rb('status');
  assert.equal(sa.body.usage.usedSeconds,60);assert.equal(sb.body.usage.usedSeconds,60);assert.equal(sa.body.usage.remainingSeconds,60);
  assert.ok(sa.body.usageLeaseExpiresAt);assert.ok(sb.body.usageLeaseExpiresAt);
  await ra('stop');app.advance(30);const final=await rb('stop');assert.equal(final.body.usage.totalSeconds,90);
  const row=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];assert.equal(row.bound_devices,2);assert.equal(row.device_limit,2);assert.equal(row.usage_seconds,90);
  assert.equal((await app.call('/admin/api/licenses',{action:'set-device-limit',id:app.issued.id,deviceLimit:1},true)).body.error,'device_limit_below_bound');
  assert.equal((await app.call('/admin/api/licenses',{action:'set-device-limit',id:app.issued.id,deviceLimit:3},true)).status,200);
  assert.equal((await app.connect(c)).status,200);
  await app.call('/admin/api/licenses/'+app.issued.id+'/disable',{},true);
  assert.equal((await ra('status')).body.error,'license_disabled');assert.equal((await rb('status')).body.error,'license_disabled');
});
test('last device slot is claimed atomically and multi-device grants require the current usage protocol',async t=>{
  const app=await multiFixture(t,{dailyLimit:null}),a=await device(),b=await device(),c=await device();
  assert.equal((await app.call('/v1/challenge',{purpose:'activate',code:app.issued.code,publicKey:a.publicKey})).body.error,'client_update_required');
  await app.connect(a);
  async function ch(dev){await app.resetRate(app.issued.id);return (await app.call('/v1/challenge',{purpose:'activate',code:app.issued.code,publicKey:dev.publicKey,usageProtocol:2})).body;}
  const cb=await ch(b),cc=await ch(c),results=await Promise.all([app.prove(b,cb),app.prove(c,cc)]);
  assert.equal(results.filter(r=>r.status===200).length,1);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE license_id=?').bind(app.issued.id).first()).n,2);
  const replacement=await app.call('/admin/api/licenses/'+app.issued.id+'/replace',{},true);assert.equal(replacement.status,200);
  const fresh=(await app.call('/admin/api/licenses',undefined,true)).body.licenses.find(r=>r.id===replacement.body.id);assert.equal(fresh.device_limit,2);assert.equal(fresh.bound_devices,0);
});
test('shared quota is not multiplied by concurrent devices, and restart/replay cannot refund another device',async t=>{
  const app=await multiFixture(t,{dailyLimit:1}),a=await device(),b=await device();
  const ga=await app.connect(a),gb=await app.connect(b),ra=app.reporter(a,ga),rb=app.reporter(b,gb);
  const [sa,sb]=await Promise.all([ra('start'),rb('start')]);assert.equal(sa.status,200);assert.equal(sb.status,200);
  const leases=[sa.body.usageLeaseExpiresAt,sb.body.usageLeaseExpiresAt];assert.equal(leases.filter(Boolean).length,1);
  app.advance(60);const reports=await Promise.all([ra('heartbeat'),rb('heartbeat')]);
  assert.ok(reports.every(r=>r.body.quotaExhausted&&r.body.usageLeaseExpiresAt===null));
  const row=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];assert.equal(row.usage_seconds,60);
  app.advance(86400);const next=await ra('heartbeat');assert.equal(next.body.quotaExhausted,false);assert.ok(next.body.usageLeaseExpiresAt);
});
test('custom order persists across standard sorts and rejects stale concurrent edits',async t=>{
  const app=setup(t),ids=[];for(const note of ['C','A','B'])ids.push((await app.call('/admin/api/licenses',{note},true)).body.codes[0].id);
  const original=(await app.call('/admin/api/licenses?sort=custom',undefined,true)).body;
  const desired=[ids[1],ids[0],ids[2]];
  const saved=await app.call('/admin/api/licenses',{action:'reorder-users',ids:desired,revision:original.orderRevision},true);assert.equal(saved.status,200);
  assert.deepEqual((await app.call('/admin/api/licenses?sort=custom',undefined,true)).body.licenses.map(r=>r.id),desired);
  assert.deepEqual((await app.call('/admin/api/licenses?sort=name_asc',undefined,true)).body.licenses.map(r=>r.note),['A','B','C']);
  assert.equal((await app.call('/admin/api/licenses',{action:'reorder-users',ids,revision:original.orderRevision},true)).body.error,'order_changed');
  assert.equal((await app.call('/admin/api/licenses',{action:'reorder-users',ids:[ids[0],ids[0]],revision:saved.body.orderRevision},true)).status,400);
});

test('connection check bypasses a valid 24-hour Copilot cache and rejects a revoked GitHub credential',async t=>{
  const app=setup(t);let revoked=false,exchanges=0,modelReads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/models')){modelReads++;return Response.json({data:[{id:'test-model',vendor:'OpenAI'}]});}
    exchanges++;return revoked?new Response('private revoked credential response',{status:401}):Response.json({token:'mock-copilot-valid-for-a-day',expires_at:Math.floor(Date.now()/1000)+86400});
  });
  assert.equal((await app.call('/admin/api/upstream-check',{},true)).status,200);
  revoked=true;const denied=await app.call('/admin/api/upstream-check',{},true);
  assert.equal(denied.body.error,'github_token_unauthorized');assert.equal(exchanges,2);assert.equal(modelReads,1);
  const cache=await app.env.DB.prepare('SELECT * FROM source_credential_cache').first();assert.equal(cache.cached_token,null);assert.equal(cache.token_expires,0);assert.equal(cache.invalid_code,'github_token_unauthorized');
  assert.ok(!JSON.stringify(denied).includes('private revoked'));
});
test('revocation blocks fresh grants, renewal and signed usage after at most the shared validation TTL',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const app=setup(t),dev=await device(),issued=await app.issue();
  const grant=await app.prove(dev,await app.challenge(dev,issued.code));assert.equal(grant.status,200);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:401}));time+=61000;
  const message=JSON.stringify({domain:'tokenx-usage-v2',session:grant.body.session,runId:crypto.randomUUID(),sequence:1,event:'start'});
  const stopped=await app.call('/v1/usage',{message,signature:await dev.sign(message)});assert.equal(stopped.body.error,'authorization_changed');
  await app.resetRate(issued.id);const renewed=await app.prove(dev,await app.challenge(dev,undefined,'renew',grant.body.session),'renew');assert.equal(renewed.body.error,'authorization_changed');
  const fresh=await app.issue(),other=await device();assert.equal((await app.prove(other,await app.challenge(other,fresh.code))).body.error,'authorization_changed');
  const rows=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;assert.ok(rows.every(row=>row.status==='active'),'source revocation must not rewrite license records');
});
test('rotation binds credentials and usage snapshots to the exact current Secret',async t=>{
  const app=setup(t);let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++;if(options.headers.Authorization==='token invalid-new-secret')return new Response(null,{status:401});
    if(url.endsWith('/copilot_internal/user'))return Response.json({quota_snapshots:{premium_interactions:{credits_used:12,entitlement:100}}});
    return Response.json({token:'temporary-for-original',expires_at:Math.floor(Date.now()/1000)+86400});
  });
  await app.call('/admin/api/upstream-check',{action:'source-usage',sourceId:'default'},true);
  assert.equal((await app.call('/admin/api/upstream-check',{action:'list-sources'},true)).body.sources[0].usage.creditsUsed,12);
  const before=calls;app.env.COPILOT_GITHUB_TOKEN='invalid-new-secret';
  assert.equal((await app.call('/admin/api/upstream-check',{action:'list-sources'},true)).body.sources[0].usage,null);
  await assert.rejects(getUpstream(app.env,'default'),e=>e.code==='github_token_unauthorized');assert.equal(calls,before+1);
  const cache=(await app.env.DB.prepare('SELECT * FROM source_credential_cache').all()).results;assert.equal(cache.length,2);
  assert.ok(!JSON.stringify(cache).includes('test-long-lived-secret'));assert.ok(!JSON.stringify(cache).includes('invalid-new-secret'));
  app.env.COPILOT_GITHUB_TOKEN='test-long-lived-secret';assert.equal((await getUpstream(app.env,'default')).token,'temporary-for-original');
  delete app.env.COPILOT_GITHUB_TOKEN;await assert.rejects(getUpstream(app.env,'default'),e=>e.code==='source_not_configured');
});
test('old in-flight success and failure cannot overwrite or invalidate the new Secret cache',async t=>{
  for(const oldStatus of [200,401]){
    const app=setup(t),envA={...app.env,COPILOT_GITHUB_TOKEN:'generation-a'},envB={...app.env,COPILOT_GITHUB_TOKEN:'generation-b'};let release,reached;
    const gate=new Promise(resolve=>{release=resolve}),waiting=new Promise(resolve=>{reached=resolve});
    t.mock.method(globalThis,'fetch',async(_url,options)=>{
      if(options.headers.Authorization==='token generation-a'){reached();await gate;return oldStatus===401?new Response(null,{status:401}):Response.json({token:'copilot-a',expires_at:Math.floor(Date.now()/1000)+86400});}
      return Response.json({token:'copilot-b',expires_at:Math.floor(Date.now()/1000)+86400});
    });
    const a=getUpstream(envA,'default').catch(e=>e.code);await waiting;
    assert.equal((await getUpstream(envB,'default')).token,'copilot-b');release();await a;
    assert.equal((await getUpstream(envB,'default')).token,'copilot-b');
  }
});
test('concurrent validators share one fresh exchange and temporary failures are not revocations',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const app=setup(t);await getUpstream(app.env,'default');time+=61000;
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;await new Promise(r=>setTimeout(r,50));return Response.json({token:'fresh',expires_at:Math.floor(time/1000)+86400});});
  const values=await Promise.all(Array.from({length:5},()=>getUpstream(app.env,'default')));assert.ok(values.every(v=>v.token==='fresh'));assert.equal(calls,1);
  for(const [status,headers,expected] of [[429,{},'upstream_rate_limited'],[403,{'x-ratelimit-remaining':'0'},'upstream_rate_limited'],[503,{},'github_token_http_error']]){
    t.mock.method(globalThis,'fetch',async()=>new Response(null,{status,headers}));
    await assert.rejects(getUpstream(app.env,'default',true),e=>e.code===expected&&!e.confirmedInvalid);
    assert.equal((await app.env.DB.prepare('SELECT invalid_code FROM source_credential_cache').first()).invalid_code,null);
  }
});
test('confirmed revocation remains blocked through a later network error and recovers only on successful validation',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const app=setup(t);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:401}));await assert.rejects(getUpstream(app.env,'default'),e=>e.confirmedInvalid);
  time+=61000;t.mock.method(globalThis,'fetch',async()=>{throw Error('private network details')});await assert.rejects(getUpstream(app.env,'default'),e=>e.confirmedInvalid&&e.code==='github_token_unauthorized');
  t.mock.method(globalThis,'fetch',async()=>Response.json({token:'recovered',expires_at:Math.floor(time/1000)+86400}));assert.equal((await getUpstream(app.env,'default',true)).token,'recovered');
});

test('encrypted Copilot cache cannot be transplanted to a different GitHub credential',async t=>{
  const app=setup(t),a={...app.env,COPILOT_GITHUB_TOKEN:'key-a'},b={...app.env,COPILOT_GITHUB_TOKEN:'key-b'};
  t.mock.method(globalThis,'fetch',async(_url,options)=>Response.json({token:options.headers.Authorization==='token key-a'?'copilot-a':'copilot-b',expires_at:Math.floor(Date.now()/1000)+86400}));
  await getUpstream(a,'default');await getUpstream(b,'default');
  const rows=(await app.env.DB.prepare('SELECT * FROM source_credential_cache ORDER BY rowid').all()).results;
  await app.env.DB.prepare('UPDATE source_credential_cache SET cached_token=? WHERE fingerprint=?').bind(rows[0].cached_token,rows[1].fingerprint).run();
  assert.equal((await getUpstream(b,'default')).token,'copilot-b');
});
test('a validator that loses its lease cannot return stale credentials or release the newer lease',async t=>{
  const app=setup(t);
  t.mock.method(globalThis,'fetch',async()=>{
    await app.env.DB.prepare("UPDATE source_credential_cache SET lock_token='new-validator',lock_until=?").bind(Math.floor(Date.now()/1000)+20).run();
    return Response.json({token:'stale-result',expires_at:Math.floor(Date.now()/1000)+86400});
  });
  await assert.rejects(getUpstream(app.env,'default'),e=>e.code==='upstream_busy');
  const row=await app.env.DB.prepare('SELECT * FROM source_credential_cache').first();assert.equal(row.lock_token,'new-validator');assert.equal(row.cached_token,null);
});

test('a signed stop can refund unused time after upstream revocation without granting access',async t=>{
  const app=await dailyFixture(t,{dailyLimit:2});await app.report('start');app.advance(20);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:401}));
  assert.equal((await app.call('/admin/api/upstream-check',{},true)).body.error,'github_token_unauthorized');
  const stopped=await app.report('stop');assert.equal(stopped.status,200);assert.equal(stopped.body.usageLeaseExpiresAt,null);assert.equal(stopped.body.usage.usedSeconds,20);
  app.newRun();assert.equal((await app.report('start')).body.error,'authorization_changed');
});

test('client force-renewal cannot bypass the source-wide GitHub request budget',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();const grant=await app.prove(dev,await app.challenge(dev,issued.code));
  const before=app.upstreamCalls;await app.resetRate(issued.id);
  const challenge=(await app.call('/v1/challenge',{purpose:'renew',publicKey:dev.publicKey,session:grant.body.session,force:true})).body;
  assert.equal((await app.prove(dev,challenge,'renew')).status,200);assert.equal(app.upstreamCalls,before);
});

test('a delayed pre-lock snapshot cannot erase a revocation committed by another validator',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);
  for(const force of [false,true]){
    const app=setup(t);await getUpstream(app.env,'default');time+=61000;
    let pause=true,release,reached,calls=0;
    const gate=new Promise(resolve=>{release=resolve}),waiting=new Promise(resolve=>{reached=resolve});
    const original=app.env.DB.prepare;
    app.env.DB.prepare=(sql,...args)=>{
      const statement=original(sql,...args);
      if(pause&&sql.includes('SET lock_token=?,lock_until=?')){
        pause=false;const bind=statement.bind;
        statement.bind=(...values)=>{const bound=bind(...values),run=bound.run;bound.run=async()=>{reached();await gate;return run();};return bound;};
      }
      return statement;
    };
    t.mock.method(globalThis,'fetch',async()=>{calls++;if(calls===1)return new Response(null,{status:401});throw Error('private network failure');});
    const a=getUpstream(app.env,'default',force).catch(error=>error);await waiting;
    await assert.rejects(getUpstream(app.env,'default',true),error=>error.confirmedInvalid);
    release();const error=await a;assert.equal(error.code,'github_token_unauthorized');assert.equal(error.confirmedInvalid,true);
    const row=await app.env.DB.prepare('SELECT * FROM source_credential_cache').first();assert.equal(row.invalid_code,'github_token_unauthorized');assert.equal(row.cached_token,null);assert.equal(row.lock_token,null);
    assert.equal(calls,force?2:1);
  }
});

test('WorkBuddy requires v4 while legacy clients retain exact grant shapes and no bearer',async t=>{
  const app=setup(t),dev=await device(),only={codex:false,claude:false,grok:false,antigravity:false,workbuddy:true};
  const issued=(await app.call('/admin/api/licenses',{note:'WorkBuddy only',services:only},true)).body.codes[0];
  assert.equal(issued.serviceProtocol,4);assert.deepEqual(issued.services,only);
  for(const protocol of [1,2,3]){
    const old=(await serviceGrant(app,dev,issued,{serviceProtocol:protocol})).body;
    assert.equal(old.serviceProtocol,protocol);assert.equal(old.copilotToken,null);
    assert.equal(Object.keys(old.services).length,protocol+1);assert.equal(Object.hasOwn(old.services,'workbuddy'),false);
    for(const claimed of [protocol,4])assert.equal((await serviceReport(app,dev,old,{service:'workbuddy',serviceProtocol:claimed})).status,400);
    assert.equal((await serviceReport(app,dev,old,{event:'start'})).status,403);
  }
  assert.equal(app.upstreamCalls,0);
  const fresh=(await serviceGrant(app,dev,issued,{serviceProtocol:4})).body;
  assert.equal(fresh.serviceProtocol,4);assert.deepEqual(fresh.services,only);assert.equal(fresh.copilotToken,'temporary-test-token');
  const admitted=await serviceReport(app,dev,fresh,{service:'workbuddy',serviceProtocol:4,model:'gpt-6-astra'});
  assert.equal(admitted.status,200);assert.equal(admitted.body.quota.usedCredits,0);assert.equal(admitted.body.usage.totalSeconds,0);
  for(const service of ['codex','claude','grok','antigravity'])assert.equal((await serviceReport(app,dev,fresh,{service,serviceProtocol:4})).status,403);
  assert.equal((await serviceGrant(app,dev,issued,{legacy:true})).status,426);
});

test('WorkBuddy service edits preserve old UI omissions, version conflicts and code replacement',async t=>{
  const app=setup(t),all={codex:true,claude:true,grok:true,antigravity:true,workbuddy:true};
  const issued=(await app.call('/admin/api/licenses',{note:'Five services',services:all},true)).body.codes[0];
  const changed=await editServices(app,issued.id,{codex:false,claude:false,grok:false,antigravity:false},0);
  assert.equal(changed.status,200);assert.deepEqual(changed.body.services,{...all,codex:false,claude:false,grok:false,antigravity:false});
  const stale=await editServices(app,issued.id,{...all,workbuddy:false},0);
  assert.equal(stale.status,409);assert.equal(stale.body.error,'services_changed');assert.equal(stale.body.services.workbuddy,true);
  const retried=await editServices(app,issued.id,{codex:false,claude:false,grok:false,antigravity:false},0);
  assert.equal(retried.status,200);assert.equal(retried.body.changed,false);
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{},true);
  assert.equal(replacement.status,200);assert.deepEqual(replacement.body.services,changed.body.services);
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  const saved=list.find(row=>row.id===replacement.body.id);
  assert.equal(saved.services.workbuddy,true);assert.equal(saved.workbuddy_enabled,undefined);
});

test('WorkBuddy uses the same credit allowance across model families and revocation',async t=>{
  const app=setup(t),dev=await device(),services={codex:false,claude:false,grok:false,antigravity:false,workbuddy:true};
  const issued=(await app.call('/admin/api/licenses',{note:'WorkBuddy credits',services,quotaMode:'credits',creditLimit:1000},true)).body.codes[0];
  const grant=(await serviceGrant(app,dev,issued,{serviceProtocol:4})).body;
  for(const model of ['gemini-4-neon','gpt-6-sol'])assert.equal((await serviceReport(app,dev,grant,{service:'workbuddy',serviceProtocol:4,model})).status,200);
  const batchId=crypto.randomUUID(),message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:grant.session,batchId,records:[
    {model:'gemini-4-neon',inputTokens:100000,outputTokens:1000,cachedInputTokens:10000,cacheWriteTokens:0,completedAt:Math.floor(Date.now()/1000)},
    {model:'gpt-6-sol',inputTokens:1000,outputTokens:100,cachedInputTokens:0,cacheWriteTokens:0,completedAt:Math.floor(Date.now()/1000)},
  ]});
  const report={message,signature:await dev.sign(message)};
  const recorded=await app.call('/v1/credits',report);assert.equal(recorded.status,200);assert.equal(recorded.body.quota.usedCredits,28.95);
  assert.equal((await app.call('/v1/credits',report)).body.quota.usedCredits,28.95);
  assert.equal((await editServices(app,issued.id,{...services,workbuddy:false},0)).status,200);
  const denied=await serviceReport(app,dev,grant,{service:'workbuddy',serviceProtocol:4,model:'gpt-6-sol'});
  assert.equal(denied.status,403);assert.equal(denied.body.services.workbuddy,false);
  const renewed=(await serviceGrant(app,dev,issued,{serviceProtocol:4,session:grant.session})).body;
  assert.equal(renewed.copilotToken,null);assert.equal(renewed.quota.usedCredits,28.95);
});

test('WorkBuddy revoked during upstream minting never returns an inference credential',async t=>{
  const app=setup(t),dev=await device(),services={codex:false,claude:false,grok:false,antigravity:false,workbuddy:true};
  const issued=(await app.call('/admin/api/licenses',{note:'WorkBuddy race',services},true)).body.codes[0];
  t.mock.method(globalThis,'fetch',async()=>{
    assert.equal((await editServices(app,issued.id,{...services,workbuddy:false},0)).status,200);
    return Response.json({token:'must-not-escape',expires_at:Math.floor(Date.now()/1000)+1800});
  });
  const grant=await serviceGrant(app,dev,issued,{serviceProtocol:4});
  assert.equal(grant.status,200);assert.equal(grant.body.copilotToken,null);assert.equal(grant.body.services.workbuddy,false);assert.equal(grant.body.servicesVersion,1);
});

test('WorkBuddy migration starts disabled without changing old license data or existing grants',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const dir=new URL('../migrations/',import.meta.url),target='0028_workbuddy_service.sql';
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')&&f<target).sort())db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,status,service_mask,grok_enabled,antigravity_enabled,services_version,daily_limit_seconds) VALUES('old','old','old','Existing','default',10,'disabled',3,1,1,7,7200)").run();
  const before={...db.prepare("SELECT * FROM licenses WHERE id='old'").get()};
  db.exec(readFileSync(new URL(target,dir),'utf8'));
  const {workbuddy_enabled,...after}=db.prepare("SELECT * FROM licenses WHERE id='old'").get();
  assert.equal(workbuddy_enabled,0);assert.deepEqual(after,before);
  for(const invalid of [2,-1,'bad',null])assert.throws(()=>db.prepare("UPDATE licenses SET workbuddy_enabled=? WHERE id='old'").run(invalid),/CHECK|NOT NULL/);
});
