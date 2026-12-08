'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin.js'),'utf8');
const transport=source.slice(0,source.indexOf('function date('));
const refresh=source.slice(source.indexOf('async function refreshUsage('),source.indexOf('function closeSourceMenu('));

function harness(ids=['A']){
  const elements=new Map();let respond=async()=>Response.json({usage:{creditsUsed:12},usageError:null});
  const element=id=>{if(!elements.has(id))elements.set(id,{hidden:false,disabled:false,textContent:'',classList:{toggle(){}}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:element},Response,
    sources:ids.map(id=>({id,configured:true,enabled:true})),sourceGeneration:0,usageLoading:false,
    licenseRefreshes:0,renderSources(){},async refresh(){context.licenseRefreshes++;},
    fetch:(url,options)=>respond(JSON.parse(options.body||'{}'),url,options),
  });
  const run=code=>vm.runInContext(code,context);
  run(transport+`\nsecret='test-admin';
    const sourceApi=(action,values={})=>api('upstream-check',{action,...values});
    async function loadSources(){const d=await sourceApi('list-sources');sources=d.sources;}
  `+refresh);
  return {run,element,respond(fn){respond=fn;},refresh:options=>run(`refreshUsage(${JSON.stringify(options||{})})`)};
}

test('gateway HTML errors and structured relay failures have actionable messages',async()=>{
  const h=harness();
  for(const status of [502,503,504]){
    h.respond(async()=>new Response('<html>internal gateway detail</html>',{status}));
    await assert.rejects(h.run("api('upstream-check',{action:'list-sources'})"),error=>/access gateway/.test(error.message)&&error.message.includes(String(status))&&!error.message.includes('internal gateway detail'));
  }
  h.respond(async()=>Response.json({error:'entry_upstream_timeout'},{status:503}));
  await assert.rejects(h.run("api('licenses')"),/access gateway timed out/);
});

test('a successful later usage refresh clears its previous transport error',async()=>{
  const h=harness();h.respond(async()=>new Response('gateway timeout',{status:504}));
  await h.refresh();assert.match(h.element('message').textContent,/timed out/);
  h.respond(async()=>Response.json({usage:{creditsUsed:13},usageError:null}));
  await h.refresh();assert.equal(h.element('message').textContent,'');
  assert.equal(h.run('licenseRefreshes'),1);
  assert.equal(h.element('refresh-usage').disabled,false);
});

test('one successful account cannot conceal another account failure',async()=>{
  const h=harness(['A','B']);
  h.respond(async body=>body.sourceId==='A'?Response.json({usage:{creditsUsed:1},usageError:null}):new Response('gateway timeout',{status:504}));
  await h.refresh();assert.match(h.element('message').textContent,/timed out/);
  h.respond(async()=>Response.json({usage:{creditsUsed:1},usageError:'account_usage_timeout'}));
  await h.refresh();assert.match(h.element('message').textContent,/could not be updated/);
});

test('usage refresh never clears a foreground action message',async()=>{
  const h=harness();h.run("message('User settings saved.');");
  await h.refresh();assert.equal(h.element('message').textContent,'User settings saved.');
  let finish;
  h.respond(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=h.refresh();h.run("message('The activation update failed.',true);");
  finish(new Response('gateway timeout',{status:504}));await pending;
  assert.equal(h.element('message').textContent,'The activation update failed.');
});

test('manual list reload failures use usage ownership and clear after a full recovery',async()=>{
  const h=harness();h.respond(async()=>new Response('gateway timeout',{status:504}));
  await h.refresh({reloadSources:true});assert.match(h.element('message').textContent,/timed out/);
  h.respond(async body=>Response.json(body.action==='list-sources'?{sources:[{id:'A',enabled:true,configured:true}]}:{usage:{creditsUsed:1},usageError:null}));
  await h.refresh({reloadSources:true});assert.equal(h.element('message').textContent,'');
});

test('a response from a signed-out session cannot restore its old error',async()=>{
  const h=harness();let finish;
  h.respond(()=>new Promise(resolve=>{finish=resolve;}));const pending=h.refresh();
  h.run("secret='';sourceGeneration++;message('Signed out.');");
  finish(new Response('gateway timeout',{status:504}));await pending;
  assert.equal(h.element('message').textContent,'Signed out.');
});
