const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

// Exercise the shipped UI's handlers without a browser or a live bridge.
const html = fs.readFileSync(path.join(__dirname, '../assets/ui.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const handlers = script.slice(0, script.indexOf("\n// Status polling starts here."));

function ui(fetch) {
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) {
      const classes = new Set(), attributes = new Map();
      elements.set(id, {
        style: {}, value: '', textContent: '', hidden: false,
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, value) { if (value) classes.add(name); else classes.delete(name); },
        },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: name => attributes.get(name),
        removeAttribute: name => attributes.delete(name),
        focus() {}, select() {},
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({ document: { getElementById }, window: {}, fetch });
  vm.runInContext(handlers, context);
  return { element: getElementById, evaluate: source => vm.runInContext(source, context) };
}

test('a failed Windows resume uses the existing status row and successful retry clears its detail', async () => {
  let failing = true;
  const page = ui(async url => {
    if (url === '/api/codex/enabled') return {
      ok: !failing, json: async () => failing
        ? { error: 'codex_environment_unavailable', codexEnabled: false }
        : { codexEnabled: true },
    };
    assert.equal(url, '/api/status');
    return { json: async () => ({ connected: true, verified: true, codexEnabled: !failing,
      authError: failing ? 'codex_environment_unavailable' : null }) };
  });
  await page.evaluate('toggleCodex()');
  assert.equal(page.element('codex-text').textContent, 'Setup unavailable');
  assert.match(page.element('codex-text').title, /Windows couldn't configure Codex/);
  assert.match(page.element('codex-text').getAttribute('aria-label'), /Windows couldn't configure Codex/);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'false');
  assert.equal(page.element('token-submit').textContent, 'Disconnect');

  failing = false;
  await page.evaluate('toggleCodex()');
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'true');
  assert.equal(page.element('codex-text').textContent, 'Active');
  assert.equal(page.element('codex-text').title, '');
  assert.equal(page.element('codex-text').getAttribute('aria-label'), undefined);
});

test('Claude-only activity keeps shared usage live and explicit toggles preserve the Codex choice', async () => {
  const data = { connected:true, verified:true, services:{codex:true,claude:true}, codexEnabled:false, effectiveActive:false,
    claudeAvailable:true, claudeEnabled:false, claudeEffectiveActive:false,
    quota:{mode:'time'}, usage:{tracked:true,limitSeconds:7200,remainingSeconds:6600,usedSeconds:600,lastSyncedAgoSeconds:4} };
  const calls = [];
  const page = ui(async (route,options) => {
    if(route==='/api/status') return {ok:true,json:async()=>({...data})};
    assert.equal(route,'/api/toggle-claude');const body=JSON.parse(options.body);calls.push(body);
    data.claudeEnabled=body.enabled;data.claudeEffectiveActive=body.enabled;
    return {ok:true,json:async()=>({ok:true,claudeEnabled:body.enabled})};
  });
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
  await page.evaluate('toggleClaude()');
  assert.deepEqual(calls,[{enabled:true}]);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'false');
  assert.equal(page.element('claude-text').textContent,'Active');
  assert.equal(page.element('today-card').classList.contains('inactive'),false);
  assert.equal(page.element('today-sync').textContent,'Synced just now');
  await page.evaluate('toggleClaude()');
  assert.deepEqual(calls,[{enabled:true},{enabled:false}]);
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
});

test('Claude availability and the common credit limit are reflected independently of the requested switches',async()=>{
  const page=ui(()=>{throw Error('Unexpected request');});
  page.evaluate('applyStatus({connected:true,verified:true,codexEnabled:true})');
  assert.equal(page.element('claude-row').hidden,false);
  assert.equal(page.element('claude-text').textContent,'Unavailable');
  assert.equal(page.element('claude-toggle').disabled,true);
  await page.evaluate('toggleClaude()');
  page.evaluate(`applyStatus({connected:true, verified:false, codexEnabled:true, effectiveActive:false,
    services:{codex:true,claude:true},claudeAvailable:true,claudeEnabled:true,claudeEffectiveActive:false,
    quota:{mode:'credits',exhausted:true,remainingCredits:0,creditLimit:300,usedCredits:300}})`);
  assert.equal(page.element('claude-row').hidden,false);
  for(const app of ['codex','claude']){
    assert.equal(page.element(app+'-text').textContent,'Credit limit reached');
    assert.equal(page.element(app+'-toggle').getAttribute('aria-checked'),'true');
  }
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
});

test('excluded services remain visible, disabled and unable to launch or toggle after a live change', async () => {
  const calls=[],page=ui((route)=>{calls.push(route);throw Error('Unexpected request');});
  const data={connected:true,verified:true,desktopLaunchSupported:true,claudeAvailable:true,codexEnabled:true,
    effectiveActive:true,claudeEnabled:true,claudeEffectiveActive:true,grokEnabled:true,grokEffectiveActive:true,
    claudeDesktopLaunchSupported:true,grokDesktopLaunchSupported:true,services:{codex:true,claude:true,grok:true}};
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  for(const service of ['codex','claude','grok']){
    data.services[service]=false;
    page.evaluate('applyStatus('+JSON.stringify(data)+')');
    assert.equal(page.element(service+'-text').textContent,'Unavailable');
    assert.equal(page.element(service+'-toggle').disabled,true);
    assert.equal(page.element(service+'-toggle').getAttribute('aria-checked'),'false');
    assert.equal(page.element(service+'-row').classList.contains('unavailable'),true);
    await page.evaluate("toggleBridge('"+service+"')");
  }
  assert.equal(page.element('codex-launch').disabled,true);
  assert.equal(page.element('claude-launch').disabled,true);
  assert.equal(page.element('grok-launch').disabled,true);
  await page.evaluate('openCodexDesktop()');
  await page.evaluate('openClaudeDesktop()');
  await page.evaluate('openGrokDesktop()');
  assert.deepEqual(calls,[]);
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
  assert.doesNotMatch(html,/Code &amp; Desktop/);
});

test('Grok-only activity uses the shared usage panel and its own explicit control',async()=>{
  const calls=[],data={connected:true,verified:true,codexEnabled:false,claudeEnabled:false,grokEnabled:true,
    effectiveActive:false,claudeEffectiveActive:false,grokEffectiveActive:true,services:{codex:false,claude:false,grok:true},
    usage:{tracked:true,limitSeconds:7200,usedSeconds:900,remainingSeconds:6300,resetTime:'00:00',lastSyncedAgoSeconds:2}};
  const page=ui(async(route,options)=>{
    if(route==='/api/toggle-grok'){calls.push(JSON.parse(options.body));data.grokEnabled=false;data.grokEffectiveActive=false;}
    return {ok:true,json:async()=>data};
  });
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('grok-text').textContent,'Active');
  assert.equal(page.element('codex-text').textContent,'Unavailable');
  assert.equal(page.element('today-card').classList.contains('inactive'),false);
  assert.equal(page.element('today-used').textContent,'15 min');
  await page.evaluate('toggleGrok()');
  assert.deepEqual(calls,[{enabled:false}]);
  assert.equal(page.element('grok-text').textContent,'Paused');
  assert.equal(page.element('today-sync').textContent,'Paused · not counting');
});

test('a restored paused configuration failure remains visible after a UI reload', () => {
  const page = ui(() => { throw new Error('Unexpected request'); });
  page.evaluate(`applyStatus({ connected: true, verified: true, codexEnabled: false,
    authError: 'codex_configuration_unavailable' })`);
  assert.equal(page.element('codex-text').textContent, 'Setup unavailable');
  assert.match(page.element('codex-text').title, /settings are writable/);
});

test('a toggle transport failure remains visible without an expanding notice', async () => {
  const page = ui(async () => { throw new Error('fixture-only connection failure'); });
  await page.evaluate('toggleCodex()');
  assert.equal(page.element('codex-text').textContent, 'Connection error');
  assert.match(page.element('codex-text').title, /Couldn't reach TokenX/);
});

test('the client shows plan expiry in Beijing 24-hour time and distinguishes unknown from unlimited', () => {
  const page = ui(() => { throw Error('Unexpected request'); });
  const at = Date.parse('2026-11-21T15:59:00Z') / 1000;
  page.evaluate(`applyStatus({ connected: true, verified: true, codexEnabled: true, licenseExpiresAt: ${at} })`);
  assert.equal(page.element('plan-expires').textContent, '2026-11-21 23:59 · UTC+8');
  assert.equal(page.element('plan-expires').getAttribute('datetime'), '2026-11-21T15:59:00.000Z');
  page.evaluate('applyStatus({ connected: true, verified: true, codexEnabled: false, licenseExpiresAt: null })');
  assert.equal(page.element('plan-expires').textContent, 'No expiration');
  page.evaluate('applyStatus({ connected: true, verified: true, codexEnabled: true })');
  assert.equal(page.element('plan-expires').textContent, '—');
});

test('a time-policy update awaiting its matching usage report never displays unlimited access', () => {
  const page = ui(() => { throw Error('Unexpected request'); });
  page.evaluate(`applyStatus({ connected:true,verified:false,codexEnabled:true,quota:{mode:'time'},
    usage:{tracked:true,policyPending:true,usedSeconds:120,limitSeconds:null,remainingSeconds:null,syncError:'usage_unavailable'} })`);
  assert.equal(page.element('today-limit').textContent, '/ Syncing time allowance');
  assert.equal(page.element('today-remaining').textContent, 'Verifying time allowance');
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'true');
});

test('credit mode replaces elapsed-time values with the server credit allowance while retaining plan expiry', () => {
  const page = ui(() => { throw Error('Unexpected request'); });
  const at = Date.parse('2026-11-21T15:59:00Z') / 1000;
  const data = { connected:true,verified:true,codexEnabled:true,licenseExpiresAt:at,
    usage:{tracked:true,usedSeconds:5400,limitSeconds:null,totalSeconds:9999,lastSyncedAgoSeconds:10},
    quota:{mode:'credits',usedCredits:78.3,creditLimit:200,remainingCredits:121.7,resetTime:'04:00',lastSyncedAgoSeconds:3} };
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('today-title').textContent,'AI credits');
  assert.equal(page.element('today-used').textContent,'78.3');
  assert.equal(page.element('today-limit').textContent,'/ 200 credits');
  assert.equal(page.element('today-remaining').textContent,'121.7 remaining');
  assert.equal(page.element('today-reset').hidden,true);
  assert.equal(page.element('today-reset').textContent,'');
  assert.equal(page.element('today-reset').getAttribute('aria-label'),undefined);
  assert.equal(page.element('plan-expires').textContent,'2026-11-21 23:59 · UTC+8');
  data.usage.usedSeconds=99999;data.codexEnabled=false;
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('today-used').textContent,'78.3');
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
  data.quota={mode:'time'};data.usage={tracked:true,usedSeconds:300,limitSeconds:7200,remainingSeconds:6900,lastSyncedAgoSeconds:2};data.codexEnabled=true;
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('today-title').textContent,'Today’s usage');
  assert.equal(page.element('today-used').textContent,'5 min');
});

test('credit exhaustion and missing-accounting pauses use concise status labels and keep Disconnect', () => {
  const page = ui(() => { throw Error('Unexpected request'); });
  const data={connected:true,codexEnabled:true,verified:false,licenseExpiresAt:null,
    quota:{mode:'credits',usedCredits:201,creditLimit:200,remainingCredits:0,exhausted:true,resetTime:'04:00',nextResetAt:1792612800,lastSyncedAgoSeconds:2}};
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('codex-text').textContent,'Credit limit reached');
  assert.equal(page.element('token-submit').textContent,'Disconnect');
  data.quota.exhausted=false;data.quota.usedCredits=2;data.quota.remainingCredits=198;data.quota.accountingBlocked=true;
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('codex-text').textContent,'Usage unavailable');
  assert.equal(page.element('today-remaining').textContent,'—');
});

 test('credit display contains no approximation signs and time mode still exposes its daily reset', () => {
  assert.equal(html.includes('≈'),false);
  const page=ui(()=>{throw Error('Unexpected request');});
  page.evaluate("applyStatus({connected:true,verified:true,codexEnabled:true,quota:{mode:'time'},usage:{tracked:true,usedSeconds:60,limitSeconds:7200,remainingSeconds:7140,resetTime:'04:00'}})");
  assert.equal(page.element('today-reset').hidden,false);
  assert.equal(page.element('today-reset').textContent,'Resets 04:00 · UTC+8');
});


test('stale credit values never masquerade as current remaining allowance', () => {
  const page=ui(()=>{throw Error('Unexpected request');});
  page.evaluate("applyStatus({connected:true,verified:false,codexEnabled:true,quota:{mode:'credits',usedCredits:78.3,creditLimit:300,remainingCredits:221.7,syncError:'verification_unavailable'}})");
  assert.equal(page.element('codex-text').textContent,'Verification paused');
  assert.equal(page.element('today-remaining').textContent,'—');
  assert.equal(page.element('today-sync').textContent,'Sync unavailable');
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'true');
});

test('verification changes never move the enabled switch, while status and animation stop honestly', () => {
  const page=ui(()=>{throw Error('Unexpected request');});
  page.evaluate('window.activity=[];window.tokenxAnimState=value=>window.activity.push(value)');
  for(const verified of [true,false,true,false]){
    page.evaluate('applyStatus('+JSON.stringify({connected:true,verified,codexEnabled:true,
      pauseReason:verified?null:'credit_verification_unavailable'})+')');
    assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'true');
    assert.equal(page.element('codex-toggle').getAttribute('aria-disabled'),'false');
    assert.equal(page.element('codex-text').textContent,verified?'Active':'Verification paused');
    assert.equal(page.element('codex-dot').className,verified?'dot dot-green dot-pulse':'dot dot-gray');
    if(!verified)assert.match(page.element('codex-text').title,/confirm your AI credit allowance/);
  }
  assert.deepEqual(Array.from(page.evaluate('window.activity')),[true,false,true,false]);
});

test('an enabled but unverified user can turn off with an explicit desired state', async () => {
  const calls=[];
  const page=ui(async(route,options)=>{
    calls.push({route,options});
    if(route==='/api/codex/enabled')return{ok:true,json:async()=>({ok:true,codexEnabled:false})};
    return{ok:true,json:async()=>({connected:true,codexEnabled:false,verified:false})};
  });
  page.evaluate('applyStatus({connected:true,codexEnabled:true,verified:false,pauseReason:"verification_unavailable"})');
  await page.evaluate('toggleCodex()');
  assert.equal(calls[0].route,'/api/codex/enabled');
  assert.deepEqual(JSON.parse(calls[0].options.body),{enabled:false});
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'false');
  assert.equal(page.element('codex-text').textContent,'Paused');
});

test('duplicate clicks cannot dispatch overlapping state changes', async () => {
  let resolveAction;const calls=[];
  const page=ui((route,options)=>{
    calls.push({route,options});
    if(route==='/api/codex/enabled')return new Promise(resolve=>{resolveAction=resolve;});
    return Promise.resolve({ok:true,json:async()=>({connected:true,verified:true,codexEnabled:true})});
  });
  page.evaluate('applyStatus({connected:true,verified:true,codexEnabled:false})');
  const first=page.evaluate('toggleCodex()');
  await page.evaluate('toggleCodex()');
  assert.equal(calls.length,1);
  assert.equal(page.element('codex-toggle').getAttribute('aria-busy'),'true');
  resolveAction({ok:true,json:async()=>({codexEnabled:true})});
  await first;
  assert.equal(calls.filter(call=>call.route==='/api/codex/enabled').length,1);
  assert.equal(page.element('codex-toggle').getAttribute('aria-busy'),'false');
});

test('polling is single-flight and a pre-toggle response cannot overwrite newer state', async () => {
  let resolveOld;let polls=0;
  const page=ui((route)=>{
    if(route==='/api/codex/enabled')return Promise.resolve({ok:true,json:async()=>({codexEnabled:true})});
    polls++;
    if(polls===1)return new Promise(resolve=>{resolveOld=resolve;});
    return Promise.resolve({ok:true,json:async()=>({connected:true,codexEnabled:true,verified:true})});
  });
  page.evaluate('applyStatus({connected:true,codexEnabled:false,verified:true})');
  const old=page.evaluate('refreshStatus()');
  const same=page.evaluate('refreshStatus()');
  assert.equal(old,same);
  assert.equal(polls,1);
  await page.evaluate('toggleCodex()');
  assert.equal(polls,2);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'true');
  resolveOld({ok:true,json:async()=>({connected:true,codexEnabled:false,verified:false})});
  await old;
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'true');
  assert.equal(page.element('codex-text').textContent,'Active');
});


test('WorkBuddy-only activation shares quota and keeps its service permission independent',async()=>{
  const calls=[],data={connected:true,verified:true,codexEnabled:false,claudeEnabled:false,grokEnabled:false,antigravityEnabled:false,
    workbuddyEnabled:true,workbuddyEffectiveActive:true,workbuddyDesktopLaunchSupported:true,services:{codex:false,claude:false,grok:false,antigravity:false,workbuddy:true},
    quota:{mode:'credits',usedCredits:1234.56,creditLimit:5000,remainingCredits:3765.44,lastSyncedAgoSeconds:4}};
  const page=ui(async(route,options)=>{
    calls.push(route);
    if(route==='/api/toggle-workbuddy'){data.workbuddyEnabled=JSON.parse(options.body).enabled;data.workbuddyEffectiveActive=data.workbuddyEnabled;}
    return {ok:true,json:async()=>data};
  });
  page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('workbuddy-text').textContent,'Active');
  assert.equal(page.element('workbuddy-launch').disabled,false);
  assert.equal(page.element('today-card').classList.contains('inactive'),false);
  assert.equal(page.element('today-sync').textContent,'Synced just now');
  assert.equal(page.element('codex-text').textContent,'Unavailable');
  await page.evaluate('toggleWorkBuddy()');
  assert.equal(page.element('workbuddy-text').textContent,'Paused');
  assert.equal(page.element('workbuddy-launch').disabled,true);
  assert.equal(page.element('today-card').classList.contains('inactive'),true);
  data.services.workbuddy=false;page.evaluate('applyStatus('+JSON.stringify(data)+')');
  assert.equal(page.element('workbuddy-text').textContent,'Unavailable');
  assert.equal(page.element('workbuddy-toggle').disabled,true);
  calls.length=0;await page.evaluate('toggleWorkBuddy()');await page.evaluate('openWorkBuddyDesktop()');assert.deepEqual(calls,[]);
});
