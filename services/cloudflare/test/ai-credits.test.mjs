import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../src/worker.js';
import {creditRecords,estimateCreditRecord,creditSummary,cleanupCredits,reconcileCreditRates,CREDIT_MAX_AGE} from '../src/ai-credits.js';
import {bundledCreditRates} from '../src/credit-rates.js';

function database(){
  const db=new DatabaseSync(':memory:');
  for(const name of readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  function prepare(sql,args=[]){return {bind(...values){return prepare(sql,values);},async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return this._run();},_run(){if(/^\s*SELECT\b/i.test(sql))return {results:db.prepare(sql).all(...args),meta:{changes:0}};return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}};}};}
  return {raw:db,prepare,async batch(statements){db.exec('BEGIN');try{const result=statements.map(statement=>statement._run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}},close(){db.close();}};
}
async function device(){
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  return {publicKey:await crypto.subtle.exportKey('jwk',pair.publicKey),async sign(message){return Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(message))).toString('base64url');}};
}
function setup(t){
  const DB=database();t.after(()=>DB.close());let time=1792555200,upstreamCalls=0;
  t.mock.method(Date,'now',()=>time*1000);
  const env={DB,ADMIN_SECRET:'admin-test-'.repeat(4),LICENSE_SECRET:'license-test-'.repeat(4),SESSION_SECRET:'session-test-'.repeat(4),COPILOT_GITHUB_TOKEN:'test-upstream-only'};
  t.mock.method(globalThis,'fetch',async()=>{upstreamCalls++;return Response.json({token:'test-temporary-only',expires_at:time+1800});});
  async function call(path,payload,admin=false,method=payload===undefined?'GET':'POST'){
    const request=new Request('https://test.invalid'+path,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{})},...(payload===undefined?{}:{body:JSON.stringify(payload)})});
    const response=await worker.fetch(request,env);
    return {status:response.status,body:await response.json()};
  }
  async function issue(options={}){return (await call('/admin/api/licenses',{note:'Test note',deviceLimit:2,...options},true)).body.codes[0];}
  async function grant(issued,dev){
    await DB.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(issued.id).run();
    const challenge=(await call('/v1/challenge',{purpose:'activate',code:issued.code,publicKey:dev.publicKey,usageProtocol:2})).body;
    const result=await call('/v1/activate',{challengeId:challenge.challengeId,signature:await dev.sign(challenge.message)});
    assert.equal(result.status,200);return result.body;
  }
  async function payload(grant,dev,records,batchId=crypto.randomUUID()){
    const message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:grant.session,batchId,records});
    return {message,signature:await dev.sign(message)};
  }
  return {env,call,issue,grant,payload,get now(){return time;},advance(seconds){time+=seconds;},get upstreamCalls(){return upstreamCalls;}};
}
const sample=(t,overrides={})=>({model:'gpt-6-astra',inputTokens:100000,outputTokens:10000,cachedInputTokens:0,cacheWriteTokens:0,completedAt:t,...overrides});

test('image estimates separate cached text, cached images, ordinary inputs and image outputs', () => {
  const record=sample(1,{model:'gpt-image-2.5-flare',inputTokens:10000,cachedInputTokens:2000,
    imageInputTokens:4000,cachedImageInputTokens:1000,outputTokens:100,cacheWriteTokens:null});
  const price=extra=>estimateCreditRecord({...record,...extra});
  assert.deepEqual(price({}),{microcredits:5525000,priced:true,incomplete:false});
  // Both the cached-image and cached-text allocations fit the aggregate.
  // Fully assigning the cache to images costs less at the published rates.
  assert.deepEqual(price({cachedImageInputTokens:null}),{microcredits:5300000,priced:true,incomplete:true});
  assert.deepEqual(price({imageInputTokens:0,cachedImageInputTokens:null}),
    {microcredits:4550000,priced:true,incomplete:false});
  assert.deepEqual(price({imageInputTokens:10000,cachedImageInputTokens:null}),
    {microcredits:7100000,priced:true,incomplete:false});
  assert.deepEqual(price({imageInputTokens:10000,cachedInputTokens:null,cachedImageInputTokens:2000}),
    {microcredits:7100000,priced:true,incomplete:false});
  assert.deepEqual(price({cachedInputTokens:null,cachedImageInputTokens:null}),
    {microcredits:6500000,priced:true,incomplete:true});
  assert.deepEqual(price({imageInputTokens:undefined,cachedImageInputTokens:undefined}),
    {microcredits:4550000,priced:true,incomplete:true});
  assert.equal(price({inputTokens:null}).priced,false);
  assert.equal(price({outputTokens:null}).priced,false);
});

test('signed modality counts are bounded for any routed ID and only image rates use them', () => {
  const t=1000;
  const image=sample(t,{model:'gpt-image-next',inputTokens:100,cachedInputTokens:40,imageInputTokens:70,
    cachedImageInputTokens:30,cacheWriteTokens:null});
  assert.deepEqual(creditRecords([image],t)[0],image);
  const unknown={...image,model:'fixture-image-alias'};
  assert.deepEqual(creditRecords([unknown],t)[0],unknown);
  const text={...image,model:'gpt-6-sol'};
  assert.deepEqual(estimateCreditRecord(creditRecords([text],t)[0]),estimateCreditRecord({...text,imageInputTokens:null,cachedImageInputTokens:null}));
  for(const extra of [{imageInputTokens:101},
    {imageInputTokens:'70'},{cachedImageInputTokens:-1},{cachedImageInputTokens:41},
    {imageInputTokens:29},{cachedImageInputTokens:9},{cachedInputTokens:null,cachedImageInputTokens:60,cacheWriteTokens:50},
    {cacheWriteTokens:101},{imageInputTokens:100000001},{imageOutputTokens:1}]){
    assert.throws(()=>creditRecords([{...image,...extra}],t),{code:'invalid_credit_report'});
  }
  const legacy=sample(t,{model:image.model});
  assert.deepEqual(creditRecords([legacy],t)[0],legacy,'old clients retain their original canonical receipt hash');
});

test('published rates split cached input once and select the long-context rate per request',()=>{
  assert.equal(estimateCreditRecord(sample(1)).microcredits,150000000);
  assert.equal(estimateCreditRecord(sample(1,{cachedInputTokens:25000,cacheWriteTokens:10000})).microcredits,130000000);
  assert.equal(estimateCreditRecord(sample(1,{inputTokens:272000})).microcredits,322000000);
  assert.equal(estimateCreditRecord(sample(1,{inputTokens:272001})).microcredits,619002000);
  assert.equal(estimateCreditRecord(sample(1,{model:'gpt-5.3-codex',inputTokens:1,outputTokens:0,cachedInputTokens:1})).microcredits,18);
  assert.equal(estimateCreditRecord(sample(1,{model:'gpt-5.3-codex',inputTokens:1000000,outputTokens:0,cacheWriteTokens:1000000})).microcredits,175000000,'no separate cache-write fee still charges ordinary input');
});

test('unknown model and missing usage are unpriced; absent cache details are visible as incomplete estimates',()=>{
  assert.equal(estimateCreditRecord(sample(1,{model:'unpublished-model'})).priced,false);
  assert.equal(estimateCreditRecord(sample(1,{inputTokens:null})).priced,false);
  assert.equal(estimateCreditRecord(sample(1,{outputTokens:null})).priced,false);
  assert.deepEqual(estimateCreditRecord(sample(1,{cacheWriteTokens:null})),{microcredits:150000000,priced:true,incomplete:true});
  assert.equal(estimateCreditRecord(sample(1,{model:'gpt-5.3-codex',cacheWriteTokens:null})).incomplete,false);
  assert.equal(creditSummary(null).estimatedCredits,null);
  assert.equal(creditSummary({priced_requests:0,unpriced_requests:0,microcredits:0}).estimatedCredits,0);
  assert.equal(creditSummary({priced_requests:1,microcredits:0}).estimatedCredits,0);
  assert.equal(creditSummary({unpriced_requests:1,microcredits:0}).estimatedCredits,null);
});

test('an accounting reset receipts delayed batches without restoring old credits',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),grant=await app.grant(issued,dev);
  const resetAt=app.now;
  await app.env.DB.prepare('UPDATE licenses SET usage_reset_at=? WHERE id=?').bind(resetAt,issued.id).run();
  const old=sample(resetAt-1),fresh=sample(resetAt,{inputTokens:10,outputTokens:1});
  const oldBatch=crypto.randomUUID();
  const ignored=await app.call('/v1/credits',await app.payload(grant,dev,[old],oldBatch));
  assert.equal(ignored.status,200);assert.equal(ignored.body.duplicate,false);
  assert.equal(await app.env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(issued.id).first(),null);
  const duplicate=await app.call('/v1/credits',await app.payload(grant,dev,[old],oldBatch));
  assert.equal(duplicate.body.duplicate,true);
  const mixed=await app.call('/v1/credits',await app.payload(grant,dev,[old,fresh]));
  assert.equal(mixed.status,200);
  const total=await app.env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(issued.id).first();
  assert.equal(total.priced_requests,1);assert.equal(total.input_tokens,10);assert.equal(total.output_tokens,1);
});

test('accounting reset migration preserves licenses and defaults the cutoff to zero',()=>{
  const db=new DatabaseSync(':memory:'),dir=new URL('../migrations/',import.meta.url),target='0025_accounting_reset.sql';
  for(const name of readdirSync(dir).filter(name=>name.endsWith('.sql')&&name<target).sort())db.exec(readFileSync(new URL(name,dir),'utf8'));
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,status) VALUES('reset-license','digest','TX-RESET','Reset','default',1,'active')").run();
  db.exec(readFileSync(new URL(target,dir),'utf8'));
  const row=db.prepare("SELECT id,status,usage_reset_at FROM licenses WHERE id='reset-license'").get();
  assert.deepEqual({...row},{id:'reset-license',status:'active',usage_reset_at:0});
  db.close();
});

test('reject malformed/oversized counters, inconsistent cache subsets, unknown fields and old/future records',()=>{
  const t=1792555200;
  for(const value of [-1,1.1,Infinity,NaN,Number.MAX_SAFE_INTEGER,'1',undefined])assert.throws(()=>creditRecords([sample(t,{inputTokens:value})],t),{code:'invalid_credit_report'});
  assert.throws(()=>creditRecords([sample(t,{cachedInputTokens:99999,cacheWriteTokens:2})],t),{code:'invalid_credit_report'});
  assert.throws(()=>creditRecords([sample(t,{prompt:'must not be uploaded'})],t),{code:'invalid_credit_report'});
  assert.throws(()=>creditRecords([sample(t,{reasoningTokens:1})],t),{code:'invalid_credit_report'},'reasoning must remain part of output, not a second charge');
  assert.throws(()=>creditRecords(Array.from({length:51},()=>sample(t)),t),{code:'invalid_credit_report'});
  assert.throws(()=>creditRecords([],t),{code:'invalid_credit_report'});
  assert.throws(()=>creditRecords([sample(t-CREDIT_MAX_AGE-1)],t),{code:'credit_report_expired'});
  assert.throws(()=>creditRecords([sample(t+301)],t),{code:'credit_report_expired'});
  assert.equal(creditRecords([sample(t,{inputTokens:null,outputTokens:null,cachedInputTokens:null,cacheWriteTokens:null})],t)[0].inputTokens,null);
});

test('activation and v2 status return subscription expiry independently from short credential leases',async t=>{
  const app=setup(t),dev=await device(),expires=app.now+86400,issued=await app.issue({expiresAt:expires});
  const granted=await app.grant(issued,dev);
  assert.equal(granted.licenseExpiresAt,expires);assert.equal(granted.aiCreditsReporting,1);
  assert.ok(granted.leaseExpiresAt<expires);
  await app.call('/admin/api/licenses/'+issued.id+'/renew',{expiresAt:expires+86400},true);
  const message=JSON.stringify({domain:'tokenx-usage-v2',session:granted.session,runId:crypto.randomUUID(),sequence:1,event:'status'});
  const status=await app.call('/v1/usage',{message,signature:await dev.sign(message)});
  assert.equal(status.status,200);assert.equal(status.body.licenseExpiresAt,expires+86400);
});

test('signed batches accumulate per activation code and device without changing time or renewing model credentials',async t=>{
  const app=setup(t),a=await device(),b=await device(),issued=await app.issue();
  const ga=await app.grant(issued,a),gb=await app.grant(issued,b);
  const beforeCalls=app.upstreamCalls;
  const first=await app.call('/v1/credits',await app.payload(ga,a,[sample(app.now)]));
  assert.equal(first.status,200);assert.equal(first.body.duplicate,false);
  assert.equal((await app.call('/v1/credits',await app.payload(gb,b,[sample(app.now,{model:'gpt-6.1-sol'})]))).status,200);
  const list=(await app.call('/admin/api/licenses',undefined,true)).body.licenses;
  assert.equal(list[0].ai_credits.estimatedCredits,180);
  assert.equal(list[0].ai_credits.reportedRequests,2);
  assert.equal(list[0].ai_credits.inputTokens,200000);
  assert.equal(list[0].ai_credits.outputTokens,20000);
  assert.equal(list[0].usage_seconds,0);
  assert.equal(app.upstreamCalls,beforeCalls);
  assert.ok(!JSON.stringify(first.body).includes('test-temporary-only'));
});

test('untracked and unpriced usage do not appear as zero; known zero is distinct',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue();
  const granted=await app.grant(issued,dev);
  const listed=async()=>(await app.call('/admin/api/licenses',undefined,true)).body.licenses[0].ai_credits;
  assert.equal((await listed()).estimatedCredits,null);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now,{model:'unknown-model'}),sample(app.now,{inputTokens:null})]));
  const unavailable=await listed();assert.equal(unavailable.estimatedCredits,null);assert.equal(unavailable.unpricedRequests,2);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now,{inputTokens:0,outputTokens:0})]));
  assert.equal((await listed()).estimatedCredits,0);assert.equal((await listed()).pricedRequests,1);
});

test('lost acknowledgements and concurrent identical batches are idempotent; changed data with reused ID is rejected',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const id=crypto.randomUUID(),payload=await app.payload(granted,dev,[sample(app.now)],id);
  const simultaneous=await Promise.all([app.call('/v1/credits',payload),app.call('/v1/credits',payload)]);
  assert.ok(simultaneous.every(result=>result.status===200));
  assert.equal(simultaneous.filter(result=>!result.body.duplicate).length,1);
  assert.equal((await app.call('/v1/credits',payload)).body.duplicate,true);
  const conflict=await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now,{outputTokens:999})],id));
  assert.equal(conflict.status,409);assert.equal(conflict.body.error,'credit_batch_conflict');
  const total=await app.env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(issued.id).first();
  assert.equal(total.priced_requests,1);assert.equal(total.microcredits,150000000);
});

test('reports require the bound device proof and preserve license isolation',async t=>{
  const app=setup(t),dev=await device(),other=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const forged=await app.call('/v1/credits',await app.payload(granted,other,[sample(app.now)]));
  assert.equal(forged.status,401);assert.equal(forged.body.error,'invalid_device_proof');
  const payload=await app.payload(granted,dev,[sample(app.now)]);
  const altered=JSON.parse(payload.message);altered.licenseId='another-license';
  const message=JSON.stringify(altered);
  assert.equal((await app.call('/v1/credits',{message,signature:await dev.sign(message)})).body.error,'invalid_credit_report');
  assert.equal((await app.call('/v1/credits',{message:JSON.stringify({...altered,session:'fake'}),signature:'fake'})).status,400);
  await app.call('/admin/api/licenses/'+issued.id+'/disable',{},true);
  assert.equal((await app.call('/v1/credits',payload)).body.error,'authorization_changed');
  assert.equal(await app.env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(issued.id).first(),null);
});

test('last telemetry may arrive after expiry but grants no time, credential or session',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue({expiresAt:app.now+300}),granted=await app.grant(issued,dev);
  app.advance(301);
  const result=await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]));
  assert.equal(result.status,200);assert.equal(result.body.copilotToken,undefined);assert.equal(result.body.session,undefined);
  const challenge=await app.call('/v1/challenge',{purpose:'renew',session:granted.session,publicKey:dev.publicKey,usageProtocol:2});
  assert.equal(challenge.body.error,'license_expired');
});

test('a binding change between signature verification and commit rejects the whole new batch',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const runBatch=app.env.DB.batch.bind(app.env.DB);let raced=false;
  t.mock.method(app.env.DB,'batch',async statements=>{
    if(!raced){raced=true;await app.env.DB.prepare("UPDATE licenses SET status='disabled',binding_version=binding_version+1 WHERE id=?").bind(issued.id).run();}
    return runBatch(statements);
  });
  const result=await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]));
  assert.equal(result.status,409);assert.equal(result.body.error,'authorization_changed');
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_batches').all()).results.length,0);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_totals').all()).results.length,0);
});

test('daily aggregates use Beijing dates, and deleting a license cleans its credit data',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const boundary=Math.floor((app.now+28800)/86400)*86400-28800;
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(boundary-1),sample(boundary)]));
  const days=(await app.env.DB.prepare('SELECT * FROM license_credit_days ORDER BY usage_date').all()).results;
  assert.equal(days.length,2);assert.ok(days.every(day=>day.priced_requests===1));
  assert.equal(days[1].usage_date,new Date((boundary+28800)*1000).toISOString().slice(0,10));
  assert.equal((await app.call('/admin/api/licenses/'+issued.id,undefined,true,'DELETE')).status,200);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_totals').all()).results.length,0);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_batches').all()).results.length,0);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_days').all()).results.length,0);
});

test('receipt and summary transaction rolls back together; retry after failure can recover exactly once',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const payload=await app.payload(granted,dev,[sample(app.now)]);
  app.env.DB.raw.exec("CREATE TRIGGER reject_credit_test BEFORE INSERT ON license_credit_days BEGIN SELECT RAISE(ABORT,'test-only'); END;");
  assert.equal((await app.call('/v1/credits',payload)).status,503);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_batches').all()).results.length,0);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_totals').all()).results.length,0);
  app.env.DB.raw.exec('DROP TRIGGER reject_credit_test');
  assert.equal((await app.call('/v1/credits',payload)).status,200);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_totals').all()).results[0].priced_requests,1);
});

test('deduplication retention exceeds the accepted event age, so purged receipts cannot be replayed',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const payload=await app.payload(granted,dev,[sample(app.now)]);
  assert.equal((await app.call('/v1/credits',payload)).status,200);
  await cleanupCredits(app.env,app.now+90*86400);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_batches').all()).results.length,1);
  await cleanupCredits(app.env,app.now+90*86400+1);
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_batches').all()).results.length,0);
  app.advance(CREDIT_MAX_AGE+1);
  assert.equal((await app.call('/v1/credits',payload)).body.error,'credit_report_expired');
  assert.equal((await app.env.DB.prepare('SELECT * FROM license_credit_totals').all()).results[0].priced_requests,1);
});

test('credit history is administrator-only, validates its range, and isolates licenses',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),other=await app.issue();
  const granted=await app.grant(issued,dev);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]));
  const query={action:'license-credit-history',id:issued.id,days:7};
  assert.equal((await app.call('/admin/api/upstream-check',query)).status,401);
  for(const days of [0,1,8,31,365,'7',{},[]])assert.equal((await app.call('/admin/api/upstream-check',{...query,days},true)).body.error,'invalid_days');
  assert.equal((await app.call('/admin/api/upstream-check',{...query,id:7},true)).body.error,'invalid_request');
  assert.equal((await app.call('/admin/api/upstream-check',{...query,id:'nonexistent'},true)).status,404);
  const denied=await worker.fetch(new Request('https://test.invalid/admin/api/upstream-check',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+app.env.ADMIN_SECRET,Origin:'https://foreign.invalid'},body:JSON.stringify(query)
  }),app.env);
  assert.equal(denied.status,403);
  const before=app.upstreamCalls;
  const own=(await app.call('/admin/api/upstream-check',query,true)).body;
  const empty=(await app.call('/admin/api/upstream-check',{...query,id:other.id},true)).body;
  assert.equal(own.total.estimatedCredits,150);assert.equal(empty.total.estimatedCredits,null);
  assert.equal(empty.today.estimatedCredits,null);assert.equal(empty.range.estimatedCredits,null);
  assert.ok(empty.history.every(day=>!day.tracked&&day.estimatedCredits===null&&day.reportedRequests===0));
  assert.equal(app.upstreamCalls,before,'reading credit history must not contact or refresh GitHub');
});

test('credit history includes exactly seven or thirty Beijing calendar days and preserves all-time totals',async t=>{
  const app=setup(t),dev=await device();
  app.advance(-40*86400);
  const issued=await app.issue(),granted=await app.grant(issued,dev);
  assert.equal((await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]))).status,200);
  app.advance(40*86400);
  const dayStart=Math.floor((app.now+28800)/86400)*86400-28800;
  const at=(offset)=>dayStart-offset*86400;
  const dates=offset=>new Date((at(offset)+28800)*1000).toISOString().slice(0,10);
  assert.equal((await app.call('/v1/credits',await app.payload(granted,dev,[sample(at(0)),sample(at(6)),sample(at(7)),sample(at(29))]))).status,200);
  const history=async days=>(await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days},true)).body;
  const seven=await history(7),month=await history(30);
  assert.equal(seven.days,7);assert.equal(seven.history.length,7);assert.equal(seven.fromDate,dates(6));assert.equal(seven.toDate,dates(0));
  assert.deepEqual(seven.history.map(day=>day.date),Array.from({length:7},(_,i)=>dates(i)));
  assert.equal(seven.serverTime,app.now);assert.equal(seven.timezone,'Asia/Shanghai');
  assert.equal(seven.today.estimatedCredits,150);assert.equal(seven.range.estimatedCredits,300);assert.equal(seven.total.estimatedCredits,750);
  assert.equal(seven.range.pricedRequests,2);assert.equal(seven.total.pricedRequests,5);
  assert.equal(seven.range.inputTokens,200000);assert.equal(seven.range.outputTokens,20000);
  assert.equal(month.history.length,30);assert.equal(month.fromDate,dates(29));assert.equal(month.toDate,dates(0));
  assert.equal(month.range.estimatedCredits,600);assert.equal(month.total.estimatedCredits,750);
  assert.equal(month.history.at(-1).date,dates(29));assert.equal(month.history.at(-1).estimatedCredits,150);
});

test('credit history distinguishes sparse days, zero, unpriced and incomplete estimates',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  const start=Math.floor((app.now+28800)/86400)*86400-28800;
  const records=[sample(start,{inputTokens:0,outputTokens:0}),
    sample(start-86400,{model:'unknown-model'}),
    sample(start-2*86400,{cachedInputTokens:null,cacheWriteTokens:null})];
  await app.call('/v1/credits',await app.payload(granted,dev,records));
  const result=(await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days:7},true)).body;
  assert.equal(result.today.estimatedCredits,0);assert.equal(result.history[0].tracked,true);
  assert.equal(result.history[1].estimatedCredits,null);assert.equal(result.history[1].tracked,true);assert.equal(result.history[1].unpricedRequests,1);
  assert.equal(result.history[2].estimatedCredits,150);assert.equal(result.history[2].incompleteRequests,1);
  assert.equal(result.history[3].estimatedCredits,null);assert.equal(result.history[3].tracked,false);
  assert.equal(result.range.estimatedCredits,150);assert.equal(result.range.reportedRequests,3);assert.equal(result.range.pricedRequests,2);
  assert.equal(result.range.unpricedRequests,1);assert.equal(result.range.incompleteRequests,1);
});

test('credit today rolls at Beijing midnight, independently from the time allowance reset',async t=>{
  const app=setup(t),dev=await device();
  const nextMidnight=Math.floor((app.now+28800)/86400)*86400-28800+86400;
  app.advance(nextMidnight-1-app.now);
  const issued=await app.issue({dailyLimit:120,resetTime:'04:00'}),granted=await app.grant(issued,dev);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]));
  const query={action:'license-credit-history',id:issued.id,days:7};
  const before=(await app.call('/admin/api/upstream-check',query,true)).body;
  assert.equal(before.today.estimatedCredits,150);
  app.advance(1);
  const midnight=(await app.call('/admin/api/upstream-check',query,true)).body;
  assert.equal(midnight.today.estimatedCredits,null);assert.equal(midnight.history[0].tracked,false);
  assert.notEqual(midnight.toDate,before.toDate);assert.equal(midnight.history[1].date,before.toDate);
  assert.equal(midnight.history[1].estimatedCredits,150);assert.equal(midnight.total.estimatedCredits,150);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now,{model:'gpt-6.1-sol'})]));
  const after=(await app.call('/admin/api/upstream-check',query,true)).body;
  assert.equal(after.today.estimatedCredits,30);assert.equal(after.range.estimatedCredits,180);
  assert.equal((await app.env.DB.prepare('SELECT daily_reset_minute FROM licenses WHERE id=?').bind(issued.id).first()).daily_reset_minute,240);
});

test('credit history reads stored cost and pricing version without applying the current price table',async t=>{
  const app=setup(t),dev=await device(),issued=await app.issue(),granted=await app.grant(issued,dev);
  await app.call('/v1/credits',await app.payload(granted,dev,[sample(app.now)]));
  for(const table of ['license_credit_totals','license_credit_days']){
    await app.env.DB.prepare(`UPDATE ${table} SET microcredits=?,pricing_version=? WHERE license_id=?`).bind(1234567,'historical-fixture',issued.id).run();
  }
  const before=app.env.DB.raw.prepare('SELECT total_changes() AS n').get().n;
  const result=(await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days:7},true)).body;
  for(const summary of [result.total,result.today,result.range,result.history[0]]){
    assert.equal(summary.estimatedCredits,1.234567);assert.equal(summary.pricingVersion,'historical-fixture');
  }
  assert.equal(app.env.DB.raw.prepare('SELECT total_changes() AS n').get().n,before);
});

async function publishFixturePrices(env, version, rates) {
  const models = {...bundledCreditRates.models, ...rates};
  await env.DB.prepare(`INSERT INTO credit_rate_catalog VALUES(1,?,?,1)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version, models_json=excluded.models_json`)
    .bind(version, JSON.stringify(models)).run();
  return {...bundledCreditRates, models, version};
}

const flatRate = (input, cachedInput, cacheWrite, output) => ({input, cachedInput, cacheWrite, output});

test('provisional prices settle by model and individual tier, with a refund and an increase on their original days', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(), granted = await app.grant(issued, dev);
  const model = 'gpt-15.7-astra';
  const start = Math.floor((app.now + 28800) / 86400) * 86400 - 28800;
  const y = start - 1;
  const records = [sample(y, {model, inputTokens: 30, outputTokens: 40, cachedInputTokens: 1, cacheWriteTokens: null}),
    sample(y, {model, inputTokens: 30, outputTokens: 40, cachedInputTokens: 1, cacheWriteTokens: null}),
    sample(start, {model, inputTokens: 501, outputTokens: 123, cacheWriteTokens: null})];
  const packet = await app.payload(granted, dev, records);
  const [first, duplicate] = await Promise.all([app.call('/v1/credits', packet), app.call('/v1/credits', packet)]);
  assert.equal(first.status, 200); assert.equal(duplicate.status, 200);
  const history = async () => (await app.call('/admin/api/upstream-check', {action:'license-credit-history', id:issued.id, days:7}, true)).body;
  const before = await history();
  assert.equal(before.total.pricedRequests, 3); assert.equal(before.total.provisionalRequests, 3);
  assert.equal(before.total.provisionalCredits, before.total.estimatedCredits);
  assert.equal(before.total.incompleteRequests, 3);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM credit_repricing_groups').first()).n, 2);
  // Still unpublished at the same price version. A cron tick has no work.
  assert.deepEqual(await reconcileCreditRates(app.env), {checked:0, settled:0});
  const official = await publishFixturePrices(app.env, 'fixture-official', {[model]: {contextThreshold:500,
    default:flatRate(.017, .0025, 0, .0075), longContext:flatRate(80, 20, 40, 200)}});
  const expected = records.map(record => estimateCreditRecord(record, official));
  const [run1, run2] = await Promise.all([reconcileCreditRates(app.env), reconcileCreditRates(app.env)]);
  assert.equal(run1.settled + run2.settled, 2);
  const after = await history();
  assert.ok(after.history[1].estimatedCredits < before.history[1].estimatedCredits);
  assert.ok(after.today.estimatedCredits > before.today.estimatedCredits);
  assert.equal(after.history[1].estimatedCredits, (expected[0].microcredits + expected[1].microcredits) / 1000000);
  assert.equal(after.today.estimatedCredits, expected[2].microcredits / 1000000);
  for (const sum of [after.total, after.range]) {
    assert.equal(sum.provisionalRequests, 0); assert.equal(sum.provisionalCredits, 0);
    assert.equal(sum.pricedRequests, 3); assert.equal(sum.reportedRequests, 3); assert.equal(sum.incompleteRequests, 1);
    assert.equal(sum.estimatedCredits, expected.reduce((a, r) => a + r.microcredits, 0) / 1000000);
    assert.equal(sum.inputTokens, before.total.inputTokens);
  }
  assert.ok(after.quota.revision > before.quota.revision);
  const settled = (await app.env.DB.prepare('SELECT samples,reference_model,official_model FROM credit_repricing_groups').all()).results;
  assert.ok(settled.every(r => r.samples === null && r.reference_model && r.official_model === model));
  assert.equal((await app.call('/v1/credits', packet)).body.duplicate, true);
  assert.equal((await history()).quota.revision, after.quota.revision);
});

test('a previously unknown model can settle later; records missing primary counts stay unpriced', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(), granted = await app.grant(issued, dev);
  const model = 'new-vendor-model';
  const records = [sample(app.now, {model}), sample(app.now, {model, inputTokens:null})];
  await app.call('/v1/credits', await app.payload(granted, dev, records));
  const history = async () => (await app.call('/admin/api/upstream-check', {action:'license-credit-history', id:issued.id, days:7}, true)).body;
  const before = await history();
  assert.equal(before.total.estimatedCredits, null); assert.equal(before.total.unpricedRequests, 2);
  await publishFixturePrices(app.env, 'still-unpublished', {});
  assert.deepEqual(await reconcileCreditRates(app.env), {checked:1, settled:0});
  assert.deepEqual(await reconcileCreditRates(app.env), {checked:0, settled:0});
  const official = await publishFixturePrices(app.env, 'newly-published', {[model]: {contextThreshold:null, default:flatRate(1,.1,0,2)}});
  const amount = estimateCreditRecord(records[0], official).microcredits;
  assert.deepEqual(await reconcileCreditRates(app.env), {checked:1, settled:1});
  const after = await history();
  assert.equal(after.total.estimatedCredits, amount / 1000000);
  assert.equal(after.total.reportedRequests, 2); assert.equal(after.total.unpricedRequests, 1);
  assert.equal(after.total.pricedRequests, 1); assert.equal(after.total.provisionalRequests, 0);
  assert.ok(after.quota.revision > before.quota.revision);
});

test('a newly published image rate settles the original mixed-input samples only once', async t => {
  const app=setup(t),dev=await device(),issued=await app.issue(),grant=await app.grant(issued,dev);
  const model='gpt-image-3-fixture',official=bundledCreditRates.models['gpt-image-2.5-flare'];
  const records=[sample(app.now,{model,inputTokens:10000,cachedInputTokens:2000,
    imageInputTokens:4000,cachedImageInputTokens:1000,outputTokens:100}),
    sample(app.now,{model,inputTokens:10000,cachedInputTokens:2000,imageInputTokens:4000,outputTokens:100})];
  const packet=await app.payload(grant,dev,records);
  assert.equal((await app.call('/v1/credits',packet)).status,200);
  const group=await app.env.DB.prepare('SELECT samples,reference_model FROM credit_repricing_groups').first();
  assert.deepEqual(JSON.parse(group.samples),[[10000,100,2000,0,4000,1000],[10000,100,2000,0,4000,null]]);
  assert.equal(group.reference_model,null);
  await publishFixturePrices(app.env,'image-official-fixture',{[model]:official});
  assert.deepEqual(await reconcileCreditRates(app.env),{checked:1,settled:1});
  assert.deepEqual(await reconcileCreditRates(app.env),{checked:0,settled:0});
  assert.equal((await app.call('/v1/credits',packet)).body.duplicate,true);
  const totals=await app.env.DB.prepare('SELECT * FROM license_credit_totals').first();
  assert.deepEqual([totals.microcredits,totals.incomplete_requests,totals.unpriced_requests,totals.priced_requests],
    [10825000,1,0,2]);
});

test('the original receipt guard and catalog version cover pending detail, concurrent publication and failed settlement', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(), granted = await app.grant(issued, dev);
  const model = 'gpt-17.9-sol';
  const record = sample(app.now, {model});
  const packet = await app.payload(granted, dev, [record]);
  app.env.DB.raw.exec("CREATE TRIGGER reject_pending BEFORE INSERT ON credit_repricing_groups BEGIN SELECT RAISE(ABORT,'test-only'); END;");
  assert.equal((await app.call('/v1/credits', packet)).status, 503);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM license_credit_batches').first()).n, 0);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM license_credit_totals').first()).n, 0);
  app.env.DB.raw.exec('DROP TRIGGER reject_pending');
  assert.equal((await app.call('/v1/credits', packet)).status, 200);
  await publishFixturePrices(app.env, 'official-v1', {[model]:{contextThreshold:null, default:flatRate(1,.1,0,2)}});
  const run = app.env.DB.batch.bind(app.env.DB);
  let change = true;
  const officialRate = {contextThreshold:null, default:flatRate(3,.25,0,9)};
  t.mock.method(app.env.DB,'batch',async statements => {
    if (change) { change = false; await publishFixturePrices(app.env, 'official-v2', {[model]:officialRate}); }
    return run(statements);
  });
  assert.equal((await reconcileCreditRates(app.env)).settled, 0);
  app.env.DB.raw.exec("CREATE TRIGGER reject_settlement BEFORE UPDATE ON license_credit_totals BEGIN SELECT RAISE(ABORT,'test-only'); END;");
  await assert.rejects(reconcileCreditRates(app.env), /test-only/);
  assert.equal((await app.env.DB.prepare('SELECT provisional_requests FROM license_credit_days').first()).provisional_requests, 1);
  assert.equal((await app.env.DB.prepare('SELECT official_microcredits FROM credit_repricing_groups').first()).official_microcredits, null);
  app.env.DB.raw.exec('DROP TRIGGER reject_settlement');
  assert.equal((await reconcileCreditRates(app.env)).settled, 1);
  assert.equal((await app.env.DB.prepare('SELECT microcredits FROM license_credit_totals').first()).microcredits, 39000000);
});

test('a new catalog winning an in-flight batch uses the new official rate exactly once', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(), granted = await app.grant(issued, dev);
  const model = 'gpt-17.7-terra', run = app.env.DB.batch.bind(app.env.DB);
  let raced = false;
  t.mock.method(app.env.DB, 'batch', async statements => {
    if (!raced) { raced = true; await publishFixturePrices(app.env, 'before-commit', {[model]:{contextThreshold:null, default:flatRate(3,.25,0,9)}}); }
    return run(statements);
  });
  const packet = await app.payload(granted, dev, [sample(app.now, {model})]);
  assert.equal((await app.call('/v1/credits', packet)).body.pricingVersion, 'before-commit');
  const sum = await app.env.DB.prepare('SELECT * FROM license_credit_totals').first();
  assert.equal(sum.priced_requests, 1); assert.equal(sum.microcredits, 39000000); assert.equal(sum.provisional_requests, 0);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM credit_repricing_groups').first()).n, 0);
});

test('a historical display estimate is visible in the list, daily, range and total but preserves quota and real request counts', async t => {
  const app = setup(t), dev = await device(), issued = await app.issue(), granted = await app.grant(issued, dev);
  await app.call('/v1/credits', await app.payload(granted, dev, [sample(app.now,{inputTokens:null})]));
  for (const table of ['license_credit_days','license_credit_totals']) {
    await app.env.DB.prepare(`UPDATE ${table} SET historical_microcredits=12345,historical_estimated_requests=1 WHERE license_id=?`).bind(issued.id).run();
  }
  const h = (await app.call('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days:7},true)).body;
  const list = (await app.call('/admin/api/licenses',undefined,true)).body;
  for (const summary of [list.licenses[0].ai_credits,h.total,h.today,h.range]) {
    assert.equal(summary.reportedRequests,1);assert.equal(summary.pricedRequests,0);assert.equal(summary.unpricedRequests,1);
    assert.equal(summary.estimatedCredits,0.012345);assert.equal(summary.historicalEstimatedRequests,1);
    assert.equal(summary.historicalEstimateCredits,0.012345);
  }
  assert.equal(h.quota.usedCredits,0);assert.equal(list.licenses[0].quota.usedCredits,0);assert.equal(h.quota.revision,1);
});
