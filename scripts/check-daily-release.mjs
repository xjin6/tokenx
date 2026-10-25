// Explicit live release check. Creates one disposable one-minute code, never
// calls model inference, prints no credentials, and deletes its code in finally.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {LicenseClient}=require('../src/license-client');
const {UsageReporter}=require('../src/usage-reporter');
const origin='https://auth.tokenx.dns.army';
const admin=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.tokenx-admin/cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function call(method,route,payload,administrator=false){
  const config=[`url = ${JSON.stringify(origin+route)}`,`request = ${JSON.stringify(method)}`];
  if(administrator)config.push(`header = ${JSON.stringify('Authorization: Bearer '+admin)}`);
  if(payload!==undefined)config.push('header = "Content-Type: application/json"',`data = ${JSON.stringify(JSON.stringify(payload))}`);
  const result=spawnSync('curl',['--silent','--show-error','--connect-timeout','8','--max-time','25','--config','-','--write-out','\n%{http_code}'],{input:config.join('\n')+'\n',encoding:'utf8',maxBuffer:1048576});
  if(result.status!==0)throw Error('entry_network_error');
  const at=result.stdout.lastIndexOf('\n');let body;try{body=JSON.parse(result.stdout.slice(0,at));}catch{throw Error('entry_invalid_response');}
  return {status:Number(result.stdout.slice(at+1)),body};
}
function makeIdentity(){
  const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});let stored=null;
  return {identity:()=>({publicKey:keys.publicKey.export({format:'jwk'})}),
    sign:message=>crypto.sign('sha256',Buffer.from(message),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),
    writeSession:value=>{stored=value;},readSession:()=>stored,deleteSession:()=>{stored=null;}};
}
const device=makeIdentity();
function pair(){
  // Explicitly wrong wall clock tests the server/monotonic protocol in prod.
  const client=new LicenseClient({serviceUrl:origin,device,clock:()=>Date.now()/1000+10800,
    transport:async(url,body)=>call('POST',new URL(url).pathname,body)});
  return {client,reporter:new UsageReporter({client,device})};
}
let id,stage='issue',failed=false;
try{
  const issued=call('POST','/admin/api/licenses',{note:'TokenX 2.2 daily self-check · temporary',count:1,dailyLimit:1,resetTime:'00:00',expiresAt:Math.floor(Date.now()/1000)+600},true);
  assert.equal(issued.status,201);id=issued.body.codes[0].id;
  const first=pair();stage='activate and start';await first.client.activate(issued.body.codes[0].code);
  assert.equal(first.client.hasAuthorization(),true);assert.equal(first.client.isAuthorized(),false);
  await first.reporter.update(true);assert.equal(first.client.isAuthorized(),true);
  await pause(2200);stage='stop refund';await first.reporter.stop();assert.equal(first.client.isAuthorized(),false);
  let history=call('POST','/admin/api/upstream-check',{action:'license-usage-history',id,days:7},true);
  assert.equal(history.status,200);assert.ok(history.body.usage.usedSeconds>0&&history.body.usage.usedSeconds<15);
  const before=history.body.usage.usedSeconds;
  console.log('PASS: skewed-clock activation, signed usage and early-stop refund.');
  stage='restart and exhaust';const next=pair();await next.client.restore();await next.reporter.update(true);
  assert.ok(next.client.usageStatus().usedSeconds>=before);assert.equal(next.client.isAuthorized(),true);
  const deadline=Date.now()+85000;
  while(Date.now()<deadline&&!next.client.quotaBlocked()){
    await pause(1000);await next.reporter.update(true);
  }
  assert.equal(next.client.isAuthorized(),false);assert.equal(next.client.hasSession(),true);
  // Read confirmed server accounting after the final second, not a UI estimate.
  history=call('POST','/admin/api/upstream-check',{action:'license-usage-history',id,days:7},true);
  assert.equal(history.body.usage.usedSeconds,60);assert.equal(history.body.usage.quotaExhausted,true);assert.equal(history.body.history.length,1);
  console.log('PASS: reconnect retains usage; one-minute quota stops access; daily history records 60 seconds.');
  stage='raise limit and resume';assert.equal(call('POST','/admin/api/licenses',{action:'set-daily-limit',id,dailyLimit:2,resetTime:'00:00'},true).status,200);
  const status=JSON.stringify({domain:'tokenx-usage-v2',session:next.client.session.session,runId:crypto.randomUUID(),sequence:1,event:'status'});
  const response=await next.client.request('/v1/usage',{message:status,signature:device.sign(status)});next.client.applyUsage(response,{event:'status'});
  await next.reporter.stop();await next.reporter.update(true);assert.equal(next.client.isAuthorized(),true);
  await next.reporter.stop();
  stage='disable';assert.equal(call('POST','/admin/api/licenses/'+id+'/disable',{},true).status,200);
  await assert.rejects(next.client.renew(),/license_disabled/);assert.equal(next.client.hasSession(),false);
  console.log('PASS: changing the limit preserves time, and administrator Disable still revokes access.');
}catch(error){failed=true;console.error('FAIL: daily release check at '+stage+' ('+(error.code||error.name||'unknown')+').');}
finally{
  if(id){
    try{assert.equal(call('DELETE','/admin/api/licenses/'+id,undefined,true).status,200);console.log('PASS: temporary code and related daily records cleaned up.');}
    catch{failed=true;fs.writeFileSync(path.join(os.tmpdir(),'tokenx-daily-cleanup-required.json'),JSON.stringify({id}),{mode:0o600});console.error('Cleanup required; temporary identifier saved outside the repository.');}
  }
}
if(failed)process.exitCode=1;
