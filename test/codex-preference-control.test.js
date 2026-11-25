'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {createClientControl,createCodexPreferenceController}=require('../src/client-control');

test('duplicate desired states coalesce and an off request waits for the current transition',async()=>{
  let enabled=false,release,validations=0;const changes=[];
  const gate=new Promise(resolve=>{release=resolve;});
  const control=createCodexPreferenceController({getEnabled:()=>enabled,validate:()=>{validations++;},
    applyEnabled:async desired=>{changes.push(desired);if(desired)await gate;enabled=desired;}});
  const first=control.setEnabled(true),duplicate=control.setEnabled(true),off=control.setEnabled(false);
  await new Promise(setImmediate);
  assert.deepEqual(changes,[true]);
  release();
  assert.deepEqual(await first,{codexEnabled:true});
  assert.deepEqual(await duplicate,{codexEnabled:true});
  assert.deepEqual(await off,{codexEnabled:false});
  assert.deepEqual(changes,[true,false]);
  assert.equal(validations,3);
});

test('validation is rechecked inside the queue and rejection never grants enabled state',async()=>{
  let enabled=false,allowed=false,applied=0;
  const control=createCodexPreferenceController({getEnabled:()=>enabled,
    validate(){if(!allowed)throw Object.assign(Error('not_connected'),{code:'not_connected'});},
    async applyEnabled(value){applied++;enabled=value;}});
  await assert.rejects(control.setEnabled(true),{code:'not_connected'});
  assert.equal(applied,0);assert.equal(enabled,false);
  allowed=true;
  await control.setEnabled(true);
  await control.toggle();
  assert.equal(enabled,false);assert.equal(applied,2);
  await assert.rejects(control.setEnabled('true'),{code:'invalid_request'});
  assert.equal(applied,2);
});

test('a failed transition does not block later user disable',async()=>{
  let enabled=false;const changes=[];
  const control=createCodexPreferenceController({getEnabled:()=>enabled,async applyEnabled(value){
    changes.push(value);if(value)throw Object.assign(Error('setup failed'),{code:'codex_configuration_unavailable'});
    enabled=value;
  }});
  await assert.rejects(control.setEnabled(true));
  assert.deepEqual(await control.setEnabled(false),{codexEnabled:false});
  assert.deepEqual(changes,[true]);
});

test('queued actions from an earlier activation cannot mutate a newly activated account',async()=>{
  let enabled=false,generation=1,release;const changes=[];
  const gate=new Promise(resolve=>{release=resolve;});
  const control=createCodexPreferenceController({getEnabled:()=>enabled,captureContext:()=>generation,
    validate:context=>{if(context!==generation)throw Object.assign(Error('operation_cancelled'),{code:'operation_cancelled'});},
    async applyEnabled(value){
      const started=generation;changes.push({value,generation});
      await gate;
      if(started!==generation)throw Object.assign(Error('operation_cancelled'),{code:'operation_cancelled'});
      enabled=value;
    }});
  const first=control.setEnabled(true),queued=control.setEnabled(false);
  first.catch(()=>{});queued.catch(()=>{});
  await new Promise(setImmediate);
  generation=2;enabled=true;release();
  await assert.rejects(first,{code:'operation_cancelled'});
  await assert.rejects(queued,{code:'operation_cancelled'});
  assert.deepEqual(changes,[{value:true,generation:1}]);
  assert.equal(enabled,true);
});

test('desired-state API is explicit, idempotent and protected by the local origin boundary',async t=>{
  let enabled=false,changes=0,handler;
  const control=createCodexPreferenceController({getEnabled:()=>enabled,async applyEnabled(value){changes++;enabled=value;}});
  const server=http.createServer((req,res)=>void handler(req,res).then(hit=>{if(!hit){res.writeHead(404);res.end();}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  handler=createClientControl({codexControl:control,port});
  async function send(body,headers={},method='POST'){
    return new Promise((resolve,reject)=>{
      const request=http.request(origin+'/api/codex/enabled',{method,headers:{'Content-Type':'application/json',Origin:origin,...headers}},response=>{
        const chunks=[];response.on('data',part=>chunks.push(part));response.on('end',()=>resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(chunks).toString())}));
      });request.on('error',reject);request.end(method==='GET'?undefined:JSON.stringify(body));
    });
  }
  for(const body of [{},{enabled:'true'},{enabled:true,extra:true}])assert.equal((await send(body)).status,400);
  for(const headers of [{Origin:'https://evil.invalid'},{Host:'evil.invalid'},{'Sec-Fetch-Site':'cross-site'}])assert.equal((await send({enabled:true},headers)).status,403);
  assert.equal((await send({enabled:true},{},'GET')).status,405);
  assert.equal(changes,0);
  for(let i=0;i<2;i++)assert.deepEqual(await send({enabled:true}),{status:200,body:{ok:true,codexEnabled:true}});
  assert.equal(changes,1);
  assert.deepEqual(await send({enabled:false}),{status:200,body:{ok:true,codexEnabled:false}});
  assert.equal(changes,2);
});
