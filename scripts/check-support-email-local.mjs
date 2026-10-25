// Local workerd/D1 verification only. Every outbound fetch is intercepted;
// this script does not read real credentials, deploy, or contact Resend.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../',import.meta.url));
const {ensureToolDependencies}=require('./tool-dependencies.js');
const tools=process.env.TOKENX_LOCAL_TOOL_CACHE?createRequire(path.join(process.env.TOKENX_LOCAL_TOOL_CACHE,'package.json')):
  createRequire(path.join((await ensureToolDependencies('cloudflare')).directory,'package.json'));
assert.equal(tools('wrangler/package.json').version,JSON.parse(readFileSync(path.join(root,'services/cloudflare/package.json'),'utf8')).devDependencies.wrangler,
  'Local runtime must match the repository-pinned Wrangler version');
const {Miniflare,convertV4MiniflareOptions}=tools('miniflare'),esbuild=tools('esbuild');
const keys={ADMIN_SECRET:'local-test-admin-secret-'.repeat(4),LICENSE_SECRET:'local-test-license-secret-'.repeat(4),
  SESSION_SECRET:'local-test-session-secret-'.repeat(4),COPILOT_GITHUB_TOKEN:'local-test-unused-upstream',
  SUPPORT_EMAIL_ENABLED:'1',SUPPORT_EMAIL_FROM:'support@notify.example.com',RESEND_API_KEY:'re_local_test_only'};
const bundle=await esbuild.build({stdin:{contents:`import worker from './services/cloudflare/src/worker.js';
  export default {async fetch(request,env,ctx){
    if(new URL(request.url).pathname==='/__local_test_cron'){await worker.scheduled({cron:'*/5 * * * *'},env,ctx);return Response.json({ok:true});}
    return worker.fetch(request,env,ctx);
  }};`,resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser'});
const deliveries=[];let providerStatus=401,providerBody='private simulated provider rejection';
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'support-email-local-test',script:bundle.outputFiles[0].text,modules:true,
  compatibilityDate:'2026-09-28',bindings:keys,d1Databases:{DB:'support-email-local-only'},outboundService:async request=>{
    assert.equal(request.url,'https://api.resend.com/emails','Unexpected outbound traffic is forbidden');
    assert.equal(request.headers.get('Authorization'),'Bearer '+keys.RESEND_API_KEY);
    const body=await request.json();assert.deepEqual(body.to,['xjin6@outlook.com']);assert.equal(body.from,keys.SUPPORT_EMAIL_FROM);
    deliveries.push({key:request.headers.get('Idempotency-Key'),body});
    return new Response(providerBody,{status:providerStatus,headers:{'Content-Type':'application/json'}});
  }}]}));
const checks=[];
function pass(label){checks.push(label);console.log('PASS '+label);}
async function waitFor(check){
  for(let n=0;n<100;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,20));}
  throw Error('Local background work did not settle');
}
try{
  const db=await mf.getD1Database('DB');
  const statements=JSON.parse(execFileSync('python3',['-c',`import sqlite3,json,pathlib\nout=[]\nfor p in sorted(pathlib.Path(${JSON.stringify(path.join(root,'services/cloudflare/migrations'))}).glob('*.sql')):\n buf=''\n for ch in p.read_text():\n  buf+=ch\n  if ch==';' and sqlite3.complete_statement(buf):\n   out.append(buf);buf=''\n if buf.strip() and not buf.strip().startswith('--'):raise RuntimeError(buf)\nprint(json.dumps(out))`],{encoding:'utf8'}));
  for(const sql of statements)await db.prepare(sql).run();
  pass('all migrations apply to isolated local D1');
  async function call(route,body,token,method=body===undefined?'GET':'POST'){
    const response=await mf.dispatchFetch('https://local.tokenx.test'+route,{method,headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.17',
      ...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json()};
  }
  const issued=await call('/admin/api/licenses',{note:'Local QA only',dailyLimit:120,resetTime:'00:00'},keys.ADMIN_SECRET);assert.equal(issued.status,201);
  const license=issued.body.codes[0];
  await db.prepare('UPDATE licenses SET note=? WHERE id=?').bind('Alice_'+license.code.replaceAll('-',' - ')+' ghp_privateToken re_privateToken',license.id).run();
  const login=await call('/support/api/session',{code:license.code});assert.equal(login.status,200);const session=login.body.session;
  const first=await call('/support/api/tickets',{type:'feedback',title:'PRIVATE TITLE',body:'PRIVATE CUSTOMER BODY',to:'attacker@example.com'},session);
  assert.equal(first.status,201,JSON.stringify(first.body));
  let row;await waitFor(async()=>{row=await db.prepare('SELECT * FROM support_email_outbox WHERE ticket_id=?').bind(first.body.ticket.id).first();return row?.last_error==='provider_rejected';})
    .catch(error=>{console.error(JSON.stringify({state:row?.state,attempts:row?.attempts,lastError:row?.last_error,mockSendAttempts:deliveries.length}));throw error;});
  assert.equal(row.state,'pending');assert.equal(row.attempts,1);assert.equal(row.uncertain_since,null);assert.equal(deliveries.length,1);
  const payload=JSON.stringify(deliveries[0].body);
  for(const secret of [license.code,license.code.replaceAll('-',' - '),'ghp_privateToken','re_privateToken','PRIVATE TITLE',session,keys.ADMIN_SECRET,'attacker@example.com'])assert.ok(!payload.includes(secret));
  assert.equal(row.message_content,'PRIVATE CUSTOMER BODY');
  assert.ok(deliveries[0].body.text.includes('\n\nContent:\nPRIVATE CUSTOMER BODY\n\nTicket: '));
  assert.ok(payload.includes('Feedback'));assert.ok(payload.includes('Beijing time, UTC+8'));assert.ok(payload.includes('https://auth.tokenx.dns.army/admin#support'));
  pass('customer commit and guarded outbox succeed; provider rejection cannot fail the API; mail includes the submitted body without credentials');
  const originalKey=deliveries[0].key,originalBody=JSON.stringify(deliveries[0].body);
  providerStatus=200;providerBody='{"id":"local-provider-receipt"}';
  await db.prepare('UPDATE support_email_outbox SET next_attempt_at=0 WHERE id=?').bind(row.id).run();
  await Promise.all([call('/__local_test_cron'),call('/__local_test_cron'),call('/__local_test_cron')]);
  row=await db.prepare('SELECT * FROM support_email_outbox WHERE id=?').bind(row.id).first();
  assert.equal(deliveries.length,2);assert.equal(row.state,'sent');assert.equal(row.provider_id,'local-provider-receipt');
  assert.equal(deliveries[1].key,originalKey);assert.equal(JSON.stringify(deliveries[1].body),originalBody);
  pass('real D1 leases prevent concurrent drains from duplicating a send; retry preserves idempotency and receipt');
  const beforeAdmin=(await db.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n;
  assert.equal((await call('/admin/api/support/tickets/'+first.body.ticket.id+'/messages',{body:'Private admin reply'},keys.ADMIN_SECRET)).status,200);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n,beforeAdmin);
  const raced=await Promise.all([call('/support/api/tickets',{type:'reset',resetTime:'04:00',body:'One'},session),
    call('/support/api/tickets',{type:'reset',resetTime:'05:00',body:'Two'},session)]);
  assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);
  const reset=raced.find(r=>r.status===201).body.ticket;
  await waitFor(async()=>(await db.prepare("SELECT count(*) AS n FROM support_email_outbox WHERE state='pending'").first()).n===0);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM support_email_outbox WHERE ticket_id=?').bind(reset.id).first()).n,1);
  pass('admin reply is excluded and a losing reset CAS produces no notification in real D1');
  const approved=await call('/admin/api/support/tickets/'+reset.id+'/approve',{version:reset.version,body:'Approved'},keys.ADMIN_SECRET);assert.equal(approved.status,200);
  const replacement=await call('/support/api/tickets/'+reset.id+'/reset',{version:approved.body.ticket.version,resetTime:'06:00',body:'PRIVATE REPLACEMENT'},session);
  assert.equal(replacement.status,200);assert.notEqual(replacement.body.ticket.id,reset.id);
  await waitFor(async()=>(await db.prepare("SELECT count(*) AS n FROM support_email_outbox WHERE state='pending'").first()).n===0);
  const replacementRows=(await db.prepare('SELECT * FROM support_email_outbox WHERE ticket_id=?').bind(replacement.body.ticket.id).all()).results;
  assert.equal(replacementRows.length,1);assert.equal(replacementRows[0].event,'resubmit');assert.equal(replacementRows[0].ticket_type,'reset');
  pass('scheduled reset replacement commits exactly one event for the new ticket');
  const badId='TXS-'+crypto.randomUUID();
  await assert.rejects(db.batch([
    db.prepare("INSERT INTO support_tickets(id,license_id,type,operation_id,created_at,updated_at) VALUES(?,?,'question','rollback',1,1)").bind(badId,license.id),
    db.prepare("INSERT INTO support_email_outbox(id,ticket_id,event,ticket_type,created_at,next_attempt_at) VALUES('bad-event',?,'invalid','question',1,1)").bind(badId)
  ]));
  assert.equal(await db.prepare('SELECT id FROM support_tickets WHERE id=?').bind(badId).first(),null);
  pass('D1 rolls back ticket and outbox writes together on statement failure');
  async function syntheticEvent(){
    const id=crypto.randomUUID();await db.prepare(`INSERT INTO support_email_outbox(id,ticket_id,event,ticket_type,created_at,next_attempt_at)
      VALUES(?,?,'reply','feedback',?,0)`).bind(id,first.body.ticket.id,Math.floor(Date.now()/1000)).run();return id;
  }
  const unknown=await syntheticEvent();providerBody='{}';const beforeInvalid=deliveries.length;
  await call('/__local_test_cron');row=await db.prepare('SELECT * FROM support_email_outbox WHERE id=?').bind(unknown).first();
  assert.equal(row.state,'pending');assert.equal(row.last_error,'provider_invalid_response');assert.equal(deliveries.length,beforeInvalid+1);
  await db.prepare('UPDATE support_email_outbox SET uncertain_since=?,next_attempt_at=0 WHERE id=?').bind(Math.floor(Date.now()/1000)-24*3600,unknown).run();
  await call('/__local_test_cron');assert.equal(deliveries.length,beforeInvalid+1);
  assert.equal((await db.prepare('SELECT state FROM support_email_outbox WHERE id=?').bind(unknown).first()).state,'needs_review');
  pass('malformed success is ambiguous and expired idempotency protection stops automatic retry');
  providerBody='{"id":"local-provider-receipt"}';
  const ids=await Promise.all([syntheticEvent(),syntheticEvent(),syntheticEvent()]),date=new Date().toISOString();
  await db.prepare('UPDATE support_email_budget SET day_key=?,day_attempts=89,month_key=?,month_attempts=2699').bind(date.slice(0,10),date.slice(0,7)).run();
  const beforeCap=deliveries.length;await Promise.all([call('/__local_test_cron'),call('/__local_test_cron')]);
  const budget=await db.prepare('SELECT * FROM support_email_budget').first();assert.equal(budget.day_attempts,90);assert.equal(budget.month_attempts,2700);
  assert.equal(deliveries.length,beforeCap+1);
  const pending=(await db.prepare("SELECT * FROM support_email_outbox WHERE state='pending'").all()).results;
  assert.equal(pending.length,2);for(const item of pending){assert.ok(ids.includes(item.id));assert.equal(item.attempts,0);assert.equal(item.last_error,'budget_exhausted');assert.equal(item.lease_token,null);}
  pass('real D1 reserves the final daily/monthly slot atomically and queues remaining notifications');
  console.log(JSON.stringify({ok:true,checks:checks.length,runtime:'workerd + local D1',provider:'mock only',mockSendAttempts:deliveries.length}));
}finally{await mf.dispose();}
