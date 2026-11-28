const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {LicenseClient}=require('../src/license-client');
const {derToRaw}=require('../src/device-identity');

function fixture() {
  let clock=1000,stored=null,error=null,block=null,calls=0;const invalid=[];
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=publicKey.export({format:'jwk'});
  const device={identity(){return {publicKey:jwk};},sign(message){return crypto.sign('sha256',Buffer.from(message),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');},readSession(){return stored;},writeSession(value){stored=value;},deleteSession(){stored=null;}};
  const transport=async(url,body)=>{
    calls++;if(block)await block;if(error)return {status:403,body:{error}};
    if(url.endsWith('/challenge'))return {status:200,body:{challengeId:'test-id',message:JSON.stringify({domain:'tokenx-device-proof-v1',purpose:body.purpose,id:'test-id',publicKey:jwk})}};
    return {status:200,body:{ok:true,licenseId:'test-license',session:'bound-session',copilotToken:'temporary',tokenExpiresAt:clock+1800,leaseExpiresAt:clock+1200,renewAfter:clock+900}};
  };
  const make=(options={})=>new LicenseClient({serviceUrl:'https://test.workers.dev',device,transport,onInvalid:code=>invalid.push(code),clock:()=>clock,...options});
  return {client:make(),make,device,invalid,privateKey,publicKey,
    set clock(v){clock=v;},get clock(){return clock;},set error(v){error=v;},set block(v){block=v;},get calls(){return calls;},get stored(){return stored;}};
}
const CODE='TX-'+ 'A'.repeat(40);

test('transport timeout diagnostics are preserved without exposing raw errors or extending a lease',async()=>{
  const f=fixture();await f.client.activate(CODE);
  const deadline=f.client.authorizationDeadline;
  f.client.transport=async()=>{throw Object.assign(Error('private transport detail'),{code:'verification_timeout'});};
  await assert.rejects(f.client.request('/v1/usage',{}),error=>error.code==='verification_timeout'&&!error.message.includes('private'));
  assert.equal(f.client.authorizationDeadline,deadline);
  f.clock=deadline;
  assert.equal(f.client.isAuthorized(),false);
  f.client.transport=async()=>{throw Object.assign(Error('private transport detail'),{code:'ECONNRESET'});};
  await assert.rejects(f.client.request('/v1/usage',{}),{code:'verification_unavailable'});
});

test('activation persists only a device-bound session; restarts reuse the original device',async()=>{
  const f=fixture();await f.client.activate(CODE);assert.equal(await f.client.token(),'temporary');
  assert.equal(f.calls,2);assert.ok(!JSON.stringify(f.stored).includes(CODE));assert.ok(!JSON.stringify(f.stored).includes('temporary'));
  const restarted=f.make();assert.equal(await restarted.restore(),true);assert.equal(await restarted.token(),'temporary');
  f.clock+=901;await restarted.tick();assert.equal(f.calls,6);
});

test('model scope survives forced renewal and invalidates catalogs only when the upstream source changes', async () => {
  const f = fixture(), changes = [];
  const scopeA = 'a'.repeat(43), scopeB = 'b'.repeat(43);
  let scope = scopeA, bearer = 'first-bearer';
  const client = f.make({ onModelCatalogScopeChanged() { changes.push(client.modelCatalogScope); } });
  const transport = client.transport;
  client.transport = async (url, body) => {
    const reply = await transport(url, body);
    if (reply.body.ok) Object.assign(reply.body, { modelCatalogScope: scope, copilotToken: bearer });
    return reply;
  };
  await client.activate(CODE);
  assert.equal(client.modelCatalogScope, scopeA);
  bearer = 'refreshed-bearer';
  await client.token({ force: true });
  assert.deepEqual(changes, []);
  scope = scopeB;
  await client.token({ force: true });
  assert.deepEqual(changes, [scopeB]);
  // An older authority does not identify its source. Its rotating temporary
  // bearer bounds safe reuse, including when a forced renewal clears grant.
  scope = undefined;
  await client.renew();
  const fallback = client.modelCatalogScope;
  assert.match(fallback, /^legacy-[0-9a-f]{64}$/);
  await client.token({ force: true });
  assert.deepEqual(changes, [scopeB, fallback]);
  bearer = 'different-bearer';
  await client.renew();
  assert.notEqual(client.modelCatalogScope, fallback);
  assert.equal(changes.length, 3);
  assert.deepEqual(Object.keys(f.stored).sort(), ['licenseId','serviceUrl','session']);
  client.disconnect();
  assert.equal(client.modelCatalogScope, null);
});

test('a trusted entry migration renews with the existing device and only then persists the new URL',async()=>{
  const f=fixture();await f.client.activate(CODE);const previous={...f.stored};
  const client=f.make({serviceUrl:'https://entry.example',previousServiceUrls:['https://test.workers.dev']});
  assert.equal(await client.restore(),true);
  assert.equal(f.stored.serviceUrl,'https://entry.example');
  assert.equal(f.stored.licenseId,previous.licenseId);assert.equal(client.isAuthorized(),true);
  assert.equal(f.calls,4);
});

test('untrusted old service URLs never send the stored session to a new server',async()=>{
  const f=fixture();await f.client.activate(CODE);const previous={...f.stored},count=f.calls;
  const client=f.make({serviceUrl:'https://entry.example'});
  assert.equal(await client.restore(),false);assert.equal(f.calls,count);assert.deepEqual(f.stored,previous);
});

test('failed entry migration preserves the stored URL and keeps revocation enforcement',async()=>{
  const f=fixture();await f.client.activate(CODE);const previous={...f.stored};
  f.error='service_unavailable';
  const client=f.make({serviceUrl:'https://entry.example',previousServiceUrls:['https://test.workers.dev']});
  await assert.rejects(client.restore(),/service_unavailable/);assert.deepEqual(f.stored,previous);
  f.clock+=301;f.error='license_disabled';await assert.rejects(client.renew(),/license_disabled/);
  assert.equal(f.stored,null);assert.equal(client.isAuthorized(),false);
});

test('network failures use only the remaining valid lease and apply bounded retry backoff',async()=>{
  const f=fixture();await f.client.activate(CODE);f.clock+=901;f.error='service_unavailable';
  assert.equal(await f.client.token(),'temporary');const count=f.calls;
  assert.equal(await f.client.token(),'temporary');assert.equal(f.calls,count);
  f.clock+=301;await assert.rejects(f.client.token(),/service_unavailable/);
  assert.equal(f.client.isAuthorized(),false);assert.equal(f.client.hasSession(),true);
  f.error=null;f.clock+=301;await f.client.tick();assert.equal(f.client.isAuthorized(),true);
});

test('disabled licenses immediately lose cached credentials and persisted session',async()=>{
  const f=fixture();await f.client.activate(CODE);f.clock+=901;f.error='license_disabled';
  await assert.rejects(f.client.token(),/license_disabled/);
  assert.equal(f.client.hasSession(),false);assert.equal(f.stored,null);assert.deepEqual(f.invalid,['license_disabled']);
});

test('an already issued credential survives a disable until the next scheduled renewal',async()=>{
  const f=fixture();await f.client.activate(CODE);f.clock+=300;f.error='license_disabled';const before=f.calls;
  assert.equal(await f.client.token(),'temporary');assert.equal(f.calls,before);assert.equal(f.client.hasSession(),true);
  f.clock+=601;await assert.rejects(f.client.token(),/license_disabled/);
  assert.equal(f.client.hasSession(),false);assert.equal(f.stored,null);
});

test('a deleted license clears local session when renewal reports invalid_code',async()=>{
  const f=fixture();await f.client.activate(CODE);f.clock+=901;f.error='invalid_code';
  await assert.rejects(f.client.token(),/invalid_code/);
  assert.equal(f.client.hasSession(),false);assert.equal(f.stored,null);assert.deepEqual(f.invalid,['invalid_code']);
});

test('disconnect during renewal cannot resurrect an old session',async()=>{
  const f=fixture();await f.client.activate(CODE);f.clock+=901;
  let release;f.block=new Promise(resolve=>release=resolve);
  const pending=f.client.renew();f.client.disconnect();release();
  await assert.rejects(pending,/operation_cancelled/);assert.equal(f.client.hasSession(),false);assert.equal(f.stored,null);
});

test('invalid replacement code does not destroy a working activation',async()=>{
  const f=fixture();await f.client.activate(CODE);const stored=f.stored;
  await assert.rejects(f.client.activate('gho_not_an_activation_code'),/invalid_code/);
  f.error='invalid_code';await assert.rejects(f.client.activate(CODE),/invalid_code/);
  assert.deepEqual(f.stored,stored);assert.equal(f.client.isAuthorized(),true);
});

test('hardware-style DER signatures convert to the P-256 signature format expected by Workers',()=>{
  const f=fixture();const message=Buffer.from('TokenX challenge');
  const der=crypto.sign('sha256',message,f.privateKey);
  const raw=Buffer.from(derToRaw(der.toString('base64')),'base64url');
  assert.equal(raw.length,64);assert.equal(crypto.verify('sha256',message,{key:f.publicKey,dsaEncoding:'ieee-p1363'},raw),true);
  assert.throws(()=>derToRaw(Buffer.from('invalid').toString('base64')));
});

test('missing local device credentials return to activation instead of an endless connected state',async()=>{
  const f=fixture();await f.client.activate(CODE);
  f.device.identity=()=>{throw Object.assign(Error('device_key_missing'),{code:'device_key_missing'});};
  const restarted=f.make();await assert.rejects(restarted.restore(),/device_key_missing/);
  assert.equal(restarted.hasSession(),false);assert.equal(restarted.lastError,'device_key_missing');
});

test('a lost activation response retries with a fresh challenge and the same device',async()=>{
  const f=fixture(), original=f.client.transport, challenges=[], proofs=[], waits=[];
  f.client.wait=async ms=>{waits.push(ms);f.clock+=ms/1000;};
  f.client.transport=async(url,body)=>{
    if(url.endsWith('/challenge')){
      const response=await original(url,body);const id='proof-'+(challenges.length+1);
      challenges.push(body.publicKey);response.body.challengeId=id;
      const message=JSON.parse(response.body.message);message.id=id;response.body.message=JSON.stringify(message);return response;
    }
    proofs.push(body.challengeId);
    if(proofs.length===1)throw Error('response lost after server accepted proof');
    return original(url,body);
  };
  await f.client.activate(CODE);
  assert.deepEqual(proofs,['proof-1','proof-2']);assert.deepEqual(challenges[0],challenges[1]);
  assert.equal(waits.length,1);assert.ok(waits[0]>=3200);assert.ok(waits[0]<3500);
  assert.equal(f.client.hasSession(),true);assert.equal(f.client.isAuthorized(),true);
});

test('activation retry is bounded and disconnect during backoff cannot resurrect a session',async()=>{
  const f=fixture();let calls=0;
  f.client.wait=async()=>{};f.client.transport=async()=>{calls++;throw Error('offline');};
  await assert.rejects(f.client.activate(CODE),/verification_unavailable/);assert.equal(calls,2);
  calls=0;f.client.wait=async()=>f.client.disconnect();
  await assert.rejects(f.client.activate(CODE),/operation_cancelled/);assert.equal(calls,1);
  assert.equal(f.client.hasSession(),false);
});

test('revocation errors are never retried, while a transient renewal can recover',async()=>{
  const f=fixture();await f.client.activate(CODE);
  const original=f.client.transport;let failed=false,waits=0;
  f.client.wait=async()=>{waits++;f.clock+=4;};
  f.client.transport=async(url,body)=>{if(!failed){failed=true;return {status:503,body:{error:'entry_upstream_timeout'}};}return original(url,body);};
  await f.client.renew();assert.equal(waits,1);assert.equal(f.client.isAuthorized(),true);
  f.error='license_disabled';await assert.rejects(f.client.renew(),/license_disabled/);
  assert.equal(waits,1);assert.equal(f.client.hasSession(),false);
});

test('upstream transport errors wait out the server cooldown, while confirmed revocation remains terminal',async()=>{
  const f=fixture(),original=f.client.transport;let first=true,delay=0;
  f.client.wait=async ms=>{delay=ms;f.clock+=ms/1000;};
  f.client.transport=async(url,body)=>{if(first){first=false;return {status:503,body:{error:'github_token_timeout'}};}return original(url,body);};
  await f.client.activate(CODE);assert.ok(delay>=15500&&delay<15800);
  f.error='authorization_changed';await assert.rejects(f.client.renew(),/authorization_changed/);
  assert.equal(f.client.hasSession(),false);
});
