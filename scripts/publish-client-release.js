'use strict';

const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AppUpdater,verifyRelease}=require('../lib/app-updater');
async function json(response){
 if(!response.body)throw Error('Empty release-service response');const reader=response.body.getReader(),chunks=[];let length=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>65536)throw Error('Release-service response is too large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function publish({document,serviceUrl,adminSecret,keys,fetchImpl=fetch}){
 const origin=new URL(serviceUrl);
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/')throw Error('Use the trusted HTTPS licensing service origin.');
 if(typeof adminSecret!=='string'||adminSecret.length<32)throw Error('Set TOKENX_ADMIN_SECRET in this shell before publication.');
 const manifest=verifyRelease(document.release,keys);
 // Validate the actual hosted bytes before telling clients an update exists.
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'tokenx-publish-check-'));
 try{
  for(const target of Object.keys(manifest.artifacts)){
   const updater=new AppUpdater({currentVersion:'0.0.0',keys,platform:target==='darwin-universal'?'darwin':'win32',arch:target==='darwin-universal'?'arm64':'x64',packaged:false,cacheDir:work,fetchRelease:async()=>({release:document.release}),fetch:fetchImpl});
   await updater.check();await updater.download();
  }
  const response=await fetchImpl(new URL('/admin/api/releases',origin),{method:'POST',redirect:'error',credentials:'omit',headers:{'Content-Type':'application/json',Authorization:'Bearer '+adminSecret},body:JSON.stringify({release:document.release}),signal:AbortSignal.timeout(30000)});
  const result=await json(response);if(!response.ok||result.ok!==true)throw Error('Release publication failed: '+(result.error||response.status));
  const verified=await fetchImpl(new URL('/v1/releases/latest',origin),{redirect:'error',credentials:'omit',headers:{Accept:'application/json'},signal:AbortSignal.timeout(20000)});
  const latest=await json(verified);if(!verified.ok||JSON.stringify(latest.release)!==JSON.stringify(document.release))throw Error('Publication acknowledged but public feed needs verification.');
  return {ok:true,version:manifest.version,platforms:Object.keys(manifest.artifacts)};
 }finally{fs.rmSync(work,{recursive:true,force:true});}
}
if(require.main===module){
 (async()=>{const filename=process.argv[2];if(!filename)throw Error('Usage: node scripts/publish-client-release.js signed-release.json [https://service.example]');const keys=require('../assets/update-config.json').keys;const serviceUrl=process.argv[3]||require('../assets/service-config.json').licenseServiceUrl;const result=await publish({document:JSON.parse(fs.readFileSync(filename,'utf8')),serviceUrl,adminSecret:process.env.TOKENX_ADMIN_SECRET,keys});console.log('Published TokenX '+result.version+' for '+result.platforms.join(', '));})().catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={publish};
