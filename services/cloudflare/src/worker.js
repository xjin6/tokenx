import {CredentialError,sourceCredential} from './source-credentials.js';
import {SourceError,sourceAction} from './source-admin.js';
import {DailyError,dailySettings,dailyPeriod,resetText,dailySnapshot,dailySummaries,dailyHistory,dailyReport,setDailyLimit} from './daily-usage.js';
import {CreditError,CREDIT_MAX_BODY,creditRecords,recordCredits,creditSummaries,creditHistory,cleanupCredits,creditModelPriced,reconcileCreditRates} from './ai-credits.js';
import {checkGrantServices,checkUsageServices,hasInferenceServices,ServicePermissionError,serviceMask,serviceSnapshot,updateLicenseServices} from './license-services.js';
import {refreshCreditRates} from './credit-rates.js';
import {QuotaError,quotaMode,quotaSnapshot} from './quota-policy.js';
import {SupportError,support,cleanupSupport} from './support.js';
import {scheduleSupportEmail,flushSupportEmail,cleanupSupportEmail} from './support-email.js';
import {InboxError,clientInbox} from './client-inbox.js';
import {ReleaseError,latestRelease,publishRelease} from './client-releases.js';
const utf8 = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
// Saved Codex conversations can still select identifiers used by earlier
// TokenX clients. Publish only this fixed migration policy with a valid grant;
// clients supply their current local endpoint and validate every alias.
const CODEX_COMPATIBILITY_PROVIDER_IDS = Object.freeze(['kobashi','copilot-bridge']);
export class ApiError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new ApiError(code, status); };
export function b64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
export function unb64(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) fail('invalid_request');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
const random = () => b64(crypto.getRandomValues(new Uint8Array(24)));
async function digest(value) { return b64(await crypto.subtle.digest('SHA-256', utf8.encode(value))); }
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, utf8.encode(value)));
}
async function equalSecret(a, b) {
  const [x,y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0; for (let i=0;i<x.length;i++) diff |= x.charCodeAt(i)^y.charCodeAt(i);
  return diff === 0;
}
function json(body, status=200) {
  return new Response(JSON.stringify(body), {status, headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
}
async function body(request,maxBytes=8192) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) fail('invalid_request',415);
  if (Number(request.headers.get('content-length') || 0)>maxBytes) fail('invalid_request',413);
  const reader=request.body?.getReader(); if (!reader) fail('invalid_request');
  let length=0; const chunks=[];
  while (true) { const {value,done}=await reader.read(); if(done)break; length+=value.length;
    if(length>maxBytes){await reader.cancel();fail('invalid_request',413);} chunks.push(value); }
  const bytes=new Uint8Array(length); let offset=0; for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try {const v=JSON.parse(new TextDecoder().decode(bytes));if(!v||typeof v!=='object'||Array.isArray(v))fail('invalid_request');return v;}
  catch {fail('invalid_request');}
}
function required(env) {
  for (const key of ['ADMIN_SECRET','LICENSE_SECRET','SESSION_SECRET']) if(typeof env[key]!=='string'||env[key].length<32) fail('service_not_configured',503);
  if(!env.DB)fail('service_not_configured',503);
}
function normalizeCode(code) {
  if(typeof code!=='string') fail('invalid_code');
  const value=code.trim().toUpperCase().replace(/[\s-]/g,'');
  if(!/^TX[0-9A-F]{40}$/.test(value))fail('invalid_code');return value;
}
async function codeDigest(env, code) {return hmac(env.LICENSE_SECRET, 'code:'+normalizeCode(code));}
async function publicKey(jwk) {
  if(!jwk||jwk.kty!=='EC'||jwk.crv!=='P-256'||jwk.d||typeof jwk.x!=='string'||typeof jwk.y!=='string')fail('invalid_device');
  if(unb64(jwk.x).length!==32||unb64(jwk.y).length!==32)fail('invalid_device');
  const normalized={kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y};
  try {await crypto.subtle.importKey('jwk',normalized,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}catch{fail('invalid_device');}
  return normalized;
}
async function license(env,id) {return env.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first();}
function allowed(row) {
  if(!row)fail('invalid_code',401);
  if(row.status!=='active')fail('license_disabled',403);
  if(row.expires_at!==null&&row.expires_at<=now())fail('license_expired',403);
}
async function session(env,row,deviceHash,serviceProtocol) {
  const data=b64(utf8.encode(JSON.stringify({id:row.id,device:deviceHash,version:row.binding_version,exp:now()+90*86400,
    ...([1,2,3,4].includes(serviceProtocol)?{serviceProtocol}:{})})));
  return data+'.'+await hmac(env.SESSION_SECRET,'session:'+data);
}
async function readSession(env,value) {
  if(typeof value!=='string'||value.length>2048)fail('invalid_session',401);
  const [data,sig,extra]=value.split('.');
  if(!data||!sig||extra||!await equalSecret(sig,await hmac(env.SESSION_SECRET,'session:'+data)))fail('invalid_session',401);
  try {const v=JSON.parse(new TextDecoder().decode(unb64(data)));if(v.exp<=now()||!v.id||!v.device)fail('invalid_session',401);return v;}
  catch {fail('invalid_session',401);}
}
const USAGE_WINDOW = 360; // Five-minute reports plus a one-minute network grace.
async function creditReport(request,env) {
  const b=await body(request,CREDIT_MAX_BODY);
  if(typeof b.message!=='string'||b.message.length>CREDIT_MAX_BODY||typeof b.signature!=='string'||b.signature.length>100)fail('invalid_credit_report');
  let report;try {report=JSON.parse(b.message);}catch {fail('invalid_credit_report');}
  if(!report||typeof report!=='object'||Array.isArray(report)||report.domain!=='tokenx-ai-credits-v1'
    ||Object.keys(report).some(key=>!['domain','session','batchId','records'].includes(key)))fail('invalid_credit_report');
  const s=await readSession(env,report.session),row=await license(env,s.id);
  if(!row)fail('invalid_code',401);
  if(row.status==='replaced'||s.version!==row.binding_version)fail('authorization_changed',403);
  const device=await env.DB.prepare('SELECT device_key FROM license_devices WHERE license_id=? AND device_hash=?').bind(row.id,s.device).first();
  if(!device)fail('device_mismatch',403);
  let valid=false;
  try {
    const key=await crypto.subtle.importKey('jwk',JSON.parse(device.device_key),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    valid=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unb64(b.signature),utf8.encode(b.message));
  }catch {}
  if(!valid)fail('invalid_device_proof',401);
  const t=now(),records=creditRecords(report.records,t);
  // Telemetry can finish after a subscription expires. This route never grants
  // time or issues credentials; the regular activation checks remain intact.
  return json(await recordCredits(env,{id:row.id,device_hash:s.device,binding_version:s.version},report.batchId,records,await digest(JSON.stringify(records)),t));
}
async function usageReport(request,env) {
  const b=await body(request);
  if(typeof b.message!=='string'||b.message.length>4096||typeof b.signature!=='string'||b.signature.length>100)fail('invalid_request');
  let report;try {report=JSON.parse(b.message);}catch {fail('invalid_request');}
  const v2=report?.domain==='tokenx-usage-v2';
  if(!report||!['tokenx-usage-v1','tokenx-usage-v2'].includes(report.domain)||typeof report.runId!=='string'||!/^[a-f0-9-]{36}$/.test(report.runId)
    ||!Number.isSafeInteger(report.sequence)||report.sequence<1||!(v2?['start','heartbeat','stop','status']:['start','heartbeat','stop']).includes(report.event)
    ||(!v2&&!Number.isSafeInteger(report.sentAt)))fail('invalid_request');
  const s=await readSession(env,report.session),row=await license(env,s.id);allowed(row);
  const device=await env.DB.prepare('SELECT device_key FROM license_devices WHERE license_id=? AND device_hash=?').bind(row.id,s.device).first();
  if(!device||s.version!==row.binding_version)fail('device_mismatch',403);
  let valid=false;
  try {
    const key=await crypto.subtle.importKey('jwk',JSON.parse(device.device_key),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    valid=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unb64(b.signature),utf8.encode(b.message));
  }catch {}
  if(!valid)fail('invalid_device_proof',401);
  if(report.serviceProtocol!==undefined&&(![1,2,3,4].includes(report.serviceProtocol)||!v2||report.serviceProtocol!==s.serviceProtocol))fail('invalid_request');
  checkUsageServices(row,s.serviceProtocol,report);
  if(quotaMode(row)==='credits'&&report.event!=='stop'){
    if(!v2||report.creditQuotaProtocol!==2)fail('authorization_changed',403);
    if(report.model!==undefined&&!(await creditModelPriced(report.model,env)))fail('model_pricing_unavailable',403);
  }
  // A signed stop only releases unused time; it never grants model access.
  if(report.event!=='stop'&&hasInferenceServices(row,s.serviceProtocol??1))await licenseUpstream(env,row);
  const t=now();
  if(v2)return json(await dailyReport(env,{...row,device_hash:s.device,serviceProtocol:s.serviceProtocol},report,t));
  if(row.daily_limit_seconds!==null||row.device_limit>1||quotaMode(row)==='credits')fail('client_update_required',426);
  const previous=await env.DB.prepare('SELECT * FROM license_usage WHERE license_id=?').bind(row.id).first();
  const sameRun=previous&&previous.run_id===report.runId&&previous.binding_version===s.version;
  // Idempotence: an old or repeated signed report can never add time again.
  if(sameRun&&report.sequence<=previous.sequence)return json({ok:true,duplicate:true});
  if(report.sentAt<t-600||report.sentAt>t+120)fail('usage_report_expired',409);
  if(sameRun){
    if(report.event==='start'||!previous.active)fail('usage_run_closed',409);
  }else if(report.event!=='start'||report.sequence!==1)fail('usage_run_closed',409);
  if(previous&&report.sentAt<previous.sent_at)fail('usage_report_expired',409);
  const elapsed=sameRun&&previous.active?t-previous.last_seen_at:0;
  // Only count intervals confirmed at BOTH ends. A long gap contributes zero.
  const added=elapsed>0&&elapsed<=USAGE_WINDOW?elapsed:0;
  const result=await env.DB.prepare(`INSERT INTO license_usage
    (license_id,total_seconds,last_seen_at,active,run_id,sequence,sent_at,binding_version)
    SELECT id,?,?,?,?,?,?,? FROM licenses WHERE id=? AND status='active' AND binding_version=?
      AND services_version=? AND device_hash=? AND device_limit=1 AND daily_limit_seconds IS NULL AND credit_limit_microcredits IS NULL AND (expires_at IS NULL OR expires_at>?)
    ON CONFLICT(license_id) DO UPDATE SET total_seconds=license_usage.total_seconds+excluded.total_seconds,
      last_seen_at=excluded.last_seen_at,active=excluded.active,run_id=excluded.run_id,
      sequence=excluded.sequence,sent_at=excluded.sent_at,binding_version=excluded.binding_version
    WHERE license_usage.run_id=? AND license_usage.sequence=? AND license_usage.sent_at=?`)
    .bind(added,t,report.event==='stop'?0:1,report.runId,report.sequence,report.sentAt,s.version,
      row.id,s.version,row.services_version,s.device,t,previous?.run_id||'',previous?.sequence||0,previous?.sent_at||0).run();
  if(result.meta.changes!==1)fail('authorization_changed',409);
  return json({ok:true,reportAfter:300});
}
async function challenge(request,env) {
  const b=await body(request);if(!['activate','renew'].includes(b.purpose))fail('invalid_request');
  if(b.serviceProtocol!==undefined&&(![1,2,3,4].includes(b.serviceProtocol)||b.usageProtocol!==2))fail('invalid_request');
  const jwk=await publicKey(b.publicKey), hash=await digest(JSON.stringify(jwk));
  let row;
  if(b.purpose==='activate')row=await env.DB.prepare('SELECT * FROM licenses WHERE code_digest = ?').bind(await codeDigest(env,b.code)).first();
  else {const s=await readSession(env,b.session);row=await license(env,s.id);allowed(row);
    if(s.device!==hash||s.version!==row.binding_version)fail('device_mismatch',403);}
  allowed(row);
  checkGrantServices(row,b.serviceProtocol,b.purpose);
  if(quotaMode(row)==='credits'&&(b.creditQuotaProtocol!==2||b.usageProtocol!==2))fail(b.purpose==='renew'?'authorization_changed':'client_update_required',b.purpose==='renew'?403:426);
  if((row.daily_limit_seconds!==null||row.device_limit>1)&&b.usageProtocol!==2)fail('client_update_required',426);
  const bound=await env.DB.prepare('SELECT device_hash FROM license_devices WHERE license_id=? AND device_hash=?').bind(row.id,hash).first();
  if(!bound){
    if(b.purpose==='renew')fail('device_mismatch',403);
    const count=await env.DB.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE license_id=?').bind(row.id).first();
    if(count.n>=row.device_limit)fail(row.device_limit===1?'device_mismatch':'device_limit_reached',403);
  }
  const t=now();
  const changed=bound?await env.DB.prepare(`UPDATE license_devices SET last_challenge_at=? WHERE license_id=? AND device_hash=? AND last_challenge_at<=?
    AND EXISTS(SELECT 1 FROM licenses WHERE id=? AND status='active' AND binding_version=?)`).bind(t,row.id,hash,t-3,row.id,row.binding_version).run():
    await env.DB.prepare('UPDATE licenses SET last_challenge_at = ? WHERE id = ? AND last_challenge_at <= ? AND status = ? AND binding_version = ?')
    .bind(t,row.id,t-3,'active',row.binding_version).run();
  if(changed.meta.changes!==1)fail('retry_later',429);
  const id=random(), expires=t+90;
  const message=JSON.stringify({domain:'tokenx-device-proof-v1',purpose:b.purpose,id,licenseId:row.id,deviceHash:hash,publicKey:jwk,version:row.binding_version,expires,force:b.force===true,usageProtocol:b.usageProtocol===2?2:1,creditQuotaProtocol:b.creditQuotaProtocol===2?2:0,
    ...([1,2,3,4].includes(b.serviceProtocol)?{serviceProtocol:b.serviceProtocol}:{})});
  await env.DB.prepare('INSERT INTO challenges (id,payload,expires_at) VALUES (?,?,?)').bind(id,message,expires).run();
  return json({challengeId:id,message});
}
// Bound and classify upstream failures without exposing response bodies or tokens.
async function upstreamJson(url,headers,stage) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    let response;
    try { response=await fetch(url,{headers,signal:controller.signal,redirect:'manual'}); }
    catch { fail(controller.signal.aborted?stage+'_timeout':stage+'_network_error',503); }
    if(response.status===401)fail(stage+'_unauthorized',503);
    if(response.status===403&&(response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after')))fail('upstream_rate_limited',503);
    if(response.status===403)fail(stage+'_forbidden',503);
    if(response.status===429)fail('upstream_rate_limited',503);
    if(response.status>=300&&response.status<400)fail(stage+'_redirect',503);
    if(!response.ok)fail(stage+'_http_error',503);
    const reader=response.body?.getReader();if(!reader)fail(stage+'_invalid_response',503);
    const chunks=[];let size=0;
    try {
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
        if(size>1048576){await reader.cancel();fail(stage+'_invalid_response',503);}chunks.push(value);}
    }catch(error){if(error instanceof ApiError)throw error;fail(controller.signal.aborted?stage+'_timeout':stage+'_network_error',503);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    try {return JSON.parse(new TextDecoder().decode(bytes));}catch{fail(stage+'_invalid_response',503);}
  } finally {clearTimeout(timer);}
}
export async function getUpstream(env,sourceId,force=false){return sourceCredential(env,sourceId,upstreamJson,{force});}
async function clientUpstream(env,sourceId){
  // Client force-refresh requests share the source-wide validation window.
  // Only the authenticated administrator check bypasses it.
  try{return await getUpstream(env,sourceId);}catch(error){
    // Existing clients already stop on this terminal error, including unlimited
    // clients. Credential rotation does not change any license/device record.
    if(error instanceof CredentialError&&error.confirmedInvalid)fail('authorization_changed',403);
    throw error;
  }
}
async function licenseUpstream(env,row){
  try{return await clientUpstream(env,row.source_id);}catch(error){
    // An old source can be rejected while an administrator switches this code
    // to a working source. Do not turn that race into a permanent device logout.
    const current=await license(env,row.id);
    if(current?.status==='active'&&current.binding_version===row.binding_version&&current.source_id!==row.source_id)
      fail('source_switch_pending',503);
    throw error;
  }
}
async function prove(request,env,purpose) {
  const b=await body(request);
  if(typeof b.challengeId!=='string'||b.challengeId.length>80||typeof b.signature!=='string'||b.signature.length>100)fail('invalid_request');
  const challenge=await env.DB.prepare('SELECT * FROM challenges WHERE id = ?').bind(b.challengeId).first();
  if(!challenge||challenge.expires_at<=now())fail('challenge_expired',401);
  const p=JSON.parse(challenge.payload);if(p.purpose!==purpose)fail('invalid_request');
  const key=await crypto.subtle.importKey('jwk',p.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  let valid=false;try {valid=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unb64(b.signature),utf8.encode(challenge.payload));}catch{}
  if(!valid)fail('invalid_device_proof',401);
  const row=await license(env,p.licenseId);allowed(row);
  checkGrantServices(row,p.serviceProtocol,purpose);
  if(quotaMode(row)==='credits'&&(p.creditQuotaProtocol!==2||p.usageProtocol!==2))fail(purpose==='renew'?'authorization_changed':'client_update_required',purpose==='renew'?403:426);
  if((row.daily_limit_seconds!==null||row.device_limit>1)&&p.usageProtocol!==2)fail('client_update_required',426);
  const results=await env.DB.batch([
    env.DB.prepare(`INSERT INTO license_devices(license_id,device_hash,device_key,created_at,last_verified_at)
      SELECT id,?,?,?,? FROM licenses WHERE id=? AND status='active' AND binding_version=? AND (expires_at IS NULL OR expires_at>?)
      AND (? IN (1,2,3,4) OR (service_mask & 1)!=0)
      AND (EXISTS(SELECT 1 FROM license_devices WHERE license_id=licenses.id AND device_hash=?)
        OR (?='activate' AND (SELECT COUNT(*) FROM license_devices WHERE license_id=licenses.id)<device_limit))
      AND EXISTS(SELECT 1 FROM challenges WHERE id=? AND expires_at>?)
      ON CONFLICT(license_id,device_hash) DO UPDATE SET last_verified_at=excluded.last_verified_at`)
      .bind(p.deviceHash,JSON.stringify(p.publicKey),now(),now(),p.licenseId,p.version,now(),p.serviceProtocol??0,p.deviceHash,purpose,b.challengeId,now()),
    env.DB.prepare(`UPDATE licenses SET device_key=COALESCE(device_key,?),device_hash=COALESCE(device_hash,?),last_verified_at=?,
      first_activated_at=COALESCE(first_activated_at,?) WHERE id=? AND changes()=1`)
      .bind(JSON.stringify(p.publicKey),p.deviceHash,now(),now(),p.licenseId),
    env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(b.challengeId)
  ]);
  if(results[0].meta.changes!==1||results[2].meta.changes!==1)fail('authorization_changed',403);
  const token=hasInferenceServices(row,p.serviceProtocol??1)?await licenseUpstream(env,row):null;
  const current=await license(env,p.licenseId);allowed(current);
  checkGrantServices(current,p.serviceProtocol,purpose);
  if(quotaMode(current)==='credits'&&(p.creditQuotaProtocol!==2||p.usageProtocol!==2))fail('authorization_changed',403);
  if((current.daily_limit_seconds!==null||current.device_limit>1)&&p.usageProtocol!==2)fail('client_update_required',426);
  if(current.binding_version!==p.version||!await env.DB.prepare('SELECT device_hash FROM license_devices WHERE license_id=? AND device_hash=?').bind(current.id,p.deviceHash).first())fail('authorization_changed',403);
  if(current.source_id!==row.source_id)fail('source_switch_pending',503);
  const hasInferenceAccess=hasInferenceServices(current,p.serviceProtocol??1);
  if(hasInferenceAccess&&!token)fail('retry_later',429);
  const tokenExpires=hasInferenceAccess?token.expires_at:now()+1200;
  const leaseExpires=Math.min(now()+1200,tokenExpires,current.expires_at||Infinity);
  const usage=p.usageProtocol===2?await dailySnapshot(env,current,now(),p.deviceHash):{serverTime:now(),quota:await quotaSnapshot(env,current,now())};
  const signedSession=await session(env,current,p.deviceHash,p.serviceProtocol);
  // Use the credential identity that actually issued this bearer. Scope the
  // external value to the license so separate activations cannot correlate sources.
  const modelCatalogScope=hasInferenceAccess?
    await hmac(env.LICENSE_SECRET,'model-catalog:v1:'+current.id+':'+token.fingerprint):null;
  // A service/source may be removed while awaiting quota or signing the
  // response. Recheck the grant snapshot just before credential release.
  const confirmed=await license(env,p.licenseId);allowed(confirmed);
  checkGrantServices(confirmed,p.serviceProtocol,purpose);
  if(confirmed.binding_version!==p.version)fail('authorization_changed',403);
  if(confirmed.source_id!==current.source_id)fail('source_switch_pending',503);
  if(confirmed.services_version!==current.services_version||confirmed.daily_settings_version!==current.daily_settings_version||
      confirmed.expires_at!==current.expires_at)fail('retry_later',429);
  return json({...usage,ok:true,usageReporting:true,aiCreditsReporting:1,imageUsageReporting:1,modelCatalogScope,creditQuotaProtocol:2,codexProviderIds:CODEX_COMPATIBILITY_PROVIDER_IDS,licenseExpiresAt:current.expires_at,licenseId:current.id,session:signedSession,
    ...serviceSnapshot(current,p.serviceProtocol??1),copilotToken:hasInferenceAccess?token.token:null,
    tokenExpiresAt:tokenExpires,leaseExpiresAt:leaseExpires,renewAfter:Math.min(now()+870+Math.floor(Math.random()*30),leaseExpires-120)});
}
async function audit(env,action,id) {return env.DB.prepare('INSERT INTO admin_events(action,license_id,created_at) VALUES (?,?,?)').bind(action,id,now()).run();}
function newCode() {return 'TX-'+Array.from(crypto.getRandomValues(new Uint8Array(20)),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{1,5}/g).join('-');}
// The digest still authenticates codes. The encrypted copy is only for admins.
// Bind each ciphertext to its license ID so database row swaps cannot reveal it.
async function codeCipher(env) {
  const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',utf8.encode('license-code:v1:'+env.LICENSE_SECRET)), 'AES-GCM',false,['encrypt','decrypt']);
  return {
    async encrypt(id,code){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode(id)},key,utf8.encode(code));
      return 'v1.'+b64(iv)+'.'+b64(data);
    },
    async decrypt(id,value){
      const [version,iv,data]=String(value).split('.');if(version!=='v1')throw Error('unsupported_ciphertext');
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv),additionalData:utf8.encode(id)},key,unb64(data));
      return new TextDecoder().decode(plain);
    }
  };
}
async function adminLicenseRows(env,rows) {
  const cipher=await codeCipher(env);
  return Promise.all(rows.map(async row=>{
    const {code_ciphertext,service_mask,grok_enabled,antigravity_enabled,workbuddy_enabled,services_version,...visible}=row;
    Object.assign(visible,serviceSnapshot({service_mask,grok_enabled,antigravity_enabled,workbuddy_enabled,services_version}));
    if(!code_ciphertext)return {...visible,code:null,codeAvailability:'legacy'};
    try {return {...visible,code:await cipher.decrypt(row.id,code_ciphertext),codeAvailability:'available'};}
    catch {return {...visible,code:null,codeAvailability:'unavailable'};}
  }));
}
function deviceLimit(value=1){if(!Number.isSafeInteger(value)||value<1||value>100)fail('invalid_device_limit');return value;}
async function newLicense(env,b) {
  if(typeof b.note!=='string'||b.note.length>200)fail('invalid_request');
  const mask=serviceMask(b.services===undefined?{codex:true,claude:false}:b.services);
  const grok=Number(b.services?.grok===true);
  const antigravity=Number(b.services?.antigravity===true);
  const workbuddy=Number(b.services?.workbuddy===true);
  const expires=b.expiresAt??null;
  if(expires!==null&&(!Number.isSafeInteger(expires)||expires<=now()))fail('invalid_expiry');
  const sourceId=b.sourceId||'default';
  if(!await env.DB.prepare('SELECT id FROM sources WHERE id = ? AND enabled = 1').bind(sourceId).first())fail('source_unavailable');
  const code=newCode(),id=crypto.randomUUID();
  const daily=dailySettings(b),devices=deviceLimit(b.deviceLimit);
  const codeCiphertext=await (await codeCipher(env)).encrypt(id,code);
  return {code,id,codeCiphertext,daily,devices,mask,grok,antigravity,workbuddy,statement:env.DB.prepare('INSERT INTO licenses(id,code_digest,prefix,note,expires_at,source_id,created_at,code_ciphertext,daily_limit_seconds,credit_limit_microcredits,daily_reset_minute,device_limit,service_mask,grok_enabled,antigravity_enabled,workbuddy_enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id,await codeDigest(env,code),code.slice(0,8),b.note,expires,sourceId,now(),codeCiphertext,daily.limit,daily.creditLimit,daily.minute??0,devices,mask,grok,antigravity,workbuddy)};
}
async function admin(request,env,url) {
  const supplied=request.headers.get('Authorization')||'';
  if(!await equalSecret(supplied,'Bearer '+env.ADMIN_SECRET))fail('unauthorized',401);
  const origin=request.headers.get('Origin');if(origin&&origin!==url.origin)fail('invalid_origin',403);
  if(url.pathname==='/admin/api/releases'){
    if(request.method==='GET')return json(await latestRelease(env));
    if(request.method==='POST'){
      const value=await body(request,32768);
      if(Object.keys(value).some(key=>key!=='release')||!value.release)fail('invalid_request');
      return json(await publishRelease(env,value.release));
    }
    fail('not_found',404);
  }
  if(url.pathname.startsWith('/admin/api/support/'))return support(request,env,url,{body,json,b64,unb64,hmac,normalizeCode,codeDigest,codeCipher},true);
  if(request.method==='GET'&&url.pathname==='/admin/api/licenses') {
    const offset=Math.floor(Math.max(0,Number(url.searchParams.get('offset'))||0));
    const orderBy={
      custom:'l.sort_position ASC,l.id ASC',
      created_desc:'l.created_at DESC,l.id ASC',
      name_asc:"CASE WHEN TRIM(l.note)='' THEN 1 ELSE 0 END,l.note COLLATE NOCASE ASC,l.id ASC",
      name_desc:"CASE WHEN TRIM(l.note)='' THEN 1 ELSE 0 END,l.note COLLATE NOCASE DESC,l.id ASC",
      activated_desc:'CASE WHEN l.first_activated_at IS NULL THEN 1 ELSE 0 END,l.first_activated_at DESC,l.note COLLATE NOCASE ASC,l.id ASC',
      activated_asc:'CASE WHEN l.first_activated_at IS NULL THEN 1 ELSE 0 END,l.first_activated_at ASC,l.note COLLATE NOCASE ASC,l.id ASC',
      usage_desc:'COALESCE(u.total_seconds,0) DESC,l.id ASC'
    }[url.searchParams.get('sort')]||'l.created_at DESC,l.id ASC';
    const rows=await env.DB.prepare(`SELECT l.id,l.prefix,l.note,l.status,l.expires_at,l.source_id,l.device_hash,l.binding_version,l.created_at,l.last_verified_at,l.first_activated_at AS activated_at,l.code_ciphertext,
      l.service_mask,l.grok_enabled,l.antigravity_enabled,l.workbuddy_enabled,l.services_version,l.daily_limit_seconds,l.credit_limit_microcredits,l.daily_settings_version,l.daily_reset_minute,l.daily_pending_reset_minute,l.daily_reset_effective_at,l.daily_reset_anchor_at,
      (SELECT revision FROM admin_order_state WHERE id=1) AS order_revision,l.device_limit,l.sort_position,(SELECT COUNT(*) FROM license_devices d WHERE d.license_id=l.id) AS bound_devices,
      COALESCE(u.total_seconds,0) AS usage_seconds,u.last_seen_at AS usage_last_seen_at,
      CASE WHEN u.active=1 AND u.last_seen_at>=? AND u.binding_version=l.binding_version
        AND l.status='active' AND (l.expires_at IS NULL OR l.expires_at>?) THEN 1 ELSE 0 END AS usage_online,
      CASE WHEN u.license_id IS NULL THEN 0 ELSE 1 END AS usage_tracked
      FROM licenses l LEFT JOIN license_usage u ON u.license_id=l.id ORDER BY ${orderBy} LIMIT 100 OFFSET ?`)
      .bind(now()-USAGE_WINDOW,now(),offset).all();
    const order=rows.results.length?{revision:rows.results[0].order_revision}:await env.DB.prepare('SELECT revision FROM admin_order_state WHERE id=1').first();
    return json({licenses:await adminLicenseRows(env,await creditSummaries(env,await dailySummaries(env,rows.results,now()))),offset,orderRevision:order.revision});
  }
  const licensePath=/^\/admin\/api\/licenses\/([a-f0-9-]{36})$/.exec(url.pathname);
  if(request.method==='DELETE'&&licensePath) {
    const [,id]=licensePath;
    const result=await env.DB.batch([
      env.DB.prepare('DELETE FROM licenses WHERE id = ?').bind(id),
      env.DB.prepare('INSERT INTO admin_events(action,license_id,created_at) SELECT ?,?,? WHERE changes() = 1').bind('delete',id,now())
    ]);
    // D1 also counts cascaded usage deletion in the affected-row metadata.
    if(result[0].meta.changes<1)fail('not_found',404);
    return json({ok:true});
  }
  if(request.method!=='POST')fail('not_found',404);
  const b=await body(request);
  if(url.pathname==='/admin/api/licenses') {
    if(b.action==='set-services')return json(await updateLicenseServices(env,b,now()));
    if(b.action==='set-source'){
      if(typeof b.id!=='string'||!/^[a-f0-9-]{36}$/.test(b.id)||typeof b.sourceId!=='string'||!b.sourceId||b.sourceId.length>100
        ||typeof b.expectedSourceId!=='string'||!b.expectedSourceId||b.expectedSourceId.length>100)fail('invalid_request');
      const row=await license(env,b.id);if(!row)fail('not_found',404);
      if(row.status==='replaced')fail('already_replaced',409);
      // A lost acknowledgement can be retried without reapplying the change.
      if(row.source_id===b.sourceId)return json({ok:true,id:row.id,sourceId:row.source_id,changed:false});
      if(row.source_id!==b.expectedSourceId)fail('source_assignment_changed',409);
      // Verify configuration, enabled state and Copilot access before changing
      // the association. Reuse the existing bounded source validation window.
      await getUpstream(env,b.sourceId);
      const results=await env.DB.batch([
        env.DB.prepare(`UPDATE licenses SET source_id=? WHERE id=? AND source_id=? AND binding_version=? AND status!='replaced'
          AND EXISTS(SELECT 1 FROM sources WHERE id=? AND enabled=1)`)
          .bind(b.sourceId,row.id,b.expectedSourceId,row.binding_version,b.sourceId),
        env.DB.prepare('INSERT INTO admin_events(action,license_id,created_at) SELECT ?,?,? WHERE changes()=1')
          .bind('set-source',row.id,now())
      ]);
      if(results[0].meta.changes!==1)fail('source_assignment_changed',409);
      return json({ok:true,id:row.id,sourceId:b.sourceId,changed:true});
    }
    if(b.action==='set-device-limit'){
      const limit=deviceLimit(b.deviceLimit);if(typeof b.id!=='string')fail('invalid_request');
      const result=await env.DB.prepare(`UPDATE licenses SET device_limit=?,daily_settings_version=daily_settings_version+1
        WHERE id=? AND status!='replaced' AND (SELECT COUNT(*) FROM license_devices WHERE license_id=licenses.id)<=?`).bind(limit,b.id,limit).run();
      if(result.meta.changes!==1){const row=await license(env,b.id);if(!row)fail('not_found',404);if(row.status==='replaced')fail('already_replaced',409);fail('device_limit_below_bound',409);}
      await audit(env,'set-device-limit',b.id);return json({ok:true,deviceLimit:limit});
    }
    if(b.action==='reorder-users'){
      if(!Array.isArray(b.ids)||b.ids.length<1||b.ids.length>100||new Set(b.ids).size!==b.ids.length||b.ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))||!Number.isSafeInteger(b.revision))fail('invalid_request');
      const ids=b.ids;
      // Reorder only this page's existing slots; other pages keep their order.
      const results=await env.DB.batch([
        env.DB.prepare(`UPDATE admin_order_state SET revision=revision+1 WHERE id=1 AND revision=?
          AND (SELECT COUNT(*) FROM licenses WHERE id IN (SELECT value FROM json_each(?)))=?`).bind(b.revision,JSON.stringify(ids),ids.length),
        env.DB.prepare(`WITH slots AS MATERIALIZED (SELECT sort_position,ROW_NUMBER() OVER (ORDER BY sort_position,id) AS rank FROM licenses WHERE id IN (SELECT value FROM json_each(?))),
          desired AS (SELECT value AS id,CAST(key AS INTEGER)+1 AS rank FROM json_each(?))
          UPDATE licenses SET sort_position=(SELECT slots.sort_position FROM slots JOIN desired USING(rank) WHERE desired.id=licenses.id)
          WHERE id IN (SELECT value FROM json_each(?)) AND changes()=1`).bind(JSON.stringify(ids),JSON.stringify(ids),JSON.stringify(ids))
      ]);
      if(results[0].meta.changes!==1)fail('order_changed',409);
      return json({ok:true,orderRevision:b.revision+1});
    }
    if(b.action==='set-daily-limit'){
      if(typeof b.id!=='string')fail('invalid_request');
      const result=await setDailyLimit(env,b.id,dailySettings(b),now());
      await audit(env,'set-daily-limit',b.id);return json(result);
    }
    if(b.action==='rename-user'){
      if(typeof b.id!=='string'||typeof b.note!=='string'||!b.note.trim()||b.note.trim().length>180)fail('invalid_request');
      const result=await env.DB.prepare('UPDATE licenses SET note=? WHERE id=?').bind(b.note.trim(),b.id).run();
      if(result.meta.changes!==1)fail('not_found',404);
      await audit(env,'rename-user',b.id);return json({ok:true});
    }
    if(b.action!==undefined)fail('invalid_request');
    const count=b.count??1;if(!Number.isInteger(count)||count<1||count>10)fail('invalid_count');
    const records=[];for(let i=0;i<count;i++)records.push(await newLicense(env,{...b,note:count>1?`${b.note||''} ${i+1}`:b.note||''}));
    await env.DB.batch(records.map(r=>r.statement));
    await audit(env,'issue',records.map(r=>r.id).join(','));
    return json({codes:records.map(({id,code,mask,grok,antigravity,workbuddy})=>({id,code,...serviceSnapshot({service_mask:mask,grok_enabled:grok,antigravity_enabled:antigravity,workbuddy_enabled:workbuddy,services_version:0})}))},201);
  }
  const savedCode=/^\/admin\/api\/licenses\/([a-f0-9-]{36})\/store-code$/.exec(url.pathname);
  if(savedCode){
    const row=await license(env,savedCode[1]);if(!row)fail('not_found',404);
    const normalized=normalizeCode(b.code);
    if(!await equalSecret(row.code_digest,await codeDigest(env,normalized)))fail('code_does_not_match',409);
    const code='TX-'+normalized.slice(2).match(/.{1,5}/g).join('-');
    const encrypted=await (await codeCipher(env)).encrypt(row.id,code);
    await env.DB.prepare('UPDATE licenses SET code_ciphertext = ? WHERE id = ? AND code_digest = ?').bind(encrypted,row.id,row.code_digest).run();
    await audit(env,'store-code',row.id);return json({ok:true,code});
  }
  const renew=/^\/admin\/api\/licenses\/([a-f0-9-]{36})\/renew$/.exec(url.pathname);
  if(renew){
    const [,id]=renew,row=await license(env,id);if(!row)fail('not_found',404);
    if(row.status==='replaced')fail('already_replaced',409);
    const expires=b.expiresAt??null;
    if(expires!==null&&(!Number.isSafeInteger(expires)||expires<=now()))fail('invalid_expiry');
    const result=await env.DB.prepare("UPDATE licenses SET expires_at = ? WHERE id = ? AND binding_version = ? AND status != 'replaced'")
      .bind(expires,id,row.binding_version).run();
    if(result.meta.changes!==1)fail('authorization_changed',409);
    await audit(env,'renew',id);return json({ok:true});
  }
  const match=/^\/admin\/api\/licenses\/([a-f0-9-]{36})\/(disable|enable|replace)$/.exec(url.pathname);
  if(match) {
    const [,id,action]=match;const row=await license(env,id);if(!row)fail('not_found',404);
    if(row.status==='replaced')fail('already_replaced',409);
    if(action==='replace') {
      const expires=b.expiresAt===undefined?row.expires_at:b.expiresAt;
      const fresh=await newLicense(env,{note:row.note,expiresAt:expires,sourceId:row.source_id,deviceLimit:row.device_limit,services:serviceSnapshot(row).services,
        quotaMode:quotaMode(row),creditLimit:row.credit_limit_microcredits==null?null:row.credit_limit_microcredits/1000000,dailyLimit:row.daily_limit_seconds===null?null:row.daily_limit_seconds/60,resetTime:resetText(dailyPeriod(row,now()).minute)});
      // Guard replacement races with an insert trigger condition in the same transaction.
      const result=await env.DB.batch([
        env.DB.prepare("UPDATE licenses SET status='replaced',binding_version=binding_version+1 WHERE id=? AND binding_version=? AND services_version=? AND status != 'replaced'").bind(id,row.binding_version,row.services_version),
        env.DB.prepare('INSERT INTO licenses(id,code_digest,prefix,note,expires_at,source_id,created_at,code_ciphertext,daily_limit_seconds,credit_limit_microcredits,daily_reset_minute,device_limit,service_mask,grok_enabled,antigravity_enabled,workbuddy_enabled) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() >= 1')
          .bind(fresh.id,await codeDigest(env,fresh.code),fresh.code.slice(0,8),row.note,expires,row.source_id,now(),fresh.codeCiphertext,fresh.daily.limit,fresh.daily.creditLimit,fresh.daily.minute??0,fresh.devices,fresh.mask,fresh.grok,fresh.antigravity,fresh.workbuddy)
      ]);
      // Replacement also revokes support sessions through a trigger; D1's
      // affected-row count includes those deletions.
      if(result[0].meta.changes<1)fail('authorization_changed',409);
      await audit(env,'replace',id);return json({id:fresh.id,code:fresh.code,...serviceSnapshot({service_mask:fresh.mask,grok_enabled:fresh.grok,antigravity_enabled:fresh.antigravity,workbuddy_enabled:fresh.workbuddy,services_version:0})});
    }
    const result=await env.DB.prepare("UPDATE licenses SET status=?,binding_version=binding_version+1 WHERE id=? AND binding_version=? AND status != 'replaced'")
      .bind(action==='enable'?'active':'disabled',id,row.binding_version).run();
    if(result.meta.changes!==1)fail('authorization_changed',409);
    await audit(env,action,id);return json({ok:true});
  }
  if(url.pathname==='/admin/api/upstream-check') {
    if(b.action==='refresh-credit-rates'){
      try {
        return json({ok:true,...await refreshCreditRates(env,{minAgeSeconds:86400})});
      } catch(error) {
        if(error.code==='credit_rate_refresh_failed'){
          return json({ok:false,error:'credit_rate_refresh_failed',sources:error.diagnostics},503);
        }
        throw error;
      }
    }
    if(b.action==='license-usage-history'||b.action==='license-credit-history'){
      if(typeof b.id!=='string')fail('invalid_request');
      const row=await license(env,b.id);if(!row)fail('not_found',404);
      return json(await (b.action==='license-credit-history'?creditHistory:dailyHistory)(env,row,b.days??7,now()));
    }
    // Source commands share the authenticated management transport accepted by
    // our EdgeOne entry, keeping both entry and clients compatible.
    if(b.action!==undefined)return json(await sourceAction(env,b,{upstreamJson,audit,validateSource:(id)=>getUpstream(env,id)}));
    const sourceId=b.sourceId??'default';
    if(typeof sourceId!=='string'||sourceId.length>100)fail('invalid_request');
    const token=await getUpstream(env,sourceId,true);
    const data=await upstreamJson('https://api.githubcopilot.com/models',
      {Authorization:`Bearer ${token.token}`,'User-Agent':'GitHubCopilotChat/0.38.2','Editor-Version':'vscode/1.110.1','Editor-Plugin-Version':'copilot-chat/0.38.2','Copilot-Integration-Id':'vscode-chat'},'copilot_models');
    if(!data||!Array.isArray(data.data))fail('copilot_models_invalid_response',503);
    return json({ok:true,credentialCheckedAt:token.checkedAt,models:data.data.filter(m=>m&&typeof m.id==='string'&&/openai/i.test(m.vendor||'')).map(m=>m.id)});
  }
  fail('not_found',404);
}
export default {
  async fetch(request,env,ctx) {
    try {
      const url=new URL(request.url);
      if(url.pathname==='/health')return json({ok:true,service:'TokenX licensing',configured:!!(env.DB&&env.ADMIN_SECRET&&env.LICENSE_SECRET&&env.SESSION_SECRET&&env.COPILOT_GITHUB_TOKEN)});
      const adminPage=url.pathname==='/admin'||url.pathname==='/admin/';
      const supportPage=['/support','/support/','/support.html'].includes(url.pathname);
      const staticAsset=['/admin.js','/admin.css','/admin-support.js','/admin-support.css','/support.js','/support.css','/support-embed.css','/tokenx-wordmark.svg','/tokenx.svg','/tokenx-app-icon.png','/site.webmanifest'].includes(url.pathname);
      if((adminPage||supportPage||staticAsset)&&['GET','HEAD'].includes(request.method)) {
        const path=adminPage?'/':supportPage?'/support':url.pathname;
        const response=await env.ASSETS.fetch(new Request(url.origin+path,request));
        const headers=new Headers(response.headers);headers.set('Cache-Control','no-store');headers.set('X-Frame-Options',supportPage?'SAMEORIGIN':'DENY');headers.set('Referrer-Policy','no-referrer');headers.set('X-Content-Type-Options','nosniff');
        headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors "+(supportPage?"'self'":"'none'")+"; base-uri 'none'; form-action 'self'");
        return new Response(response.body,{status:response.status,headers});
      }
      required(env);
      if(url.pathname==='/v1/releases/latest'&&['GET','HEAD'].includes(request.method)){
        const response=json(await latestRelease(env));
        return request.method==='HEAD'?new Response(null,{status:response.status,headers:response.headers}):response;
      }
      if(url.pathname.startsWith('/admin/api/'))return await admin(request,env,url);
      if(url.pathname.startsWith('/support/api/'))return await support(request,env,url,{body,json,b64,unb64,hmac,normalizeCode,codeDigest,codeCipher,
        notifyEmail:id=>scheduleSupportEmail(env,ctx,id)});
      if(request.method!=='POST')fail('not_found',404);
      if(url.pathname==='/v1/challenge')return await challenge(request,env);
      if(url.pathname==='/v1/activate')return await prove(request,env,'activate');
      if(url.pathname==='/v1/renew')return await prove(request,env,'renew');
      if(url.pathname==='/v1/usage')return await usageReport(request,env);
      if(url.pathname==='/v1/credits')return await creditReport(request,env);
      if(url.pathname==='/v1/inbox')return await clientInbox(request,env,{body,json,readSession,unb64});
      fail('not_found',404);
    } catch(error) {
      if(error instanceof ServicePermissionError)return json({ok:false,error:error.code,...error.details},error.status);
      const known=error instanceof ApiError||error instanceof CredentialError||error instanceof SourceError||error instanceof DailyError||error instanceof QuotaError||error instanceof CreditError||error instanceof SupportError||error instanceof InboxError||error instanceof ReleaseError;
      if(!known)console.error(JSON.stringify({event:'service_error',category:'unexpected'}));
      return json({ok:false,error:known?error.code:'service_unavailable',...(error instanceof SupportError?error.details:{})},known?error.status:503);
    }
  },
  async scheduled(_event,env) {
    if(_event.cron==='*/5 * * * *'){
      await Promise.all([flushSupportEmail(env),reconcileCreditRates(env)]);
      return;
    }
    if(_event.cron==='17 * * * *'){
      try {
        await refreshCreditRates(env,{minAgeSeconds:86400});
      } catch(error) {
        console.error(JSON.stringify({event:'credit_price_refresh_failed',sources:error.diagnostics||[]}));
      }
    }
    await env.DB.prepare('DELETE FROM challenges WHERE expires_at <= ?').bind(now()).run();
    await env.DB.prepare('DELETE FROM admin_events WHERE created_at < ?').bind(now()-90*86400).run();
    await env.DB.prepare('DELETE FROM source_credential_cache WHERE updated_at<? AND lock_until<=?').bind(now()-30*86400,now()).run();
    await cleanupCredits(env,now());
    await cleanupSupport(env,now());
    await cleanupSupportEmail(env,now());
  }
};
