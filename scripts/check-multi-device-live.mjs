// Authorized release smoke check. Never logs activation codes, sessions or tokens.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
const fixture=path.join(os.tmpdir(),'tokenx-multi-device-live.json');
const args=process.argv.slice(2),origin=args.find(v=>v.startsWith('https://'));
const allowed=v=>v==='https://auth.tokenx.dns.army'||/^https:\/\/[a-f0-9]{8}-tokenx-licenses\.tokenx-access-5934\.workers\.dev$/.test(v||'');
if(!args.includes('--run')&&!args.includes('--cleanup')){console.log('Use --run <allowed origin>, or --cleanup for the saved synthetic fixture.');process.exit(0);}
const secret=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.tokenx-admin/cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
async function call(base,route,body,admin=false,method=body===undefined?'GET':'POST'){
 assert.ok(allowed(base));const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+secret}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(25000)});return {status:r.status,body:await r.json()};
}
async function cleanup(){
 const record=JSON.parse(fs.readFileSync(fixture,'utf8'));assert.ok(allowed(record.origin));assert.match(record.note,/^TokenX multi-device self-check [a-f0-9-]{36}$/);
 let found=null;for(let offset=0;offset<10000;offset+=100){const page=await call(record.origin,'/admin/api/licenses?offset='+offset,undefined,true);assert.equal(page.status,200);found=page.body.licenses.find(r=>r.id===record.id);if(found||page.body.licenses.length<100)break;}
 if(found){assert.equal(found.note,record.note);assert.equal((await call(record.origin,'/admin/api/licenses/'+record.id,undefined,true,'DELETE')).status,200);}
 fs.unlinkSync(fixture);console.log('Synthetic multi-device fixture cleaned.');
}
if(args.includes('--cleanup')){await cleanup();process.exit(0);}
assert.ok(allowed(origin));assert.ok(!fs.existsSync(fixture),'Clean the previous synthetic fixture first.');
const note='TokenX multi-device self-check '+crypto.randomUUID();
const issued=await call(origin,'/admin/api/licenses',{note,count:1,deviceLimit:2,dailyLimit:2,expiresAt:Math.floor(Date.now()/1000)+600},true);assert.equal(issued.status,201);
const record=issued.body.codes[0];fs.writeFileSync(fixture,JSON.stringify({origin,id:record.id,note})+'\n',{mode:0o600});
const checks=[];const pass=v=>{checks.push(v);console.log('PASS '+v);};
function device(){const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});return {publicKey:keys.publicKey.export({format:'jwk'}),sign:message=>crypto.sign('sha256',Buffer.from(message),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};}
async function grant(d,purpose='activate',session){const c=await call(origin,'/v1/challenge',{purpose,code:purpose==='activate'?record.code:undefined,session,publicKey:d.publicKey,usageProtocol:2});if(c.status!==200)return c;return call(origin,'/v1/'+purpose,{challengeId:c.body.challengeId,signature:d.sign(c.body.message)});}
function reporter(d,session){const runId=crypto.randomUUID();let sequence=0;return async event=>{const message=JSON.stringify({domain:'tokenx-usage-v2',session,runId,sequence:++sequence,event});return call(origin,'/v1/usage',{message,signature:d.sign(message)});};}
try{
 const a=device(),b=device(),c=device(),ga=await grant(a);assert.equal(ga.status,200);
 await new Promise(r=>setTimeout(r,3200));const gb=await grant(b);assert.equal(gb.status,200);assert.equal((await grant(c)).body.error,'device_limit_reached');pass('two devices accepted; the third is rejected');
 const ra=reporter(a,ga.body.session),rb=reporter(b,gb.body.session);
 const starts=await Promise.all([ra('start'),rb('start')]);assert.ok(starts.every(r=>r.status===200&&r.body.usageLeaseExpiresAt));
 const statuses=await Promise.all([ra('status'),rb('status')]);assert.ok(statuses.every(r=>r.status===200&&r.body.usage.limitSeconds===120));pass('independent reports share the code daily allowance');
 const renewals=await Promise.all([grant(a,'renew',ga.body.session),grant(b,'renew',gb.body.session)]);assert.ok(renewals.every(r=>r.status===200));pass('both signed sessions renew independently');
 await ra('stop');assert.ok((await rb('status')).body.usageLeaseExpiresAt);await rb('stop');pass('stopping one device preserves the other lease');
 assert.equal((await call(origin,'/admin/api/licenses',{action:'set-device-limit',id:record.id,deviceLimit:1},true)).body.error,'device_limit_below_bound');
 assert.equal((await call(origin,'/admin/api/licenses',{action:'set-device-limit',id:record.id,deviceLimit:3},true)).status,200);
 assert.equal((await grant(c)).status,200);pass('device allowance is editable and cannot fall below linked devices');
 const list=await call(origin,'/admin/api/licenses?sort=custom',undefined,true);assert.equal(list.status,200);
 assert.equal((await call(origin,'/admin/api/licenses',{action:'reorder-users',ids:[record.id],revision:list.body.orderRevision},true)).status,200);pass('custom order saves without moving real customers');
 assert.equal((await call(origin,'/admin/api/licenses/'+record.id+'/disable',{},true)).status,200);
 assert.equal((await ra('status')).body.error,'license_disabled');assert.equal((await rb('status')).body.error,'license_disabled');pass('disable blocks both device sessions');
 fs.writeFileSync(path.join('output','multi-device-live-check.json'),JSON.stringify({origin,checkedAt:new Date().toISOString(),checks,passed:checks.length,temporaryLicenseId:record.id,modelRequests:0},null,2)+'\n');
}finally{await cleanup();}
