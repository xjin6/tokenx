const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {LicenseClient}=require('../src/license-client');
const {UsageReporter}=require('../src/usage-reporter');

async function fixture(t,{limit=1,reset='00:00'}={}){
  const {default:worker}=await import('../services/cloudflare/src/worker.js');
  const {relay}=await import('../services/edgeone/src/relay.mjs');
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const migrations=path.join(__dirname,'../services/cloudflare/migrations');
  for(const file of fs.readdirSync(migrations).filter(n=>n.endsWith('.sql')).sort())db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
  function prepare(sql,args=[]){return {
    bind(...v){return prepare(sql,v);},async first(){return db.prepare(sql).get(...args)||null;},
    async all(){return {results:db.prepare(sql).all(...args)};},async run(){return this._run();},
    _run(){const n=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...args);return {meta:{changes:db.prepare('SELECT total_changes() AS n').get().n-n}};}
  };}
  const DB={prepare,async batch(statements){db.exec('BEGIN');try{const out=statements.map(s=>s._run());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const env={DB,ADMIN_SECRET:'admin-test-'.repeat(5),LICENSE_SECRET:'license-test-'.repeat(5),SESSION_SECRET:'session-test-'.repeat(5),COPILOT_GITHUB_TOKEN:'fixture-only'};
  let server=Date.parse('2026-10-07T15:40:00+08:00')/1000,mono=100,wallSkew=3*3600;
  t.mock.method(Date,'now',()=>server*1000);
  t.mock.method(globalThis,'fetch',async url=>{assert.equal(url,'https://api.github.com/copilot_internal/v2/token');return Response.json({token:'temporary-fixture-token',expires_at:server+1800});});
  const request=async(route,payload,admin=false)=>{
    const response=await relay(new Request('https://entry.example'+route,{method:'POST',headers:{'Content-Type':'application/json',...(admin?{Authorization:'Bearer '+env.ADMIN_SECRET}:{})},body:JSON.stringify(payload)}),{fetchImpl:(url,options)=>worker.fetch(new Request(url,options),env)});
    return {status:response.status,body:await response.json()};
  };
  const issued=await request('/admin/api/licenses',{note:'Integration fixture',dailyLimit:limit,resetTime:reset},true);
  assert.equal(issued.status,201);const license=issued.body.codes[0];
  const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});let stored;
  const device={identity:()=>({publicKey:keys.publicKey.export({format:'jwk'})}),sign:m=>crypto.sign('sha256',Buffer.from(m),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),writeSession:v=>{stored=v;},readSession:()=>stored,deleteSession:()=>{stored=null;}};
  const make=()=>{
    const reports=[];
    const client=new LicenseClient({serviceUrl:'https://entry.example',device,clock:()=>server+wallSkew,monotonicClock:()=>mono,transport:(url,b)=>{
      const route=new URL(url).pathname;if(route==='/v1/usage')reports.push(JSON.parse(b.message));return request(route,b);
    }});
    const errors=[];const reporter=new UsageReporter({client,device,onError:e=>errors.push(e)});return {client,reporter,errors,reports};
  };
  return {...make(),make,license,request,advance:s=>{server+=s;mono+=s;},now:()=>server,
    boundDevices:()=>db.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE license_id=?').get(license.id).n,
    setSkew:s=>{wallSkew=s;},history:async()=>{
      const result=await request('/admin/api/upstream-check',{action:'license-usage-history',id:license.id,days:7},true);assert.equal(result.status,200);return result.body;
    }};
}

test('a lost activation response recovers through a new real proof without duplicating device bindings',async t=>{
  const f=await fixture(t,{limit:10}),transport=f.client.transport;
  const proofs=[];let waits=0;
  f.client.wait=async ms=>{waits++;f.advance(ms/1000);};
  f.client.transport=async(url,body)=>{
    const response=await transport(url,body);
    if(url.endsWith('/activate')){
      assert.equal(response.status,200);proofs.push(body.challengeId);
      if(proofs.length===1)throw Error('fixture: accepted response lost');
    }
    return response;
  };
  await f.client.activate(f.license.code);
  assert.equal(waits,1);assert.equal(proofs.length,2);assert.notEqual(proofs[0],proofs[1]);
  assert.equal(f.boundDevices(),1);assert.equal(f.client.hasSession(),true);
  await f.reporter.update(true);assert.equal(f.client.isAuthorized(),true);
  assert.equal((await f.history()).usage.usedSeconds,0);
});

async function exhaust(f){
  await f.client.activate(f.license.code);await f.reporter.update(true);
  f.advance(50);await f.reporter.update(true);f.advance(10);await f.reporter.update(true);
  assert.equal(f.client.quotaBlocked(),true);assert.equal(f.client.isAuthorized(),false);
  assert.equal((await f.history()).usage.usedSeconds,60);
}

async function raiseLimit(f){
  const response=await f.request('/admin/api/licenses',{action:'set-daily-limit',id:f.license.id,dailyLimit:2,resetTime:'00:00'},true);
  assert.equal(response.status,200);
}

function holdNextStatus(client){
  const original=client.transport;let arrived,release,held=false;
  const ready=new Promise(resolve=>{arrived=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  client.transport=async(url,body)=>{
    const response=await original(url,body);
    if(!held&&new URL(url).pathname==='/v1/usage'&&JSON.parse(body.message).event==='status'){held=true;arrived();await gate;}
    return response;
  };
  return {ready,release};
}

for(const restored of [false,true])test(`a raised exhausted allowance resumes on the next tick for ${restored?'a restored session':'the existing run'}`,async t=>{
  const f=await fixture(t);await exhaust(f);
  const active=restored?f.make():f;
  if(restored){await active.client.restore();await active.reporter.update(true);}
  f.advance(1);await raiseLimit(f);
  f.advance(49);await active.reporter.update(true);
  assert.equal(active.reports.at(-1).event,'status');
  assert.equal(active.client.usageStatus().remainingSeconds,60);
  assert.equal(active.client.isAuthorized(),false,'status does not invent a usage lease');
  assert.equal((await f.history()).usage.usedSeconds,60,'the increase retains consumed allowance');
  f.advance(1);await active.reporter.update(true);
  assert.equal(active.reports.at(-1).event,restored?'start':'heartbeat');
  if(restored)assert.equal(active.reports.at(-1).sequence,1);
  assert.equal(active.client.isAuthorized(),true);
  assert.equal(active.client.usageStatus().usedSeconds,60);
  assert.equal(active.client.usageStatus().remainingSeconds,60);
  assert.equal((await f.history()).usage.usedSeconds,60);
  f.advance(60);assert.equal(active.client.isAuthorized(),false);
  assert.equal((await f.history()).usage.usedSeconds,120,'only the newly remaining minute is authorized');
  assert.deepEqual(active.errors,[]);
});

test('a manual pause during an allowance status response cannot resume usage',async t=>{
  const f=await fixture(t);await exhaust(f);f.advance(1);await raiseLimit(f);f.advance(49);
  const held=holdNextStatus(f.client),status=f.reporter.update(true);await held.ready;
  const pausing=f.reporter.update(false);held.release();await status;await pausing;
  const count=f.reports.length;
  assert.equal(f.reports.at(-1).event,'stop');assert.equal(f.client.isAuthorized(),false);
  f.advance(299);await f.reporter.update(false);assert.equal(f.reports.length,count);
  f.advance(1);await f.reporter.update(false);assert.equal(f.reports.length,count+1);
  assert.equal(f.reports.at(-1).event,'status');
  f.advance(1);await f.reporter.update(false);assert.equal(f.reports.length,count+1);
  assert.equal(f.client.usageStatus().remainingSeconds,60);assert.equal(f.client.usageStatus().active,false);
  assert.equal(f.client.isAuthorized(),false);assert.equal((await f.history()).usage.usedSeconds,60);
  assert.deepEqual(f.errors,[]);
});

for(const action of ['disconnect','reactivate'])test(`an old allowance status cannot schedule recovery after ${action}`,async t=>{
  const f=await fixture(t);await exhaust(f);f.advance(1);await raiseLimit(f);f.advance(49);
  const held=holdNextStatus(f.client),status=f.reporter.update(true);await held.ready;
  if(action==='disconnect')f.client.disconnect();else await f.client.activate(f.license.code);
  const usage=f.client.usageStatus(),revision=f.client.usageRevision,nextReport=f.reporter.nextReport;
  held.release();await status;
  assert.deepEqual(f.client.usageStatus(),usage);assert.equal(f.client.usageRevision,revision);
  assert.equal(f.reporter.nextReport,nextReport);
  const count=f.reports.length;f.advance(1);await f.reporter.update(true);
  assert.equal(f.reports.length,count);assert.equal(f.client.isAuthorized(),false);
  assert.deepEqual(f.errors,[]);
});

test('an unchanged exhausted allowance keeps the status interval and failed checks retain backoff',async t=>{
  const f=await fixture(t);await exhaust(f);const count=f.reports.length;
  for(let i=0;i<49;i++){f.advance(1);await f.reporter.update(true);}
  assert.equal(f.reports.length,count);
  f.advance(1);await f.reporter.update(true);assert.equal(f.reports.length,count+1);
  assert.equal(f.reports.at(-1).event,'status');assert.equal(f.client.quotaBlocked(),true);
  let attempts=0;const original=f.client.transport;
  f.client.transport=(url,body)=>{
    if(new URL(url).pathname==='/v1/usage'){attempts++;throw Error('network unavailable');}
    return original(url,body);
  };
  for(let i=0;i<49;i++){f.advance(1);await f.reporter.update(true);}
  assert.equal(attempts,0);f.advance(1);await f.reporter.update(true);assert.equal(attempts,1);
  for(let i=0;i<4;i++){f.advance(1);await f.reporter.update(true);}
  assert.equal(attempts,1);f.advance(1);await f.reporter.update(true);assert.equal(attempts,2);
  assert.equal(f.client.isAuthorized(),false);assert.equal((await f.history()).usage.usedSeconds,60);
  assert.deepEqual(f.errors,['verification_unavailable','verification_unavailable']);
});

test('unlimited connected usage retains its 290-second reporting interval',async t=>{
  const f=await fixture(t,{limit:null});await f.client.activate(f.license.code);await f.reporter.update(true);
  f.advance(289);await f.reporter.update(true);assert.equal(f.reports.length,1);
  f.advance(1);await f.reporter.update(true);assert.equal(f.reports.length,2);
  assert.equal(f.reports.at(-1).event,'heartbeat');assert.deepEqual(f.errors,[]);
});

test('a lost heartbeat ACK recovered after expiry requests a fresh lease on the next tick',async t=>{
  const f=await fixture(t,{limit:10});await f.client.activate(f.license.code);await f.reporter.update(true);
  const original=f.client.transport;let loseAck=true;
  f.client.transport=async(url,body)=>{
    const response=await original(url,body);
    if(loseAck&&new URL(url).pathname==='/v1/usage'){loseAck=false;throw Error('lost ACK');}
    return response;
  };
  f.advance(50);await f.reporter.update(true);
  assert.equal(f.reporter.lastError,'verification_unavailable');
  f.advance(61);await f.reporter.update(true);
  assert.deepEqual(f.reports[2],f.reports[1],'recover the committed sequence before requesting another reservation');
  assert.equal(f.client.isAuthorized(),false,'the expired ACK cannot grant new time');
  assert.equal(f.client.usageStatus().remainingSeconds,490);
  assert.equal(f.reporter.lastError,null);assert.equal((await f.history()).usage.usedSeconds,110);
  await f.reporter.update(true);assert.equal(f.reports.length,3,'successful recovery is still throttled');
  f.advance(1);await f.reporter.update(true);
  assert.equal(f.reports.length,4);assert.equal(f.reports[3].event,'heartbeat');assert.equal(f.reports[3].sequence,3);
  assert.equal(f.client.isAuthorized(),true);assert.equal(f.client.usageStatus().remainingSeconds,490);
  assert.equal((await f.history()).usage.usedSeconds,110,'the duplicate does not consume an extra lease');
  f.advance(5);await f.reporter.stop();assert.equal((await f.history()).usage.usedSeconds,115);
  assert.deepEqual(f.errors,['verification_unavailable']);
});

test('an expired recovered ACK does not bypass backoff if the next lease request fails',async t=>{
  const f=await fixture(t,{limit:10});await f.client.activate(f.license.code);await f.reporter.update(true);
  const original=f.client.transport;let loseAck=true,offline=false,attempts=0;
  f.client.transport=async(url,body)=>{
    if(new URL(url).pathname==='/v1/usage'){
      attempts++;if(offline)throw Error('network unavailable');
      const response=await original(url,body);
      if(loseAck){loseAck=false;throw Error('lost ACK');}
      return response;
    }
    return original(url,body);
  };
  f.advance(50);await f.reporter.update(true);f.advance(61);await f.reporter.update(true);
  offline=true;f.advance(1);await f.reporter.update(true);assert.equal(attempts,3);
  assert.equal(f.client.isAuthorized(),false);assert.equal(f.reporter.lastError,'verification_unavailable');
  for(let i=0;i<4;i++){f.advance(1);await f.reporter.update(true);}
  assert.equal(attempts,3,'failed fresh requests retain the normal five-second backoff');
  offline=false;f.advance(1);await f.reporter.update(true);
  assert.equal(attempts,4);assert.equal(f.client.isAuthorized(),true);assert.equal(f.reports.at(-1).sequence,3);
  assert.equal((await f.history()).usage.usedSeconds,110);
});

test('real client and entry enforce one-minute quota despite wrong Windows clock, and reset safely',async t=>{
  const f=await fixture(t);await f.client.activate(f.license.code);
  assert.equal(f.client.hasAuthorization(),true);assert.equal(f.client.isAuthorized(),false,'no model access before usage start ACK');
  await f.reporter.update(true);assert.equal(f.client.isAuthorized(),true);
  f.advance(50);await f.reporter.update(true);f.advance(10);assert.equal(f.client.isAuthorized(),false);
  await f.reporter.update(true);assert.equal(f.client.quotaBlocked(),true);assert.equal(f.client.hasSession(),true);
  assert.equal((await f.history()).usage.usedSeconds,60);
  f.advance(51);await f.reporter.update(true);assert.equal(f.client.quotaBlocked(),true);
  const reset=f.client.usage.nextResetAt;f.advance(reset-f.now()+1);await f.client.tick();await f.reporter.update(true);
  assert.equal(f.client.isAuthorized(),true);assert.equal(f.client.usageStatus().usedSeconds,0);assert.deepEqual(f.errors,[]);
  const history=await f.history();assert.equal(history.history.length,2);assert.equal(history.history[1].usedSeconds,60);
});

test('real stop refunds unused allowance; restart retains only elapsed time and paused status cannot increment it',async t=>{
  const f=await fixture(t,{limit:2});await f.client.activate(f.license.code);await f.reporter.update(true);
  f.advance(23);await f.reporter.stop();assert.equal(f.client.isAuthorized(),false);assert.equal((await f.history()).usage.usedSeconds,23);
  f.advance(400);await f.reporter.update(false);assert.equal((await f.history()).usage.usedSeconds,23);
  f.setSkew(-12*3600);const next=f.make();await next.client.restore();await next.reporter.update(true);assert.equal(next.client.isAuthorized(),true);
  f.advance(17);await next.reporter.stop();assert.equal((await f.history()).usage.usedSeconds,40);assert.deepEqual(next.errors,[]);
});

test('restoring an exhausted code does not reset its allowance or consume its next run sequence',async t=>{
  const f=await fixture(t);await f.client.activate(f.license.code);await f.reporter.update(true);f.advance(61);
  const next=f.make();await next.client.restore();await next.reporter.update(true);assert.equal(next.client.isAuthorized(),false);assert.equal(next.client.quotaBlocked(),true);
  f.advance(51);await next.reporter.update(true);
  const reset=next.client.usage.nextResetAt;f.advance(reset-f.now()+1);await next.client.tick();await next.reporter.update(true);
  assert.equal(next.client.isAuthorized(),true);assert.deepEqual(next.errors,[]);
});

test('administrator disable is terminal and no daily reset revives the device session',async t=>{
  const f=await fixture(t);await f.client.activate(f.license.code);await f.reporter.update(true);
  assert.equal((await f.request('/admin/api/licenses/'+f.license.id+'/disable',{},true)).status,200);
  f.advance(51);await f.reporter.update(true);assert.equal(f.client.hasSession(),false);assert.equal(f.client.isAuthorized(),false);
  f.advance(86400);await f.reporter.update(true);assert.equal(f.client.hasSession(),false);assert.ok(f.errors.includes('license_disabled'));
});

test('a delayed renewal cannot restart the displayed timer after a confirmed pause',async t=>{
  const f=await fixture(t,{limit:2});await f.client.activate(f.license.code);await f.reporter.update(true);f.advance(20);
  const original=f.client.transport;let arrived,release;
  const ready=new Promise(resolve=>{arrived=resolve;});const held=new Promise(resolve=>{release=resolve;});
  f.client.transport=async(url,body)=>{const response=await original(url,body);if(new URL(url).pathname==='/v1/renew'){arrived();await held;}return response;};
  const renewal=f.client.renew();await ready;f.advance(5);await f.reporter.update(false);
  assert.equal((await f.history()).usage.usedSeconds,25);
  release();await renewal;f.advance(10);
  assert.equal(f.client.usageStatus().usedSeconds,25);assert.equal(f.client.usageStatus().active,false);
  assert.equal(f.client.isAuthorized(),false);assert.equal(f.client.hasAuthorization(),true);
});
