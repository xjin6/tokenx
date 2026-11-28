const utf8=new TextEncoder(),VALID_FOR=60,LOCK_FOR=20;
export class CredentialError extends Error{
  constructor(code,status=503,confirmedInvalid=false){super(code);this.code=code;this.status=status;this.confirmedInvalid=confirmedInvalid;}
}
const fail=(code,status,invalid)=>{throw new CredentialError(code,status,invalid);};
const now=()=>Math.floor(Date.now()/1000);
const b64=value=>btoa(String.fromCharCode(...new Uint8Array(value))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const unb64=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
export async function credentialIdentity(env,source){
  if(!source)fail('source_unavailable');
  if(!/^COPILOT_GITHUB_TOKEN(?:_[A-Z0-9_]+)?$/.test(source.secret_name))fail('source_not_configured');
  const token=typeof env[source.secret_name]==='string'?env[source.secret_name].trim():'';
  if(!token)fail('source_not_configured');
  if(!/^[\x21-\x7e]+$/.test(token))fail('source_token_format');
  const key=await crypto.subtle.importKey('raw',utf8.encode(env.LICENSE_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const fingerprint=b64(await crypto.subtle.sign('HMAC',key,utf8.encode('upstream:v1:'+source.id+':'+source.secret_name+':'+token)));
  return {token,fingerprint,sourceId:source.id,secretName:source.secret_name};
}
export async function credentialCache(env,identity){return env.DB.prepare('SELECT * FROM source_credential_cache WHERE source_id=? AND fingerprint=?').bind(identity.sourceId,identity.fingerprint).first();}
async function cipher(env,identity){
  const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',utf8.encode('source-cache:v2:'+env.SESSION_SECRET)),'AES-GCM',false,['encrypt','decrypt']);
  const additionalData=utf8.encode(identity.sourceId+':'+identity.fingerprint);
  return {async seal(token){const iv=crypto.getRandomValues(new Uint8Array(12));return b64(iv)+'.'+b64(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,utf8.encode(token)));},
    async open(value){const [iv,data]=value.split('.');return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv),additionalData},key,unb64(data)));}};
}
const stillEnabled=`EXISTS(SELECT 1 FROM sources WHERE id=? AND enabled=1 AND secret_name=?)`;
export async function sourceCredential(env,sourceId,upstreamJson,{force=false}={}){
  const source=await env.DB.prepare('SELECT * FROM sources WHERE id=?').bind(sourceId).first();
  if(!source||!source.enabled)fail('source_unavailable');
  const identity=await credentialIdentity(env,source),t=now(),crypt=await cipher(env,identity);
  let row=await credentialCache(env,identity);
  if(!row){await env.DB.prepare(`INSERT OR IGNORE INTO source_credential_cache(source_id,fingerprint,updated_at)
    SELECT ?,?,? WHERE ${stillEnabled}`).bind(sourceId,identity.fingerprint,t,sourceId,identity.secretName).run();row=await credentialCache(env,identity);}
  if(!row)fail('source_unavailable');
  if(!force){
    if(row.invalid_code&&(row.checked_at>t-VALID_FOR||row.retry_after>t))fail(row.invalid_code,503,true);
    if(row.error_code&&row.retry_after>t)fail(row.error_code);
    if(!row.invalid_code&&!row.error_code&&row.checked_at>t-VALID_FOR&&row.cached_token&&row.token_expires>t+120){
      try{return {token:await crypt.open(row.cached_token),expires_at:row.token_expires,checkedAt:row.checked_at,fingerprint:identity.fingerprint};}catch{}
    }
  }
  const lock=crypto.randomUUID();
  const acquired=await env.DB.prepare(`UPDATE source_credential_cache SET lock_token=?,lock_until=?,updated_at=?
    WHERE source_id=? AND fingerprint=? AND lock_until<=? AND ${stillEnabled}`)
    .bind(lock,t+LOCK_FOR,t,sourceId,identity.fingerprint,t,sourceId,identity.secretName).run();
  if(acquired.meta.changes!==1){
    // Coalesce concurrent renewals instead of failing every client but the
    // validator. Never fall back to the previous credential while it checks.
    for(const delay of [150,300,600,1200,2400,4000]){
      await new Promise(resolve=>setTimeout(resolve,delay));
      const ready=await credentialCache(env,identity);
      if(!ready||ready.lock_token)continue;
      if(ready.invalid_code)fail(ready.invalid_code,503,true);
      if(ready.error_code)fail(ready.error_code);
      if(ready.checked_at>=t&&ready.cached_token&&ready.token_expires>now()+120){
        try{return {token:await crypt.open(ready.cached_token),expires_at:ready.token_expires,checkedAt:ready.checked_at,fingerprint:identity.fingerprint};}catch{}
      }
    }
    fail('upstream_busy');
  }
  try{
    // Another validator may have finished after our first read but before we
    // acquired this lock. Preserve its confirmed revocation and avoid repeating
    // a fresh successful exchange from a stale pre-lock snapshot.
    row=await credentialCache(env,identity);
    if(!row||row.lock_token!==lock)fail('upstream_busy');
    const lockedAt=now();
    if(!force){
      if(row.invalid_code&&(row.checked_at>lockedAt-VALID_FOR||row.retry_after>lockedAt))fail(row.invalid_code,503,true);
      if(row.error_code&&row.retry_after>lockedAt)fail(row.error_code);
      if(!row.invalid_code&&!row.error_code&&row.checked_at>lockedAt-VALID_FOR&&row.cached_token&&row.token_expires>lockedAt+120){
        try{return {token:await crypt.open(row.cached_token),expires_at:row.token_expires,checkedAt:row.checked_at,fingerprint:identity.fingerprint};}catch{}
      }
    }
    let data;
    try{
      // A fresh exchange validates both the current GitHub credential and its
      // Copilot access. The model-list cache is never an authentication check.
      data=await upstreamJson('https://api.github.com/copilot_internal/v2/token',{
        Authorization:'token '+identity.token,'User-Agent':'GitHubCopilotChat/0.38.2',
        'Editor-Version':'vscode/1.110.1','Editor-Plugin-Version':'copilot-chat/0.38.2'
      },'github_token');
      if(!data||typeof data.token!=='string'||!Number.isFinite(data.expires_at)||data.expires_at<=now()+120)fail('github_token_invalid_response');
    }catch(error){
      const code=typeof error.code==='string'?error.code:'github_token_network_error';
      const invalid=['github_token_unauthorized','github_token_forbidden'].includes(code);
      const failedAt=now();
      const saved=await env.DB.prepare(`UPDATE source_credential_cache SET invalid_code=?,error_code=?,checked_at=?,retry_after=?,
        cached_token=CASE WHEN ? THEN NULL ELSE cached_token END,token_expires=CASE WHEN ? THEN 0 ELSE token_expires END,
        updated_at=?,lock_token=NULL,lock_until=0 WHERE source_id=? AND fingerprint=? AND lock_token=?`)
        .bind(invalid?code:row.invalid_code,invalid?null:code,invalid?failedAt:row.checked_at,failedAt+(code==='upstream_rate_limited'?60:15),invalid?1:0,invalid?1:0,failedAt,sourceId,identity.fingerprint,lock).run();
      if(saved.meta.changes!==1)fail('upstream_busy');
      fail(invalid?code:row.invalid_code||code,503,invalid||!!row.invalid_code);
    }
    const checkedAt=now();
    const saved=await env.DB.prepare(`UPDATE source_credential_cache SET cached_token=?,token_expires=?,checked_at=?,invalid_code=NULL,
      error_code=NULL,retry_after=0,lock_token=NULL,lock_until=0,updated_at=?
      WHERE source_id=? AND fingerprint=? AND lock_token=? AND ${stillEnabled}`)
      .bind(await crypt.seal(data.token),data.expires_at,checkedAt,checkedAt,sourceId,identity.fingerprint,lock,sourceId,identity.secretName).run();
    if(saved.meta.changes!==1)fail('upstream_busy');
    return {token:data.token,expires_at:data.expires_at,checkedAt,fingerprint:identity.fingerprint};
  }finally{
    // A timed-out older request cannot release another validator's lock.
    await env.DB.prepare('UPDATE source_credential_cache SET lock_token=NULL,lock_until=0 WHERE source_id=? AND fingerprint=? AND lock_token=?')
      .bind(sourceId,identity.fingerprint,lock).run();
  }
}
