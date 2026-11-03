import updateConfig from '../../../assets/update-config.json' with {type:'json'};

export class ReleaseError extends Error {
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const fail=(code,status)=>{throw new ReleaseError(code,status);};
const utf8=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const MAX_INSTALLER=512*1024*1024;
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const only=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
function bytes(value){
  if(typeof value!=='string'||!value||!/^[A-Za-z0-9_-]+$/.test(value))fail('invalid_release');
  let data;try{data=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));}catch{fail('invalid_release');}
  const canonical=btoa(String.fromCharCode(...data)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
  if(canonical!==value)fail('invalid_release');
  return data;
}
export function releaseVersion(value){
  if(typeof value!=='string'||! /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value))fail('invalid_release');
  return value.split('.').map(Number);
}
function safeURL(value){
  if(typeof value!=='string'||value.length>2048)fail('invalid_release');
  let url;try{url=new URL(value);}catch{fail('invalid_release');}
  const host=url.hostname.toLowerCase();
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.port&&url.port!=='443'
    ||!host.includes('.')||host.includes(':')||/^[0-9.]+$/.test(host)||/(?:^|\.)(?:localhost|local|internal|lan)\.?$/.test(host))fail('invalid_release');
}
export async function verifyRelease(envelope,keys=updateConfig.keys,t=Math.floor(Date.now()/1000)){
  if(!only(envelope,['keyId','payload','signature'])||typeof envelope.keyId!=='string'||! /^[A-Za-z0-9_-]{1,80}$/.test(envelope.keyId)
    ||typeof envelope.payload!=='string'||envelope.payload.length>24000||typeof envelope.signature!=='string'||envelope.signature.length>100)fail('invalid_release');
  const pem=Object.hasOwn(keys||{},envelope.keyId)?keys[envelope.keyId]:null;
  if(typeof pem!=='string')fail('untrusted_release_key',403);
  const payload=bytes(envelope.payload),signature=bytes(envelope.signature);
  if(signature.length!==64)fail('invalid_release_signature',403);
  let valid=false;
  try{
    const encoded=pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g,'');
    const der=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const key=await crypto.subtle.importKey('spki',der,{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,signature,payload);
  }catch{}
  if(!valid)fail('invalid_release_signature',403);
  let manifest;try{manifest=JSON.parse(decoder.decode(payload));}catch{fail('invalid_release');}
  if(!only(manifest,['schema','channel','version','publishedAt','notes','artifacts'])||manifest.schema!==1||manifest.channel!=='stable'
    ||!Number.isSafeInteger(manifest.publishedAt)||manifest.publishedAt<=0||manifest.publishedAt>t+300
    ||typeof manifest.notes!=='string'||manifest.notes.length>8000||!object(manifest.artifacts))fail('invalid_release');
  const parts=releaseVersion(manifest.version),targets=Object.keys(manifest.artifacts);
  if(!targets.length||targets.length>2||targets.some(target=>!['darwin-universal','win32-x64'].includes(target)))fail('invalid_release');
  for(const target of targets){
    const artifact=manifest.artifacts[target];
    if(!only(artifact,['url','sha256','size','format'])||artifact.format!==(target==='darwin-universal'?'zip':'exe')
      ||typeof artifact.sha256!=='string'||!/^[a-f0-9]{64}$/.test(artifact.sha256)
      ||!Number.isSafeInteger(artifact.size)||artifact.size<1||artifact.size>MAX_INSTALLER)fail('invalid_release');
    safeURL(artifact.url);
  }
  return {manifest,parts,envelope:{keyId:envelope.keyId,payload:envelope.payload,signature:envelope.signature}};
}

export async function latestRelease(env,keys=updateConfig.keys){
  const row=await env.DB.prepare('SELECT envelope FROM client_releases ORDER BY major DESC,minor DESC,patch DESC LIMIT 1').first();
  if(!row)return {release:null};
  // Fail closed if stored metadata is damaged; never deliver an unsigned URL.
  let release;try{release=JSON.parse(row.envelope);await verifyRelease(release,keys);}catch{fail('release_unavailable',503);}
  return {release};
}
function addsPlatform(previous,next){
  if(previous.envelope.keyId!==next.envelope.keyId)return false;
  const a=previous.manifest,b=next.manifest;
  if(!['schema','channel','version','publishedAt','notes'].every(key=>a[key]===b[key]))return false;
  const before=Object.keys(a.artifacts),after=Object.keys(b.artifacts);
  return after.length>before.length&&before.every(target=>b.artifacts[target]
    &&['url','sha256','size','format'].every(key=>a.artifacts[target][key]===b.artifacts[target][key]));
}
export async function publishRelease(env,envelope,keys=updateConfig.keys,t=Math.floor(Date.now()/1000)){
  const checked=await verifyRelease(envelope,keys,t),serialized=JSON.stringify(checked.envelope);
  const [major,minor,patch]=checked.parts;
  const result=await env.DB.prepare(`INSERT OR IGNORE INTO client_releases(version,major,minor,patch,envelope,created_at)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM client_releases
      WHERE major>? OR (major=? AND minor>?) OR (major=? AND minor=? AND patch>=?))`)
    .bind(checked.manifest.version,major,minor,patch,serialized,t,major,major,minor,major,minor,patch).run();
  if(result.meta.changes!==1){
    const prior=await env.DB.prepare('SELECT envelope FROM client_releases WHERE version=?').bind(checked.manifest.version).first();
    if(prior?.envelope===serialized)return {ok:true,duplicate:true,...await latestRelease(env,keys)};
    if(prior){
      let previous;try{previous=await verifyRelease(JSON.parse(prior.envelope),keys,t);}catch{fail('release_unavailable',503);}
      // The signed format already supports both platforms. Permit an absent
      // platform to arrive later while freezing every published artifact,
      // release field and signing-key identity. Older clients need no changes.
      if(addsPlatform(previous,checked)){
        const updated=await env.DB.prepare(`UPDATE client_releases SET envelope=? WHERE version=? AND envelope=?
          AND NOT EXISTS(SELECT 1 FROM client_releases WHERE major>? OR (major=? AND minor>?) OR (major=? AND minor=? AND patch>?))`)
          .bind(serialized,checked.manifest.version,prior.envelope,major,major,minor,major,minor,patch).run();
        if(updated.meta.changes===1)return {ok:true,duplicate:false,platformAdded:true,release:checked.envelope};
        const current=await env.DB.prepare('SELECT envelope FROM client_releases WHERE version=?').bind(checked.manifest.version).first();
        if(current?.envelope===serialized)return {ok:true,duplicate:true,...await latestRelease(env,keys)};
        fail('release_version_conflict',409);
      }
    }
    fail(prior?'release_version_conflict':'release_downgrade',409);
  }
  return {ok:true,duplicate:false,release:checked.envelope};
}
