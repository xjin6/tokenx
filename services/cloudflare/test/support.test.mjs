import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../src/worker.js';
import {dailyPeriod} from '../src/daily-usage.js';

function setup(t){
  const db=new DatabaseSync(':memory:');
  for(const file of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  t.after(()=>db.close());
  function prepare(sql,args=[]){return {sql,bind(...next){return prepare(sql,next);},
    async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},
    async run(){return this.runSync();},runSync(){const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:Number(db.prepare('SELECT total_changes() AS n').get().n-before)}};}};}
  const DB={prepare,async batch(statements){
    if(DB.beforeBatch){const run=DB.beforeBatch;DB.beforeBatch=null;await run(statements);}
    db.exec('BEGIN');try{const out=statements.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(error){db.exec('ROLLBACK');throw error;}
  }};
  let time=Date.parse('2026-10-08T13:00:00+08:00');t.mock.method(Date,'now',()=>time);
  const env={DB,ADMIN_SECRET:'admin-secret-'.repeat(4),LICENSE_SECRET:'license-secret-'.repeat(4),SESSION_SECRET:'session-secret-'.repeat(4),COPILOT_GITHUB_TOKEN:'never-return-this-upstream-token'};
  const background=[],ctx={waitUntil(promise){background.push(promise);}};
  t.mock.method(globalThis,'fetch',()=>{assert.fail('Support must not request any upstream token');});
  async function call(path,body,token=null,method=body===undefined?'GET':'POST',headers={}){
    const response=await worker.fetch(new Request('https://service.test'+path,{method,headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1',...(token?{Authorization:'Bearer '+(token==='admin'?env.ADMIN_SECRET:token)}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,ctx);
    return {status:response.status,body:await response.json(),headers:response.headers};
  }
  const admin=(path,body,method)=>call('/admin/api/'+path,body,'admin',method);
  async function issue(settings={}){const response=await admin('licenses',{note:'Private Admin Name',dailyLimit:120,resetTime:'00:00',...settings});assert.equal(response.status,201);return response.body.codes[0];}
  async function login(code){const response=await call('/support/api/session',{code});assert.equal(response.status,200,JSON.stringify(response.body));return response.body;}
  const customer=(token,path,body,method,headers)=>call('/support/api/'+path,body,token,method,headers);
  const supportAdmin=(path,body)=>admin('support/'+path,body);
  async function create(session,fields={}){const response=await customer(session,'tickets',{type:'question',title:'A plain text title',body:'Please help.',...fields});assert.equal(response.status,201,JSON.stringify(response.body));return response.body.ticket;}
  async function reset(session,resetTime='04:00'){return create(session,{type:'reset',resetTime});}
  const license=id=>DB.prepare('SELECT * FROM licenses WHERE id=?').bind(id).first();
  return {env,db,call,admin,issue,login,customer,supportAdmin,create,reset,license,async drain(){await Promise.all(background.splice(0));},
    advance(seconds){time+=seconds*1000;},setTime(seconds){time=seconds*1000;},get now(){return time/1000;}};
}

test('support login normalizes only the owner code, reveals no admin data, and never activates a device',async t=>{
  const app=setup(t),issued=await app.issue(),before=await app.license(issued.id);
  const logged=await app.login('  '+issued.code.toLowerCase().replaceAll('-',' ')+' ');
  assert.equal(logged.profile.code,issued.code);assert.equal(logged.expiresAt,app.now+7200);
  assert.equal(logged.profile.limitHours,2);assert.equal(logged.profile.reset,'00:00');
  assert.deepEqual(await app.license(issued.id),before);
  assert.equal(await app.env.DB.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first(),null);
  const own=await app.customer(logged.session,'profile');assert.equal(own.status,200);
  const output=JSON.stringify(own.body);
  for(const forbidden of ['Private Admin Name','note','name','code_digest','device_key','device_hash','code_ciphertext','SESSION_SECRET','ghToken','copilotToken','never-return-this-upstream-token'])assert.ok(!output.includes(forbidden),forbidden);
  const stored=await app.env.DB.prepare('SELECT * FROM support_sessions').first();assert.ok(!stored.code_ciphertext.includes(issued.code));
  const claims=JSON.parse(Buffer.from(logged.session.split('.')[0],'base64url'));assert.equal(claims.purpose,'tokenx-support-v1');assert.ok(!JSON.stringify(claims).includes(issued.code));
  const [payload,signature]=logged.session.split('.'),tampered=Buffer.from(signature,'base64url');tampered[0]^=1;
  assert.equal((await app.customer(payload+'.'+tampered.toString('base64url'),'profile')).status,401);
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const equivalent=signature.slice(0,-1)+alphabet[alphabet.indexOf(signature.at(-1))+1];
  assert.deepEqual(Buffer.from(equivalent,'base64url'),Buffer.from(signature,'base64url'),'variant changes only unused Base64 bits');
  assert.equal((await app.customer(payload+'.'+equivalent,'profile')).status,401,'noncanonical signatures are rejected');
  for(const suffix of ['.','..junk','.junk','='])assert.equal((await app.customer(logged.session+suffix,'profile')).status,401,'token suffix '+suffix);
  assert.equal((await app.call('/support/api/profile',undefined,'admin')).status,401);
  assert.equal((await app.call('/admin/api/support/tickets',undefined,logged.session)).status,401);
  app.advance(7200);assert.equal((await app.customer(logged.session,'profile')).status,401);
});

test('disabled and expired owners retain support access while replacement and deletion revoke sessions',async t=>{
  const app=setup(t),issued=await app.issue(),logged=await app.login(issued.code);
  await app.admin('licenses/'+issued.id+'/disable',{});
  assert.equal((await app.customer(logged.session,'profile')).body.profile.licenseStatus,'disabled');
  const disabled=await app.login(issued.code);await app.create(disabled.session);
  await app.env.DB.prepare('UPDATE licenses SET expires_at=? WHERE id=?').bind(app.now-1,issued.id).run();
  const expired=await app.login(issued.code);assert.equal((await app.create(expired.session)).type,'question');
  const replaced=await app.admin('licenses/'+issued.id+'/replace',{expiresAt:null});
  assert.equal(replaced.status,200,'session cleanup trigger must not turn successful replacement into 409');
  assert.equal((await app.customer(logged.session,'profile')).status,401);
  assert.equal((await app.call('/support/api/session',{code:issued.code})).status,401);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_sessions WHERE license_id=?').bind(issued.id).first()).n,0);
  const fresh=await app.login(replaced.body.code);await app.create(fresh.session);
  assert.equal((await app.admin('licenses/'+replaced.body.id,undefined,'DELETE')).status,200);
  assert.equal((await app.customer(fresh.session,'tickets')).status,401);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_tickets WHERE license_id=?').bind(replaced.body.id).first()).n,0);
});

test('customer ownership is checked on every ticket path and cannot be overridden by query or body',async t=>{
  const app=setup(t),a=await app.issue({note:'Alice internal'}),b=await app.issue({note:'Bob internal'}),alice=await app.login(a.code),bob=await app.login(b.code);
  const privateTicket=await app.reset(bob.session),mine=await app.create(alice.session,{licenseId:b.id,owner:b.id});
  assert.equal(mine.owner,a.id);
  const list=await app.customer(alice.session,'tickets?licenseId='+b.id);assert.deepEqual(list.body.tickets.map(row=>row.id),[mine.id]);
  assert.ok(!JSON.stringify(list.body).includes('Bob internal'));assert.ok(!JSON.stringify(list.body).includes('Alice internal'));
  for(const action of ['',...['messages','resolve','reopen','reset','withdraw','approve','decline'].map(v=>'/'+v)]){
    const result=await app.customer(alice.session,'tickets/'+privateTicket.id+action,action?{body:'attack',version:privateTicket.version,resetTime:'05:00',licenseId:b.id}:undefined);
    assert.equal(result.status,404,action);
  }
  const asAdmin=await app.supportAdmin('tickets/'+privateTicket.id);assert.equal(asAdmin.body.ticket.note,'Bob internal');assert.equal(asAdmin.body.profile.note,'Bob internal');assert.equal(asAdmin.body.profile.code,undefined);
  assert.equal((await app.customer(bob.session,'tickets/'+privateTicket.id+'/approve',{body:'approve me',version:privateTicket.version})).status,404);
});

test('plain text conversations persist, read counters are independent, and resolve/reopen preserves messages',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  const ticket=await app.create(session,{title:'<img src=x onerror=alert(1)>',body:'<script>private plain text</script>'});
  let list=await app.supportAdmin('tickets?filter=unread');assert.equal(list.body.tickets[0].unread,true);assert.deepEqual(list.body.tickets[0].messages,[]);
  assert.equal((await app.supportAdmin('tickets/'+ticket.id)).body.ticket.messages[0].text,'<script>private plain text</script>');
  assert.equal((await app.supportAdmin('tickets?filter=unread')).body.tickets.length,0);
  const reply=await app.supportAdmin('tickets/'+ticket.id+'/messages',{body:'Reply <b>is plain text</b>'});assert.equal(reply.body.ticket.status,'waiting_customer');
  list=await app.customer(session,'tickets?filter=unread');assert.equal(list.body.tickets[0].unread,true);
  const detail=await app.customer(session,'tickets/'+ticket.id);assert.equal(detail.body.ticket.unread,false);assert.equal(detail.body.ticket.messages.length,2);
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/resolve',{})).body.ticket.status,'resolved');
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/messages',{body:'closed'})).body.error,'ticket_resolved');
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/reopen',{})).body.ticket.status,'waiting_support');
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/messages',{body:'More context'})).body.ticket.messages.length,3);
});

test('reset searches match the requested time while customer searches never use private admin notes',async t=>{
  const app=setup(t),a=await app.issue({note:'Alice private'}),b=await app.issue({note:'Bob private'}),alice=await app.login(a.code),bob=await app.login(b.code);
  const own=await app.reset(alice.session,'04:30'),other=await app.reset(bob.session,'04:30');
  const found=await app.customer(alice.session,'tickets?q=04%3A30');assert.deepEqual(found.body.tickets.map(ticket=>ticket.id),[own.id]);
  assert.equal((await app.customer(alice.session,'tickets?q=Alice%20private')).body.tickets.length,0);
  const admins=await app.supportAdmin('tickets?q=04%3A30');assert.deepEqual(new Set(admins.body.tickets.map(ticket=>ticket.id)),new Set([own.id,other.id]));
  assert.deepEqual((await app.supportAdmin('tickets?q=Bob%20private')).body.tickets.map(ticket=>ticket.id),[other.id]);
});

test('reset approval changes only reset scheduling and respects disabled/expired accounts and current quota',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,ticket=await app.reset(session);
  const oldPeriod=dailyPeriod(await app.license(issued.id),app.now);
  await app.env.DB.prepare(`INSERT INTO license_usage(license_id,total_seconds,active,run_id,sequence,sent_at,binding_version) VALUES(?,1234,0,'run',1,?,1)`).bind(issued.id,app.now).run();
  await app.env.DB.prepare(`INSERT INTO license_daily_periods VALUES(?,?,?,?,?,?,?,?)`).bind(issued.id,oldPeriod.start,oldPeriod.end,0,7200,987,app.now,app.now).run();
  await app.admin('licenses',{action:'set-daily-limit',id:issued.id,dailyLimit:180,resetTime:'00:00'});
  await app.admin('licenses/'+issued.id+'/disable',{});
  await app.env.DB.prepare('UPDATE licenses SET expires_at=? WHERE id=?').bind(app.now-60,issued.id).run();
  const before=await app.license(issued.id),usage=await app.env.DB.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first(),daily=await app.env.DB.prepare('SELECT * FROM license_daily_periods WHERE license_id=?').bind(issued.id).first();
  const approved=await app.supportAdmin('tickets/'+ticket.id+'/approve',{body:'Approved',version:ticket.version,dailyLimit:1440,status:'active',expiresAt:null});assert.equal(approved.status,200,JSON.stringify(approved.body));
  assert.equal(approved.body.ticket.decisionState,'scheduled');assert.equal(approved.body.ticket.status,'waiting_customer');assert.equal(approved.body.ticket.effectiveAt,oldPeriod.end*1000);
  const after=await app.license(issued.id);
  for(const field of ['daily_limit_seconds','status','expires_at','binding_version','device_key','device_hash','first_activated_at'])assert.equal(after[field],before[field],field);
  assert.equal(after.daily_limit_seconds,10800);assert.equal(after.daily_reset_minute,0);assert.equal(after.daily_pending_reset_minute,240);
  assert.deepEqual(await app.env.DB.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(issued.id).first(),usage);
  assert.deepEqual(await app.env.DB.prepare('SELECT * FROM license_daily_periods WHERE license_id=?').bind(issued.id).first(),daily);
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/resolve',{})).body.error,'reset_active');
  const duplicate=await app.supportAdmin('tickets/'+ticket.id+'/approve',{body:'Again',version:ticket.version});assert.equal(duplicate.status,409);
  app.setTime(oldPeriod.end-1);const relog=await app.login(issued.code);assert.equal((await app.customer(relog.session,'profile')).body.profile.reset,'00:00');
  app.advance(1);const applied=await app.customer(relog.session,'tickets/'+ticket.id);assert.equal(applied.body.ticket.decisionState,'applied');assert.equal(applied.body.profile.reset,'04:00');
  const next=dailyPeriod(await app.license(issued.id),app.now);assert.equal(next.start,oldPeriod.end);assert.equal(next.end,oldPeriod.end+4*3600);
  assert.equal((await app.license(issued.id)).status,'disabled');
});

test('concurrent reset submissions create one active request and stale approvals never approve changed requests',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  const requests=await Promise.all([app.customer(session,'tickets',{type:'reset',resetTime:'04:00',body:'First'}),app.customer(session,'tickets',{type:'reset',resetTime:'05:00',body:'Second'})]);
  assert.deepEqual(requests.map(r=>r.status).sort(),[201,409]);
  const first=requests.find(r=>r.status===201).body.ticket;assert.equal(requests.find(r=>r.status===409).body.existingTicketId,first.id);
  const edit=await app.customer(session,'tickets/'+first.id+'/reset',{resetTime:'06:00',body:'Changed reason',version:first.version});assert.equal(edit.status,200);
  assert.equal(edit.body.ticket.id,first.id);assert.equal(edit.body.ticket.requestedReset,'06:00');
  assert.equal((await app.supportAdmin('tickets/'+first.id+'/approve',{body:'Old',version:first.version})).status,409);
  const approvals=await Promise.all([app.supportAdmin('tickets/'+first.id+'/approve',{body:'First approval',version:edit.body.ticket.version}),app.supportAdmin('tickets/'+first.id+'/approve',{body:'Duplicate approval',version:edit.body.ticket.version})]);
  assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409]);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM admin_events WHERE action='support-approve'").first()).n,1);
});

test('scheduled edits supersede atomically, withdrawal cancels scheduling, and declined requests can be resubmitted',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,first=await app.reset(session);
  const approved=(await app.supportAdmin('tickets/'+first.id+'/approve',{body:'Yes',version:first.version})).body.ticket;
  const unchanged=await app.customer(session,'tickets/'+first.id+'/reset',{resetTime:'04:00',body:'Same',version:approved.version});assert.equal(unchanged.body.error,'unchanged_scheduled');
  const replaced=await app.customer(session,'tickets/'+first.id+'/reset',{resetTime:'06:00',body:'New reason',version:approved.version});assert.equal(replaced.status,200,JSON.stringify(replaced.body));
  const second=replaced.body.ticket;assert.notEqual(second.id,first.id);assert.equal(second.decisionState,'pending');assert.equal(replaced.body.profile.pendingReset,null);
  const old=(await app.customer(session,'tickets/'+first.id)).body.ticket;assert.equal(old.decisionState,'superseded');assert.equal(old.supersededBy,second.id);
  assert.equal((await app.customer(session,'tickets/'+second.id+'/withdraw',{version:second.version})).body.ticket.decisionState,'withdrawn');
  const third=await app.reset(session,'07:00');
  const declined=(await app.supportAdmin('tickets/'+third.id+'/decline',{version:third.version,body:'Please explain'})).body.ticket;assert.equal(declined.status,'waiting_customer');
  const explained=(await app.customer(session,'tickets/'+third.id+'/messages',{body:'Additional context'})).body.ticket;assert.equal(explained.status,'waiting_support');
  const resubmit=await app.customer(session,'tickets/'+third.id+'/reset',{version:explained.version,body:'Reapply',resetTime:'08:00'});assert.equal(resubmit.status,200);assert.notEqual(resubmit.body.ticket.id,third.id);
  const fourth=resubmit.body.ticket;
  const final=(await app.supportAdmin('tickets/'+fourth.id+'/approve',{version:fourth.version,body:'Approved'})).body.ticket;
  const canceled=await app.customer(session,'tickets/'+fourth.id+'/withdraw',{version:final.version});assert.equal(canceled.status,200);assert.equal(canceled.body.profile.pendingReset,null);assert.equal(canceled.body.profile.reset,'00:00');assert.equal(canceled.body.profile.limitHours,2);
});

test('direct admin reset edits settle approvals atomically, even if nobody visits support before the old boundary',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,ticket=await app.reset(session);
  const approved=(await app.supportAdmin('tickets/'+ticket.id+'/approve',{version:ticket.version,body:'Approved'})).body.ticket;
  // Editing quota with the same pending clock must preserve the approval.
  await app.admin('licenses',{action:'set-daily-limit',id:issued.id,dailyLimit:180,resetTime:'04:00'});
  assert.equal((await app.env.DB.prepare('SELECT decision_state FROM support_tickets WHERE id=?').bind(ticket.id).first()).decision_state,'scheduled');
  // Cancel the pending reset directly. No support call occurs before midnight.
  await app.admin('licenses',{action:'set-daily-limit',id:issued.id,dailyLimit:240,resetTime:'00:00'});
  app.setTime(approved.effectiveAt/1000+1);
  const next=await app.login(issued.code),detail=await app.customer(next.session,'tickets/'+ticket.id);
  assert.equal(detail.body.ticket.decisionState,'superseded');assert.equal(detail.body.profile.reset,'00:00');assert.equal(detail.body.profile.limitHours,4);
  assert.equal(detail.body.ticket.messages.at(-1).key,'resetSettingsChanged');
});

test('approval retries a concurrent daily settings edit and preserves the latest quota',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,ticket=await app.reset(session);
  app.env.DB.beforeBatch=async statements=>{
    assert.ok(statements[0].sql.includes('UPDATE license_daily_state'));
    await app.env.DB.prepare('UPDATE licenses SET daily_limit_seconds=18000,daily_settings_version=daily_settings_version+1 WHERE id=?').bind(issued.id).run();
    await app.env.DB.prepare('UPDATE license_daily_state SET revision=revision+1 WHERE license_id=?').bind(issued.id).run();
  };
  const result=await app.supportAdmin('tickets/'+ticket.id+'/approve',{body:'Approved',version:ticket.version});assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal((await app.license(issued.id)).daily_limit_seconds,18000);assert.equal(result.body.profile.limitHours,5);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id=?').bind(ticket.id).first()).n,2);
});

test('login/write rate limits survive new sessions and validation bounds UTF-8 bodies, title, reset time, and origins',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  assert.equal((await app.customer(session,'tickets',{type:'question',title:'x'.repeat(161),body:'Valid'})).status,400);
  assert.equal((await app.customer(session,'tickets',{type:'question',title:'Valid',body:'x'.repeat(4001)})).status,400);
  assert.equal((await app.customer(session,'tickets',{type:'reset',resetTime:'24:00',body:'Valid'})).body.error,'invalid_reset_time');
  assert.equal((await app.customer(session,'tickets',{type:'question',title:'Valid',body:'中'.repeat(4000)})).status,201);
  assert.equal((await app.customer(session,'tickets',{type:'question',title:'Valid',body:'x'.repeat(17000)})).status,413);
  assert.equal((await app.customer(session,'tickets',undefined,undefined,{Origin:'https://evil.test'})).status,403);
  assert.equal((await app.customer(session,'tickets',undefined,undefined,{'Sec-Fetch-Site':'cross-site'})).status,403);
  for(let i=0;i<5;i++)await app.create(session);
  const relog=await app.login(issued.code);
  assert.equal((await app.customer(relog.session,'tickets',{type:'question',title:'No more',body:'Create limit follows license'})).status,429);
  app.advance(3601);
  const fresh=await app.login(issued.code),ticket=await app.create(fresh.session);
  for(let i=0;i<29;i++)assert.equal((await app.customer(fresh.session,'tickets/'+ticket.id+'/messages',{body:'Message '+i})).status,200);
  assert.equal((await app.customer(fresh.session,'tickets/'+ticket.id+'/messages',{body:'Too many'})).status,429);
  app.advance(61);
  assert.equal((await app.customer(fresh.session,'tickets/'+ticket.id+'/messages',{body:'Window reset'})).status,200);
  for(let i=0;i<15;i++)await app.call('/support/api/session',{code:'bad code'});
  assert.equal((await app.call('/support/api/session',{code:'bad code'})).status,429);
});

test('logout immediately invalidates replay and scheduled cleanup removes expired support state',async t=>{
  const app=setup(t),issued=await app.issue(),logged=await app.login(issued.code);
  assert.equal((await app.customer(logged.session,'session',undefined,'DELETE')).status,200);
  assert.equal((await app.customer(logged.session,'profile')).status,401);
  await app.login(issued.code);app.advance(86401);await worker.scheduled({},app.env);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_sessions').first()).n,0);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_rate_limits').first()).n,0);
});

test('shared relay egress limits failed codes without blocking valid customers or weakening each code session limit',async t=>{
  const app=setup(t),first=await app.issue(),second=await app.issue(),{relay}=await import('../../edgeone/src/relay.mjs');
  async function entryLogin(code,claimedIp){
    const request=new Request('https://entry.test/support/api/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://entry.test',
      'CF-Connecting-IP':claimedIp,'X-Forwarded-For':claimedIp,'X-Real-IP':claimedIp},body:JSON.stringify({code})});
    const response=await relay(request,{fetchImpl:(url,options)=>{
      // Different public entry clients arrive at the same Worker-visible relay
      // address. Spoofable claimed IPs are not forwarded by the entry.
      assert.equal(options.headers.has('CF-Connecting-IP'),false);
      assert.equal(options.headers.has('X-Forwarded-For'),false);
      const headers=new Headers(options.headers);headers.set('CF-Connecting-IP','192.0.2.250');
      return worker.fetch(new Request(url,{...options,headers}),app.env);
    }});
    return {status:response.status,body:await response.json()};
  }
  for(let n=0;n<15;n++)assert.equal((await entryLogin('invalid','198.51.100.'+n)).status,401);
  assert.equal((await entryLogin('invalid','198.51.100.200')).status,429);
  assert.equal((await entryLogin('TX-'+ 'A'.repeat(40),'203.0.113.1')).status,429,'well-formed unknown codes share the failed-attempt budget');
  assert.equal((await entryLogin(first.code,'203.0.113.2')).status,200,'valid code bypasses another customer failed-attempt bucket');
  assert.equal((await entryLogin(second.code,'203.0.113.3')).status,200,'another valid license also remains available');
  for(let n=1;n<10;n++)assert.equal((await entryLogin(first.code,'203.0.113.4')).status,200);
  assert.equal((await entryLogin(first.code,'203.0.113.5')).status,429,'per-code session cap remains ten per hour');
  assert.equal((await entryLogin(second.code,'203.0.113.6')).status,200,'one code cap does not affect another license');
  app.advance(61);assert.equal((await entryLogin('invalid','203.0.113.7')).status,401,'failed-authentication IP window expires');
  assert.equal((await entryLogin(first.code,'203.0.113.8')).status,429,'minute reset does not clear per-code hourly budget');
});

test('support and device sessions cannot be exchanged, including a correctly signed wrong-purpose support token',async t=>{
  const app=setup(t),issued=await app.issue(),logged=await app.login(issued.code);
  const encoder=new TextEncoder(),key=await crypto.subtle.importKey('raw',encoder.encode(app.env.SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  async function token(claims,domain){const data=Buffer.from(JSON.stringify(claims)).toString('base64url');return data+'.'+Buffer.from(await crypto.subtle.sign('HMAC',key,encoder.encode(domain+data))).toString('base64url');}
  const deviceToken=await token({id:issued.id,device:'fake-device',version:1,exp:app.now+86400},'session:');
  assert.equal((await app.customer(deviceToken,'profile')).status,401);
  const claims=JSON.parse(Buffer.from(logged.session.split('.')[0],'base64url'));
  assert.equal((await app.customer(await token({...claims,purpose:'tokenx-device-v1'},'support-session:v1:'),'profile')).status,401);
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const result=await app.call('/v1/challenge',{purpose:'renew',session:logged.session,publicKey:await crypto.subtle.exportKey('jwk',pair.publicKey)});
  assert.equal(result.body.error,'invalid_session');
  // Legacy licenses without a recoverable admin code can still authenticate.
  await app.env.DB.prepare('UPDATE licenses SET code_ciphertext=NULL WHERE id=?').bind(issued.id).run();
  assert.equal((await app.login(issued.code)).profile.code,issued.code);
});

test('full reset conversations reserve room for a decision and remain withdrawable',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,ticket=await app.reset(session);
  await app.env.DB.prepare('UPDATE support_tickets SET message_count=498 WHERE id=?').bind(ticket.id).run();
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/messages',{body:'No room'})).body.error,'message_limit');
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/reset',{version:ticket.version,resetTime:'05:00',body:'Edit'})).body.error,'message_limit');
  const approved=await app.supportAdmin('tickets/'+ticket.id+'/approve',{version:ticket.version,body:'Approved'});assert.equal(approved.status,200);assert.equal(approved.body.ticket.messageCount,499);
  const withdrawn=await app.customer(session,'tickets/'+ticket.id+'/withdraw',{version:approved.body.ticket.version});assert.equal(withdrawn.status,200);assert.equal(withdrawn.body.ticket.messageCount,500);
  const reapplied=await app.customer(session,'tickets/'+ticket.id+'/reset',{version:withdrawn.body.ticket.version,body:'Fresh request',resetTime:'06:00'});assert.equal(reapplied.status,200);assert.notEqual(reapplied.body.ticket.id,ticket.id);
  // Defensive handling of legacy/imported full active tickets still permits exit.
  await app.env.DB.prepare('UPDATE support_tickets SET message_count=500 WHERE id=?').bind(reapplied.body.ticket.id).run();
  const exit=await app.customer(session,'tickets/'+reapplied.body.ticket.id+'/withdraw',{version:reapplied.body.ticket.version});assert.equal(exit.status,200);assert.equal(exit.body.ticket.decisionState,'withdrawn');
});

test('resubmission racing a new reset returns a conflict without partial writes or unique-index errors',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session,ticket=await app.reset(session);
  const declined=(await app.supportAdmin('tickets/'+ticket.id+'/decline',{version:ticket.version,body:'Not now'})).body.ticket;
  let winner;
  app.env.DB.beforeBatch=async()=>{winner=await app.reset(session,'05:00');};
  const raced=await app.customer(session,'tickets/'+ticket.id+'/reset',{version:declined.version,body:'Reapply',resetTime:'06:00'});
  assert.equal(raced.status,409);assert.equal(raced.body.error,'reset_conflict');assert.equal(raced.body.existingTicketId,winner.id);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE license_id=? AND decision_state='pending'").bind(issued.id).first()).n,1);
  assert.equal((await app.env.DB.prepare('SELECT version FROM support_tickets WHERE id=?').bind(ticket.id).first()).version,declined.version);
});

test('withdraw and resubmit cannot bypass the per-license ticket creation limit',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  let current=await app.reset(session);
  for(let n=0;n<6;n++){
    const withdrawn=await app.customer(session,'tickets/'+current.id+'/withdraw',{version:current.version});assert.equal(withdrawn.status,200);
    const next=await app.customer(session,'tickets/'+current.id+'/reset',{version:withdrawn.body.ticket.version,resetTime:'04:00',body:'Try again'});
    if(n===5)assert.equal(next.status,429);
    else{assert.equal(next.status,200);current=next.body.ticket;}
  }
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_tickets WHERE license_id=?').bind(issued.id).first()).n,6);
});

test('future scheduled tickets cannot starve settlement of later due approvals',async t=>{
  const app=setup(t);
  for(let n=0;n<101;n++){
    const id=crypto.randomUUID(),ticket='TXS-'+crypto.randomUUID(),effective=app.now+(n===100?-10:3600);
    app.db.prepare(`INSERT INTO licenses(id,code_digest,prefix,source_id,created_at,daily_pending_reset_minute,daily_reset_effective_at) VALUES(?,?,'TX-test','default',?,240,?)`).run(id,crypto.randomUUID(),app.now,effective);
    app.db.prepare(`INSERT INTO support_tickets(id,license_id,type,decision_state,current_reset_minute,requested_reset_minute,effective_at,operation_id,created_at,updated_at)
      VALUES(?,?,'reset','scheduled',0,240,?,'test',?,?)`).run(ticket,id,effective,app.now,app.now);
  }
  assert.equal((await app.supportAdmin('tickets')).status,200);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE decision_state='applied'").first()).n,1);
  assert.equal((await app.env.DB.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE decision_state='scheduled'").first()).n,100);
});

test('replacing a license between customer authorization and commit cannot create a ticket',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  app.env.DB.beforeBatch=async()=>{assert.equal((await app.admin('licenses/'+issued.id+'/replace',{})).status,200);};
  const result=await app.customer(session,'tickets',{type:'question',title:'Stale request',body:'The code was replaced while this was in flight'});
  assert.equal(result.status,409);
  assert.equal((await app.env.DB.prepare('SELECT COUNT(*) AS n FROM support_tickets WHERE license_id=?').bind(issued.id).first()).n,0);
  assert.equal((await app.customer(session,'profile')).status,401);
});

test('slow request bodies use the current reset boundary and cannot extend an expired support session',async t=>{
  const app=setup(t),issued=await app.issue(),logged=await app.login(issued.code),ticket=await app.reset(logged.session);
  const oldBoundary=dailyPeriod(await app.license(issued.id),app.now).end;
  function delayedRequest(path,body,token,readAt){
    const request=new Request('https://service.test'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token}});
    let read=false;
    Object.defineProperty(request,'body',{value:{getReader(){return {async read(){if(read)return {done:true};read=true;app.setTime(readAt);return {done:false,value:new TextEncoder().encode(JSON.stringify(body))};}};}}});
    return request;
  }
  const approved=await worker.fetch(delayedRequest('/admin/api/support/tickets/'+ticket.id+'/approve',{version:ticket.version,body:'Approved'},app.env.ADMIN_SECRET,oldBoundary+1),app.env);
  assert.equal(approved.status,200);assert.equal((await approved.json()).ticket.effectiveAt,(oldBoundary+86400)*1000);
  const fresh=await app.login(issued.code);
  const expired=await worker.fetch(delayedRequest('/support/api/tickets',{type:'question',title:'Slow',body:'Delayed input'},fresh.session,fresh.expiresAt),app.env);
  assert.equal(expired.status,401);assert.equal((await expired.json()).error,'invalid_session');
});

test('email is opt-in and all successful customer actions enqueue one guarded event with its own message snapshot',async t=>{
  const app=setup(t),issued=await app.issue({note:'Alice ghp_doNotMailThis'}),session=(await app.login(issued.code)).session;
  await app.create(session);assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n,0);
  app.env.SUPPORT_EMAIL_ENABLED='1';
  const question=await app.create(session,{title:'DO NOT MAIL TITLE',body:'DO NOT MAIL BODY',to:'attacker@example.com'});
  await app.customer(session,'tickets/'+question.id+'/messages',{body:'PRIVATE REPLY',to:'attacker@example.com'});
  await app.customer(session,'tickets/'+question.id+'/resolve',{});await app.customer(session,'tickets/'+question.id+'/reopen',{});
  await app.supportAdmin('tickets/'+question.id+'/messages',{body:'Administrator reply'});
  await app.supportAdmin('tickets/'+question.id+'/resolve',{});await app.supportAdmin('tickets/'+question.id+'/reopen',{});
  let reset=await app.reset(session,'04:00');
  reset=(await app.customer(session,'tickets/'+reset.id+'/reset',{version:reset.version,body:'PRIVATE REASON',resetTime:'05:00'})).body.ticket;
  reset=(await app.customer(session,'tickets/'+reset.id+'/withdraw',{version:reset.version})).body.ticket;
  reset=(await app.customer(session,'tickets/'+reset.id+'/reset',{version:reset.version,body:'PRIVATE REAPPLY',resetTime:'06:00'})).body.ticket;
  reset=(await app.supportAdmin('tickets/'+reset.id+'/approve',{version:reset.version,body:'Approved'})).body.ticket;
  const oldId=reset.id;
  reset=(await app.customer(session,'tickets/'+reset.id+'/reset',{version:reset.version,body:'PRIVATE REPLACEMENT',resetTime:'07:00'})).body.ticket;
  assert.notEqual(reset.id,oldId);
  const feedback=await app.create(session,{type:'feedback'});assert.equal(feedback.type,'feedback');
  await app.drain();
  const rows=(await app.env.DB.prepare('SELECT * FROM support_email_outbox ORDER BY rowid').all()).results;
  assert.deepEqual(rows.map(r=>r.event),['created','reply','resolve','reopen','created','reset','withdraw','resubmit','resubmit','created']);
  assert.deepEqual(rows.map(r=>r.ticket_type),['question','question','question','question','reset','reset','reset','reset','reset','feedback']);
  assert.equal(rows[8].ticket_id,reset.id);assert.equal(rows.length,new Set(rows.map(r=>r.id)).size);
  for(const row of rows){assert.equal(row.state,'pending');assert.equal(row.attempts,0);assert.equal(row.customer_note,'Alice [redacted]');}
  assert.deepEqual([rows[0],rows[1],rows[5],rows[7],rows[8]].map(r=>r.message_content),['DO NOT MAIL BODY','PRIVATE REPLY','PRIVATE REASON','PRIVATE REAPPLY','PRIVATE REPLACEMENT']);
  assert.deepEqual([rows[2],rows[3],rows[6]].map(r=>r.message_content),['The customer marked the ticket as resolved.','The customer reopened the ticket.','The customer withdrew the reset time request.']);
  const stored=JSON.stringify(rows);
  for(const secret of ['DO NOT MAIL TITLE','ghp_doNotMailThis',issued.code,session,app.env.ADMIN_SECRET,'attacker@example.com'])assert.ok(!stored.includes(secret),secret);
});

test('email enqueue follows the same CAS, including losing reset races and replaced licenses',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;app.env.SUPPORT_EMAIL_ENABLED='1';
  const results=await Promise.all([app.customer(session,'tickets',{type:'reset',resetTime:'04:00',body:'First'}),
    app.customer(session,'tickets',{type:'reset',resetTime:'05:00',body:'Second'})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);await app.drain();
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n,1);
  const ticket=results.find(r=>r.status===201).body.ticket;
  const changed=await app.customer(session,'tickets/'+ticket.id+'/reset',{version:ticket.version,resetTime:'06:00',body:'Edit'});assert.equal(changed.status,200);
  assert.equal((await app.customer(session,'tickets/'+ticket.id+'/withdraw',{version:ticket.version})).status,409);await app.drain();
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n,2);
  app.env.DB.beforeBatch=async()=>{assert.equal((await app.admin('licenses/'+issued.id+'/replace',{})).status,200);};
  assert.equal((await app.customer(session,'tickets',{type:'question',title:'Stale',body:'Stale'})).status,409);await app.drain();
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_email_outbox').first()).n,2);
});

test('a failing email provider cannot fail the successful customer API response',async t=>{
  const app=setup(t),issued=await app.issue(),session=(await app.login(issued.code)).session;
  Object.assign(app.env,{SUPPORT_EMAIL_ENABLED:'1',SUPPORT_EMAIL_FROM:'support@notify.example.com',RESEND_API_KEY:'re_fake'});let calls=0;
  t.mock.method(globalThis,'fetch',async(url)=>{assert.equal(url,'https://api.resend.com/emails');calls++;return new Response('private provider failure',{status:401});});
  const response=await app.customer(session,'tickets',{type:'question',title:'Help',body:'PRIVATE CUSTOMER BODY'});assert.equal(response.status,201);
  await app.drain();assert.equal(calls,1);
  const row=await app.env.DB.prepare('SELECT * FROM support_email_outbox').first();assert.equal(row.state,'pending');assert.equal(row.last_error,'provider_rejected');
  assert.equal((await app.customer(session,'tickets/'+response.body.ticket.id)).body.ticket.messages[0].text,'PRIVATE CUSTOMER BODY');
});

test('the five-minute retry cron leaves hourly support cleanup at its original cadence',async t=>{
  const app=setup(t),issued=await app.issue();await app.login(issued.code);app.advance(86401);
  await worker.scheduled({cron:'*/5 * * * *'},app.env);
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_sessions').first()).n,1);
  await worker.scheduled({cron:'17 * * * *'},app.env);
  assert.equal((await app.env.DB.prepare('SELECT count(*) AS n FROM support_sessions').first()).n,0);
});

test('Support exposes total assigned credits without a daily reset and prevents new credit reset requests',async t=>{
  const app=setup(t),issued=await app.issue({quotaMode:'credits',dailyLimit:null,creditLimit:250.25}),logged=await app.login(issued.code);
  assert.equal(logged.profile.quotaMode,'credits');assert.equal(logged.profile.creditLimit,250.25);assert.equal(logged.profile.limitHours,null);
  assert.equal(logged.profile.resetAvailable,false);assert.equal(logged.profile.reset,null);assert.equal(logged.profile.pendingReset,null);
  assert.equal('dailyCreditLimit' in logged.profile,false);
  const before=await app.license(issued.id);
  const rejected=await app.customer(logged.session,'tickets',{type:'reset',resetTime:'04:00',body:'Change reset'});
  assert.equal(rejected.status,409);assert.equal(rejected.body.error,'reset_not_available');
  assert.deepEqual(await app.license(issued.id),before);
  const time=await app.issue(),timeLogin=await app.login(time.code),ticket=await app.reset(timeLogin.session,'04:00');
  await app.admin('licenses',{action:'set-daily-limit',id:time.id,quotaMode:'credits',dailyLimit:null,creditLimit:400});
  const approval=await app.supportAdmin('tickets/'+ticket.id+'/approve',{body:'Approved',version:ticket.version});
  assert.equal(approval.status,409);assert.equal(approval.body.error,'reset_not_available');
  const declined=await app.supportAdmin('tickets/'+ticket.id+'/decline',{body:'This account now uses total credits.',version:ticket.version});
  assert.equal(declined.status,200);assert.equal(declined.body.profile.creditLimit,400);
  const after=await app.license(time.id);assert.equal(after.credit_limit_microcredits,400000000);assert.equal(after.daily_limit_seconds,null);
});
