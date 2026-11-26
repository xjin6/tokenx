const test = require('node:test');
const assert = require('node:assert/strict');
const { LicenseClient } = require('../src/license-client');
const { UsageReporter } = require('../src/usage-reporter');
const { AiCreditReporter } = require('../src/ai-credit-reporter');

const code = 'TX-' + 'B'.repeat(40);
const codex = { codex: true, claude: false, grok: false }, claude = { codex: false, claude: true, grok: false };
const both = { codex: true, claude: true, grok: false }, neither = { codex: false, claude: false, grok: false };
function setup() {
  let stored = null, timestamp = 10000;
  const state = { policy: both, version: 0, id: 'A', protocol: 2, credit: false };
  const proofs = [], statuses = [], changes = [];
  const wirePolicy = () => state.protocol === 1 ? {codex:state.policy.codex,claude:state.policy.claude} : {...state.policy};
  const snapshot = () => state.protocol ? { serviceProtocol: state.protocol, servicesVersion: state.version, services: wirePolicy() } : {};
  const usage = () => ({ ...snapshot(), ok: true, usageProtocol: 2, serverTime: timestamp, usageLeaseExpiresAt: timestamp+60,
    usage: { limitSeconds: null, resetTime: '00:00', periodStart: 1, periodEnd: 86401,
      nextResetAt: 86401, usedSeconds: 1, totalSeconds: 12, remainingSeconds: null, active: true },
    ...(state.credit ? { quota: { mode:'credits',scope:'lifetime',settingsVersion:3,revision:1,validUntil:timestamp+60,
      unpricedRequests:0,incompleteRequests:0,periodStart:null,periodEnd:null,nextResetAt:null,resetTime:null,pendingResetTime:null,
      usedCredits:1,creditLimit:100,remainingCredits:99,exhausted:false,accountingBlocked:false } } : {}) });
  const device = {
    identity: () => ({ publicKey: { x: 'x', y: 'y' } }), sign: message => 'signed:'+message,
    readSession: () => stored, writeSession(value) { stored = value; }, deleteSession() { stored = null; },
  };
  async function transport(url, b) {
    const route = new URL(url).pathname;
    if (route === '/v1/challenge') {
      if(state.protocol === 1 && b.serviceProtocol === 2)return {status:400,body:{ok:false,error:'invalid_request'}};
      assert.equal(b.serviceProtocol, state.protocol === 1 ? 1 : 2);
      const challenge = { domain:'tokenx-device-proof-v1',purpose:b.purpose,id:'challenge',publicKey:b.publicKey,
        ...(state.protocol ? { serviceProtocol:state.protocol } : {}) };
      proofs.push(challenge);
      return { status:200, body:{ challengeId:challenge.id,message:JSON.stringify(challenge) } };
    }
    if (route === '/v1/usage') {
      const report = JSON.parse(b.message); assert.equal(b.signature, 'signed:'+b.message); statuses.push(report);
      if (state.protocol && report.service && !state.policy[report.service]) {
        return { status:403,body:{ ok:false,error:'service_not_enabled',...snapshot() } };
      }
      return { status:200,body:usage() };
    }
    assert.equal(b.signature, 'signed:'+JSON.stringify(proofs.at(-1)));
    return { status:200,body:{ ...usage(), licenseId:state.id, session:'bound-'+state.id, usageReporting:true,
      copilotToken:state.protocol && !Object.values(wirePolicy()).some(Boolean) ? null : 'upstream-'+state.id,
      tokenExpiresAt:timestamp+1800,leaseExpiresAt:timestamp+1200,renewAfter:timestamp+900 } };
  }
  const make = () => new LicenseClient({ serviceUrl:'https://entitlements.test',transport,device,
    clock:()=>timestamp,onServicesChanged:(next,previous)=>changes.push([next,previous]) });
  const client=make();
  return {client,make,device,state,proofs,statuses,changes,usage,advance(seconds){timestamp+=seconds;},
    policy(rights,version=state.version+1){state.policy=rights;state.version=version;},
    get stored(){return stored;} };
}

function holdNext(client, route) {
  const transport=client.transport;
  let resume, arrived;
  const held=new Promise(resolve=>{resume=resolve;}), ready=new Promise(resolve=>{arrived=resolve;});
  client.transport=async(url,body)=>{
    const reply=await transport(url,body);
    if (new URL(url).pathname === route) {
      client.transport=transport; arrived(); await held;
    }
    return reply;
  };
  return { ready, resume };
}

test('new device proof negotiates both services and shared lease, no second token or source', async () => {
  const f=setup();await f.client.activate(code);
  assert.deepEqual(f.client.serviceStatus(),both);assert.equal(f.stored.serviceProtocol,2);
  assert.equal(await f.client.token({service:'claude'}),await f.client.token({service:'codex'}));
  assert.equal(f.proofs.length,1);assert.equal(f.client.allowsService('other'),false);
  f.policy(claude);await f.client.renew();assert.deepEqual(f.client.serviceStatus(),claude);
  assert.equal(f.proofs.at(-1).purpose,'renew');
  await assert.rejects(f.client.token(),{code:'service_not_enabled'});
  await assert.rejects(f.client.checkServiceAccess('codex','example'),{code:'service_not_enabled'});
  assert.deepEqual(f.statuses,[]);assert.ok(f.client.hasSession());
});

test('each service uses one signed inference check and a denial updates UI rights without dropping activation',async()=>{
  const f=setup();await f.client.activate(code);
  const reporter=new AiCreditReporter({client:f.client,device:f.device});
  await reporter.beforeInference('actual-route-model','claude');
  assert.equal(f.statuses.length,1);assert.equal(f.statuses[0].service,'claude');assert.equal(f.statuses[0].model,'actual-route-model');
  assert.equal(f.statuses[0].serviceProtocol,2);assert.equal(f.statuses[0].event,'status');
  f.policy(codex);await assert.rejects(reporter.beforeInference('other-model','claude'),{code:'service_not_enabled'});
  assert.deepEqual(f.client.serviceStatus(),codex);assert.ok(f.client.hasSession());assert.ok(f.client.isAuthorized());
  assert.deepEqual(f.changes.at(-1),[codex,both]);
  await reporter.beforeInference('gpt-route','codex');assert.equal(f.statuses.length,3);
});

test('no-services grant receives no bearer and generic polling discovers a regrant and renews without activation',async()=>{
  const f=setup();f.policy(neither);const result=await f.client.activate(code);
  assert.equal(result,null);assert.equal(f.client.grant.copilotToken,null);
  assert.equal(f.client.hasSession(),true);assert.equal(f.client.isAuthorized(),false);
  await assert.rejects(f.client.token({service:'claude'}),{code:'service_not_enabled'});
  const usage=new UsageReporter({client:f.client,device:f.device});f.policy(claude);
  await usage.update(false);const update=f.statuses.at(-1);
  assert.equal(update.serviceProtocol,2);assert.equal(update.event,'status');assert.equal(update.service,undefined);
  assert.deepEqual(f.client.serviceStatus(),claude);assert.equal(f.client.isAuthorized(),false);
  assert.equal(await f.client.token({service:'claude'}),'upstream-A');
  assert.equal(f.proofs.at(-1).purpose,'renew');assert.equal(f.proofs.length,2);
});

test('an older response or renewal cannot restore a revoked service',async()=>{
  const f=setup();await f.client.activate(code);
  const held=holdNext(f.client,'/v1/renew');
  const oldRenew=f.client.renew();await held.ready;f.policy(codex);
  await assert.rejects(f.client.checkServiceAccess('claude','actual'),{code:'service_not_enabled'});
  held.resume();await oldRenew;
  const delayed=holdNext(f.client,'/v1/usage'),first=f.client.checkServiceAccess('codex','actual');await delayed.ready;
  f.policy(neither);await assert.rejects(f.client.checkServiceAccess('codex','actual'),{code:'service_not_enabled'});
  delayed.resume();await assert.rejects(first,{code:'service_not_enabled'});
  assert.deepEqual(f.client.serviceStatus(),neither);assert.equal(f.client.grant.copilotToken,null);
});

test('policy denial from another session cannot overwrite the current license, and reactivation starts a fresh revision',async()=>{
  const f=setup();f.policy(both,9);await f.client.activate(code);f.policy(codex);
  const held=holdNext(f.client,'/v1/usage');const rejected=f.client.checkServiceAccess('claude','example');await held.ready;
  f.state.id='B';f.policy(claude,0);await f.client.activate(code);held.resume();
  await assert.rejects(rejected,{code:'operation_cancelled'});assert.equal(f.client.servicesVersion,0);
  assert.deepEqual(f.client.serviceStatus(),claude);assert.equal(await f.client.token({service:'claude'}),'upstream-B');
  f.client.disconnect();assert.deepEqual(f.client.serviceStatus(),neither);
});

test('missing, malformed and conflicting policies on a negotiated session fail closed and older grants stay denied',async()=>{
  const f=setup();f.policy(both,1);await f.client.activate(code);const original=f.client.transport;
  for(const malformed of [{services:{codex:'yes',claude:true}}, {serviceProtocol:3,services:both,servicesVersion:1},
    {serviceProtocol:1,servicesVersion:1,services:claude}, {}]) {
    f.client.transport=async()=>({status:200,body:{ok:true,...malformed}});
    await assert.rejects(f.client.request('/v1/usage',{}),{code:'invalid_service_policy'});
    assert.deepEqual(f.client.serviceStatus(),neither);
    f.client.transport=original;f.policy(both,0);await f.client.renew();assert.deepEqual(f.client.serviceStatus(),neither);
    f.policy(both,1);await f.client.renew();assert.deepEqual(f.client.serviceStatus(),both);
  }
  const again=f.make();f.state.protocol=false;
  await assert.rejects(again.restore(),{code:'invalid_service_policy'});assert.deepEqual(again.serviceStatus(),neither);
});

test('a queued old stop cannot apply its entitlement snapshot to the next activation',async()=>{
  const f=setup();await f.client.activate(code);
  const usage=new UsageReporter({client:f.client,device:f.device});await usage.update(true);
  let release;
  const oldSession=f.client.session.session, transport=f.client.transport;
  f.client.transport=async(url,b)=>{
    if(new URL(url).pathname==='/v1/usage' && JSON.parse(b.message).event==='stop'){
      assert.equal(JSON.parse(b.message).session,oldSession);
      return {status:200,body:{...f.usage(),services:neither,servicesVersion:100}};
    }
    return transport(url,b);
  };
  usage.queue=new Promise(resolve=>{release=resolve;});
  const stopped=usage.stop();f.client.disconnect();f.policy(claude,1);f.state.id='B';
  await f.client.activate(code);release();await stopped;
  assert.deepEqual(f.client.serviceStatus(),claude);assert.equal(f.client.servicesVersion,1);
});

test('older server grants only Codex with its original non-credit lease; upgrade requires a new service-aware device proof',async()=>{
  const f=setup();f.state.protocol=false;await f.client.activate(code);assert.deepEqual(f.client.serviceStatus(),codex);
  await f.client.checkServiceAccess('codex','example');assert.deepEqual(f.statuses,[]);
  await assert.rejects(f.client.checkServiceAccess('claude','example'),{code:'service_not_enabled'});
  f.state.protocol=1;await new UsageReporter({client:f.client,device:f.device}).update(false);
  assert.deepEqual(f.client.serviceStatus(),codex);assert.equal(f.client.servicesVersion,null);
  await f.client.tick();assert.deepEqual(f.client.serviceStatus(),both);
  assert.equal(f.proofs.at(-1).purpose,'renew');
});

test('v1 fallback grants no Grok; a v2 renewal upgrades the same revision with Grok and shares its bearer',async()=>{
  const f=setup();f.state.protocol=1;f.policy({...both,grok:true},5);
  await f.client.activate(code);
  assert.equal(f.stored.serviceProtocol,1);assert.equal(f.client.allowsService('grok'),false);
  assert.deepEqual(f.client.serviceStatus(),both);
  const pending=holdNext(f.client,'/v1/usage');
  const oldStatus=f.client.checkServiceAccess('claude','known');await pending.ready;
  f.state.protocol=2;await f.client.renew();
  assert.equal(f.stored.serviceProtocol,2);assert.deepEqual(f.client.serviceStatus(),{...both,grok:true});
  pending.resume();await oldStatus;
  assert.equal(f.client.allowsService('grok'),true);
  assert.equal(await f.client.token({service:'grok'}),await f.client.token({service:'codex'}));
  await f.client.checkServiceAccess('grok','grok-4.7');
  assert.equal(f.statuses.at(-1).serviceProtocol,2);assert.equal(f.statuses.at(-1).service,'grok');
  f.state.protocol=1;await assert.rejects(f.client.renew(),{code:'invalid_service_policy'});
  assert.deepEqual(f.client.serviceStatus(),neither);
});

test('a Grok-only grant can connect and be revoked without reviving its hidden Codex service',async()=>{
  const f=setup();const grok={codex:false,claude:false,grok:true};f.policy(grok);
  await f.client.activate(code);assert.equal(await f.client.token({service:'grok'}),'upstream-A');
  await assert.rejects(f.client.token({service:'codex'}),{code:'service_not_enabled'});
  f.policy(neither);await assert.rejects(f.client.checkServiceAccess('grok','grok-4.7'),{code:'service_not_enabled'});
  assert.equal(f.client.grant.copilotToken,null);assert.equal(f.client.hasSession(),true);
  f.policy(grok);await new UsageReporter({client:f.client,device:f.device}).update(false);
  assert.equal(await f.client.token({service:'grok'}),'upstream-A');
});
