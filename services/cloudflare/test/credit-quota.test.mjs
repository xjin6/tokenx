import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../src/worker.js';
import {dailyPeriod} from '../src/quota-policy.js';

function setup(t){
  const db=new DatabaseSync(':memory:');
  for(const file of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  const prepare=(sql,args=[])=>({sql,bind(...v){return prepare(sql,v);},async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return this.runSync();},runSync(){if(/^\s*SELECT\b/i.test(sql))return {results:db.prepare(sql).all(...args),meta:{changes:0}};const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:db.prepare('SELECT total_changes() AS n').get().n-before}};}});
  const DB={prepare,async batch(statements){if(DB.beforeBatch){const fn=DB.beforeBatch;DB.beforeBatch=null;await fn(statements);}db.exec('BEGIN');try{const result=statements.map(s=>s.runSync());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
  t.after(()=>db.close());let now=Date.parse('2026-10-21T12:00:00+08:00')/1000,upstreamCalls=0;
  t.mock.method(Date,'now',()=>now*1000);
  t.mock.method(globalThis,'fetch',async()=>{upstreamCalls++;return Response.json({token:'quota-test-only',expires_at:now+3600});});
  const env={DB,ADMIN_SECRET:'quota-admin-'.repeat(4),LICENSE_SECRET:'quota-license-'.repeat(4),SESSION_SECRET:'quota-session-'.repeat(4),COPILOT_GITHUB_TOKEN:'quota-not-real'};
  async function call(route,body,admin=false,method=body===undefined?'GET':'POST'){
    const r=await worker.fetch(new Request('https://test.invalid'+route,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
    return {status:r.status,body:await r.json()};
  }
  async function issue(fields={}){const r=await call('/admin/api/licenses',{note:'Quota fixture',deviceLimit:2,...fields},true);assert.equal(r.status,201,JSON.stringify(r.body));return r.body.codes[0];}
  const row=id=>DB.prepare('SELECT * FROM licenses WHERE id=?').bind(id).first();
  async function grant(issued,dev,cap=true,purpose='activate',session){
    await DB.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(issued.id).run();
    await DB.prepare('UPDATE license_devices SET last_challenge_at=0 WHERE license_id=?').bind(issued.id).run();
    const c=await call('/v1/challenge',{purpose,publicKey:dev.publicKey,...(purpose==='activate'?{code:issued.code}:{session}),usageProtocol:2,...(cap?{creditQuotaProtocol:2}:{})});
    if(c.status!==200)return c;
    return call('/v1/'+purpose,{challengeId:c.body.challengeId,signature:await dev.sign(c.body.message)});
  }
  async function report(grant,dev,extra={}){
    const message=JSON.stringify({domain:'tokenx-usage-v2',session:grant.session,runId:crypto.randomUUID(),sequence:1,event:'status',creditQuotaProtocol:2,...extra});
    return call('/v1/usage',{message,signature:await dev.sign(message)});
  }
  const record=(extra={})=>({model:'gpt-6-astra',inputTokens:100000,outputTokens:10000,cachedInputTokens:0,cacheWriteTokens:0,completedAt:now,...extra});
  async function creditPayload(grant,dev,records=[record()],batchId=crypto.randomUUID()){
    const message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:grant.session,batchId,records});return {message,signature:await dev.sign(message)};
  }
  async function credits(grant,dev,records=[record()]){return call('/v1/credits',await creditPayload(grant,dev,records));}
  async function set(id,fields){return call('/admin/api/licenses',{action:'set-daily-limit',id,resetTime:'00:00',...fields},true);}
  return {env,DB,db,call,issue,row,grant,report,record,credits,creditPayload,set,advance(n){now+=n;},setTime(n){now=n;},get now(){return now;},get upstreamCalls(){return upstreamCalls;}};
}
async function device(){const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);return {publicKey:await crypto.subtle.exportKey('jwk',pair.publicKey),async sign(message){return Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(message))).toString('base64url');}};}
const creditPolicy=(limit=200,resetTime='00:00')=>({quotaMode:'credits',dailyLimit:null,creditLimit:limit,resetTime});

test('signed Flare generation and edit usage exhausts the lifetime quota used by the next preflight',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy(2)),grant=(await app.grant(issued,dev)).body;
  const model='gpt-image-2.5-flare';
  assert.equal((await app.report(grant,dev,{model})).status,200);
  // The generation and edit observations from the upstream 1024x1024 low-quality fixtures.
  const common={model,outputTokens:196,cachedInputTokens:0,cacheWriteTokens:null,cachedImageInputTokens:null};
  const generation=await app.credits(grant,dev,[app.record({...common,inputTokens:30,imageInputTokens:0})]);
  assert.equal(generation.status,200);assert.equal(generation.body.quota.usedCredits,0.603);
  const edit=await app.credits(grant,dev,[app.record({...common,inputTokens:1066,imageInputTokens:1024})]);
  assert.equal(edit.status,200);assert.equal(edit.body.quota.usedCredits,2.0312);
  assert.equal(edit.body.quota.exhausted,true);
  const next=await app.report(grant,dev,{model});
  assert.equal(next.status,200);assert.equal(next.body.quota.remainingCredits,0);
  assert.equal(next.body.quota.exhausted,true);
  assert.equal((await app.report(grant,dev,{event:'start'})).body.usage.active,false);
});

test('quota modes are exclusive in API and database; decimal credit limits validate without rounding away input',async t=>{
  const app=setup(t);
  for(const fields of [
    {quotaMode:'credits',creditLimit:10,dailyLimit:1},{quotaMode:'none',creditLimit:1},
    {quotaMode:'time',creditLimit:1},{quotaMode:'credits'},{quotaMode:'other'},
    {quotaMode:'credits',creditLimit:10,dailyCreditLimit:20},
    ...[0,-1,0.001,1000000.01,'1',Infinity].map(creditLimit=>creditPolicy(creditLimit))
  ])assert.equal((await app.call('/admin/api/licenses',{note:'Invalid',...fields},true)).status,400);
  const issued=await app.issue(creditPolicy(0.01));
  const original=await app.row(issued.id);
  assert.equal(original.credit_limit_microcredits,10000);assert.equal(original.daily_limit_seconds,null);
  assert.throws(()=>app.db.prepare('UPDATE licenses SET daily_limit_seconds=60 WHERE id=?').run(issued.id),/mutually exclusive/);
  const rows=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  assert.equal(rows[0].quota_mode,'credits');assert.equal(rows[0].credit_limit,0.01);assert.equal(rows[0].quota.mode,'credits');
  const legacyTime=await app.issue({dailyLimit:120}),legacyNone=await app.issue();
  assert.equal((await app.row(legacyTime.id)).daily_limit_seconds,7200);
  assert.equal((await app.row(legacyNone.id)).credit_limit_microcredits,null);
});

test('old clients cannot activate credit mode and lose existing sessions when an account switches into it',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy());
  assert.equal((await app.grant(issued,dev,false)).body.error,'client_update_required');
  const capable=await app.grant(issued,dev);assert.equal(capable.status,200);assert.equal(capable.body.quota.mode,'credits');
  assert.equal(capable.body.creditQuotaProtocol,2);assert.equal(capable.body.quota.creditLimit,200);
  assert.equal(capable.body.quota.scope,'lifetime');
  const dailyClient=await app.call('/v1/challenge',{purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol:2,creditQuotaProtocol:1});
  assert.equal(dailyClient.body.error,'client_update_required');
  assert.equal((await app.report(capable.body,dev,{creditQuotaProtocol:1})).body.error,'authorization_changed');
  const unlimited=await app.issue(),old=await app.grant(unlimited,dev,false);assert.equal(old.status,200);
  await app.set(unlimited.id,creditPolicy());
  const oldReport=await app.report(old.body,dev,{creditQuotaProtocol:undefined});
  assert.equal(oldReport.status,403);assert.equal(oldReport.body.error,'authorization_changed');
  const renewal=await app.grant(unlimited,dev,false,'renew',old.body.session);
  assert.equal(renewal.body.error,'authorization_changed');
});

test('time/credit/none switches and higher or lower limits never clear accrued credit or time',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue({dailyLimit:120});
  const grant=(await app.grant(issued,dev)).body;
  await app.report(grant,dev,{event:'start'});app.advance(15);
  const first=await app.credits(grant,dev);assert.equal(first.body.quota.usedCredits,150);assert.equal(first.body.quota.mode,'time');
  const credit=await app.set(issued.id,creditPolicy(200));
  assert.equal(credit.body.quota.usedCredits,150);assert.equal(credit.body.quota.remainingCredits,50);
  const lower=await app.set(issued.id,creditPolicy(100));assert.equal(lower.body.quota.exhausted,true);
  const higher=await app.set(issued.id,creditPolicy(500));assert.equal(higher.body.quota.remainingCredits,350);assert.equal(higher.body.quota.exhausted,false);
  const none=await app.set(issued.id,{quotaMode:'none',dailyLimit:null,creditLimit:null});assert.equal(none.body.quota.usedCredits,150);assert.equal(none.body.quota.creditLimit,null);
  const time=await app.set(issued.id,{quotaMode:'time',dailyLimit:60,creditLimit:null});assert.equal(time.body.quota.mode,'time');assert.equal(time.body.quota.usedCredits,150);
  assert.ok(time.body.usage.totalSeconds>=15);assert.ok(time.body.quota.settingsVersion>credit.body.quota.settingsVersion);
  const again=await app.set(issued.id,creditPolicy(150));assert.equal(again.body.quota.remainingCredits,0);assert.equal(again.body.quota.exhausted,true);
  const record=await app.row(issued.id);assert.equal(record.status,'active');assert.equal(record.binding_version,1);
});

test('two devices share credits and receipt replay cannot increase quota usage or refund it by pausing',async t=>{
  const app=setup(t),a=await device(),b=await device(),issued=await app.issue(creditPolicy(250));
  const ga=(await app.grant(issued,a)).body,gb=(await app.grant(issued,b)).body;
  const batch=await app.creditPayload(ga,a);
  const results=await Promise.all([app.call('/v1/credits',batch),app.call('/v1/credits',batch)]);
  assert.ok(results.every(r=>r.status===200));assert.equal(results.filter(r=>!r.body.duplicate).length,1);
  assert.equal(results[1].body.quota.usedCredits,150);
  const second=await app.credits(gb,b);assert.equal(second.body.quota.usedCredits,300);assert.equal(second.body.quota.exhausted,true);assert.equal(second.body.quota.revision,2);
  for(const [g,d] of [[ga,a],[gb,b]]){
    const status=await app.report(g,d,{model:'gpt-6-astra'});
    assert.equal(status.body.quota.usedCredits,300);assert.equal(status.body.quota.remainingCredits,0);assert.ok(status.body.reportAfter<=50);
  }
  const started=await app.report(ga,a,{event:'start'});assert.equal(started.body.usage.active,false);
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];assert.equal(list.status,'active');assert.equal(list.quota.exhausted,true);
});

test('assigned credit is lifetime usage: midnight, old reset time, renewal and reconnection never refill it',async t=>{
  const app=setup(t);app.setTime(Date.parse('2026-10-21T23:59:59+08:00')/1000);
  const dev=await device(),issued=await app.issue({dailyLimit:60,resetTime:'04:00'}),g=(await app.grant(issued,dev)).body;
  await app.credits(g,dev);await app.set(issued.id,creditPolicy(100));
  app.advance(1);
  const midnight=await app.report(g,dev);assert.equal(midnight.body.quota.usedCredits,150);assert.equal(midnight.body.quota.exhausted,true);
  app.advance(4*3600);
  const reset=await app.report(g,dev);assert.equal(reset.body.quota.usedCredits,150);assert.equal(reset.body.quota.remainingCredits,0);assert.equal(reset.body.quota.exhausted,true);
  assert.equal(reset.body.quota.scope,'lifetime');
  for(const field of ['periodStart','periodEnd','resetTime','pendingResetTime','nextResetAt'])assert.equal(reset.body.quota[field],null);
  const extended=await app.call('/admin/api/licenses/'+issued.id+'/renew',{expiresAt:app.now+86400},true);assert.equal(extended.status,200);
  const reconnected=await app.grant(issued,dev);assert.equal(reconnected.status,200);assert.equal(reconnected.body.quota.usedCredits,150);assert.equal(reconnected.body.quota.exhausted,true);
  const renewed=await app.grant(issued,dev,true,'renew',reconnected.body.session);assert.equal(renewed.body.quota.usedCredits,150);
  const raised=await app.set(issued.id,creditPolicy(500));assert.equal(raised.body.quota.usedCredits,150);assert.equal(raised.body.quota.remainingCredits,350);
  assert.equal((await app.row(issued.id)).status,'active');
});

test('credit edits preserve stored time schedules, including pending changes, without resetting lifetime costs',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue({dailyLimit:60,resetTime:'00:00'});
  const g=(await app.grant(issued,dev)).body;await app.credits(g,dev);
  const oldPeriod=dailyPeriod(await app.row(issued.id),app.now);
  await app.set(issued.id,{quotaMode:'time',dailyLimit:60,creditLimit:null,resetTime:'04:00'});
  const scheduled=await app.row(issued.id);
  const changed=await app.set(issued.id,creditPolicy(300,'07:00'));
  assert.equal(changed.body.quota.usedCredits,150);assert.equal(changed.body.quota.resetTime,null);
  const credit=await app.row(issued.id);
  for(const key of ['daily_reset_minute','daily_pending_reset_minute','daily_reset_effective_at','daily_reset_anchor_at'])assert.equal(credit[key],scheduled[key]);
  await app.set(issued.id,{quotaMode:'none',dailyLimit:null,creditLimit:null,resetTime:'09:00'});
  const unlimited=await app.row(issued.id);
  for(const key of ['daily_reset_minute','daily_pending_reset_minute','daily_reset_effective_at','daily_reset_anchor_at'])assert.equal(unlimited[key],scheduled[key]);
  await app.set(issued.id,creditPolicy(500));app.setTime(oldPeriod.end+4*3600);
  await app.credits(g,dev,[app.record({completedAt:oldPeriod.end-1})]);
  const next=await app.report(g,dev);assert.equal(next.body.quota.usedCredits,300);assert.equal(next.body.quota.remainingCredits,200);
  assert.equal(next.body.quota.nextResetAt,null);
});

test('unknown usage blocks credit mode while missing cache detail remains a counted estimate',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy(1000)),g=(await app.grant(issued,dev)).body;
  const normal=await app.credits(g,dev,[app.record({cachedInputTokens:null,cacheWriteTokens:null})]);
  assert.equal(normal.body.quota.usedCredits,150);assert.equal(normal.body.quota.incompleteRequests,1);assert.equal(normal.body.quota.accountingBlocked,false);
  const unknown=await app.credits(g,dev,[app.record({inputTokens:null,outputTokens:null})]);
  assert.equal(unknown.body.quota.accountingBlocked,true);assert.equal(unknown.body.quota.exhausted,false);assert.equal(unknown.body.quota.unpricedRequests,1);
  assert.equal((await app.report(g,dev)).body.quota.accountingBlocked,true);
  assert.equal((await app.report(g,dev,{event:'start'})).body.usage.active,false);
  assert.equal((await app.set(issued.id,{quotaMode:'none',creditLimit:null,dailyLimit:null})).body.quota.accountingBlocked,false);
  assert.equal((await app.set(issued.id,creditPolicy(1000))).body.quota.accountingBlocked,true);
  app.advance(86400);
  assert.equal((await app.report(g,dev)).body.quota.accountingBlocked,true);
  assert.equal((await app.set(issued.id,creditPolicy(2000))).body.quota.accountingBlocked,true);
});

test('preflight rejects an unknown model without changing counters; a mode-change race rechecks current policy',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy()),g=(await app.grant(issued,dev)).body;
  const before=app.upstreamCalls;
  assert.equal((await app.report(g,dev,{model:'unknown-model'})).body.error,'model_pricing_unavailable');
  assert.equal(app.upstreamCalls,before);assert.equal((await app.report(g,dev,{model:'gpt-6-astra'})).body.quota.usedCredits,0);
  await app.set(issued.id,{quotaMode:'none',creditLimit:null,dailyLimit:null});
  const original=app.DB.prepare;
  let raced=false;
  app.DB.prepare=(sql,...args)=>{
    if(!raced&&sql==='SELECT * FROM licenses WHERE id=?'){
      raced=true;app.db.prepare('UPDATE licenses SET credit_limit_microcredits=200000000,daily_settings_version=daily_settings_version+1 WHERE id=?').run(issued.id);
    }
    return original(sql,...args);
  };
  const result=await app.report(g,dev,{model:'unknown-model'});assert.equal(result.body.error,'model_pricing_unavailable');assert.equal(raced,true);
});

test('credit-mode preflight accepts a comparable new model and the report enforces its provisional cost', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(creditPolicy(1));
  const grant = (await app.grant(issued,dev)).body, model = 'gpt-13.7-sol';
  const admission = await app.report(grant,dev,{model});
  assert.equal(admission.status,200); assert.equal(admission.body.quota.usedCredits,0);
  const settled = await app.credits(grant,dev,[app.record({model})]);
  assert.equal(settled.status,200); assert.equal(settled.body.quota.accountingBlocked,false);
  assert.ok(settled.body.quota.usedCredits>1); assert.equal(settled.body.quota.exhausted,true);
  assert.equal(settled.body.quota.remainingCredits,0);
  const detail=(await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days:7},true)).body;
  assert.equal(detail.total.provisionalRequests,1); assert.equal(detail.total.provisionalCredits,settled.body.quota.usedCredits);
});

test('quota-setting races retry one receipt and lifetime increment, while daily-history write errors roll back everything',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy()),g=(await app.grant(issued,dev)).body;
  app.DB.beforeBatch=async()=>{const r=await app.set(issued.id,creditPolicy(400));assert.equal(r.status,200);};
  const retry=await app.credits(g,dev);assert.equal(retry.status,200);assert.equal(retry.body.quota.creditLimit,400);assert.equal(retry.body.quota.usedCredits,150);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM license_credit_batches').first()).n,1);
  app.db.exec("CREATE TRIGGER quota_write_failure BEFORE INSERT ON license_credit_days BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
  const payload=await app.creditPayload(g,dev);assert.equal((await app.call('/v1/credits',payload)).status,503);
  assert.equal((await app.report(g,dev)).body.quota.usedCredits,150);
  app.db.exec('DROP TRIGGER quota_write_failure');assert.equal((await app.call('/v1/credits',payload)).body.quota.usedCredits,300);
});

test('manual disable and plan expiry take priority over the credit budget; replacement retains policy',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue({...creditPolicy(100),expiresAt:app.now+60}),g=(await app.grant(issued,dev)).body;
  await app.credits(g,dev);app.advance(61);
  assert.equal((await app.report(g,dev)).body.error,'license_expired');
  await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true);
  assert.equal((await app.report(g,dev)).body.error,'license_disabled');
  const replacement=await app.call('/admin/api/licenses/'+issued.id+'/replace',{expiresAt:null},true);
  assert.equal(replacement.status,200);const fresh=await app.row(replacement.body.id);
  assert.equal(fresh.credit_limit_microcredits,100000000);assert.equal(fresh.daily_limit_seconds,null);
  assert.equal((await app.grant(issued,dev)).body.error,'license_disabled');
});

test('switching policy between challenge and proof never grants an unsupported client a credit-mode credential',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();
  const challenge=await app.call('/v1/challenge',{purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol:2});
  assert.equal(challenge.status,200);
  await app.set(issued.id,creditPolicy(100));
  const result=await app.call('/v1/activate',{challengeId:challenge.body.challengeId,signature:await dev.sign(challenge.body.message)});
  assert.equal(result.body.error,'client_update_required');assert.equal(app.upstreamCalls,0);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE license_id=?').bind(issued.id).first()).n,0);
});

test('lifetime quota and credit-history total share stored costs, not recent days or deprecated period counters',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(creditPolicy(500)),g=(await app.grant(issued,dev)).body;
  await app.credits(g,dev,[app.record({completedAt:app.now-10*86400}),app.record()]);
  const period=dailyPeriod(await app.row(issued.id),app.now);
  await app.DB.prepare('INSERT INTO license_credit_periods(license_id,period_start,period_end,microcredits,priced_requests,first_reported_at,last_reported_at) VALUES(?,?,?,?,?,?,?)')
    .bind(issued.id,period.start,period.end,999999000000,999,app.now,app.now).run();
  const status=await app.report(g,dev);assert.equal(status.body.quota.usedCredits,300);assert.equal(status.body.quota.remainingCredits,200);assert.equal(status.body.quota.revision,2);
  const history=await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days:7},true);
  assert.equal(history.body.total.estimatedCredits,300);assert.equal(history.body.range.estimatedCredits,150);
  assert.equal(history.body.quota.usedCredits,300);assert.equal(history.body.quota.scope,'lifetime');
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0];
  assert.equal(list.quota.usedCredits,list.ai_credits.estimatedCredits);assert.equal(list.credit_limit,500);
  assert.equal('daily_credit_limit' in list,false);
});

test('migration renames the assigned cap without changing values, usage or exclusivity constraints',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const names=readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort();
    for(const file of names.filter(n=>n<'0016'))db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
    db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,daily_credit_limit_microcredits,expires_at) VALUES('existing','digest','TX-FIX','Existing','default',1,250250000,2000000000)").run();
    db.prepare("INSERT INTO license_credit_totals(license_id,microcredits,priced_requests,first_reported_at,last_reported_at,pricing_version) VALUES('existing',123450000,3,1,2,'stored-price')").run();
    for(const file of names.filter(n=>n>='0016'))db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
    const row=db.prepare("SELECT * FROM licenses WHERE id='existing'").get();
    assert.equal(row.credit_limit_microcredits,250250000);assert.equal(row.expires_at,2000000000);assert.equal('daily_credit_limit_microcredits' in row,false);
    assert.equal(db.prepare("SELECT microcredits FROM license_credit_totals WHERE license_id='existing'").get().microcredits,123450000);
    assert.throws(()=>db.prepare("UPDATE licenses SET daily_limit_seconds=60 WHERE id='existing'").run(),/mutually exclusive/);
    assert.throws(()=>db.prepare("UPDATE licenses SET credit_limit_microcredits=-1 WHERE id='existing'").run(),/CHECK/);
  }finally{db.close();}
});
