// Real workerd/D1 + Tencent relay integration. All credentials and inference
// data are synthetic; all outbound GitHub requests are mocked. No deployment.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {relay} from '../services/edgeone/src/relay.mjs';

const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../',import.meta.url));
const {ensureToolDependencies}=require('./tool-dependencies.js');
const toolDir=process.env.TOKENX_LOCAL_TOOL_CACHE||(await ensureToolDependencies('cloudflare')).directory;
const tools=createRequire(path.join(toolDir,'package.json'));
assert.equal(tools('wrangler/package.json').version,'4.142.0');
const {Miniflare,convertV4MiniflareOptions}=tools('miniflare'),esbuild=tools('esbuild');
const {LicenseClient}=require('../src/license-client');
const {AiCreditReporter}=require('../src/ai-credit-reporter');
const {createUsageObserver}=require('../src/ai-credit-usage');
const keys={ADMIN_SECRET:'credit-local-admin-'.repeat(4),LICENSE_SECRET:'credit-local-license-'.repeat(4),SESSION_SECRET:'credit-local-session-'.repeat(4),COPILOT_GITHUB_TOKEN:'local-not-real'};
const bundle=await esbuild.build({entryPoints:[path.join(root,'services/cloudflare/src/worker.js')],bundle:true,write:false,format:'esm',platform:'browser'});
let upstreamCalls=0;
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{
  name:'ai-credits-local',script:bundle.outputFiles[0].text,modules:true,compatibilityDate:'2026-09-28',
  bindings:keys,d1Databases:{DB:'isolated-ai-credit-check'},
  outboundService:async request=>{
    upstreamCalls++;assert.equal(request.url,'https://api.github.com/copilot_internal/v2/token');
    return Response.json({token:'local-credit-check-only',expires_at:Math.floor(Date.now()/1000)+1800});
  }
}]}));
const queueDirectory=mkdtempSync(path.join(os.tmpdir(),'tokenx-credit-check-'));
const checks=[];const pass=label=>{checks.push(label);console.log('PASS '+label);};
function identity(){
  let saved=null;const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  return {identity(){return {publicKey:pair.publicKey.export({format:'jwk'})};},
    sign(message){return crypto.sign('sha256',Buffer.from(message),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');},
    readSession(){return saved;},writeSession(value){saved=value;},deleteSession(){saved=null;}};
}
const sample=(t,overrides={})=>({model:'gpt-6-astra',inputTokens:100000,outputTokens:10000,cachedInputTokens:0,cacheWriteTokens:0,completedAt:t,...overrides});
try{
  const db=await mf.getD1Database('DB');
  async function migrate(names){
    for(const name of names){
      const sql=readFileSync(path.join(root,'services/cloudflare/migrations',name),'utf8');
      const statements=JSON.parse(execFileSync('python3',['-c',`import sqlite3,json,sys\nbuf='';out=[]\nfor ch in sys.stdin.read():\n buf+=ch\n if ch==';' and sqlite3.complete_statement(buf):out.append(buf);buf=''\nprint(json.dumps(out))`],{input:sql,encoding:'utf8'}));
      for(const statement of statements)await db.prepare(statement).run();
    }
  }
  async function api(route,body,admin=false,method=body===undefined?'GET':'POST'){
    const request=new Request('https://auth.tokenx.dns.army'+route,{method,headers:{'Content-Type':'application/json',Origin:'https://auth.tokenx.dns.army',...(admin?{Authorization:'Bearer '+keys.ADMIN_SECRET}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const response=await relay(request,{fetchImpl:(url,options)=>mf.dispatchFetch(url,options),retryDelayMs:0});
    return {status:response.status,body:await response.json()};
  }
  const names=readdirSync(path.join(root,'services/cloudflare/migrations')).filter(name=>name.endsWith('.sql')).sort();
  await migrate(names.filter(name=>name<'0015'));
  // Seed an actual pre-quota record before applying the new policy migration.
  const legacyId=crypto.randomUUID(),legacyTime=Math.floor(Date.now()/1000);
  await db.prepare(`INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,code_ciphertext,daily_limit_seconds,daily_reset_minute)
    VALUES(?,?,?,?,?,?,?,?,?)`).bind(legacyId,'synthetic-legacy-digest','TX-FIXTURE','Pre-quota customer','default',legacyTime,'preserved-synthetic-ciphertext',7200,240).run();
  await db.prepare('INSERT INTO license_usage(license_id,total_seconds,run_id,sequence,sent_at,binding_version) VALUES(?,1000,?,1,?,1)')
    .bind(legacyId,crypto.randomUUID(),legacyTime).run();
  const legacyBefore=await db.prepare('SELECT * FROM licenses WHERE id=?').bind(legacyId).first();
  await migrate(names.filter(name=>name>='0015'));
  const legacyAfter=await db.prepare('SELECT * FROM licenses WHERE id=?').bind(legacyId).first();
  for(const [field,value] of Object.entries(legacyBefore))assert.deepEqual(legacyAfter[field],value);
  assert.equal(legacyAfter.credit_limit_microcredits,null);
  assert.equal((await db.prepare('SELECT total_seconds FROM license_usage WHERE license_id=?').bind(legacyId).first()).total_seconds,1000);
  await db.prepare('DELETE FROM licenses WHERE id=?').bind(legacyId).run();
  pass('quota migration preserves pre-existing time settings, encrypted activation data and connected usage');
  const t=Math.floor(Date.now()/1000),expiry=t+2*86400;
  const issuedResult=await api('/admin/api/licenses',{note:'Synthetic existing customer',deviceLimit:2,expiresAt:expiry},true);
  assert.equal(issuedResult.status,201);const issued=issuedResult.body.codes[0];
  const transport=async(url,body)=>api(new URL(url).pathname,body),a=identity(),b=identity();
  const client=device=>new LicenseClient({serviceUrl:'https://auth.tokenx.dns.army',device,transport});
  const ca=client(a),cb=client(b);await ca.activate(issued.code);
  await db.prepare('INSERT INTO license_usage(license_id,total_seconds,run_id,sequence,sent_at,binding_version) VALUES(?,1000,?,1,?,1)').bind(issued.id,crypto.randomUUID(),t).run();
  const before=await db.prepare('SELECT * FROM licenses WHERE id=?').bind(issued.id).first();
  const beforeTime=await db.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first();
  assert.deepEqual(await db.prepare('SELECT * FROM licenses WHERE id=?').bind(issued.id).first(),before);
  assert.deepEqual(await db.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first(),beforeTime);
  assert.equal(ca.grant.aiCreditsReporting,1);assert.equal(ca.licenseExpiresAt,expiry);
  const listed=async()=>{
    const result=await api('/admin/api/licenses',undefined,true);assert.equal(result.status,200);
    return result.body.licenses.find(row=>row.id===issued.id);
  };
  assert.equal((await listed()).ai_credits.estimatedCredits,null);
  pass('current grants preserve bound key, encrypted code, expiry and 1000 seconds of existing time');

  await db.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(issued.id).run();
  await cb.activate(issued.code);assert.equal(cb.licenseExpiresAt,expiry);
  const payload=(c,d,records,batchId=crypto.randomUUID())=>{
    const message=JSON.stringify({domain:'tokenx-ai-credits-v1',session:c.session.session,batchId,records});
    return {message,signature:d.sign(message)};
  };
  const batch=payload(ca,a,[sample(t),sample(t)]),callsBefore=upstreamCalls;
  const simultaneous=await Promise.all([api('/v1/credits',batch),api('/v1/credits',batch)]);
  assert.ok(simultaneous.every(result=>result.status===200));
  assert.equal(simultaneous.filter(result=>!result.body.duplicate).length,1);
  assert.equal((await api('/v1/credits',batch)).body.duplicate,true);
  const originalId=JSON.parse(batch.message).batchId;
  assert.equal((await api('/v1/credits',payload(ca,a,[sample(t,{outputTokens:20})],originalId))).body.error,'credit_batch_conflict');
  assert.equal((await listed()).ai_credits.estimatedCredits,300);
  pass('real D1 transactions deduplicate concurrent retransmission and reject changed records under an existing batch ID');

  assert.equal((await api('/v1/credits',payload(cb,b,[sample(t,{model:'gpt-6.1-sol'})]))).status,200);
  assert.equal((await listed()).ai_credits.estimatedCredits,330);
  assert.equal((await listed()).ai_credits.reportedRequests,3);
  assert.equal((await api('/v1/credits',payload(ca,b,[sample(t)]))).body.error,'invalid_device_proof');
  pass('two bound devices aggregate into one activation code while another device cannot sign its session');

  const reporter=new AiCreditReporter({client:ca,device:a,directory:queueDirectory});
  const attribution=reporter.capture();assert.ok(attribution);
  const observer=createUsageObserver({model:'gpt-6-astra',contentType:'text/event-stream',onUsage:record=>reporter.record(attribution,record)});
  observer.write(Buffer.from('event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:{model:'gpt-6-astra',usage:{input_tokens:100000,output_tokens:10000,input_tokens_details:{cached_tokens:0,cache_write_tokens:0},output_tokens_details:{reasoning_tokens:5000}}}})+'\n\n'));
  observer.finish();await reporter.flush({force:true});await reporter.settle();
  assert.equal(reporter.diagnostics().lastError,null);assert.equal(reporter.diagnostics().pendingRequests,0);
  assert.equal((await listed()).ai_credits.estimatedCredits,480);
  pass('actual streaming observer and durable reporter deliver signed token counters through the relay without double-charging reasoning');

  assert.equal((await api('/v1/credits',payload(ca,a,[sample(t,{cachedInputTokens:null,cacheWriteTokens:null}),sample(t,{model:'unknown-model'}),sample(t,{inputTokens:null})]))).status,200);
  const partial=(await listed()).ai_credits;
  assert.equal(partial.estimatedCredits,630);assert.equal(partial.incompleteRequests,1);assert.equal(partial.unpricedRequests,2);assert.equal(partial.reportedRequests,7);
  pass('missing cache fields remain a marked estimate; absent usage and unknown model prices remain visibly unpriced');

  const large=payload(ca,a,Array.from({length:50},()=>sample(t)));
  large.message=JSON.stringify(JSON.parse(large.message),null,1);large.signature=a.sign(large.message);
  assert.ok(Buffer.byteLength(JSON.stringify(large))>8192);
  assert.equal((await api('/v1/credits',large)).status,200);
  assert.equal((await listed()).ai_credits.estimatedCredits,8130);
  assert.equal((await listed()).ai_credits.reportedRequests,57);
  assert.equal((await listed()).usage_seconds,1000);
  assert.equal((await listed()).expires_at,expiry);
  assert.equal(upstreamCalls,callsBefore);
  pass('50-record batches cross the Tencent entry and never mint credentials, change connected time or extend the subscription');

  const renewedExpiry=t+3*86400;
  assert.equal((await api('/admin/api/licenses/'+issued.id+'/renew',{expiresAt:renewedExpiry},true)).status,200);
  const statusMessage=JSON.stringify({domain:'tokenx-usage-v2',session:ca.session.session,runId:crypto.randomUUID(),sequence:1,event:'status'});
  const status=await ca.request('/v1/usage',{message:statusMessage,signature:a.sign(statusMessage)});
  ca.applyUsage(status,{event:'status'});
  assert.equal(ca.licenseExpiresAt,renewedExpiry);assert.equal(ca.usageStatus().totalSeconds,1000);
  pass('admin renewal reaches the existing desktop session through its normal status response');

  const failing=payload(ca,a,[sample(t)]);
  await db.prepare("CREATE TRIGGER test_credit_abort BEFORE INSERT ON license_credit_days BEGIN SELECT RAISE(ABORT,'synthetic rollback check'); END;").run();
  assert.equal((await api('/v1/credits',failing)).status,503);
  assert.equal((await listed()).ai_credits.estimatedCredits,8130);
  assert.equal(await db.prepare('SELECT batch_id FROM license_credit_batches WHERE batch_id=?').bind(JSON.parse(failing.message).batchId).first(),null);
  await db.prepare('DROP TRIGGER test_credit_abort').run();
  assert.equal((await api('/v1/credits',failing)).status,200);
  assert.equal((await listed()).ai_credits.estimatedCredits,8280);
  pass('a real D1 failure rolls back receipt and every aggregate, then the same batch retries exactly once');

  const dayStart=Math.floor((t+28800)/86400)*86400-28800;
  // The same client recorder transports historical completion timestamps;
  // daily reporting must retain those days instead of using the upload time.
  reporter.record(reporter.capture(),sample(dayStart-1));
  reporter.record(reporter.capture(),sample(dayStart-86400,{inputTokens:0,outputTokens:0}));
  reporter.record(reporter.capture(),sample(dayStart-10*86400));
  await reporter.flush({force:true});await reporter.settle();
  assert.equal(reporter.diagnostics().pendingRequests,0);
  const historyQuery=days=>api('/admin/api/upstream-check',{action:'license-credit-history',id:issued.id,days},true);
  const week=await historyQuery(7),month=await historyQuery(30);
  assert.equal(week.status,200);assert.equal(month.status,200);
  assert.equal(week.body.history.length,7);assert.equal(month.body.history.length,30);
  assert.equal(week.body.today.estimatedCredits,8280);
  assert.equal(week.body.range.estimatedCredits,8430);
  assert.equal(month.body.range.estimatedCredits,8580);
  assert.equal(week.body.total.estimatedCredits,(await listed()).ai_credits.estimatedCredits);
  assert.equal(month.body.total.estimatedCredits,8580);
  assert.equal(week.body.history[1].estimatedCredits,150);
  assert.equal(week.body.history[1].reportedRequests,2);
  assert.equal(week.body.history[2].tracked,false);
  assert.equal(week.body.history[2].estimatedCredits,null);
  assert.equal(week.body.today.unpricedRequests,2);
  assert.equal(week.body.today.incompleteRequests,1);
  assert.equal((await listed()).usage_seconds,1000);
  assert.equal((await listed()).expires_at,renewedExpiry);
  pass('client reports feed the Admin daily credit endpoint; calendar dates, range sums and list totals agree without changing time or expiry');

  // Use a separately observed code: the earlier fixture deliberately contains
  // unpriced requests, which correctly prevent enabling a usable credit cap.
  const quotaIssued=(await api('/admin/api/licenses',{note:'Credit cap runtime fixture',deviceLimit:2,quotaMode:'none',dailyLimit:null,creditLimit:null,expiresAt:renewedExpiry},true)).body.codes[0];
  const qa=identity(),qb=identity(),qca=client(qa),qcb=client(qb);
  await qca.activate(quotaIssued.code);await db.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(quotaIssued.id).run();await qcb.activate(quotaIssued.code);
  const qra=new AiCreditReporter({client:qca,device:qa,directory:queueDirectory});
  const qrb=new AiCreditReporter({client:qcb,device:qb,directory:queueDirectory});
  qra.record(qra.capture(),sample(t));await qra.flush({force:true});await qra.settle();
  const setQuota=async(limit)=>{
    const result=await api('/admin/api/licenses',{action:'set-daily-limit',id:quotaIssued.id,quotaMode:'credits',dailyLimit:null,creditLimit:limit},true);
    assert.equal(result.status,200);return result.body;
  };
  const readQuota=async(c,d)=>{
    const message=JSON.stringify({domain:'tokenx-usage-v2',session:c.session.session,runId:crypto.randomUUID(),sequence:1,event:'status',creditQuotaProtocol:2});
    const response=await c.request('/v1/usage',{message,signature:d.sign(message)});c.applyUsage(response,{event:'status'});return response.quota;
  };
  const configured=await setQuota(200);
  assert.equal(configured.quota.usedCredits,150,'switching into credit mode keeps previously observed costs');
  assert.equal(configured.quota.scope,'lifetime');assert.equal(configured.quota.nextResetAt,null);
  await readQuota(qca,qa);await readQuota(qcb,qb);await qca.checkCreditAccess('gpt-6-astra');
  qrb.record(qrb.capture(),sample(t,{model:'gpt-6.1-sol'}));qrb.record(qrb.capture(),sample(t,{model:'gpt-6.1-sol'}));
  await qrb.flush({force:true});await qrb.settle();
  const shared=await readQuota(qca,qa);assert.equal(shared.usedCredits,210);assert.equal(shared.remainingCredits,0);
  await assert.rejects(qca.checkCreditAccess('gpt-6-astra'),/credit_limit_reached/);
  await assert.rejects(qcb.checkCreditAccess('gpt-6-astra'),/credit_limit_reached/);
  assert.equal(qca.hasSession(),true);assert.equal(qcb.hasSession(),true);
  await setQuota(300);await qca.checkCreditAccess('gpt-6-astra');
  assert.equal(qca.quota.usedCredits,210);assert.equal(qca.quota.remainingCredits,90);
  const quotaListed=(await api('/admin/api/licenses',undefined,true)).body.licenses.find(row=>row.id===quotaIssued.id);
  assert.equal(quotaListed.quota.mode,'credits');assert.equal(quotaListed.daily_limit_minutes,null);assert.equal(quotaListed.expires_at,renewedExpiry);
  assert.equal((await api('/admin/api/licenses/'+quotaIssued.id,undefined,true,'DELETE')).status,200);
  pass('real client preflight and settlement enforce one shared credit cap; raising the cap resumes without clearing consumption');

  assert.equal((await api('/admin/api/licenses/'+issued.id,undefined,true,'DELETE')).status,200);
  for(const table of ['license_credit_batches','license_credit_totals','license_credit_days','license_credit_periods'])assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n,0);
  assert.equal((await api('/v1/credits',failing)).body.error,'invalid_code');
  pass('deleting a license cascades its credit records and rejects future reports');
  console.log(JSON.stringify({ok:true,checks:checks.length,network:'all upstream calls mocked',realCredentials:false,temporaryQueueRemoved:true}));
}finally{
  await mf.dispose();rmSync(queueDirectory,{recursive:true,force:true});
}
