const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const modulePromise=import('../edgeone/src/downloads.mjs');
const filename='TokenX-2.3.0-mac.zip',path='/downloads/'+filename;
function fixture(){
 const parts=[Buffer.from('first static part'),Buffer.from('second static part')],whole=Buffer.concat(parts);
 const item={size:whole.length,sha256:crypto.createHash('sha256').update(whole).digest('hex'),parts:parts.map((part,i)=>({path:'/releases/2.3.0/mac/abcdefabcdef-part-00'+(i+1)+'.bin',size:part.length}))};
 return {parts,whole,item,releases:{[filename]:item}};
}
async function call(request,options){
 const {releaseDownload}=await modulePromise,background=[];
 const response=await releaseDownload({request,waitUntil(p){background.push(p);}},options);
 return {response,drain:()=>Promise.all(background)};
}
const req=(suffix=path,options={})=>new Request('https://auth.tokenx.dns.army'+suffix,options);

test('installer route streams fixed static parts in order without credential or JSON relay transport',async()=>{
 const f=fixture(),seen=[];
 const result=await call(req(path,{headers:{Authorization:'Bearer never-forward',Cookie:'never-forward=1'}}),{releases:f.releases,fetchImpl:async(url,options)=>{
  seen.push({url,options});const n=f.item.parts.findIndex(p=>p.path===new URL(url).pathname);
  return new Response(f.parts[n],{headers:{'Content-Length':String(f.parts[n].length)}});
 }});
 assert.equal(result.response.status,200);assert.equal(result.response.headers.get('content-type'),'application/zip');
 assert.equal(result.response.headers.get('content-length'),String(f.whole.length));
 assert.deepEqual(Buffer.from(await result.response.arrayBuffer()),f.whole);await result.drain();assert.equal(seen.length,2);
 assert.equal(seen[0].options.headers.Host,'tokenx-access-entry-u6iytjp7.edgeone.dev');assert.equal(seen[0].options.headers.Authorization,undefined);assert.equal(seen[0].options.headers.Cookie,undefined);
 assert.equal(seen[0].options.redirect,'manual');assert.equal(seen[0].options.eo.timeoutSetting.readTimeout,300000);
 assert.equal(result.response.headers.get('x-tokenx-download'),'static-parts-v3');
});

test('HEAD is metadata only, unknown routes cannot choose arbitrary download sources',async()=>{
 const f=fixture(),options={releases:f.releases,fetchImpl:()=>assert.fail('No fetch expected')};
 const head=await call(req(path,{method:'HEAD'}),options);assert.equal(head.response.status,200);assert.equal(await head.response.text(),'');
 assert.equal((await call(req('/health'),options)).response,null);
 assert.equal((await call(req('/downloads/unknown.zip'),options)).response.status,404);
 assert.equal((await call(req(path+'?url=https://other.example/file'),options)).response.status,404);
 assert.equal((await call(req(path,{method:'POST',body:'x'}),options)).response.status,405);
 const range=await call(req(path,{headers:{Range:'bytes=0-9'}}),options);assert.equal(range.response.status,416);assert.equal(range.response.headers.get('content-range'),'bytes */'+f.whole.length);
});

test('malformed release metadata rejects before any source fetch',async()=>{
 const {validateRelease}=await modulePromise,f=fixture();
 for(const change of [
  {size:f.item.size+1}, {sha256:'bad'}, {parts:[]},
  {parts:[{path:'https://evil.example/file',size:f.item.size}]},
  {parts:[{path:'/releases/../private',size:f.item.size}]},
  {parts:[f.item.parts[0],f.item.parts[0]],size:f.item.parts[0].size*2},
 ])assert.throws(()=>validateRelease({...f.item,...change}));
 const value=await call(req(),{releases:{[filename]:{...f.item,size:999}},fetchImpl:()=>assert.fail('No fetch expected')});assert.equal(value.response.status,503);
});

test('missing or redirected first part returns a bounded failure before starting download',async()=>{
 const f=fixture();
 for(const response of [new Response('missing',{status:404}),new Response(null,{status:302,headers:{Location:'https://other.example/a'}}),new Response('bad',{headers:{'Content-Length':'500'}})]){
  const result=await call(req(),{releases:f.releases,fetchImpl:async()=>response});assert.equal(result.response.status,502);
  assert.equal((await result.response.json()).error,'download_part_unavailable');await result.drain();
 }
});

test('short or excessive later parts error the stream instead of producing a complete installer',async()=>{
 for(const extra of [-1,1]){
  const f=fixture();let n=0;
  const result=await call(req(),{releases:f.releases,fetchImpl:async()=>{
   const index=n++,bytes=index===0?f.parts[0]:Buffer.alloc(f.parts[1].length+extra);
   return new Response(bytes,{headers:{'Content-Length':String(f.parts[index].length)}});
  }});
  await assert.rejects(result.response.arrayBuffer());await result.drain();
 }
});

test('consumer cancellation releases the transfer task',async()=>{
 const f=fixture();const result=await call(req(),{releases:f.releases,fetchImpl:async()=>new Response(f.parts[0])});
 await result.response.body.cancel();await result.drain();
});
