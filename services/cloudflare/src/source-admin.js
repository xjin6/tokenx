import {credentialIdentity,credentialCache} from './source-credentials.js';
// Account metadata and usage. Raw GitHub credentials remain in Worker Secrets.
export class SourceError extends Error {
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const now=()=>Math.floor(Date.now()/1000);
const tokenName=/^COPILOT_GITHUB_TOKEN(?:_[A-Z0-9_]+)?$/;
const fail=(code,status=400)=>{throw new SourceError(code,status);};
export function sourceLabel(number){
  let value=number,label='';while(value>0){value--;label=String.fromCharCode(65+value%26)+label;value=Math.floor(value/26);}return label||'?';
}
function tokenValue(env,row){
  // A database entry can only reference a dedicated upstream credential.
  if(!tokenName.test(row.secret_name))fail('source_not_configured',503);
  const value=env[row.secret_name];
  if(typeof value!=='string'||!value.trim())fail('source_not_configured',503);
  if(!/^[\x21-\x7e]+$/.test(value.trim()))fail('source_token_format',503);
  return value.trim();
}
export async function sourceById(env,id){
  if(typeof id!=='string'||id.length>100)fail('invalid_request');
  const row=await env.DB.prepare('SELECT * FROM sources WHERE id=?').bind(id).first();
  if(!row)fail('source_unavailable',404);return row;
}
export async function discoverSources(env){
  const names=Object.keys(env).filter(name=>tokenName.test(name)&&typeof env[name]==='string'&&env[name].trim()).sort();
  for(const name of names){
    const exists=await env.DB.prepare('SELECT id FROM sources WHERE secret_name=?').bind(name).first();
    if(exists)continue;
    const id=name==='COPILOT_GITHUB_TOKEN'?'default':'source-'+name.slice('COPILOT_GITHUB_TOKEN_'.length).toLowerCase();
    await env.DB.prepare(`INSERT OR IGNORE INTO sources(id,secret_name,source_number)
      SELECT ?,?,COALESCE(MAX(source_number),0)+1 FROM sources`).bind(id,name).run();
  }
  // Accommodate sources registered before this metadata migration.
  const unnumbered=await env.DB.prepare('SELECT id FROM sources WHERE source_number IS NULL ORDER BY id').all();
  for(const row of unnumbered.results)await env.DB.prepare('UPDATE sources SET source_number=(SELECT COALESCE(MAX(source_number),0)+1 FROM sources) WHERE id=? AND source_number IS NULL').bind(row.id).run();
}
function usageView(row){
  let snapshot=null;try{snapshot=JSON.parse(row.usage_json);}catch{}
  return {usage:snapshot,usageError:row.usage_error||null,usageCheckedAt:row.usage_checked_at||null,
    usageStale:!!snapshot&&(!!row.usage_error||snapshot.fetchedAt<now()-120)};
}
export async function listSources(env){
  await discoverSources(env);
  const rows=await env.DB.prepare(`SELECT s.*,(SELECT COUNT(*) FROM licenses l WHERE l.source_id=s.id AND l.status!='replaced') AS assigned_count
    FROM sources s ORDER BY s.source_number,s.id`).all();
  return {sources:await Promise.all(rows.results.map(async row=>{
    let configured=false,cache=null;try{const identity=await credentialIdentity(env,row);configured=true;cache=await credentialCache(env,identity);}catch{}
    return {id:row.id,key:sourceLabel(row.source_number),name:row.display_name||'Account '+sourceLabel(row.source_number),
      configured,enabled:!!row.enabled,available:!!row.enabled&&configured&&!cache?.invalid_code,credentialError:cache?.invalid_code||null,
      assignedCount:row.assigned_count,...usageView(cache||{})};
  }))};
}
export function normalizeUsage(data){
  const snap=data?.quota_snapshots?.premium_interactions;
  if(!snap||typeof snap!=='object')fail('usage_unavailable',503);
  // Missing/invalid counters must never look like zero usage or unlimited credit.
  const numeric=value=>value!==null&&value!==''&&['number','string'].includes(typeof value)&&Number.isFinite(Number(value))&&Number(value)>=0;
  if(!numeric(snap.credits_used))fail('usage_unavailable',503);
  const unlimited=snap.unlimited===true;
  if(!unlimited&&(!numeric(snap.entitlement)||Number(snap.entitlement)<=0))fail('usage_unavailable',503);
  const rawDate=data.quota_reset_date_utc||data.quota_reset_date;
  const resetDate=typeof rawDate==='string'&&/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(rawDate)&&Number.isFinite(Date.parse(rawDate))?rawDate.slice(0,10):null;
  return {creditsUsed:Number(snap.credits_used),entitlement:unlimited?null:Number(snap.entitlement),unlimited,resetDate,fetchedAt:now()};
}
export async function sourceUsage(env,id,upstreamJson,validateSource){
  const source=await sourceById(env,id),identity=await credentialIdentity(env,source);
  let row=await credentialCache(env,identity)||{};
  try{
    if(!source.enabled)fail('source_unavailable',503);
    await validateSource(id);
    if(row.usage_checked_at>now()-60)return usageView(row);
    const data=await upstreamJson('https://api.github.com/copilot_internal/user',{
      Authorization:'token '+identity.token,'User-Agent':'GitHubCopilotChat/0.38.2','Editor-Version':'vscode/1.110.1',
      'Editor-Plugin-Version':'copilot-chat/0.38.2','Copilot-Integration-Id':'vscode-chat',Accept:'application/json'
    },'account_usage');
    const usage=normalizeUsage(data);
    await env.DB.prepare('UPDATE source_credential_cache SET usage_json=?,usage_checked_at=?,usage_error=NULL,updated_at=? WHERE source_id=? AND fingerprint=?')
      .bind(JSON.stringify(usage),now(),now(),id,identity.fingerprint).run();
    return {usage,usageError:null,usageCheckedAt:now(),usageStale:false};
  }catch(error){
    const code=typeof error.code==='string'&&/^[a-z_]+$/.test(error.code)?error.code:'usage_unavailable';
    await env.DB.prepare('UPDATE source_credential_cache SET usage_checked_at=?,usage_error=?,updated_at=? WHERE source_id=? AND fingerprint=?')
      .bind(now(),code,now(),id,identity.fingerprint).run();
    return {...usageView(row),usageError:code,usageCheckedAt:now(),usageStale:!!row.usage_json};
  }
}
export async function sourceAction(env,b,{upstreamJson,audit,validateSource}){
  if(b.action==='list-sources')return listSources(env);
  const row=await sourceById(env,b.sourceId);
  if(b.action==='source-usage')return sourceUsage(env,row.id,upstreamJson,validateSource);
  if(b.action==='rename-source'){
    if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>60)fail('invalid_request');
    await env.DB.prepare('UPDATE sources SET display_name=? WHERE id=?').bind(b.name.trim(),row.id).run();
    await audit(env,'rename-source',row.id);return {ok:true};
  }
  if(b.action==='reveal-source-token'){
    const token=tokenValue(env,row);await audit(env,'reveal-source-token',row.id);return {token};
  }
  fail('invalid_request');
}
