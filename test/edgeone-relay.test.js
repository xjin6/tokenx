const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../services/edgeone/src/relay.mjs');
const ENTRY = 'https://entry.example';

test('entry preserves device proof bytes and only contacts the fixed original Worker', async () => {
  const { relay, ORIGIN } = await load();
  const body = '{ "message":"device-signed-proof · 设备 🔑", "signature":"test-only" }';
  let observed;
  const result = await relay(new Request(ENTRY+'/v1/activate?next=https://untrusted.invalid', {
    method:'POST',headers:{'Content-Type':'application/json','Cookie':'private-cookie',Authorization:'not-for-models'},body,
  }), {fetchImpl:async (url,options)=>{
    observed={url,options};return Response.json({ok:true,session:'test-session'});
  }});
  assert.equal(observed.url,ORIGIN+'/v1/activate?next=https://untrusted.invalid');
  assert.equal(Buffer.from(observed.options.body).toString(),body);
  assert.equal(observed.options.headers.has('Cookie'),false);
  assert.equal(observed.options.headers.has('Authorization'),false);
  assert.equal(observed.options.redirect,'manual');
  assert.match(result.headers.get('Cache-Control'),/no-store/);
  assert.equal((await result.json()).session,'test-session');
});

test('admin same-origin checks happen before Origin is translated for the existing Worker', async () => {
  const { relay, ORIGIN } = await load();let calls=0;
  const fetchImpl=async(url,options)=>{
    calls++;assert.equal(options.headers.get('Origin'),ORIGIN);
    assert.equal(options.headers.get('Authorization'),'Bearer test-admin');
    return Response.json({licenses:[]});
  };
  for (const headers of [{Origin:'https://evil.invalid'},{Origin:'null'},{'Sec-Fetch-Site':'cross-site'}]) {
    assert.equal((await relay(new Request(ENTRY+'/admin/api/licenses',{headers}),{fetchImpl})).status,403);
  }
  assert.equal(calls,0);
  assert.equal((await relay(new Request(ENTRY+'/admin/api/licenses',{
    headers:{Origin:ENTRY,Authorization:'Bearer test-admin'},
  }),{fetchImpl})).status,200);
  assert.equal(calls,1);
});

test('administrator capability discovery crosses the existing entry after login', async () => {
  const { relay, ORIGIN } = await load();let calls=0;
  const response=await relay(new Request(ENTRY+'/admin/api/capabilities',{
    headers:{Origin:ENTRY,Authorization:'Bearer test-admin'},
  }),{fetchImpl:async(url,options)=>{
    calls++;assert.equal(url,ORIGIN+'/admin/api/capabilities');
    assert.equal(options.headers.get('Authorization'),'Bearer test-admin');
    return Response.json({role:'full',records:true});
  }});
  assert.equal(calls,1);assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{role:'full',records:true});
});

test('unknown paths and methods cannot create an open proxy or trigger unsupported endpoints', async () => {
  const { relay } = await load();const fetchImpl=()=>assert.fail('Upstream must not be contacted');
  for (const [path,method] of [['/v1/responses','POST'],['/proxy?url=https://evil.invalid','GET'],['/admin/api/secrets','GET'],['/health','DELETE'],['/v1/activate','OPTIONS']]) {
    assert.equal((await relay(new Request(ENTRY+path,{method}),{fetchImpl})).status,404);
  }
});

test('large or non-JSON API payloads stop at the entry', async () => {
  const { relay } = await load();const fetchImpl=()=>assert.fail('Upstream must not be contacted');
  assert.equal((await relay(new Request(ENTRY+'/v1/usage',{method:'POST',body:'x'}),{fetchImpl})).status,415);
  assert.equal((await relay(new Request(ENTRY+'/v1/usage',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(8193)}),{fetchImpl})).status,413);
});

test('signed AI-credit batches cross the existing entry unchanged and retry with the same receipt id', async () => {
  const { relay } = await load();
  const bytes = JSON.stringify({ message: JSON.stringify({ domain: 'tokenx-ai-credits-v1', batchId: 'fixture', records: [{ padding: 'x'.repeat(9000) }] }), signature: 'fixture-only' });
  let calls = 0;
  const response = await relay(new Request(ENTRY+'/v1/credits', { method:'POST', headers:{'Content-Type':'application/json'}, body:bytes }), {
    retryDelayMs:0, fetchImpl:async(url, options) => {
      calls++; assert.ok(url.endsWith('/v1/credits')); assert.equal(Buffer.from(options.body).toString(), bytes);
      if(calls===1) throw Error('acknowledgement lost');
      return Response.json({ok:true,batchId:'fixture',duplicate:true});
    },
  });
  assert.equal(calls,2);assert.equal(response.status,200);assert.equal((await response.json()).duplicate,true);
  const oversized=await relay(new Request(ENTRY+'/v1/credits',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(65537)}),{fetchImpl:()=>assert.fail('Oversized batch reached origin')});
  assert.equal(oversized.status,413);
});

test('bounded signed conversation records and their admin views cross the existing entry',async()=>{
  const {relay,ORIGIN}=await load();
  const id='11111111-1111-4111-8111-111111111111';
  const bytes=JSON.stringify({message:JSON.stringify({domain:'tokenx-conversation-record-v1',requestId:id,requestText:'Q'.repeat(70000),responseText:'A'}),signature:'fixture-only'});
  let uploads=0;
  const uploaded=await relay(new Request(ENTRY+'/v1/records',{method:'POST',headers:{'Content-Type':'application/json'},body:bytes}),{retryDelayMs:0,fetchImpl:async(url,options)=>{
    uploads++;assert.equal(url,ORIGIN+'/v1/records');assert.equal(Buffer.from(options.body).toString(),bytes);
    if(uploads===1)throw Error('lost acknowledgement');
    return Response.json({ok:true,duplicate:true});
  }});
  assert.equal(uploaded.status,200);assert.equal(uploads,2);
  const tooLarge=await relay(new Request(ENTRY+'/v1/records',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(256*1024+1)}),{fetchImpl:()=>assert.fail('Oversized transcript reached origin')});
  assert.equal(tooLarge.status,413);
  for(const path of [`/admin/api/licenses/${id}/records`,`/admin/api/records/${id}`,`/admin/api/records/${id}/markdown`]){
    const result=await relay(new Request(ENTRY+path,{headers:{Origin:ENTRY,Authorization:'Bearer fixture-admin'}}),{fetchImpl:async(url,options)=>{
      assert.equal(url,ORIGIN+path);assert.equal(options.headers.get('Authorization'),'Bearer fixture-admin');
      return path.endsWith('/markdown')?new Response('# Conversation',{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="record.md"'}}):Response.json({ok:true});
    }});
    assert.equal(result.status,200,path);
    if(path.endsWith('/markdown')){assert.equal(await result.text(),'# Conversation');assert.equal(result.headers.get('Content-Disposition'),'attachment; filename="record.md"');}
  }
});

test('entry accepts the documented edge Request API without assuming a Node stream reader', async () => {
  const {relay}=await load();const bytes=new TextEncoder().encode('{"note":"用户"}');
  const request={url:ENTRY+'/admin/api/licenses',method:'POST',headers:new Headers({'Content-Type':'application/json'}),
    body:{},arrayBuffer:async()=>bytes.buffer};
  let sent;
  const response=await relay(request,{fetchImpl:async(url,options)=>{sent=options.body;return Response.json({ok:true});}});
  assert.equal(response.status,200);assert.deepEqual(Buffer.from(sent),Buffer.from(bytes));
});

test('upstream redirects and private response metadata never leak into the entry', async () => {
  const { relay } = await load();
  const redirect=await relay(new Request(ENTRY+'/health'),{
    fetchImpl:async()=>new Response(null,{status:302,headers:{Location:'https://untrusted.invalid'}}),
  });
  assert.equal(redirect.status,502);assert.equal(redirect.headers.has('Location'),false);
  const response=await relay(new Request(ENTRY+'/admin'),{fetchImpl:async()=>new Response('<html>TokenX</html>',{
    headers:{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'",'Set-Cookie':'private=1','Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=3600'},
  })});
  assert.equal(response.headers.has('Set-Cookie'),false);
  assert.equal(response.headers.has('Access-Control-Allow-Origin'),false);
  assert.equal(response.headers.get('Content-Security-Policy'),"default-src 'self'");
  assert.match(response.headers.get('Cache-Control'),/no-store/);
});

test('authorization failures retain status and network failures expose no secrets', async () => {
  const { relay } = await load();
  const disabled=await relay(new Request(ENTRY+'/v1/renew',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),{
    fetchImpl:async()=>Response.json({ok:false,error:'license_disabled'},{status:403}),
  });
  assert.equal(disabled.status,403);assert.equal((await disabled.json()).error,'license_disabled');
  const failed=await relay(new Request(ENTRY+'/health'),{fetchImpl:async()=>{throw Error('private-upstream-detail');}});
  assert.equal(failed.status,503);assert.equal((await failed.json()).error,'entry_upstream_unavailable');
});

test('entry timeout aborts a stalled upstream request', async () => {
  const { relay } = await load();
  const response=await relay(new Request(ENTRY+'/health'),{timeoutMs:5,fetchImpl:async(url,{signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
  })});
  assert.equal(response.status,503);assert.equal((await response.json()).error,'entry_upstream_timeout');
});

test('transient EdgeOne HTML gateway errors retry safe reads and return the original JSON', async () => {
  const {relay}=await load();let calls=0;
  const response=await relay(new Request(ENTRY+'/admin/api/upstream-check',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer test-only'},
    body:'{ "action": "source-usage", "sourceId": "default" }',
  }),{retryDelayMs:0,fetchImpl:async(url,options)=>{
    calls++;
    assert.equal(Buffer.from(options.body).toString(),'{ "action": "source-usage", "sourceId": "default" }');
    assert.equal(options.headers.get('Authorization'),'Bearer test-only');
    assert.ok(options.eo.timeoutSetting.readTimeout>15000);
    assert.ok(options.eo.timeoutSetting.connectTimeout<=5000);
    if(calls<3)return new Response('<html>Unable to reach origin</html>',{status:calls===1?504:502,headers:{'Content-Type':'text/html'}});
    return Response.json({usage:{creditsUsed:12},usageError:null});
  }});
  assert.equal(calls,3);assert.equal(response.status,200);
  assert.equal(response.headers.get('X-TokenX-Entry-Attempts'),'3');
  assert.equal(response.headers.get('X-TokenX-Relay-Version'),'2');
  assert.deepEqual(await response.json(),{usage:{creditsUsed:12},usageError:null});
});

test('single-use proofs and mutations are never replayed after uncertain origin failure',async()=>{
  const {relay}=await load();
  for(const [route,body,method='POST'] of [
    ['/v1/challenge',{}],['/v1/activate',{}],['/v1/renew',{}],
    ['/admin/api/licenses',{count:1}],
    ['/admin/api/licenses/11111111-1111-4111-8111-111111111111/replace',{}],
    ['/admin/api/licenses/11111111-1111-4111-8111-111111111111',null,'DELETE'],
    ['/admin/api/upstream-check',{action:'rename-source'}],
    ['/admin/api/upstream-check',{sourceId:'default'}],
    ['/support/api/tickets',{title:'test'}],
  ]){
    let calls=0;
    const r=await relay(new Request(ENTRY+route,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})}),{
      retryDelayMs:0,fetchImpl:async()=>{calls++;return new Response('gateway timeout',{status:504});},
    });
    assert.equal(calls,1,route);assert.equal(r.status,503);
    assert.equal((await r.json()).error,'entry_upstream_timeout');
  }
});

test('signed usage reports keep identical bytes when a deduplicated retry is needed',async()=>{
  const {relay}=await load();const body='{ "message":"signed report · 设备", "signature":"test-only" }';let calls=0;
  const r=await relay(new Request(ENTRY+'/v1/usage',{method:'POST',headers:{'Content-Type':'application/json'},body}),{
    retryDelayMs:0,fetchImpl:async(url,options)=>{
      assert.equal(Buffer.from(options.body).toString(),body);calls++;
      if(calls===1)throw Error('connection reset');
      return Response.json({ok:true,duplicate:true});
    },
  });
  assert.equal(calls,2);assert.deepEqual(await r.json(),{ok:true,duplicate:true});
});

test('credit-history reads safely retry through the existing authenticated admin transport',async()=>{
  const {relay,ORIGIN}=await load();let calls=0;
  const body=JSON.stringify({action:'license-credit-history',id:'11111111-1111-4111-8111-111111111111',days:30});
  const r=await relay(new Request(ENTRY+'/admin/api/upstream-check',{
    method:'POST',headers:{Origin:ENTRY,Authorization:'Bearer fixture-only','Content-Type':'application/json'},body
  }),{retryDelayMs:0,fetchImpl:async(url,options)=>{
    calls++;assert.equal(url,ORIGIN+'/admin/api/upstream-check');
    assert.equal(options.headers.get('Authorization'),'Bearer fixture-only');
    assert.equal(options.headers.get('Origin'),ORIGIN);assert.equal(Buffer.from(options.body).toString(),body);
    if(calls===1)return new Response('gateway unavailable',{status:502,headers:{'Content-Type':'text/html'}});
    return Response.json({ok:true,history:[]});
  }});
  assert.equal(r.status,200);assert.equal(calls,2);assert.equal(r.headers.get('X-TokenX-Entry-Attempts'),'2');
  assert.deepEqual(await r.json(),{ok:true,history:[]});
});

test('origin JSON authorization, quota and service errors are passed through without retries',async()=>{
  const {relay}=await load();
  for(const [status,error] of [[401,'unauthorized'],[403,'license_disabled'],[429,'retry_later'],[503,'upstream_busy']]){
    let calls=0;
    const r=await relay(new Request(ENTRY+'/health'),{retryDelayMs:0,fetchImpl:async()=>{
      calls++;return Response.json({ok:false,error},{status,headers:{'Retry-After':'15'}});
    }});
    assert.equal(calls,1);assert.equal(r.status,status);assert.equal((await r.json()).error,error);
    assert.equal(r.headers.get('Retry-After'),'15');
  }
});

test('persistent HTML failures are bounded and sanitized to a structured service error',async()=>{
  const {relay}=await load();let calls=0;
  const r=await relay(new Request(ENTRY+'/health'),{retryDelayMs:0,fetchImpl:async()=>{
    calls++;return new Response('<html>private gateway detail</html>',{status:502,headers:{'Content-Type':'text/html'}});
  }});
  assert.equal(calls,3);assert.equal(r.status,503);assert.equal(r.headers.get('Retry-After'),'2');
  assert.deepEqual(await r.json(),{ok:false,error:'entry_upstream_unavailable'});
});

test('body read failures and invalid JSON are retried before client response headers are sent',async()=>{
  const {relay}=await load();let calls=0;
  const r=await relay(new Request(ENTRY+'/health'),{retryDelayMs:0,fetchImpl:async()=>{
    calls++;
    if(calls===1)return {status:200,headers:new Headers({'Content-Type':'application/json'}),arrayBuffer:async()=>{throw Error('body interrupted');}};
    if(calls===2)return new Response('{"ok":',{headers:{'Content-Type':'application/json'}});
    return Response.json({ok:true});
  }});
  assert.equal(calls,3);assert.deepEqual(await r.json(),{ok:true});
});

test('overall deadline covers body reads even when the host ignores AbortSignal',async()=>{
  const {relay}=await load();let calls=0;let signal;
  const r=await relay(new Request(ENTRY+'/health'),{timeoutMs:10,retryDelayMs:0,fetchImpl:async(_url,options)=>{
    calls++;signal=options.signal;
    return {status:200,headers:new Headers({'Content-Type':'application/json'}),arrayBuffer:()=>new Promise(()=>{})};
  }});
  assert.equal(calls,1);assert.equal(signal.aborted,true);assert.equal(r.status,503);
  assert.equal((await r.json()).error,'entry_upstream_timeout');
});

test('entry preserves the host fetch receiver and omits absent GET bodies', async t => {
  const {relay}=await load();
  t.mock.method(globalThis,'fetch',function(url,options){
    'use strict';
    assert.equal(this,globalThis);
    assert.equal(Object.hasOwn(options,'body'),false);
    return Promise.resolve(Response.json({ok:true}));
  });
  const response=await relay(new Request(ENTRY+'/health'));
  assert.equal(response.status,200);
});

test('entry interoperates with the existing Worker authentication and asset routes', async () => {
  const {relay}=await load();const {default:worker}=await import('../services/cloudflare/src/worker.js');
  const env={ADMIN_SECRET:'test-admin-'.repeat(4),LICENSE_SECRET:'test-license-'.repeat(4),SESSION_SECRET:'test-session-'.repeat(4),
    DB:{},COPILOT_GITHUB_TOKEN:'test-only',ASSETS:{fetch:async()=>new Response('<html>TokenX admin</html>',{headers:{'Content-Type':'text/html'}})}};
  const fetchImpl=(url,options)=>worker.fetch(new Request(url,options),env);
  const health=await relay(new Request(ENTRY+'/health'),{fetchImpl});
  assert.equal(health.status,200);assert.equal((await health.json()).configured,true);
  const denied=await relay(new Request(ENTRY+'/admin/api/licenses'),{fetchImpl});
  assert.equal(denied.status,401);assert.equal((await denied.json()).error,'unauthorized');
  const page=await relay(new Request(ENTRY+'/admin'),{fetchImpl});
  assert.equal(page.status,200);assert.match(await page.text(),/TokenX admin/);
  assert.match(page.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  // The allowed same-origin request reaches the Worker's own request validation.
  const invalid=await relay(new Request(ENTRY+'/admin/api/licenses',{
    method:'POST',headers:{Origin:ENTRY,Authorization:'Bearer '+env.ADMIN_SECRET,'Content-Type':'application/json'},body:'{"count":0}',
  }),{fetchImpl});
  assert.equal(invalid.status,400);assert.equal((await invalid.json()).error,'invalid_count');
});

test('Support routes carry only their bearer to the fixed origin and reject cross-site calls', async()=>{
  const {relay,ORIGIN}=await load();const id='TXS-11111111-1111-4111-8111-111111111111';
  const routes=[['POST','/support/api/session'],['DELETE','/support/api/session'],['GET','/support/api/profile'],['GET','/support/api/tickets'],['POST','/support/api/tickets'],['GET','/support/api/tickets/'+id],['POST','/support/api/tickets/'+id+'/reset'],['POST','/support/api/tickets/'+id+'/withdraw'],['GET','/admin/api/support/tickets'],['GET','/admin/api/support/tickets/'+id],['POST','/admin/api/support/tickets/'+id+'/approve'],['POST','/admin/api/support/tickets/'+id+'/decline']];
  for(const [method,path] of routes){
    let called=false;
    const headers={Origin:ENTRY,Authorization:'Bearer support-test-only','Content-Type':'application/json'};
    const r=await relay(new Request(ENTRY+path,{method,headers,...(method==='POST'?{body:'{}'}:{})}),{fetchImpl:async(url,opts)=>{
      called=true;assert.equal(new URL(url).origin,ORIGIN);assert.equal(opts.headers.get('Authorization'),'Bearer support-test-only');assert.equal(opts.headers.get('Origin'),ORIGIN);assert.equal(opts.headers.has('Cookie'),false);return Response.json({ok:true});
    }});
    assert.equal(r.status,200);assert.equal(called,true);
  }
  const denied=()=>assert.fail('Cross-site or unknown Support route reached upstream');
  for(const path of ['/support/api/profile','/support/api/tickets','/admin/api/support/tickets'])assert.equal((await relay(new Request(ENTRY+path,{headers:{'Sec-Fetch-Site':'cross-site'}}),{fetchImpl:denied})).status,403);
  for(const [method,path] of [['POST','/support/api/tickets/'+id+'/approve'],['DELETE','/support/api/tickets/'+id],['GET','/support/api/secrets'],['GET','/admin/api/support/session']])assert.equal((await relay(new Request(ENTRY+path,{method}),{fetchImpl:denied})).status,404);
});

test('Support assets load with same-origin framing while Admin remains unframeable',async()=>{
  const {relay}=await load();const {default:worker}=await import('../services/cloudflare/src/worker.js');
  const paths=[];const env={ASSETS:{fetch:async r=>{paths.push(new URL(r.url).pathname);return new Response('test asset',{headers:{'Content-Type':'text/html'}})}}};
  for(const path of ['/support','/support/','/support.html','/support.js','/support.css','/support-embed.css','/admin-support.js','/admin-support.css','/admin']){
    const r=await relay(new Request(ENTRY+path),{fetchImpl:(url,opts)=>worker.fetch(new Request(url,opts),env)});
    assert.equal(r.status,200,path);const page=['/support','/support/','/support.html'].includes(path);
    assert.equal(r.headers.get('X-Frame-Options'),page?'SAMEORIGIN':'DENY');assert.match(r.headers.get('Cache-Control'),/no-store/);
    assert.ok(r.headers.get('Content-Security-Policy').includes(page?"frame-ancestors 'self'":"frame-ancestors 'none'"));
  }
  assert.deepEqual(paths.slice(0,3),['/support','/support','/support']);
  const config=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'../services/edgeone/edgeone.json'),'utf8'));
  assert.ok(!config.headers.some(rule=>rule.source==='/*'&&rule.headers.some(h=>h.key==='X-Frame-Options')),'Platform headers must not overwrite route-specific frame protection');
});

test('client inbox and release controls use the fixed service with no binary-download proxy',async()=>{
  const {relay,ORIGIN}=await load();
  for(const [route,method] of [['/v1/inbox','POST'],['/v1/releases/latest','GET'],['/admin/api/releases','GET'],['/admin/api/releases','POST'],['/admin/api/support/recipients?q=Jamie','GET'],['/admin/api/support/outbound','POST']]){
    const r=await relay(new Request(ENTRY+route,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer test-admin'},...(method==='POST'?{body:'{}'}:{})}),{fetchImpl:async(url,o)=>{assert.equal(url,ORIGIN+route);assert.equal(o.headers.has('Authorization'),route.startsWith('/admin/'));return Response.json({ok:true});}});assert.equal(r.status,200);
  }
  const unknown=await relay(new Request(ENTRY+'/v1/releases/download?url=https://untrusted.invalid'),{fetchImpl:()=>assert.fail('not an open download proxy')});assert.equal(unknown.status,404);
});
