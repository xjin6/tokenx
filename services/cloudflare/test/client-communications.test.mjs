import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash,createHmac,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import worker from '../src/worker.js';
import {verifyRelease,publishRelease,latestRelease} from '../src/client-releases.js';

function setup(t){
  const db=new DatabaseSync(':memory:');
  for(const file of readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  t.after(()=>db.close());
  function prepare(sql,args=[]){return {sql,bind(...next){return prepare(sql,next);},
    async first(){return db.prepare(sql).get(...args)||null;},async all(){if(DB.beforeAll){const run=DB.beforeAll;DB.beforeAll=null;await run(sql);}return {results:db.prepare(sql).all(...args)};},
    async run(){if(DB.beforeRun){const run=DB.beforeRun;DB.beforeRun=null;await run(sql);}return this.runSync();},
    runSync(){const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:Number(db.prepare('SELECT total_changes() AS n').get().n-before)}};}};}
  const DB={prepare,async batch(statements){db.exec('BEGIN');try{const out=statements.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(error){db.exec('ROLLBACK');throw error;}}};
  let milliseconds=Date.parse('2026-10-21T14:00:00+08:00');t.mock.method(Date,'now',()=>milliseconds);
  const env={DB,ADMIN_SECRET:'admin-test-'.repeat(4),LICENSE_SECRET:'license-test-'.repeat(4),SESSION_SECRET:'session-test-'.repeat(4),COPILOT_GITHUB_TOKEN:'test-upstream-never-requested'};
  t.mock.method(globalThis,'fetch',()=>{assert.fail('Control-plane communications must not contact model upstreams');});
  async function call(path,body,admin=false,method=body===undefined?'GET':'POST',headers={}){
    const r=await worker.fetch(new Request('https://service.test'+path,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{});
    return {status:r.status,body:method==='HEAD'?null:await r.json()};
  }
  async function issue(note='Private customer note'){
    const r=await call('/admin/api/licenses',{note,dailyLimit:120,resetTime:'00:00',deviceLimit:2},true);assert.equal(r.status,201,JSON.stringify(r.body));return r.body.codes[0];
  }
  function device(licenseId){
    const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),exported=pair.publicKey.export({format:'jwk'});
    const key={kty:'EC',crv:'P-256',x:exported.x,y:exported.y};
    const hash=createHash('sha256').update(JSON.stringify(key)).digest('base64url');
    db.prepare('INSERT INTO license_devices(license_id,device_hash,device_key,created_at) VALUES(?,?,?,?)').run(licenseId,hash,JSON.stringify(key),milliseconds/1000);
    const claims=Buffer.from(JSON.stringify({id:licenseId,device:hash,version:1,exp:milliseconds/1000+90*86400})).toString('base64url');
    const session=claims+'.'+createHmac('sha256',env.SESSION_SECRET).update('session:'+claims).digest('base64url');
    return {hash,session,privateKey:pair.privateKey,licenseId};
  }
  function proof(device,fields={}){
    const message=JSON.stringify({domain:'tokenx-client-inbox-v1',session:device.session,action:'list',sentAt:milliseconds/1000,requestId:randomUUID(),...fields});
    return {message,signature:sign('sha256',Buffer.from(message),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
  }
  const inbox=(device,fields)=>call('/v1/inbox',proof(device,fields));
  async function send(licenseId,fields={}){return call('/admin/api/support/outbound',{licenseId,title:'A support message',body:'Hello from support',requestId:randomUUID(),...fields},true);}
  return {db,env,call,issue,device,proof,inbox,send,get now(){return milliseconds/1000;},advance(seconds){milliseconds+=seconds*1000;}};
}

test('administrator outbound starts a normal thread and idempotent replies reach the client inbox',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id),requestId=randomUUID();
  const content='<script>plain text 原文</script>',first=await app.send(a.id,{requestId,title:'Plan information',body:content});
  assert.equal(first.status,201,JSON.stringify(first.body));assert.equal(first.body.ticketId,'TXS-'+requestId);
  assert.equal(first.body.ticket.status,'waiting_customer');assert.equal(first.body.ticket.messages[0].from,'admin');
  assert.equal(first.body.ticket.messages[0].text,content);assert.equal(first.body.profile.note,'Private customer note');
  const retry=await app.send(a.id,{requestId,title:'Plan information',body:content});
  assert.equal(retry.status,200);assert.equal(retry.body.duplicate,true);
  assert.equal((await app.send(a.id,{requestId,title:'Plan information',body:'changed'})).body.error,'request_conflict');
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM client_messages').get().n,1);
  const reply=await app.call('/admin/api/support/tickets/'+first.body.ticketId+'/messages',{body:'A follow-up'},true);
  assert.equal(reply.status,200);assert.equal(reply.body.ticket.messages.length,2);
  const feed=await app.inbox(device);assert.equal(feed.status,200);assert.equal(feed.body.unreadCount,2);
  assert.deepEqual(feed.body.messages.map(m=>m.body),['A follow-up',content]);
  for(const forbidden of ['Private customer note',a.code,'device_key','SESSION_SECRET','copilotToken'])assert.ok(!JSON.stringify(feed.body).includes(forbidden),forbidden);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM license_usage').get().n,0);
});

test('recipient search and outbound require administrator identity and reject replaced targets',async t=>{
  const app=setup(t),a=await app.issue('Alice secret remark'),b=await app.issue('Bob remark');
  assert.equal((await app.call('/admin/api/support/recipients')).status,401);
  assert.equal((await app.call('/admin/api/support/outbound',{licenseId:a.id,title:'x',body:'x',requestId:randomUUID()})).status,401);
  const denied=await app.call('/admin/api/support/outbound',{licenseId:a.id,title:'x',body:'x',requestId:randomUUID()},true,'POST',{Origin:'https://other.test'});assert.equal(denied.status,403);
  const rows=await app.call('/admin/api/support/recipients?q=alice',undefined,true);assert.equal(rows.body.recipients.length,1);assert.equal(rows.body.recipients[0].id,a.id);
  assert.ok(!JSON.stringify(rows.body).includes(a.code));
  app.db.prepare("UPDATE licenses SET status='replaced' WHERE id=?").run(a.id);
  assert.equal((await app.send(a.id)).status,404);
  assert.deepEqual((await app.call('/admin/api/support/recipients',undefined,true)).body.recipients.map(r=>r.id),[b.id]);
  assert.equal((await app.call('/admin/api/support/recipients?offset=-1',undefined,true)).status,400);
});

test('device proofs isolate recipients and read state is independent across bound devices',async t=>{
  const app=setup(t),a=await app.issue(),b=await app.issue('Other private name'),one=app.device(a.id),two=app.device(a.id),other=app.device(b.id);
  await app.send(a.id);await app.send(b.id,{body:'Only Bob'});
  const feed=await app.inbox(one),id=feed.body.messages[0].id;
  assert.equal(feed.body.messages.length,1);assert.equal((await app.inbox(other)).body.messages[0].body,'Only Bob');
  assert.equal((await app.inbox(one,{action:'read',ids:[id]})).body.unreadCount,0);
  const readAt=(await app.inbox(one)).body.messages[0].readAt;app.advance(5);
  await app.inbox(one,{action:'read',ids:[id]});assert.equal((await app.inbox(one)).body.messages[0].readAt,readAt);
  assert.equal((await app.inbox(two)).body.unreadCount,1);
  assert.equal((await app.inbox(other,{action:'read',ids:[id]})).status,404);
  const forged=app.proof(one);forged.signature=app.proof(two).signature;
  assert.equal((await app.call('/v1/inbox',forged)).body.error,'invalid_device_proof');
  assert.equal((await app.inbox(one,{sentAt:app.now-301})).body.error,'inbox_request_expired');
  assert.equal((await app.inbox(one,{ids:[id]})).body.error,'invalid_inbox_request');
  assert.equal((await app.inbox(one,{action:'read',ids:[id,id]})).body.error,'invalid_inbox_request');
});

test('support delivery remains available when paused by plan status but is revoked with identity',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id);await app.send(a.id);
  app.db.prepare("UPDATE licenses SET status='disabled',expires_at=? WHERE id=?").run(app.now-1,a.id);
  assert.equal((await app.inbox(device)).body.messages.length,1);
  app.db.prepare('UPDATE licenses SET binding_version=binding_version+1 WHERE id=?').run(a.id);
  assert.equal((await app.inbox(device)).status,403);
  app.db.prepare('UPDATE licenses SET binding_version=1 WHERE id=?').run(a.id);
  app.db.prepare('DELETE FROM license_devices WHERE license_id=? AND device_hash=?').run(a.id,device.hash);
  assert.equal((await app.inbox(device)).status,403);
});

test('inbox pagination is stable and fetching never marks a message read',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id),sent=await app.send(a.id),ticket=sent.body.ticketId;
  for(let i=2;i<=55;i++)app.db.prepare("INSERT INTO support_messages(ticket_id,ordinal,sender,body,created_at) VALUES(?,?,'admin',?,?)").run(ticket,i,'message '+i,app.now);
  app.db.prepare("INSERT INTO support_messages(ticket_id,ordinal,sender,body,created_at) VALUES(?,56,'customer','not delivered',?)").run(ticket,app.now);
  const first=await app.inbox(device),next=await app.inbox(device,{before:first.body.nextBefore});
  assert.equal(first.body.messages.length,50);assert.equal(next.body.messages.length,5);assert.equal(next.body.nextBefore,null);
  assert.equal(new Set([...first.body.messages,...next.body.messages].map(m=>m.id)).size,55);
  assert.equal(first.body.unreadCount,55);assert.equal(next.body.unreadCount,55);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM client_message_reads').get().n,0);
  app.db.prepare('DELETE FROM licenses WHERE id=?').run(a.id);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM client_messages').get().n,0);
  assert.equal((await app.inbox(device)).status,403);
});

test('inbox polling is read-only while read acknowledgements retain their durable limit',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id);await app.send(a.id);
  for(let i=0;i<125;i++)assert.equal((await app.inbox(device)).status,200);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM support_rate_limits WHERE key LIKE 'inbox:%'").get().n,0);
  const id=(await app.inbox(device)).body.messages[0].id;
  for(let i=0;i<120;i++)assert.equal((await app.inbox(device,{action:'read',ids:[id]})).status,200);
  const limit=app.db.prepare("SELECT key,count FROM support_rate_limits WHERE key LIKE 'inbox:%'").get();
  assert.equal(limit.key,'inbox:'+a.id+':'+device.hash);assert.equal(limit.count,120);
  const denied=await app.inbox(device,{action:'read',ids:[id]});
  assert.equal(denied.status,429);assert.equal(denied.body.error,'retry_later');
  assert.equal((await app.inbox(device)).status,200,'list polling must remain available after the write limit');
});

test('binding change between proof verification and read snapshot cannot leak inbox data',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id);await app.send(a.id);
  app.env.DB.beforeAll=()=>app.db.prepare('UPDATE licenses SET binding_version=binding_version+1 WHERE id=?').run(a.id);
  assert.equal((await app.inbox(device)).body.error,'authorization_changed');
});

test('a concurrent binding change cannot acknowledge a message on the old device',async t=>{
  const app=setup(t),a=await app.issue(),device=app.device(a.id);await app.send(a.id);
  const id=(await app.inbox(device)).body.messages[0].id;
  const hook=sql=>{
    if(sql.startsWith('INSERT INTO client_message_reads'))app.db.prepare('UPDATE licenses SET binding_version=binding_version+1 WHERE id=?').run(a.id);
    else app.env.DB.beforeRun=hook;
  };
  app.env.DB.beforeRun=hook;
  assert.equal((await app.inbox(device,{action:'read',ids:[id]})).body.error,'authorization_changed');
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM client_message_reads').get().n,0);
});

test('delivery trigger failure rolls the outbound thread and message back atomically',async t=>{
  const app=setup(t),a=await app.issue(),requestId=randomUUID();
  app.db.exec("CREATE TRIGGER fail_delivery BEFORE INSERT ON client_messages BEGIN SELECT RAISE(ABORT,'test delivery failure'); END;");
  assert.equal((await app.send(a.id,{requestId})).status,503);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM support_tickets').get().n,0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM support_messages').get().n,0);
  app.db.exec('DROP TRIGGER fail_delivery');
  assert.equal((await app.send(a.id,{requestId})).status,201);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM client_messages').get().n,1);
});

test('communications migration preserves conversations without backfilling old notifications',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const migrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort();
  for(const name of migrations.filter(name=>name<'0017'))db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const id=randomUUID(),ticket='TXS-'+randomUUID();
  db.prepare('INSERT INTO licenses(id,code_digest,prefix,note,created_at,source_id) VALUES(?,?,?,?,?,?)').run(id,'test-digest','TX-TEST','private',1,'default');
  db.prepare("INSERT INTO support_tickets(id,license_id,type,title,operation_id,message_count,created_at,updated_at) VALUES(?,?,'question','Old conversation','test',1,1,1)").run(ticket,id);
  db.prepare("INSERT INTO support_messages(ticket_id,ordinal,sender,body,created_at) VALUES(?,1,'admin','Old reply',1)").run(ticket);
  db.exec(readFileSync(new URL('../migrations/0017_client_communications.sql',import.meta.url),'utf8'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM support_messages').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_messages').get().n,0);
  db.prepare("INSERT INTO support_messages(ticket_id,ordinal,sender,body,created_at) VALUES(?,2,'admin','New reply',2)").run(ticket);
  assert.equal(db.prepare('SELECT body FROM client_messages').get().body,'New reply');
});

function signing(){
  const pair=generateKeyPairSync('ed25519'),keys={test:pair.publicKey.export({type:'spki',format:'pem'})};
  const manifest=(changes={})=>({schema:1,channel:'stable',version:'2.3.0',publishedAt:Math.floor(Date.now()/1000),notes:'Release notes 原文',artifacts:{'win32-x64':{url:'https://downloads.example.test/tokenx.exe',sha256:'a'.repeat(64),size:1024,format:'exe'}},...changes});
  const envelope=value=>{const payload=Buffer.from(JSON.stringify(value));return {keyId:'test',payload:payload.toString('base64url'),signature:sign(null,payload,pair.privateKey).toString('base64url')};};
  return {keys,manifest,envelope};
}

test('release publication verifies signatures, freezes published fields and never downgrades the public feed',async t=>{
  const app=setup(t),{keys,manifest,envelope}=signing(),first=envelope(manifest());
  assert.deepEqual(await latestRelease(app.env,keys),{release:null});
  assert.equal((await app.call('/v1/releases/latest')).status,200);assert.equal((await app.call('/v1/releases/latest')).body.release,null);
  assert.equal((await app.call('/admin/api/releases',{release:first})).status,401);
  assert.equal((await publishRelease(app.env,first,keys)).duplicate,false);
  assert.equal((await publishRelease(app.env,first,keys)).duplicate,true);
  await assert.rejects(publishRelease(app.env,envelope(manifest({notes:'changed'})),keys),e=>e.code==='release_version_conflict');
  await assert.rejects(publishRelease(app.env,envelope(manifest({version:'2.2.9'})),keys),e=>e.code==='release_downgrade');
  const newer=envelope(manifest({version:'2.10.0'}));await publishRelease(app.env,newer,keys);
  assert.deepEqual((await latestRelease(app.env,keys)).release,newer);
  assert.deepEqual((await publishRelease(app.env,first,keys)).release,newer);
});

test('a later platform can extend the latest signed release without changing the existing artifact',async t=>{
  const app=setup(t),{keys,manifest,envelope}=signing(),original=manifest(),first=envelope(original);
  await publishRelease(app.env,first,keys);
  const extended=structuredClone(original);extended.artifacts['darwin-universal']={url:'https://downloads.example.test/tokenx-mac.zip',sha256:'b'.repeat(64),size:2048,format:'zip'};
  const signed=envelope(extended),published=await publishRelease(app.env,signed,keys);
  assert.equal(published.platformAdded,true);assert.equal(published.duplicate,false);
  assert.deepEqual((await verifyRelease((await latestRelease(app.env,keys)).release,keys)).manifest.artifacts['win32-x64'],original.artifacts['win32-x64']);
  assert.equal((await publishRelease(app.env,signed,keys)).duplicate,true);
  await assert.rejects(publishRelease(app.env,first,keys),e=>e.code==='release_version_conflict','an older manifest must not remove the added platform');
});

test('adding a platform cannot alter release notes, time, key identity or any published artifact field',async t=>{
  const app=setup(t),{keys,manifest,envelope}=signing(),original=manifest(),first=envelope(original);
  await publishRelease(app.env,first,keys);
  const extended=()=>({...structuredClone(original),artifacts:{...structuredClone(original.artifacts),'darwin-universal':{url:'https://downloads.example.test/mac.zip',sha256:'b'.repeat(64),size:2048,format:'zip'}}});
  for(const field of ['url','sha256','size']){const value=extended();value.artifacts['win32-x64'][field]={url:'https://downloads.example.test/other.exe',sha256:'c'.repeat(64),size:2049}[field];await assert.rejects(publishRelease(app.env,envelope(value),keys),e=>e.code==='release_version_conflict');}
  for(const fields of [{notes:'replacement notes'},{publishedAt:original.publishedAt-1}])await assert.rejects(publishRelease(app.env,envelope({...extended(),...fields}),keys),e=>e.code==='release_version_conflict');
  const pair=generateKeyPairSync('ed25519'),value=extended(),payload=Buffer.from(JSON.stringify(value));
  const other={keyId:'other',payload:payload.toString('base64url'),signature:sign(null,payload,pair.privateKey).toString('base64url')};
  await assert.rejects(publishRelease(app.env,other,{...keys,other:pair.publicKey.export({type:'spki',format:'pem'})}),e=>e.code==='release_version_conflict');
  assert.deepEqual((await latestRelease(app.env,keys)).release,first);
});

test('platform supplements cannot rewrite older releases after a newer version is published',async t=>{
  const app=setup(t),{keys,manifest,envelope}=signing(),old=manifest();await publishRelease(app.env,envelope(old),keys);
  const newer=envelope(manifest({version:'2.3.1'}));await publishRelease(app.env,newer,keys);
  old.artifacts['darwin-universal']={url:'https://downloads.example.test/mac.zip',sha256:'b'.repeat(64),size:2048,format:'zip'};
  await assert.rejects(publishRelease(app.env,envelope(old),keys),e=>e.code==='release_version_conflict');
  assert.deepEqual((await latestRelease(app.env,keys)).release,newer);
});

test('simultaneous identical platform supplements are idempotent',async t=>{
  const app=setup(t),{keys,manifest,envelope}=signing(),value=manifest();await publishRelease(app.env,envelope(value),keys);
  value.artifacts['darwin-universal']={url:'https://downloads.example.test/mac.zip',sha256:'b'.repeat(64),size:2048,format:'zip'};
  const signed=envelope(value),results=await Promise.all([publishRelease(app.env,signed,keys),publishRelease(app.env,signed,keys)]);
  assert.equal(results.filter(r=>!r.duplicate).length,1);assert.deepEqual((await latestRelease(app.env,keys)).release,signed);
});

test('release verification rejects tampering, private targets, unknown platforms and invalid sizes',async t=>{
  setup(t);const {keys,manifest,envelope}=signing(),good=envelope(manifest());
  assert.equal((await verifyRelease(good,keys)).manifest.version,'2.3.0');
  await assert.rejects(verifyRelease({...good,keyId:'unknown'},keys),e=>e.code==='untrusted_release_key');
  await assert.rejects(verifyRelease({...good,payload:envelope(manifest({notes:'tampered'})).payload},keys),e=>e.code==='invalid_release_signature');
  for(const url of ['http://downloads.example.test/a','https://user:pass@example.test/a','https://127.0.0.1/a','https://[::1]/a','https://localhost/a','https://a.local/a','https://example.test/a#hash']){
    const value=manifest();value.artifacts['win32-x64'].url=url;
    await assert.rejects(verifyRelease(envelope(value),keys),e=>e.code==='invalid_release',url);
  }
  for(const changes of [{size:512*1024*1024+1},{size:0},{format:'zip'},{sha256:'no'}]){
    const value=manifest();Object.assign(value.artifacts['win32-x64'],changes);
    await assert.rejects(verifyRelease(envelope(value),keys),e=>e.code==='invalid_release');
  }
  for(const changes of [{version:'2.03.0'},{version:'2.3.0-beta'},{channel:'beta'},{publishedAt:Math.floor(Date.now()/1000)+301},{artifacts:{}},{notes:'x'.repeat(8001)}]){
    await assert.rejects(verifyRelease(envelope(manifest(changes)),keys),e=>e.code==='invalid_release');
  }
});
