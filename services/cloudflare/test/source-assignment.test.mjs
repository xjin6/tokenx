import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
// The same behavioral checks can validate the exact staged module graph.
const {default:worker}=await import(process.env.TOKENX_TEST_WORKER_URL||'../src/worker.js');

async function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  for(const name of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  function prepare(sql,args=[]){return {bind(...values){return prepare(sql,values);},async first(){return db.prepare(sql).get(...args)||null;},
    async all(){return {results:db.prepare(sql).all(...args)};},async run(){return this._run();},_run(){const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:db.prepare('SELECT total_changes() AS n').get().n-before}};}};}
  const DB={prepare,async batch(statements){db.exec('BEGIN');try{const result=statements.map(s=>s._run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
  const env={DB,ADMIN_SECRET:'admin-test-'.repeat(5),LICENSE_SECRET:'license-test-'.repeat(5),SESSION_SECRET:'session-test-'.repeat(5),
    COPILOT_GITHUB_TOKEN:'source-a-fixture',COPILOT_GITHUB_TOKEN_2:'source-b-fixture',COPILOT_GITHUB_TOKEN_3:'source-c-fixture'};
  let time=Date.parse('2026-10-28T08:00:00Z'),mint=async name=>Response.json({token:'copilot-'+name,expires_at:time/1000+3600});const requests=[];
  t.mock.method(Date,'now',()=>time);
  t.mock.method(globalThis,'fetch',async(url,options)=>{assert.equal(url,'https://api.github.com/copilot_internal/v2/token');const name=options.headers.Authorization;requests.push(name);return mint(name);});
  async function call(route,payload,admin=true,headers={}){const r=await worker.fetch(new Request('https://fixture.example'+route,{method:payload===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{}),...headers},...(payload===undefined?{}:{body:JSON.stringify(payload)})}),env);return {status:r.status,body:await r.json()};}
  await call('/admin/api/upstream-check',{action:'list-sources'});
  async function device(){const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);return {publicKey:await crypto.subtle.exportKey('jwk',pair.publicKey),sign:async text=>Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(text))).toString('base64url')};}
  const issue=async(values={})=>(await call('/admin/api/licenses',{note:'Source switch fixture',...values})).body.codes[0];
  const change=(id,sourceId='source-2',expectedSourceId='default')=>call('/admin/api/licenses',{action:'set-source',id,sourceId,expectedSourceId});
  async function challenge(record,dev,session){time+=4000;return (await call('/v1/challenge',{purpose:session?'renew':'activate',code:session?undefined:record.code,session,publicKey:dev.publicKey,usageProtocol:2,creditQuotaProtocol:2},false)).body;}
  async function prove(challenge,dev,purpose='activate'){return call('/v1/'+purpose,{challengeId:challenge.challengeId,signature:await dev.sign(challenge.message)},false);}
  async function grant(record,dev,session){return prove(await challenge(record,dev,session),dev,session?'renew':'activate');}
  async function usage(grant,dev,event,sequence=1,runId=crypto.randomUUID()){const message=JSON.stringify({domain:'tokenx-usage-v2',session:grant.session,runId,sequence,event,creditQuotaProtocol:2});return call('/v1/usage',{message,signature:await dev.sign(message)},false);}
  function snapshot(){const result={};for(const {name}of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()){
    if(['sources','source_credential_cache','admin_events'].includes(name))continue;
    result[name]=db.prepare('SELECT * FROM '+name).all().map(row=>{if(name==='licenses')delete row.source_id;return row;});
  }return result;}
  return {env,call,issue,change,device,challenge,prove,grant,usage,snapshot,requests,advance:seconds=>{time+=seconds*1000;},upstream:fn=>{mint=fn;},now:()=>time/1000};
}

test('source switching requires admin authentication and the existing same-origin protection',async t=>{
  const app=await fixture(t),record=await app.issue(),payload={action:'set-source',id:record.id,sourceId:'source-2',expectedSourceId:'default'};
  assert.equal((await app.call('/admin/api/licenses',payload,false)).status,401);
  assert.equal((await app.call('/admin/api/licenses',payload,true,{Origin:'https://untrusted.example'})).status,403);
  for(const values of [{id:'bad'},{sourceId:''},{sourceId:7},{expectedSourceId:undefined}])assert.equal((await app.call('/admin/api/licenses',{...payload,...values})).status,400);
  assert.equal((await app.change(crypto.randomUUID())).status,404);
});

test('switch preserves codes, device binding, limits, usage and old sessions while renewal uses the selected source',async t=>{
  const app=await fixture(t),record=await app.issue({dailyLimit:120,deviceLimit:2}),dev=await app.device();
  const first=await app.grant(record,dev);assert.equal(first.status,200);assert.equal(first.body.copilotToken,'copilot-token source-a-fixture');
  assert.equal(first.body.imageUsageReporting,1);assert.match(first.body.modelCatalogScope,/^[A-Za-z0-9_-]{43}$/);
  const run=crypto.randomUUID();await app.usage(first.body,dev,'start',1,run);app.advance(20);await app.usage(first.body,dev,'heartbeat',2,run);
  const message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:first.body.session,batchId:crypto.randomUUID(),records:[{model:'gpt-5.3-codex',inputTokens:1000,outputTokens:100,cachedInputTokens:0,cacheWriteTokens:0,completedAt:app.now()}]});
  assert.equal((await app.call('/v1/credits',{message,signature:await dev.sign(message)},false)).status,200);
  const before=app.snapshot();const switched=await app.change(record.id);assert.equal(switched.status,200);assert.equal(switched.body.sourceId,'source-2');
  assert.deepEqual(app.snapshot(),before,'changing source must not alter any code, device, quota or history row');
  const sources=(await app.call('/admin/api/upstream-check',{action:'list-sources'})).body.sources;
  assert.equal(sources.find(s=>s.id==='default').assignedCount,0);assert.equal(sources.find(s=>s.id==='source-2').assignedCount,1);
  const listed=(await app.call('/admin/api/licenses')).body.licenses.find(r=>r.id===record.id);assert.equal(listed.code,record.code);assert.equal(listed.source_id,'source-2');
  assert.equal((await app.usage(first.body,dev,'stop',3,run)).status,200,'the existing signed session can still stop and settle time');
  assert.equal((await app.call('/v1/credits',{message,signature:await dev.sign(message)},false)).status,200,'late credit reports from the old session remain valid and deduplicated');
  const renewed=await app.grant(record,dev,first.body.session);assert.equal(renewed.status,200);assert.equal(renewed.body.copilotToken,'copilot-token source-b-fixture');
  assert.notEqual(renewed.body.modelCatalogScope,first.body.modelCatalogScope);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM admin_events WHERE action='set-source'").first()).n,1);
});

test('catalog scope is per license and credential, stable across temporary bearer renewals',async t=>{
  const app=await fixture(t),dev=await app.device(),record=await app.issue();
  const first=(await app.grant(record,dev)).body;
  const separate=(await app.grant(await app.issue(),dev)).body;
  assert.notEqual(first.modelCatalogScope,separate.modelCatalogScope);
  assert.equal(Object.hasOwn(first,'fingerprint'),false);
  let number=0;
  app.upstream(async()=>Response.json({token:'renewed-bearer-'+ ++number,expires_at:app.now()+3600}));
  app.advance(65);
  const repeat=(await app.grant(record,dev,first.session)).body;
  assert.notEqual(repeat.copilotToken,first.copilotToken);
  assert.equal(repeat.modelCatalogScope,first.modelCatalogScope);
  app.env.COPILOT_GITHUB_TOKEN='different-account-fixture';
  const replaced=(await app.grant(record,dev,repeat.session)).body;
  assert.match(replaced.modelCatalogScope,/^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(replaced.modelCatalogScope,first.modelCatalogScope);
});

test('disabled and expired records keep their status; replaced codes cannot switch',async t=>{
  const app=await fixture(t);
  for(const state of ['disabled','expired']){const record=await app.issue();await app.env.DB.prepare(state==='disabled'?"UPDATE licenses SET status='disabled' WHERE id=?":"UPDATE licenses SET expires_at=1 WHERE id=?").bind(record.id).run();
    const before=app.snapshot();assert.equal((await app.change(record.id)).status,200);assert.deepEqual(app.snapshot(),before);}
  const record=await app.issue();await app.call('/admin/api/licenses/'+record.id+'/replace',{});
  assert.equal((await app.change(record.id)).body.error,'already_replaced');
});

test('total-credit assignments are preserved when changing sources',async t=>{
  const app=await fixture(t),record=await app.issue({quotaMode:'credits',creditLimit:600});
  const before=app.snapshot();assert.equal((await app.change(record.id)).status,200);assert.deepEqual(app.snapshot(),before);
});

test('missing, disabled, unconfigured and rejected targets never alter the original source',async t=>{
  const app=await fixture(t),record=await app.issue();
  assert.equal((await app.change(record.id,'missing')).status,503);
  await app.env.DB.prepare("UPDATE sources SET enabled=0 WHERE id='source-2'").run();assert.equal((await app.change(record.id)).status,503);
  await app.env.DB.prepare("UPDATE sources SET enabled=1 WHERE id='source-2'").run();delete app.env.COPILOT_GITHUB_TOKEN_2;
  assert.equal((await app.change(record.id)).body.error,'source_not_configured');app.env.COPILOT_GITHUB_TOKEN_2='invalid-fixture';
  app.upstream(async()=>Response.json({error:'fixture-only'},{status:401}));assert.equal((await app.change(record.id)).body.error,'github_token_unauthorized');
  assert.equal((await app.env.DB.prepare('SELECT source_id FROM licenses WHERE id=?').bind(record.id).first()).source_id,'default');
});

test('no-op and acknowledgement retries do not duplicate writes or validations',async t=>{
  const app=await fixture(t),record=await app.issue();assert.equal((await app.change(record.id,'default')).body.changed,false);assert.equal(app.requests.length,0);
  assert.equal((await app.change(record.id)).body.changed,true);const count=app.requests.length;
  assert.equal((await app.change(record.id)).body.changed,false);assert.equal(app.requests.length,count);
  assert.equal((await app.change(record.id,'source-3','default')).body.error,'source_assignment_changed');
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM admin_events WHERE action='set-source'").first()).n,1);
});

test('a concurrent source selection cannot overwrite the winning administrator change',async t=>{
  const app=await fixture(t),record=await app.issue();let release,notify;const waiting=new Promise(resolve=>{notify=resolve;});
  app.upstream(async name=>{if(name==='token source-b-fixture'){notify();await new Promise(resolve=>{release=resolve;});}return Response.json({token:'temporary-fixture',expires_at:app.now()+3600});});
  const pending=app.change(record.id);await waiting;assert.equal((await app.change(record.id,'source-3')).status,200);release();
  assert.equal((await pending).body.error,'source_assignment_changed');
  assert.equal((await app.env.DB.prepare('SELECT source_id FROM licenses WHERE id=?').bind(record.id).first()).source_id,'source-3');
});

test('disabling the target between validation and commit prevents the assignment',async t=>{
  const app=await fixture(t),record=await app.issue(),batch=app.env.DB.batch;
  app.env.DB.batch=async statements=>{await app.env.DB.prepare("UPDATE sources SET enabled=0 WHERE id='source-2'").run();return batch(statements);};
  assert.equal((await app.change(record.id)).body.error,'source_assignment_changed');
  assert.equal((await app.env.DB.prepare('SELECT source_id FROM licenses WHERE id=?').bind(record.id).first()).source_id,'default');
});

for(const rejected of [false,true])test('an in-flight '+(rejected?'rejected':'successful')+' old-source exchange cannot issue the old credential or log out the changed code',async t=>{
  const app=await fixture(t),record=await app.issue(),dev=await app.device(),first=await app.grant(record,dev);app.advance(61);
  const challenge=await app.challenge(record,dev,first.body.session);let release,notify;const waiting=new Promise(resolve=>{notify=resolve;});
  app.upstream(async name=>{if(name==='token source-a-fixture'){notify();await new Promise(resolve=>{release=resolve;});if(rejected)return Response.json({error:'rejected'},{status:401});}return Response.json({token:'new-'+name,expires_at:app.now()+3600});});
  const pending=app.prove(challenge,dev,'renew');await waiting;assert.equal((await app.change(record.id)).status,200);release();
  const result=await pending;assert.equal(result.status,503);assert.equal(result.body.error,'source_switch_pending');assert.equal(result.body.copilotToken,undefined);
  const renewed=await app.grant(record,dev,first.body.session);assert.equal(renewed.status,200);assert.equal(renewed.body.copilotToken,'new-token source-b-fixture');
});
