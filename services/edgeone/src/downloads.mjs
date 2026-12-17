import publishedReleases from './releases.json' with {type:'json'};

const PREFIX='/downloads/';
// Both names already belong to this Makers project. Use its other public
// hostname so native same-site origin lookup cannot bypass Makers static routing.
const ASSET_ORIGINS=['https://tokenx-access-entry-u6iytjp7.edgeone.dev','https://auth.tokenx.dns.army'];
const MAX_ARCHIVE=512*1024*1024;
const MAX_PART=20*1024*1024;
const GITHUB_RELEASE_ASSETS={
  'TokenX-2.4.4-mac.zip':'https://github.com/xjin6/tokenx/releases/download/v2.4.4/TokenX_Mac.zip',
  'TokenX-2.4.4-windows.exe':'https://github.com/xjin6/tokenx/releases/download/v2.4.4/tokenx.exe',
  'TokenX-2.5.0-mac.zip':'https://github.com/xjin6/tokenx/releases/download/v2.5.0/TokenX_Mac.zip',
  'TokenX-2.5.0-windows.exe':'https://github.com/xjin6/tokenx/releases/download/v2.5.0/tokenx.exe',
  'TokenX-3.1.1-mac.zip':'https://github.com/xjin6/tokenx/releases/download/v3.1.1/TokenX.zip',
  'TokenX-3.1.1-windows.exe':'https://github.com/xjin6/tokenx/releases/download/v3.1.1/TokenX.exe',
  'TokenX-3.2.5-mac.zip':'https://github.com/xjin6/tokenx/releases/download/v3.2.5/TokenX.zip',
  'TokenX-3.2.5-windows.exe':'https://github.com/xjin6/tokenx/releases/download/v3.2.5/TokenX.exe',
  'TokenX-3.2.6-mac.zip':'https://github.com/xjin6/tokenx/releases/download/v3.2.6/TokenX.zip',
  'TokenX-3.2.6-windows.exe':'https://github.com/xjin6/tokenx/releases/download/v3.2.6/TokenX.exe',
};
function headers(type='application/json'){
  return new Headers({'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','X-TokenX-Download':'static-parts-v4'});
}
function failure(code,status,reason){return new Response(JSON.stringify({ok:false,error:code,...(reason?{reason}:{})}),{status,headers:headers()});}
function validateRelease(item){
  if(!item||!Number.isSafeInteger(item.size)||item.size<1||item.size>MAX_ARCHIVE||!/^[a-f0-9]{64}$/.test(item.sha256)
    ||!Array.isArray(item.parts)||!item.parts.length||item.parts.length>32)throw Error('invalid_release_asset');
  let size=0;const seen=new Set();
  for(const part of item.parts){
    if(!part||typeof part.path!=='string'||!/^\/releases\/\d+\.\d+\.\d+\/(?:mac|windows)\/[a-f0-9]{12,64}-part-\d{3}\.bin$/.test(part.path)
      ||!Number.isSafeInteger(part.size)||part.size<1||part.size>MAX_PART||seen.has(part.path))throw Error('invalid_release_asset');
    seen.add(part.path);size+=part.size;
  }
  if(size!==item.size)throw Error('invalid_release_asset');
  return item;
}

// Static files win over the catch-all edge route in Makers. Only this fixed
// metadata map may choose parts; no caller URL or credentials are forwarded.
export async function releaseDownload(context,options={}){
  const request=context.request,url=new URL(request.url);
  if(!url.pathname.startsWith(PREFIX))return null;
  const name=url.pathname.slice(PREFIX.length),releases=options.releases||publishedReleases;
  if(url.search||!/^TokenX-[0-9.]+-(?:mac|windows)\.(?:zip|exe)$/.test(name)||!Object.hasOwn(releases,name))return failure('download_not_found',404);
  if(!['GET','HEAD'].includes(request.method))return failure('method_not_allowed',405);
  let item;try{item=validateRelease(releases[name]);}catch{return failure('download_not_configured',503);}
  const outgoing=headers(name.endsWith('.zip')?'application/zip':'application/octet-stream');
  outgoing.set('Content-Length',String(item.size));outgoing.set('Content-Disposition','attachment; filename="'+name+'"');
  outgoing.set('X-TokenX-Artifact-Length',String(item.size));
  outgoing.set('ETag','"'+item.sha256+'"');outgoing.set('Accept-Ranges','none');
  if(request.headers.has('Range')){const denied=headers();denied.set('Content-Range','bytes */'+item.size);return new Response(null,{status:416,headers:denied});}
  if(request.method==='HEAD')return new Response(null,{status:200,headers:outgoing});
  const githubTarget=(options.githubAssets||GITHUB_RELEASE_ASSETS)[name];
  if(typeof context.waitUntil!=='function'||url.protocol!=='https:'){
    if(!githubTarget)return failure('download_not_available',503);
    outgoing.set('Location',githubTarget);outgoing.set('Content-Length','0');outgoing.set('X-TokenX-Redirect','github-release');
    return new Response(null,{status:307,headers:outgoing});
  }
  const fetchImpl=options.fetchImpl||globalThis.fetch.bind(globalThis),controller=new AbortController();
  const assetOrigin=ASSET_ORIGINS.find(origin=>origin!==url.origin);
  const timeout=setTimeout(()=>controller.abort(),options.timeoutMs??900000);
  const cancelled=()=>controller.abort();request.signal?.addEventListener?.('abort',cancelled,{once:true});
  const clean=()=>{clearTimeout(timeout);request.signal?.removeEventListener?.('abort',cancelled);};
  async function partResponse(part){
    const response=await fetchImpl(assetOrigin+part.path,{method:'GET',redirect:'manual',signal:controller.signal,
      headers:{Host:new URL(assetOrigin).host,'Accept-Encoding':'identity'},eo:{timeoutSetting:{connectTimeout:10000,writeTimeout:10000,readTimeout:300000}}});
    const length=response.headers.get('Content-Length'),encoding=response.headers.get('Content-Encoding');
    if(response.status!==200||!response.body||length===null||!/^\d+$/.test(length)||Number(length)!==part.size
      ||encoding&&encoding!=='identity'){
      try{await response.body?.cancel();}catch{}
      const reason=response.status!==200?'status_'+response.status:!response.body?'no_body':encoding&&encoding!=='identity'?'unexpected_encoding':'length_mismatch';
      throw Object.assign(Error('download_part_unavailable'),{downloadReason:reason});
    }
    return response;
  }
  let first;
  try{first=await partResponse(item.parts[0]);}catch(error){clean();controller.abort();return failure('download_part_unavailable',502,error.downloadReason||'fetch_throw');}
  const stream=new TransformStream();
  const transfer=(async()=>{
    try{
      for(let i=0;i<item.parts.length;i++){
        const response=i===0?first:await partResponse(item.parts[i]);
        // Makers grants only 200 ms of CPU per invocation. Native piping avoids
        // running JavaScript for every download chunk. Static parts require an
        // exact Content-Length; the client still verifies full size and signed
        // SHA-256 before any archive can be installed.
        await response.body.pipeTo(stream.writable,{preventClose:true,signal:controller.signal});
      }
      const writer=stream.writable.getWriter();
      try{await writer.close();}finally{writer.releaseLock();}
    }catch{
      controller.abort();try{await stream.writable.abort('download_interrupted');}catch{}
    }finally{clean();}
  })();
  context.waitUntil(transfer);
  return new Response(stream.readable,{status:200,headers:outgoing});
}

export {validateRelease};
