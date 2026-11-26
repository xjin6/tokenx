const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createGrokBridge} = require('../src/grok-bridge-lifecycle');
const {loadGrokGatewayKey} = require('../src/grok-local');

function fixture(t, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'tokenx-grok-life-'));
  const stateDir = path.join(home,'.tokenx');
  const state = {allowed:options.allowed ?? true, connected:true, authorized:true, generation:1, sync:0, saved:0, catalogs:0, opened:0};
  const client = {
    get generation(){return state.generation;}, session:{licenseId:'fixture-license'}, grant:{copilotToken:'fixture-upstream'},
    servicesVersion:1, quota:{mode:'none',settingsVersion:1},
    hasSession:()=>state.connected, hasAuthorization:()=>state.authorized, isAuthorized:()=>state.authorized,
    allowsService:service=>service==='grok'&&state.allowed, isCreditLimited:()=>false, serverNow:()=>1000,
  };
  const bridge = createGrokBridge({client,stateDir,userHome:home,platform:'darwin',version:'2.4.4',
    reporter:{capture:()=>({licenseId:'fixture-license',deviceHash:'fixture-device'}),record(){},beforeInference:async()=>{}},
    syncUsage:async()=>{state.sync++;}, persist:()=>{state.saved++;},
    catalogToken:async()=>client.grant.copilotToken, modelToken:async()=>client.grant.copilotToken,
    fetchCatalog:async()=>{state.catalogs++;await options.catalog?.(state);return [{id:'grok-4.7',vendor:'xAI',name:'Grok 4.7',supported_endpoints:['/responses'],capabilities:{type:'chat',supports:{streaming:true,tool_calls:true}}}];},
    invalidateToken(){},isAuthFailure:()=>false,request(){throw Error('No inference expected');},
    launcherFactory:({prepareProfile,ready})=>({supported:true,async open(){
      if(!ready())throw Object.assign(Error('bridge_not_ready'),{code:'bridge_not_ready'});
      const profile=await prepareProfile();state.opened++;return {state:'opened',profile};
    }}),
  });
  t.after(()=>{bridge.stop();fs.rmSync(home,{recursive:true,force:true});});
  return {bridge,state,client,stateDir,home};
}

test('a Grok entitlement is required before creating a key, listener, or private profile',async t=>{
  const f=fixture(t,{allowed:false});
  assert.equal(fs.existsSync(f.stateDir),false);
  assert.equal(f.bridge.status().grokAvailable,false);
  await assert.rejects(f.bridge.applyEnabled(true),{code:'service_not_enabled'});
  await assert.rejects(f.bridge.launcher.open(),{code:'bridge_not_ready'});
  assert.equal(fs.existsSync(f.stateDir),false);
  assert.equal(f.state.catalogs,0);
});

test('the private Grok profile resumes across toggles with the same local endpoint and keeps native preferences',async t=>{
  const f=fixture(t);
  assert.equal(fs.existsSync(f.stateDir),false);
  await f.bridge.applyEnabled(true);
  assert.equal(f.bridge.status().grokEffectiveActive,true);
  assert.equal(fs.existsSync(path.join(f.stateDir,'grok-desktop')),false);
  const first=await f.bridge.launcher.open();
  const config=path.join(first.profile.agentHome,'config.toml');
  const previous=fs.readFileSync(config,'utf8');
  assert.match(previous,/TokenX/);assert.doesNotMatch(previous,/Kobashi/i);
  const settings=path.join(first.profile.root,'settings.json');
  const value=JSON.parse(fs.readFileSync(settings));value.customPreference='keep';fs.writeFileSync(settings,JSON.stringify(value));
  await f.bridge.applyEnabled(false);
  await assert.rejects(f.bridge.launcher.open(),{code:'bridge_not_ready'});
  assert.equal(f.bridge.status().grokEnabled,false);
  await f.bridge.applyEnabled(true);
  assert.equal(fs.readFileSync(config,'utf8'),previous);
  assert.equal(JSON.parse(fs.readFileSync(settings)).customPreference,'keep');
  assert.equal(f.state.saved,3);
  assert.equal(f.state.catalogs,2);
});

test('an entitlement revoked while the catalog loads cancels enable and leaves the gateway off',async t=>{
  const f=fixture(t,{catalog:state=>{state.allowed=false;}});
  await assert.rejects(f.bridge.applyEnabled(true),{code:'operation_cancelled'});
  assert.equal(f.bridge.status().grokEnabled,false);
  assert.equal(f.bridge.status().grokEffectiveActive,false);
  assert.equal(f.state.opened,0);
});

test('local key generation is private, stable and refuses a linked destination',t=>{
  const f=fixture(t);const file=path.join(f.stateDir,'grok-gateway.key');
  const key=loadGrokGatewayKey(file);assert.match(key,/^[a-f0-9]{64}$/);assert.equal(loadGrokGatewayKey(file),key);
  if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
  const target=path.join(f.home,'user-owned');fs.writeFileSync(target,'preserve');
  const linked=path.join(f.stateDir,'linked');
  try {fs.symlinkSync(target,linked);}catch(error){if(process.platform==='win32'&&error.code==='EPERM')return;throw error;}
  assert.throws(()=>loadGrokGatewayKey(linked),/Invalid local Grok/);assert.equal(fs.readFileSync(target,'utf8'),'preserve');
});
