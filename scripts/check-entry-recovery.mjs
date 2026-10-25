// Authorized release validation. Credentials and synthetic device keys stay
// in memory; no model inference or changes to existing customer codes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {LicenseClient}=require('../src/license-client');
const root=path.resolve(import.meta.dirname,'..');
const origin=process.argv[2];
const preview='https://tokenx-access-entry-dpmokob1otzb.edgeone.dev';
const production='https://auth.tokenx.dns.army';
const worker='https://tokenx-licenses.tokenx-access-5934.workers.dev';
if(![preview,production].includes(origin))throw Error('Unrecognized release target');
const secret=process.env.TOKENX_ADMIN_SECRET||JSON.parse(fs.readFileSync(path.join(os.homedir(),'.tokenx-admin/cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
const phase=origin===preview?'preview':'production';
const output=path.join(root,'output/edgeone-entry');
const report={origin,startedAt:new Date().toISOString(),requests:[],checks:[],modelRequests:0};
let step='initialize',fixtureId=null,failed=false;
const fixtureNote='TokenX recovery self-check '+crypto.randomUUID();
const ensure=(value,label)=>{if(!value)throw Error(label);};
async function call(route,body,{admin=false,base=origin,method=body===undefined?'GET':'POST',browserOrigin}={}){
  ensure([origin,worker].includes(base),'Unexpected API recipient');
  const started=Date.now();
  const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+secret}:{}),...(browserOrigin?{Origin:browserOrigin}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(28000)});
  const bytes=await r.text();let data;try{data=JSON.parse(bytes);}catch{throw Error('Non-JSON service response');}
  report.requests.push({operation:step,status:r.status,ms:Date.now()-started,attempts:Number(r.headers.get('X-TokenX-Entry-Attempts'))||null,
    ...(typeof data?.error==='string'&&/^[a-z_]+$/.test(data.error)?{error:data.error}:{})});
  if(base===origin)ensure(r.headers.get('X-TokenX-Relay-Version')==='2','Unexpected entry version');
  return {status:r.status,body:data};
}
async function rows(base=origin){
  const result=[];
  for(let offset=0;offset<10000;offset+=100){
    const r=await call('/admin/api/licenses?offset='+offset,undefined,{admin:true,base});
    ensure(r.status===200,'Cannot read activation records');result.push(...r.body.licenses);
    if(r.body.licenses.length<100)break;
  }
  return result;
}
function identity(){
  let saved=null;const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  return {identity:()=>({publicKey:keys.publicKey.export({format:'jwk'})}),
    sign:message=>crypto.sign('sha256',Buffer.from(message),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),
    readSession:()=>saved,writeSession:value=>{saved=value;},deleteSession:()=>{saved=null;}};
}
function stableHash(row){
  const stable={id:row.id,code:row.code,status:row.status,expires_at:row.expires_at,source_id:row.source_id,binding_version:row.binding_version,device_hash:row.device_hash,device_limit:row.device_limit,daily_limit_seconds:row.daily_limit_seconds,daily_reset_minute:row.daily_reset_minute,sort_position:row.sort_position};
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
try{
  step='public health and access boundaries';
  ensure((await call('/health')).body.configured===true,'Health check failed');
  ensure((await call('/admin/api/licenses')).status===401,'Administrator authentication not enforced');
  ensure((await call('/admin/api/licenses',undefined,{admin:true,browserOrigin:'https://untrusted.invalid'})).status===403,'Cross-origin request was not rejected');
  report.checks.push('health, administrator authentication and cross-origin protection');
  step='repeat health and source queries';
  for(let round=0;round<6;round++){
    const results=await Promise.all([call('/health'),call('/admin/api/upstream-check',{action:'list-sources'},{admin:true})]);
    ensure(results.every(r=>r.status===200),'Repeated read failed');
  }
  step='source usage';
  const usage=await call('/admin/api/upstream-check',{action:'source-usage',sourceId:'default'},{admin:true});
  ensure(usage.status===200&&usage.body.usage&&usage.body.usageError===null,'Source usage unavailable');
  report.checks.push('repeated reads and account usage');
  step='temporary issuance';
  const issued=await call('/admin/api/licenses',{note:fixtureNote,count:1,dailyLimit:2,deviceLimit:1,expiresAt:Math.floor(Date.now()/1000)+900},{admin:true});
  ensure(issued.status===201&&issued.body.codes?.length===1,'Temporary issuance failed');
  const fixture=issued.body.codes[0];fixtureId=fixture.id;
  fs.writeFileSync(path.join(output,'recovery-cleanup-checkpoint.json'),JSON.stringify({id:fixtureId,note:fixtureNote})+'\n');
  const device=identity();
  const transport=(url,body)=>{ensure(new URL(url).origin===origin,'Unexpected client recipient');return call(new URL(url).pathname,body);};
  const client=new LicenseClient({serviceUrl:origin,device,transport});
  step='device activation';await client.activate(fixture.code);
  ensure(client.hasAuthorization(),'No device authorization');
  ensure(client.grant.usageProtocol===2,'Daily protocol was not negotiated');
  step='second-device rejection';
  let rejected=false;
  try{await new LicenseClient({serviceUrl:origin,device:identity(),transport}).activate(fixture.code);}
  catch(error){rejected=['device_mismatch','device_limit_reached'].includes(error.code);}
  ensure(rejected,'Unexpected second-device result');
  await new Promise(resolve=>setTimeout(resolve,3200));
  step='device renewal';await client.renew();ensure(client.hasAuthorization(),'Renewal failed');
  report.checks.push('device activation, second-device rejection and renewal');
  const runId=crypto.randomUUID();let sequence=0;
  const signed=event=>{const message=JSON.stringify({domain:'tokenx-usage-v2',session:client.session.session,runId,sequence:++sequence,event});return {message,signature:device.sign(message)};};
  step='usage deduplication';const start=signed('start');
  const started=await call('/v1/usage',start),duplicate=await call('/v1/usage',start);
  ensure(started.status===200&&started.body.usage.limitSeconds===120,'Usage authorization failed');
  ensure(duplicate.status===200&&duplicate.body.duplicate===true,'Signed usage was not deduplicated');
  ensure((await call('/v1/usage',signed('heartbeat'))).status===200,'Heartbeat failed');
  ensure((await call('/v1/usage',signed('stop'))).status===200,'Usage stop failed');
  report.checks.push('daily usage start, duplicate acknowledgement, heartbeat and stop');
  step='temporary revocation';
  const revoked=await call('/admin/api/licenses/'+fixtureId+'/disable',{}, {admin:true});
  if(revoked.status!==200){
    const actual=(await rows(worker)).find(row=>row.id===fixtureId);
    report.revocationFailure={status:revoked.status,error:revoked.body.error,authoritativeStatus:actual?.status};
  }
  ensure(revoked.status===200,'Temporary revocation failed');
  ensure((await call('/v1/usage',signed('status'))).body.error==='license_disabled','Revocation not enforced');
  report.checks.push('temporary-code revocation');
}catch(error){failed=true;report.failedStep=step;report.failure=error.message;}
finally{
  step='temporary cleanup';
  try{
    // A lost issuance acknowledgement must not strand a test record. Locate
    // only this run's unique note at the authority before any deletion.
    const own=(await rows(worker)).filter(row=>row.note===fixtureNote);
    for(const row of own){
      ensure(!fixtureId||row.id===fixtureId,'Unexpected fixture identity');
      const deleted=await call('/admin/api/licenses/'+row.id,undefined,{admin:true,base:worker,method:'DELETE'});
      ensure([200,404].includes(deleted.status),'Temporary fixture deletion failed');
    }
    const remaining=await rows(worker);ensure(!remaining.some(row=>row.note===fixtureNote),'Temporary fixture remained');
    const checkpoint=path.join(output,'recovery-cleanup-checkpoint.json');
    if(fs.existsSync(checkpoint)&&JSON.parse(fs.readFileSync(checkpoint,'utf8')).note===fixtureNote)fs.unlinkSync(checkpoint);
    report.fixtureCleaned=true;
    const baseline=JSON.parse(fs.readFileSync(path.join(output,'recovery-record-baseline-20261018.json'),'utf8'));
    const byId=new Map(remaining.map(row=>[row.id,row]));
    ensure(baseline.records.every(saved=>byId.has(saved.id)&&stableHash(byId.get(saved.id))===saved.hash),'An existing record differs from the release baseline');
    report.preservedRecords=baseline.records.length;
    report.checks.push('temporary cleanup and preservation of existing activation records');
  }catch(error){failed=true;report.cleanupFailure=error.message;}
  report.finishedAt=new Date().toISOString();report.passed=!failed;
  fs.writeFileSync(path.join(output,`recovery-${phase}-verification-20261018.json`),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({phase,passed:report.passed,checks:report.checks,requests:report.requests.length,retriedResponses:report.requests.filter(r=>r.attempts>1).length,fixtureCleaned:report.fixtureCleaned,preservedRecords:report.preservedRecords,failedStep:report.failedStep,failure:report.failure,cleanupFailure:report.cleanupFailure}));
}
if(failed)process.exitCode=1;
