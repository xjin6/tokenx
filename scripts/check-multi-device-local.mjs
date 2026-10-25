// Real workerd/D1 integration; temporary identities, isolated DB, mocked GitHub.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';
import {relay} from '../services/edgeone/src/relay.mjs';
const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../',import.meta.url));
const {ensureToolDependencies}=require('./tool-dependencies.js');
const toolDir=process.env.TOKENX_LOCAL_TOOL_CACHE||(await ensureToolDependencies('cloudflare')).directory;
const tools=createRequire(path.join(toolDir,'package.json'));
assert.equal(tools('wrangler/package.json').version,'4.142.0');
const {Miniflare,convertV4MiniflareOptions}=tools('miniflare'),esbuild=tools('esbuild');
const {LicenseClient}=require('../src/license-client'),{UsageReporter}=require('../src/usage-reporter');
const keys={ADMIN_SECRET:'local-admin-'.repeat(4),LICENSE_SECRET:'local-license-'.repeat(4),SESSION_SECRET:'local-session-'.repeat(4),COPILOT_GITHUB_TOKEN:'local-not-real'};
const bundle=await esbuild.build({entryPoints:[path.join(root,'services/cloudflare/src/worker.js')],bundle:true,write:false,format:'esm',platform:'browser'});
let mockCredentialRevoked=false;
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'multi-device-local',script:bundle.outputFiles[0].text,modules:true,compatibilityDate:'2026-09-28',bindings:keys,d1Databases:{DB:'isolated-multi-device'},outboundService:async request=>{
  if(request.url==='https://api.githubcopilot.com/models')return Response.json({data:[{id:'mock-model',vendor:'OpenAI'}]});
  assert.equal(request.url,'https://api.github.com/copilot_internal/v2/token');if(mockCredentialRevoked)return new Response(null,{status:401});return Response.json({token:'local-test-upstream-only',expires_at:Math.floor(Date.now()/1000)+1800});
}}]}));
function identity(){let saved=null;const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});return {
 identity(){return {publicKey:pair.publicKey.export({format:'jwk'})};},
 sign(message){return crypto.sign('sha256',Buffer.from(message),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');},
 readSession(){return saved;},writeSession(s){saved=s;},deleteSession(){saved=null;}
};}
const checks=[];const pass=label=>{checks.push(label);console.log('PASS '+label);};
try{
 const db=await mf.getD1Database('DB');
 async function migrate(names){for(const name of names){const sql=readFileSync(path.join(root,'services/cloudflare/migrations',name),'utf8');
 const statements=JSON.parse(execFileSync('python3',['-c',`import sqlite3,json,sys\nbuf='';out=[]\nfor ch in sys.stdin.read():\n buf+=ch\n if ch==';' and sqlite3.complete_statement(buf):out.append(buf);buf=''\nprint(json.dumps(out))`],{input:sql,encoding:'utf8'}));for(const statement of statements)await db.prepare(statement).run();}}
 const names=readdirSync(path.join(root,'services/cloudflare/migrations')).filter(n=>n.endsWith('.sql')).sort();await migrate(names.filter(n=>n<'0011'));
 const legacy=identity(),raw=legacy.identity().publicKey,jwk={kty:'EC',crv:'P-256',x:raw.x,y:raw.y},hash=crypto.createHash('sha256').update(JSON.stringify(jwk)).digest('base64url'),t=Math.floor(Date.now()/1000),run=crypto.randomUUID(),start=Math.floor((t+8*3600)/86400)*86400-8*3600;
 await db.prepare(`INSERT INTO licenses(id,code_digest,prefix,note,source_id,device_key,device_hash,binding_version,created_at,daily_limit_seconds) VALUES('legacy','legacy-digest','TX-LEGACY','Existing customer','default',?,?,4,?,120)`).bind(JSON.stringify(jwk),hash,t).run();
 const state={runId:run,sequence:1,bindingVersion:4,periodStart:start,leaseStart:t,leaseUntil:t+60,active:true,closed:false};
 await db.prepare('UPDATE license_daily_state SET state_json=? WHERE license_id=?').bind(JSON.stringify(state),'legacy').run();
 await db.prepare(`INSERT INTO license_usage(license_id,total_seconds,run_id,sequence,sent_at,binding_version) VALUES('legacy',100,?,1,?,4)`).bind(run,t).run();
 await db.prepare(`INSERT INTO license_daily_periods VALUES('legacy',?,?,0,120,60,?,?)`).bind(start,start+86400,t,t).run();
 await db.prepare(`INSERT INTO license_daily_runs VALUES('legacy',?,4,1,?)`).bind(run,t).run();
 await migrate(names.filter(n=>n>='0011'));
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE license_id=?').bind('legacy').first()).n,1);
 const sessionData=Buffer.from(JSON.stringify({id:'legacy',device:hash,version:4,exp:t+86400})).toString('base64url');
 const session=sessionData+'.'+crypto.createHmac('sha256',keys.SESSION_SECRET).update('session:'+sessionData).digest('base64url');
 async function api(route,body,admin=false,method=body===undefined?'GET':'POST'){
  const req=new Request('https://auth.tokenx.dns.army'+route,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+keys.ADMIN_SECRET}:{}),Origin:'https://auth.tokenx.dns.army'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const response=await relay(req,{fetchImpl:(url,options)=>mf.dispatchFetch(url,options)});return {status:response.status,body:await response.json()};
 }
 const message=JSON.stringify({domain:'tokenx-usage-v2',session,runId:run,sequence:2,event:'status'});
 const existing=await api('/v1/usage',{message,signature:legacy.sign(message)});assert.equal(existing.status,200);assert.equal(existing.body.usage.limitSeconds,120);assert.ok(existing.body.usage.totalSeconds>=40&&existing.body.usage.totalSeconds<50);
 pass('migration preserves the existing signed session, bound key, active lease and historical total');
 const issued=(await api('/admin/api/licenses',{note:'Runtime test',deviceLimit:2,dailyLimit:2},true)).body.codes[0];
 const transport=async(url,body)=>api(new URL(url).pathname,body),a=identity(),b=identity(),c=identity();
 const client=dev=>new LicenseClient({serviceUrl:'https://auth.tokenx.dns.army',device:dev,transport});
 const ca=client(a),cb=client(b),cc=client(c);
 await ca.activate(issued.code);await db.prepare('UPDATE licenses SET last_challenge_at=0 WHERE id=?').bind(issued.id).run();await cb.activate(issued.code);
 await assert.rejects(cc.activate(issued.code),/device_limit_reached/);
 const ua=new UsageReporter({client:ca,device:a}),ub=new UsageReporter({client:cb,device:b});await Promise.all([ua.update(true),ub.update(true)]);
 assert.equal(ua.lastError,null);assert.equal(ub.lastError,null);assert.ok(ca.isAuthorized());assert.ok(cb.isAuthorized());
 assert.equal((await db.prepare('SELECT used_seconds FROM license_daily_periods WHERE license_id=?').bind(issued.id).first()).used_seconds,120);
 pass('two unmodified desktop clients authorize through the Tencent relay; separate leases reserve one shared budget');
 await Promise.all([ca.renew(),cb.renew()]);assert.ok(ca.isAuthorized());assert.ok(cb.isAuthorized());
 pass('bound devices renew concurrently without a shared challenge throttle');
 await ua.update(false);assert.equal(ca.isAuthorized(),false);assert.equal(cb.isAuthorized(),true);
 assert.ok((await db.prepare('SELECT used_seconds FROM license_daily_periods WHERE license_id=?').bind(issued.id).first()).used_seconds<=65);
 pass('pausing one client refunds only its lease and leaves the other client authorized');
 assert.equal((await api('/admin/api/licenses',{action:'set-device-limit',id:issued.id,deviceLimit:1},true)).status,409);
 const another=(await api('/admin/api/licenses',{note:'Another'},true)).body.codes[0];
 const list=(await api('/admin/api/licenses?sort=custom',undefined,true)).body,ids=list.licenses.map(r=>r.id).reverse();
 // The legacy fixture uses a non-UUID identifier; reorder only normal issued rows.
 const sortable=ids.filter(id=>id!=='legacy');
 assert.equal((await api('/admin/api/licenses',{action:'reorder-users',ids:sortable,revision:list.orderRevision},true)).status,200);
 const ordered=(await api('/admin/api/licenses?sort=custom',undefined,true)).body.licenses.filter(r=>r.id!=='legacy');assert.deepEqual(ordered.map(r=>r.id),sortable);
 pass('D1 materialized ordering and device-limit guards work through the unchanged relay');
 await api('/admin/api/licenses/'+issued.id+'/disable',{},true);await assert.rejects(cb.renew(),/license_disabled/);
 assert.equal(cb.isAuthorized(),false);pass('disabling the code revokes every device at verification');
 const unlimited=(await api('/admin/api/licenses',{note:'Revocation check'},true)).body.codes[0],du=identity(),cu=client(du),uu=new UsageReporter({client:cu,device:du});
 await cu.activate(unlimited.code);await uu.update(true);assert.ok(cu.isAuthorized());
 mockCredentialRevoked=true;
 const rejectedCheck=await api('/admin/api/upstream-check',{},true);assert.equal(rejectedCheck.body.error,'github_token_unauthorized');
 await uu.enqueue(uu.run,'heartbeat');assert.equal(cu.isAuthorized(),false);assert.equal(cu.hasSession(),false);assert.equal(uu.lastError,'authorization_changed');
 pass('fresh connection check detects revocation and an unmodified unlimited client stops on its next signed report');
 mockCredentialRevoked=false;assert.equal((await api('/admin/api/upstream-check',{},true)).status,200);
 assert.equal((await api('/admin/api/licenses',undefined,true)).body.licenses.find(r=>r.id===unlimited.id).status,'active');
 pass('successful source revalidation restores availability without changing activation records');
 console.log(JSON.stringify({ok:true,checks:checks.length,network:'all upstream calls mocked',realCredentials:false}));
}finally{await mf.dispose();}
