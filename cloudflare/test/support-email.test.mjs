import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {flushSupportEmail,redactSupportEmailNote,scheduleSupportEmail,supportEmailStatement,cleanupSupportEmail} from '../src/support-email.js';

function setup(t){
  const db=new DatabaseSync(':memory:');
  for(const file of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  t.after(()=>db.close());
  function prepare(sql,args=[]){return {sql,bind(...next){return prepare(sql,next);},
    async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},
    async run(){const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:Number(db.prepare('SELECT total_changes() AS n').get().n-before)}};}};}
  let time=Date.parse('2026-10-08T13:00:00+08:00');t.mock.method(Date,'now',()=>time);
  const env={DB:{prepare},SUPPORT_EMAIL_ENABLED:'1',SUPPORT_EMAIL_FROM:'support@notify.example.com',RESEND_API_KEY:'re_private-provider-key'};
  db.prepare("INSERT INTO licenses(id,code_digest,prefix,source_id,created_at) VALUES('owner','digest','TX-test','default',?)").run(time/1000);
  t.mock.method(globalThis,'fetch',()=>{assert.fail('Tests must explicitly mock mail delivery');});
  async function enqueue(fields={}){
    const ticketId='TXS-'+crypto.randomUUID(),id=crypto.randomUUID();
    db.prepare("INSERT INTO support_tickets(id,license_id,type,title,operation_id,created_at,updated_at) VALUES(?,'owner','question','PRIVATE TITLE',?,?,?)")
      .run(ticketId,id,time/1000,time/1000);
    await supportEmailStatement(env,{id,ticketId,event:'created',ticketType:'question',note:'Alice',t:time/1000,...fields},'1=1',[]).run();
    return id;
  }
  return {env,db,enqueue,row:id=>prepare('SELECT * FROM support_email_outbox WHERE id=?').bind(id).first(),
    budget:()=>prepare('SELECT * FROM support_email_budget').first(),advance(seconds){time+=seconds*1000;},setTime(seconds){time=seconds*1000;},get now(){return time/1000;}};
}

test('mail uses a fixed recipient, the submitted content, the original event time, and safe transport',async t=>{
  const app=setup(t),id=await app.enqueue({ticketType:'feedback',note:'Alice re_shouldBeRedacted',content:'第一行 <test> & 原文\n第二行'}),row=await app.row(id),requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{requests.push({url,options});return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);
  assert.equal(requests.length,1);const {url,options}=requests[0],payload=JSON.parse(options.body);
  assert.equal(url,'https://api.resend.com/emails');assert.equal(options.redirect,'manual');assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.headers['Idempotency-Key'],'tokenx-support/'+id);assert.equal(options.headers.Authorization,'Bearer '+app.env.RESEND_API_KEY);
  assert.deepEqual(payload.to,['xjin6@outlook.com']);assert.equal(payload.from,app.env.SUPPORT_EMAIL_FROM);
  assert.equal(payload.text, ['Type: Feedback','Customer: Alice [redacted]','Content:\n第一行 <test> & 原文\n第二行','Ticket: '+row.ticket_id,'Time: 2026-10-08 13:00:00 (Beijing time, UTC+8)','Open Support Inbox: https://auth.tokenx.dns.army/admin#support'].join('\n\n'));
  assert.ok(payload.text.includes('2026-10-08 13:00:00'));assert.ok(payload.text.includes('Beijing time, UTC+8'));
  assert.equal(payload.subject,'Customer Support · Feedback');
  for(const label of ['Type','Customer','Content','Ticket','Time'])assert.ok(payload.html.includes('<strong>'+label+':</strong>'));
  assert.ok(payload.html.includes('第一行 &lt;test&gt; &amp; 原文<br>第二行'));assert.ok(!payload.html.includes('<test>'));
  assert.ok(payload.text.includes('https://auth.tokenx.dns.army/admin#support'));
  for(const forbidden of ['PRIVATE TITLE','re_shouldBeRedacted',app.env.RESEND_API_KEY,'Authorization','session'])assert.ok(!options.body.includes(forbidden),forbidden);
  assert.equal((await app.row(id)).state,'sent');assert.equal((await app.row(id)).uncertain_since,null);
  assert.equal((await app.row(id)).provider_id,'accepted');
  assert.equal((await app.budget()).day_attempts,1);await flushSupportEmail(app.env);assert.equal(requests.length,1);
});

test('labels redact activation codes, common provider keys, sessions, and configured secrets',()=>{
  const secrets=['TX-'+Array(8).fill('ABCDE').join('-'),'TX'+ 'A'.repeat(40),'ghp_abcdef123456789','github_pat_abcdef_123456',
    'gho_abcdef','sk-proj-secretValue','sk_secretValue','re_secretValue','eyJhbGciOiJIUzI1NiJ9.eyJzaWQiOiJ0ZXN0In0.signatureLongEnough'];
  for(const secret of secrets){const value=redactSupportEmailNote('Alice '+secret+' 名字');assert.ok(!value.includes(secret),secret);assert.ok(value.includes('Alice'));}
  const code='TX-01234-56789-ABCDE-F0123-45678-9ABCD-EF012-34567';
  for(const label of [code.replaceAll('-',' - '),code.replaceAll('-','  '),'客户码_'+code,'密钥_ghp_privateToken']){
    assert.ok(redactSupportEmailNote(label).includes('已隐藏'),label);assert.ok(!redactSupportEmailNote(label).includes(label),label);
  }
  const env={ADMIN_SECRET:'secret-a-private',LICENSE_SECRET:'secret-l-private',SESSION_SECRET:'secret-s-private',COPILOT_GITHUB_TOKEN:'private-upstream',RESEND_API_KEY:'private-mail'};
  for(const secret of Object.values(env))assert.ok(!redactSupportEmailNote('Alice '+secret,env).includes(secret));
  assert.equal(redactSupportEmailNote(' A\r\nB\u0000C '),'A B C');assert.equal(redactSupportEmailNote('x'.repeat(300)).length,200);
});

test('disabled, missing configuration, and the onboarding domain never send or consume budget',async t=>{
  const app=setup(t),id=await app.enqueue();
  for(const config of [{SUPPORT_EMAIL_ENABLED:'0'},{SUPPORT_EMAIL_ENABLED:'1',RESEND_API_KEY:''},
    {RESEND_API_KEY:'re_test',SUPPORT_EMAIL_FROM:'onboarding@resend.dev'},{SUPPORT_EMAIL_FROM:'x@sub.resend.dev'},
    {SUPPORT_EMAIL_FROM:'Name <support@example.com>'},{SUPPORT_EMAIL_FROM:'support@example.com\r\nBcc: other@example.com'}]){
    Object.assign(app.env,config);await flushSupportEmail(app.env);
  }
  assert.equal((await app.row(id)).attempts,0);assert.equal((await app.budget()).day_attempts,0);assert.equal((await app.row(id)).state,'pending');
});

test('concurrent immediate and cron drains claim a notification once',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;await Promise.resolve();return new Response('{"id":"accepted"}',{status:202});});
  await Promise.all([flushSupportEmail(app.env,id),flushSupportEmail(app.env),flushSupportEmail(app.env,id)]);
  assert.equal(calls,1);assert.equal((await app.row(id)).attempts,1);assert.equal((await app.budget()).day_attempts,1);
});

test('network failure retries with the same idempotency key, payload, and sender',async t=>{
  const app=setup(t),id=await app.enqueue(),requests=[];
  t.mock.method(globalThis,'fetch',async(_url,options)=>{requests.push(options);if(requests.length===1)throw new DOMException('private-provider-response','TimeoutError');return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);let row=await app.row(id);
  assert.equal(row.state,'pending');assert.equal(row.last_error,'network_error');assert.equal(row.uncertain_since,app.now);assert.equal(row.next_attempt_at,app.now+300);
  await flushSupportEmail(app.env);assert.equal(requests.length,1);
  app.env.SUPPORT_EMAIL_FROM='new-sender@notify.example.com';app.advance(300);await flushSupportEmail(app.env);
  assert.equal(requests.length,2);assert.equal(requests[0].headers['Idempotency-Key'],requests[1].headers['Idempotency-Key']);
  assert.equal(requests[0].body,requests[1].body);assert.equal((await app.row(id)).state,'sent');assert.equal((await app.budget()).day_attempts,2);
});

test('unknown acceptance stops after 23 hours even when budget postpones the next attempt',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('connection reset');});
  await flushSupportEmail(app.env);
  await app.env.DB.prepare('UPDATE support_email_outbox SET next_attempt_at=? WHERE id=?').bind(app.now+30*86400,id).run();
  app.advance(23*3600);await flushSupportEmail(app.env);
  assert.equal(calls,1);assert.equal((await app.row(id)).state,'needs_review');assert.equal((await app.row(id)).last_error,'acceptance_unknown');
  app.advance(86400);await flushSupportEmail(app.env);assert.equal(calls,1);
});

test('explicit 401 and 429 responses remain queued without inventing an ambiguous acceptance',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('sensitive response body',{status:calls===1?401:429,headers:{'Retry-After':'1800'}});});
  await flushSupportEmail(app.env);let row=await app.row(id);
  assert.equal(row.state,'pending');assert.equal(row.uncertain_since,null);assert.equal(row.last_error,'provider_rejected');assert.equal(row.next_attempt_at,app.now+21600);
  app.advance(21600);await flushSupportEmail(app.env);row=await app.row(id);
  assert.equal(row.last_error,'provider_rate_limit');assert.equal(row.uncertain_since,null);assert.equal(row.next_attempt_at,app.now+1800);
  assert.ok(!JSON.stringify(row).includes('sensitive response body'));
});

test('a rejection after an ambiguous attempt preserves its original 23-hour deadline',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;if(calls===1)throw Error('unknown');return new Response(null,{status:403});});
  const first=app.now;await flushSupportEmail(app.env);app.advance(300);await flushSupportEmail(app.env);
  assert.equal((await app.row(id)).uncertain_since,first);app.setTime(first+23*3600);await flushSupportEmail(app.env);
  assert.equal((await app.row(id)).state,'needs_review');assert.equal(calls,2);
});

test('provider idempotency conflict is retained for review and never retried automatically',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('private',{status:409});});
  await flushSupportEmail(app.env);app.advance(86400);await flushSupportEmail(app.env);
  assert.equal(calls,1);assert.equal((await app.row(id)).state,'needs_review');assert.equal((await app.row(id)).last_error,'idempotency_conflict');
});

test('provider redirects are not followed and cannot forward the authorization header',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{calls++;assert.equal(url,'https://api.resend.com/emails');assert.equal(options.redirect,'manual');
    return new Response(null,{status:302,headers:{Location:'https://another.example/mail'}});});
  await flushSupportEmail(app.env);assert.equal(calls,1);const row=await app.row(id);
  assert.equal(row.state,'pending');assert.equal(row.last_error,'provider_redirect');assert.equal(row.uncertain_since,app.now);
});

test('malformed, missing, and oversized success receipts remain ambiguous rather than sent',async t=>{
  const app=setup(t);
  for(const body of ['<html>success</html>','{}','{"id":" "}',JSON.stringify({id:'x'.repeat(201)}),JSON.stringify({id:'valid',extra:'x'.repeat(8192)})]){
    const id=await app.enqueue();t.mock.method(globalThis,'fetch',async()=>new Response(body,{status:200}));
    await flushSupportEmail(app.env,id);const row=await app.row(id);
    assert.equal(row.state,'pending');assert.equal(row.last_error,'provider_invalid_response');assert.equal(row.uncertain_since,app.now);assert.equal(row.provider_id,null);
  }
});

test('budget caps are atomic across drains and reset only at the proper UTC boundaries',async t=>{
  const app=setup(t),ids=await Promise.all([app.enqueue(),app.enqueue(),app.enqueue()]);let calls=0;
  await app.env.DB.prepare("UPDATE support_email_budget SET day_key='2026-10-08',day_attempts=89,month_key='2026-10',month_attempts=2699").run();
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{"id":"accepted"}',{status:200});});
  await Promise.all(ids.map(id=>flushSupportEmail(app.env,id)));
  assert.equal(calls,1);assert.equal((await app.budget()).day_attempts,90);assert.equal((await app.budget()).month_attempts,2700);
  const rows=await Promise.all(ids.map(app.row)),pending=rows.filter(r=>r.state==='pending');assert.equal(pending.length,2);
  for(const row of pending){assert.equal(row.last_error,'budget_exhausted');assert.equal(row.attempts,0);assert.equal(row.lease_token,null);assert.equal(row.next_attempt_at,Date.parse('2026-11-01T00:00:00Z')/1000);}
  app.setTime(Date.parse('2026-10-09T00:00:00Z')/1000);await flushSupportEmail(app.env);assert.equal(calls,1);
  app.setTime(Date.parse('2026-11-01T00:00:00Z')/1000);await flushSupportEmail(app.env);
  assert.equal(calls,3);assert.equal((await app.budget()).day_attempts,2);assert.equal((await app.budget()).month_attempts,2);
});

test('daily cap queues until midnight and preserves the current monthly count',async t=>{
  const app=setup(t),id=await app.enqueue();let calls=0;
  await app.env.DB.prepare("UPDATE support_email_budget SET day_key='2026-10-08',day_attempts=90,month_key='2026-10',month_attempts=100").run();
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);assert.equal(calls,0);const next=Date.parse('2026-10-09T00:00:00Z')/1000;
  assert.equal((await app.row(id)).next_attempt_at,next);app.setTime(next);await flushSupportEmail(app.env);
  assert.equal(calls,1);assert.equal((await app.budget()).day_attempts,1);assert.equal((await app.budget()).month_attempts,101);
});

test('a delayed old-month reservation cannot rewind the newer budget window',async t=>{
  const app=setup(t);app.setTime(Date.parse('2026-10-31T23:59:59Z')/1000);
  const [a,b,c]=await Promise.all([app.enqueue(),app.enqueue(),app.enqueue()]);let release,reached,calls=0,paused=false;
  const gate=new Promise(resolve=>{release=resolve;}),waiting=new Promise(resolve=>{reached=resolve;}),original=app.env.DB.prepare;
  app.env.DB.prepare=(sql,...args)=>{
    const statement=original(sql,...args);
    if(sql.includes('UPDATE support_email_budget')&&!paused){paused=true;const bind=statement.bind;
      statement.bind=(...bindings)=>{const bound=bind(...bindings),run=bound.run;bound.run=async()=>{reached();await gate;return run();};return bound;};}
    return statement;
  };
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{"id":"accepted"}',{status:200});});
  const stale=flushSupportEmail(app.env,a);await waiting;app.advance(1);await flushSupportEmail(app.env,b);release();await stale;await flushSupportEmail(app.env,c);
  const budget=await app.budget();assert.equal(calls,2);assert.equal(budget.day_key,'2026-11-01');assert.equal(budget.month_key,'2026-11');
  assert.equal(budget.day_attempts,2);assert.equal(budget.month_attempts,2);assert.equal((await app.row(a)).state,'pending');
});

test('one cron drain sends at most three pending notifications',async t=>{
  const app=setup(t);for(let n=0;n<5;n++)await app.enqueue();let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);assert.equal(calls,3);
  assert.equal((await app.env.DB.prepare("SELECT count(*) AS n FROM support_email_outbox WHERE state='pending'").first()).n,2);
});

test('a storage failure after provider acceptance retains uncertainty and retries with the original key',async t=>{
  const app=setup(t),id=await app.enqueue(),keys=[],logs=[];let failMark=true;
  const original=app.env.DB.prepare;
  app.env.DB.prepare=(sql,...args)=>{if(failMark&&sql.includes("SET state='sent'")){failMark=false;throw Error('private database error');}return original(sql,...args);};
  t.mock.method(console,'error',value=>logs.push(value));
  t.mock.method(globalThis,'fetch',async(_url,options)=>{keys.push(options.headers['Idempotency-Key']);return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);assert.equal((await app.row(id)).state,'pending');assert.equal((await app.row(id)).uncertain_since,app.now);
  assert.equal(logs.length,1);assert.ok(!logs[0].includes('private database error'));
  app.advance(91);await flushSupportEmail(app.env);assert.deepEqual(keys,['tokenx-support/'+id,'tokenx-support/'+id]);assert.equal((await app.row(id)).state,'sent');
});

test('late completion cannot overwrite the holder of a different lease',async t=>{
  const app=setup(t),id=await app.enqueue();
  t.mock.method(globalThis,'fetch',async()=>{await app.env.DB.prepare("UPDATE support_email_outbox SET lease_token='new-owner',lease_until=? WHERE id=?").bind(app.now+90,id).run();return new Response('{"id":"accepted"}',{status:200});});
  await flushSupportEmail(app.env);assert.equal((await app.row(id)).state,'pending');assert.equal((await app.row(id)).lease_token,'new-owner');
});

test('cleanup only removes old sent records and scheduling failures are isolated',async t=>{
  const app=setup(t),old=await app.enqueue(),pending=await app.enqueue(),review=await app.enqueue(),logs=[];
  await app.env.DB.prepare("UPDATE support_email_outbox SET state='sent',sent_at=? WHERE id=?").bind(app.now-31*86400,old).run();
  await app.env.DB.prepare("UPDATE support_email_outbox SET state='needs_review' WHERE id=?").bind(review).run();
  await cleanupSupportEmail(app.env,app.now);assert.equal(await app.row(old),null);assert.equal((await app.row(pending)).state,'pending');assert.equal((await app.row(review)).state,'needs_review');
  app.env.RESEND_API_KEY='';t.mock.method(console,'error',value=>logs.push(value));
  const work=[];assert.doesNotThrow(()=>scheduleSupportEmail(app.env,{waitUntil(promise){work.push(promise);throw Error('private scheduler error');}},pending));
  await Promise.all(work);assert.ok(!logs.join('').includes('private scheduler error'));
});

test('legacy queued messages retain their old payload on retry',async t=>{
  const app=setup(t),id=await app.enqueue();
  await app.env.DB.prepare('UPDATE support_email_outbox SET message_content=NULL,template_version=1 WHERE id=?').bind(id).run();
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const payload=JSON.parse(options.body);
    assert.ok(payload.text.startsWith('客户提交新工单\n提交类型：问题咨询\n工单：'));
    assert.ok(!payload.text.includes('内容：'));
    return new Response('{"id":"legacy-accepted"}',{status:200});
  });
  await flushSupportEmail(app.env);assert.equal((await app.row(id)).state,'sent');
});

test('all English subject types and customer names are safely rendered as HTML text',async t=>{
  const app=setup(t);
  for(const [ticketType,label] of [['question','Question'],['feedback','Feedback'],['reset','Reset Time Request']]){
    const id=await app.enqueue({ticketType,note:'客户 <img src=x onerror=alert(1)>',content:'中文原文\n<script>alert(1)</script>'});
    t.mock.method(globalThis,'fetch',async(_url,options)=>{
      const payload=JSON.parse(options.body);assert.equal(payload.subject,'Customer Support · '+label);
      assert.ok(payload.text.includes('中文原文\n<script>alert(1)</script>'));
      assert.ok(payload.html.includes('客户 &lt;img'));assert.ok(payload.html.includes('&lt;script&gt;'));
      assert.ok(!payload.html.includes('<img'));assert.ok(!payload.html.includes('<script>'));
      return new Response('{"id":"accepted"}',{status:200});
    });
    await flushSupportEmail(app.env,id);assert.equal((await app.row(id)).state,'sent');
  }
});

test('previous spaced Chinese template remains stable for queued retries',async t=>{
  const app=setup(t),id=await app.enqueue({content:'中文原文'});
  await app.env.DB.prepare('UPDATE support_email_outbox SET template_version=1 WHERE id=?').bind(id).run();
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const payload=JSON.parse(options.body);assert.equal(payload.subject,'[TokenX] 客户提交新工单 · 问题咨询');
    assert.ok(payload.text.includes('\n\n内容：\n中文原文\n\n工单：'));assert.equal(payload.html,undefined);
    return new Response('{"id":"accepted"}',{status:200});
  });
  await flushSupportEmail(app.env);assert.equal((await app.row(id)).state,'sent');
});
