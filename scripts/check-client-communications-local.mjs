// Isolated workerd/D1/Tencent relay + actual desktop inbox/updater classes.
// Synthetic identities and signing keys only; no app launch, real key or network.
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
const {ensureToolDependencies}=require('./tool-dependencies');
const toolDir=process.env.TOKENX_LOCAL_TOOL_CACHE||(await ensureToolDependencies('cloudflare')).directory;
const tools=createRequire(path.join(toolDir,'package.json')),{Miniflare,convertV4MiniflareOptions}=tools('miniflare'),esbuild=tools('esbuild');
const {ClientInbox}=require('../src/client-inbox'),{AppUpdater}=require('../src/app-updater');
const signing=crypto.generateKeyPairSync('ed25519'),releaseKeys={local:signing.publicKey.export({type:'spki',format:'pem'})};
const built=await esbuild.build({entryPoints:[path.join(root,'services/cloudflare/src/worker.js')],bundle:true,write:false,format:'esm',platform:'browser',plugins:[{name:'test-only-release-key',setup(b){b.onLoad({filter:/update-config\.json$/},()=>({contents:JSON.stringify({schema:1,keys:releaseKeys}),loader:'json'}));}}]});
const secrets={ADMIN_SECRET:'local-admin-'.repeat(5),LICENSE_SECRET:'local-license-'.repeat(5),SESSION_SECRET:'local-session-'.repeat(5),COPILOT_GITHUB_TOKEN:'synthetic-never-used'};
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'client-comms-local',script:built.outputFiles[0].text,modules:true,compatibilityDate:'2026-09-28',bindings:secrets,d1Databases:{DB:'isolated-client-comms'},outboundService:()=>{throw Error('No external network is allowed in this check');}}]}));
const temp=mkdtempSync(path.join(os.tmpdir(),'tokenx-comms-check-')),checks=[];
const pass=name=>{checks.push(name);console.log('PASS '+name);};
try{
 const db=await mf.getD1Database('DB');
 for(const file of readdirSync(path.join(root,'services/cloudflare/migrations')).filter(n=>n.endsWith('.sql')).sort()){
  const sql=readFileSync(path.join(root,'services/cloudflare/migrations',file),'utf8');
  const statements=JSON.parse(execFileSync('python3',['-c',"import sqlite3,json,sys\nbuf='';out=[]\nfor ch in sys.stdin.read():\n buf+=ch\n if ch==';' and sqlite3.complete_statement(buf):out.append(buf);buf=''\nprint(json.dumps(out))"],{input:sql,encoding:'utf8'}));
  for(const statement of statements)await db.prepare(statement).run();
 }
 async function call(route,body,admin=false){const request=new Request('https://entry.test'+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+secrets.ADMIN_SECRET}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const r=await relay(request,{retryDelayMs:0,fetchImpl:(url,options)=>mf.dispatchFetch(url,options)});return {status:r.status,body:await r.json()};}
 async function issue(note){const r=await call('/admin/api/licenses',{note,deviceLimit:2},true);assert.equal(r.status,201);return r.body.codes[0];}
 const a=await issue('Private administrator reference'),b=await issue('Another private reference');
 async function device(id){const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),raw=pair.publicKey.export({format:'jwk'}),jwk={kty:'EC',crv:'P-256',x:raw.x,y:raw.y};const hash=crypto.createHash('sha256').update(JSON.stringify(jwk)).digest('base64url');const at=Math.floor(Date.now()/1000);await db.prepare('INSERT INTO license_devices(license_id,device_hash,device_key,created_at) VALUES(?,?,?,?)').bind(id,hash,JSON.stringify(jwk),at).run();const data=Buffer.from(JSON.stringify({id,device:hash,version:1,exp:at+86400})).toString('base64url');const session=data+'.'+crypto.createHmac('sha256',secrets.SESSION_SECRET).update('session:'+data).digest('base64url');const client={generation:1,session:{licenseId:id,session},serviceUrl:'https://entry.test/',serverNow:()=>Date.now()/1000};const inbox=new ClientInbox({client,device:{sign(message){return crypto.sign('sha256',Buffer.from(message),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');}},transport:(url,body)=>call(new URL(url).pathname,body)});return {hash,client,inbox};}
 const da=await device(a.id),da2=await device(a.id),dbb=await device(b.id),requestId=crypto.randomUUID();
 const outgoing={licenseId:a.id,title:'Your next version',body:'Hello · 原文消息 <b>plain text</b>',requestId};
 const sent=await call('/admin/api/support/outbound',outgoing,true);assert.equal(sent.status,201,JSON.stringify(sent.body));assert.equal((await call('/admin/api/support/outbound',outgoing,true)).body.duplicate,true);
 await da.inbox.refresh();await da2.inbox.refresh();await dbb.inbox.refresh();assert.equal(da.inbox.status().unreadCount,1);assert.equal(da2.inbox.status().unreadCount,1);assert.equal(dbb.inbox.snapshot().messages.length,0);assert.equal(da.inbox.snapshot().messages[0].body,outgoing.body);assert.ok(!JSON.stringify(da.inbox.snapshot()).includes('Private administrator reference'));pass('signed device inbox delivers an idempotent admin message only to its intended code');
 await da.inbox.read([da.inbox.snapshot().messages[0].id]);await da2.inbox.refresh();assert.equal(da.inbox.status().unreadCount,0);assert.equal(da2.inbox.status().unreadCount,1);pass('two bound devices retain independent read receipts');
 const reply=await call('/admin/api/support/tickets/'+sent.body.ticketId+'/messages',{body:'Follow-up reply'},true);assert.equal(reply.status,200);await da.inbox.refresh();assert.equal(da.inbox.snapshot().messages[0].body,'Follow-up reply');assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM license_usage').first()).n,0);pass('existing Support replies reach clients without changing usage or credentials');
 await db.prepare('DELETE FROM license_devices WHERE license_id=? AND device_hash=?').bind(a.id,da.hash).run();await da.inbox.refresh();assert.equal(da.inbox.snapshot().messages.length,0);assert.equal(da.inbox.status().error,'authorization_changed');pass('revoked bindings cannot continue to read client messages');
 const bytes=Buffer.alloc(200);bytes.write('MZ');bytes.writeUInt32LE(80,60);bytes.writeUInt32LE(0x4550,80);bytes.writeUInt16LE(0x8664,84);
 const payload=Buffer.from(JSON.stringify({schema:1,channel:'stable',version:'2.3.0',publishedAt:Math.floor(Date.now()/1000),notes:'Local integration fixture',artifacts:{'win32-x64':{url:'https://downloads.example.com/tokenx.exe',sha256:crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length,format:'exe'}}}));
 const envelope={keyId:'local',payload:payload.toString('base64url'),signature:crypto.sign(null,payload,signing.privateKey).toString('base64url')};
 assert.equal((await call('/admin/api/releases',{release:envelope},true)).status,200);const feed=await call('/v1/releases/latest');assert.equal(feed.status,200);assert.deepEqual(feed.body.release,envelope);
 const updater=new AppUpdater({currentVersion:'2.2.0',platform:'win32',arch:'x64',keys:releaseKeys,cacheDir:temp,packaged:false,fetchRelease:async()=> (await call('/v1/releases/latest')).body,fetch:async url=>{assert.equal(url,'https://downloads.example.com/tokenx.exe');return new Response(bytes);}});assert.equal((await updater.check()).state,'available');assert.equal((await updater.download()).state,'ready');await assert.rejects(updater.prepareInstall(),/manual_update_required/);pass('pinned release signature crosses real Worker and relay into verified desktop download without executing it');
 const bad={...envelope,signature:crypto.randomBytes(64).toString('base64url')};assert.equal((await call('/admin/api/releases',{release:bad},true)).status,403);assert.deepEqual((await call('/v1/releases/latest')).body.release,envelope);pass('invalid publication cannot replace the signed current release');
 console.log(JSON.stringify({ok:true,checks:checks.length,realCredentials:false,externalNetwork:false,applicationLaunched:false}));
}finally{await mf.dispose();rmSync(temp,{recursive:true,force:true});}
