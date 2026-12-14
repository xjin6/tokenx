const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../assets/ui.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const handlers = script.slice(0, script.indexOf('\n// Status polling starts here.'));

// Exercise the shipped handlers without opening an app, using a live bridge,
// or depending on the browser's layout/animation APIs.
function fixture(fetch) {
  const elements = new Map(), timers = new Map();
  let timerId = 0;
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set(), attributes = new Map();
      elements.set(id, {
        disabled: id === 'codex-launch', title: '', textContent: '',
        style: {}, value: '', hidden: false,
        setAttribute: (key, value) => attributes.set(key, value),
        getAttribute: key => attributes.get(key),
        removeAttribute: key => attributes.delete(key),
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, value) { if (value) classes.add(name); else classes.delete(name); },
        },
        focus() {}, select() {},
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({ document: { getElementById: element }, window: {}, fetch,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(handlers, context);
  return { element, run: code => vm.runInContext(code, context), expire() {
    const callbacks = [...timers.values()];timers.clear();callbacks.forEach(callback => callback());
  } };
}

test('the existing Codex tile is an accessible button separate from the bridge switch', () => {
  assert.match(html, /<button class="bridge-logo codex"[^>]*id="codex-launch"[^>]*type="button"[^>]*aria-label="Open Codex"/);
  assert.match(html, /id="codex-toggle"[^>]*role="switch"[^>]*onclick="toggleCodex\(\)"/);
  assert.match(html, /id="codex-launch-feedback"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /\.bridge-logo\{width:32px;height:32px;/);
  assert.equal((html.match(/id="codex-launch"/g) || []).length, 1);
});

test('unsupported or unknown platforms keep the icon inactive without sending a launch request', async () => {
  const page = fixture(() => { throw Error('No request expected'); });
  for (const value of ['undefined', 'false', '"true"']) {
    page.run('setDesktopLaunchSupport(' + value + ')');
    await page.run('openCodexDesktop()');
    assert.equal(page.element('codex-launch').disabled, true);
    assert.equal(page.element('codex-launch').getAttribute('aria-label'), 'Codex');
  }
});

test('status refresh updates platform support even when no activation is connected', () => {
  const page = fixture(() => { throw Error('No request expected'); });
  page.run('applyStatus({connected:false,desktopLaunchSupported:true})');
  assert.equal(page.element('view-idle').style.display, 'flex');
  assert.equal(page.element('view-connected').style.display, 'none');
  assert.equal(page.element('codex-launch').disabled, true);
  assert.equal(page.element('codex-launch').getAttribute('aria-label'), 'Codex');
  page.run('applyStatus({connected:false,desktopLaunchSupported:false})');
  assert.equal(page.element('codex-launch').disabled, true);
});

test('duplicate clicks issue one launch request and never change verification or the saved bridge switch', async () => {
  let release;const calls = [];
  const pending = new Promise(resolve => { release = resolve; });
  const page = fixture(async (url, options) => { calls.push({url,options});return pending; });
  page.run('applyStatus({connected:true,codexEnabled:true,verified:true,effectiveActive:true,desktopLaunchSupported:true})');
  const first = page.run('openCodexDesktop()');
  await page.run('openCodexDesktop()');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/codex/open');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].options.body, '{}');
  assert.equal(page.element('codex-launch').disabled, true);
  assert.equal(page.element('codex-launch').getAttribute('aria-busy'), 'true');
  // An ordinary poll during the action cannot re-enable the launch button.
  page.run('applyStatus({connected:true,codexEnabled:true,verified:true,effectiveActive:true,desktopLaunchSupported:true})');
  assert.equal(page.element('codex-launch').disabled, true);
  release({ok:true,json:async()=>({ok:true,state:'opened'})});await first;
  assert.equal(page.element('codex-launch').disabled, false);
  assert.equal(page.element('codex-launch').getAttribute('aria-busy'), 'false');
  assert.equal(page.element('codex-launch').title, 'Codex opened.');
  assert.equal(page.element('codex-text').textContent, 'Active');
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'true');
  assert.equal(page.element('codex-dot').className, 'dot dot-green dot-pulse');
  page.expire();assert.equal(page.element('codex-launch').title, 'Open Codex');
});

test('already-running feedback remains separate and permits another click later', async () => {
  let calls = 0;
  const page = fixture(async()=>{ calls++;return {ok:true,json:async()=>({ok:true,state:'already_running'})}; });
  page.run('applyStatus({connected:true,codexEnabled:true,verified:true,effectiveActive:true,desktopLaunchSupported:true})');
  await page.run('openCodexDesktop()');
  assert.equal(page.element('codex-launch-feedback').textContent, 'Codex is already running.');
  await page.run('openCodexDesktop()');
  assert.equal(calls, 2);
});

test('launch failures expose only public feedback and never overwrite quota or verification messages', async () => {
  let state = 'failed';
  const page = fixture(async()=>{
    if(state==='network')throw Error('private transport detail');
    return state==='failed'?{ok:false,json:async()=>({ok:false,error:'private error including a secret'})}
      :{ok:true,json:async()=>({ok:true,state:'opened'})};
  });
  page.run(`applyStatus({connected:true,codexEnabled:true,verified:true,effectiveActive:true,desktopLaunchSupported:true,
    quota:{mode:'credits',usedCredits:100,creditLimit:200,remainingCredits:100,exhausted:false}})`);
  const quotaBefore = page.element('today-remaining').textContent;
  const bridgeTitle = page.element('codex-text').title;
  await page.run('openCodexDesktop()');
  assert.equal(page.element('codex-launch').title, 'Could not open Codex. Please try again.');
  assert.equal(page.element('codex-launch').classList.contains('launch-error'), true);
  assert.equal(page.element('codex-text').textContent, 'Open failed');
  state='network';await page.run('openCodexDesktop()');
  assert.equal(page.element('codex-launch').title, 'Could not reach TokenX. Please try again.');
  assert.equal(page.element('codex-launch').disabled, false);
  state='success';await page.run('openCodexDesktop()');
  assert.equal(page.element('codex-launch').classList.contains('launch-error'), false);
  assert.equal(page.element('codex-text').textContent, 'Active');
  assert.equal(page.element('codex-text').title, bridgeTitle);
  assert.equal(page.element('today-remaining').textContent, quotaBefore);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'true');
});

test('a paused bridge is not silently enabled by the icon and retry feedback stays on the icon', async () => {
  const calls = [];
  const page = fixture(async (url,options)=>{
    calls.push({url,options});
    return {ok:false,json:async()=>({ok:false,error:'bridge_not_ready'})};
  });
  page.run('applyStatus({connected:true,codexEnabled:false,verified:true,desktopLaunchSupported:true})');
  await page.run('openCodexDesktop()');
  assert.deepEqual(calls, []);
  assert.equal(page.element('codex-launch').disabled, true);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'), 'false');
  assert.equal(page.element('codex-text').textContent, 'Paused');
});

test('stale status replies cannot undo current launch support after a bridge mutation', async () => {
  let resolveOld;let polls = 0;
  const page = fixture(route=>{
    if(route==='/api/codex/enabled')return Promise.resolve({ok:true,json:async()=>({codexEnabled:true})});
    assert.equal(route,'/api/status');
    polls++;
    if(polls===1)return new Promise(resolve=>{resolveOld=resolve;});
    return Promise.resolve({ok:true,json:async()=>({connected:true,codexEnabled:true,verified:true,desktopLaunchSupported:true})});
  });
  const old = page.run('refreshStatus()');
  assert.equal(page.run('refreshStatus()'),old);
  await page.run('toggleCodex()');
  assert.equal(page.element('codex-launch').disabled,false);
  resolveOld({ok:true,json:async()=>({connected:false,desktopLaunchSupported:false})});
  await old;
  assert.equal(page.element('codex-launch').disabled,false);
  assert.equal(page.element('codex-toggle').getAttribute('aria-checked'),'true');
  assert.equal(page.element('codex-text').textContent,'Active');
});

test('Claude and Grok shortcuts dispatch the appropriate app and preserve shared quota',async()=>{
  for(const app of ['claude','grok']){
    const calls=[];
    const page=fixture(async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({ok:true,state:'opened'})};});
    page.run(`applyStatus({connected:true,verified:true,codexEnabled:false,claudeEnabled:true,grokEnabled:true,
      claudeEffectiveActive:true,grokEffectiveActive:true,claudeDesktopLaunchSupported:true,grokDesktopLaunchSupported:true,
      services:{codex:true,claude:true,grok:true},quota:{mode:'credits',creditLimit:300,usedCredits:78.3,remainingCredits:221.7}})`);
    const before=page.element('today-used').textContent;
    await page.run(app==='grok'?'openGrokDesktop()':'openClaudeDesktop()');
    assert.equal(calls[0].url,'/api/'+app+'/open');
    assert.equal(calls[0].options.body,'{}');
    assert.equal(page.element('today-used').textContent,before);
    assert.equal(page.element(app+'-toggle').getAttribute('aria-checked'),'true');
    assert.match(page.element(app+'-launch-feedback').textContent,/opened/);
    assert.equal(page.element(app+'-text').textContent,'Active');
    page.expire();assert.equal(page.element(app+'-launch-feedback').textContent,'');
  }
});

test('a Grok shortcut waits for its profile-enabled state and discards a stale launch result',async()=>{
  let complete;const calls=[];
  const page=fixture((url)=>{calls.push(url);return new Promise(resolve=>{complete=resolve;});});
  const status={connected:true,verified:true,grokEnabled:false,grokDesktopLaunchSupported:true,services:{codex:true,claude:false,grok:true}};
  page.run('applyStatus('+JSON.stringify(status)+')');
  await page.run('openGrokDesktop()');assert.equal(calls.length,0);
  status.grokEnabled=true;status.grokEffectiveActive=true;page.run('applyStatus('+JSON.stringify(status)+')');
  const pending=page.run('openGrokDesktop()');await page.run('openGrokDesktop()');
  assert.equal(calls.length,1);
  status.services.grok=false;page.run('applyStatus('+JSON.stringify(status)+')');
  complete({ok:true,json:async()=>({ok:true,state:'opened'})});await pending;
  assert.equal(page.element('grok-launch').disabled,true);
  assert.equal(page.element('grok-text').textContent,'Unavailable');
  assert.equal(page.element('grok-launch-feedback').textContent,'');
});

test('verification pauses and exhausted allowances block all five launcher requests',async()=>{
  const calls=[];
  const page=fixture(async url=>{calls.push(url);return {ok:true,json:async()=>({ok:true})};});
  const status={connected:true,verified:true,services:{}};
  const names=['codex','claude','grok','antigravity','workbuddy'];
  for(const name of names){
    status.services[name]=true;
    status[name+'Enabled']=true;
    status[name==='codex'?'effectiveActive':name+'EffectiveActive']=true;
    status[name==='codex'?'desktopLaunchSupported':name+'DesktopLaunchSupported']=true;
  }
  for(const paused of [{verified:false},{quota:{mode:'credits',exhausted:true,remainingCredits:0}},{usage:{quotaExhausted:true}}]){
    page.run('applyStatus('+JSON.stringify({...status,...paused})+')');
    for(const name of names){
      await page.run('desktopShortcuts.'+name+'.open()');
      assert.equal(page.element(name+'-launch').disabled,true,name);
      assert.equal(page.element(name+'-toggle').getAttribute('aria-checked'),'true');
    }
  }
  assert.deepEqual(calls,[]);
});
