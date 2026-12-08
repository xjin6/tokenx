'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin.js'),'utf8');
const style=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin.css'),'utf8');
const page=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/index.html'),'utf8');
const formatter=source.slice(source.indexOf('function usageDuration('),source.indexOf('const nameCollator='));
const daily=source.slice(source.indexOf('let dailyRow='),source.indexOf('// Account device allowance'));
const wrappers=source.slice(source.indexOf('const originalRenderDaily='));

function harness(){
  const elements=new Map(),calls=[],mutations=[],scrolls=[];
  let mutation=async()=>({ok:true}),reload=async()=>{};
  const doc={activeElement:null};
  function create(tag='div'){
    const attrs={},classes=new Set(),events={};
    const node={tagName:tag.toUpperCase(),children:[],dataset:{},style:{},textContent:'',value:'',hidden:false,disabled:false,checked:false,
      append(...items){this.children.push(...items);},replaceChildren(...items){this.children=[...items];},
      setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},removeAttribute(k){delete attrs[k];},
      classList:{add(k){classes.add(k);},remove(k){classes.delete(k);},toggle(k,on){on?classes.add(k):classes.delete(k);},contains(k){return classes.has(k);}},
      addEventListener(type,fn){(events[type]??=[]).push(fn);},fire(type,event={}){for(const fn of events[type]||[])fn(event);},
      focus(){doc.activeElement=this;},showModal(){this.open=true;},close(){this.open=false;this.fire('close');},scrollIntoView(){},
      setCustomValidity(message){this.validationMessage=message;},reportValidity(){this.reportedValidity=true;return !this.validationMessage;},
      getBoundingClientRect(){return {left:100,right:600,top:50,bottom:500,width:500,height:450};},
      closest(){return this;},
    };return node;
  }
  const el=id=>{if(!elements.has(id))elements.set(id,create());return elements.get(id);};
  const tabs=['time','credits'].map(mode=>{const t=el('usage-'+mode+'-tab');t.dataset.usageMode=mode;return t;});
  const ranges=[7,30].map(days=>{const t=create('button');t.dataset.days=String(days);return t;});
  Object.assign(doc,{body:el('body'),documentElement:el('html'),createElement:create,getElementById:el,addEventListener(){},
    querySelector:selector=>el(selector),querySelectorAll:selector=>selector==='[data-days]'?ranges:selector==='[data-usage-mode]'?tabs:[]});
  const context=vm.createContext({document:doc,window:{scrollX:0,scrollY:321,scrollTo:(...args)=>scrolls.push(args)},
    $:el,Intl,Date,errors:{invalid_daily_limit:'Invalid limit',invalid_reset_time:'Invalid reset',invalid_device_limit:'Invalid devices',invalid_credit_limit:'Invalid credit limit',invalid_quota_mode:'Invalid mode'},
    sourceApi:(action,values)=>new Promise((resolve,reject)=>calls.push({action,values,resolve,reject})),
    api:async(...args)=>{mutations.push(args);return mutation(...args);},refresh:()=>reload(),message(){},
    cell:(text,className='')=>Object.assign(create('td'),{textContent:text,className}),
    button:(text,onclick)=>Object.assign(create('button'),{textContent:text,onclick}),
  });
  const run=code=>vm.runInContext(code,context);
  run("let secret='fixture-admin',sourceGeneration=0,sources=[{id:'default',key:'A',name:'Account A',available:true}];"+formatter+daily+wrappers);
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  return {run,el,calls,tabs,ranges,mutations,scrolls,flush,setMutation(fn){mutation=fn;},setRefresh(fn){reload=fn;},open(row,mode='time'){context.fixtureRow=row;run('openDaily(fixtureRow,'+JSON.stringify(mode)+')');}};
}
const summary=(value,extra={})=>({estimatedCredits:value,pricedRequests:value===null?0:1,unpricedRequests:0,incompleteRequests:0,reportedRequests:value===null?0:1,...extra});
const row=(id='one')=>({id,note:id==='one'?'Jamie':'Sam',prefix:'TX-DEMO',status:'active',expires_at:null,device_limit:2,bound_devices:1,usage_tracked:1,usage_seconds:3600,
  ai_credits:summary(80),usage:{tracked:true,periodStart:1792512000,periodEnd:1792598400,usedSeconds:600,totalSeconds:3600,limitSeconds:7200,remainingSeconds:6600,resetTime:'04:00'}});
function creditResponse(overrides={}){
  const history=[{date:'2026-10-21',tracked:true,...summary(12)},{date:'2026-10-20',tracked:true,...summary(0)},
    {date:'2026-10-19',tracked:true,...summary(null,{reportedRequests:2,unpricedRequests:2})},
    {date:'2026-10-18',tracked:false,...summary(null)},
    {date:'2026-10-17',tracked:true,...summary(3,{reportedRequests:2,unpricedRequests:1,incompleteRequests:1})}];
  return {ok:true,days:7,toDate:'2026-10-21',fromDate:'2026-10-15',total:summary(80),today:summary(12),range:summary(15),history,...overrides};
}

test('service drafts keep the opened revision and cannot update another selected account', async()=>{
  const h=harness(),one={...row(),services:{codex:true,claude:false},servicesVersion:5};
  h.open(one);
  h.el('account-service-claude').checked=true;h.el('account-service-claude').onchange();
  // A table refresh can merge a newer row while this user is editing.
  h.run('dailyRow.servicesVersion=6;renderDaily()');
  assert.equal(h.el('account-service-claude').checked,true);
  let finish;h.setMutation(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=h.el('account-services').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])),['licenses',{action:'set-services',id:'one',services:{codex:true,claude:true,grok:false,antigravity:false,workbuddy:false},expectedServicesVersion:5}]);
  h.run('closeDaily()');h.open({...row('two'),services:{codex:false,claude:false},servicesVersion:12});
  finish({services:{codex:true,claude:true,grok:false,antigravity:false,workbuddy:false},servicesVersion:6});await pending;
  assert.equal(h.el('account-no-services').hidden,false);
  assert.equal(h.el('account-service-claude').checked,false);
  assert.equal(h.el('account-service-codex').checked,false);
  assert.equal(h.el('account-services-result').textContent,'');
});

test('replaced codes cannot save service entitlements', async()=>{
  const h=harness();h.open({...row(),status:'replaced',services:{codex:true,claude:true}});
  assert.equal(h.el('account-service-claude').disabled,true);
  assert.equal(h.el('account-service-codex').disabled,true);
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.equal(h.mutations.length,0);
});

test('Grok can be assigned alone in account details and its saved state survives reopening',async()=>{
  const h=harness(),account={...row(),services:{codex:false,claude:false,grok:false},servicesVersion:2};
  h.open(account);
  h.el('account-service-grok').checked=true;h.el('account-service-grok').onchange();
  assert.equal(h.el('account-no-services').hidden,true);
  h.setMutation(async()=>({services:{codex:false,claude:false,grok:true,antigravity:false,workbuddy:false},servicesVersion:3}));
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0][1].services)),{codex:false,claude:false,grok:true,antigravity:false,workbuddy:false});
  h.run('closeDaily()');h.open(account);
  assert.equal(h.el('account-service-grok').checked,true);
  assert.equal(h.el('account-service-codex').checked,false);
  assert.equal(h.el('account-service-claude').checked,false);
});

test('Antigravity can be assigned independently, checked on save, and preserved through later edits',async()=>{
  const h=harness(),account={...row(),services:{codex:false,claude:false,grok:false,antigravity:false,workbuddy:false},servicesVersion:4};
  h.open(account);h.el('account-service-antigravity').checked=true;h.el('account-service-antigravity').onchange();
  assert.equal(h.el('save-services').hidden,false);assert.equal(h.el('account-no-services').hidden,true);
  h.setMutation(async()=>({services:{codex:false,claude:false,grok:false,antigravity:true,workbuddy:false},servicesVersion:5}));
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0][1].services)),{codex:false,claude:false,grok:false,antigravity:true,workbuddy:false});
  h.run('closeDaily()');h.open(account);assert.equal(h.el('account-service-antigravity').checked,true);
  h.el('account-service-claude').checked=true;h.el('account-service-claude').onchange();
  h.setMutation(async()=>({services:{codex:false,claude:true,grok:false},servicesVersion:6}));
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.match(h.el('account-services-result').textContent,/could not be confirmed/);
  assert.equal(h.el('account-service-antigravity').checked,true);
});

test('Time and AI credits cells open the same modal on their corresponding tab',async()=>{
  const h=harness();h.open(row());
  assert.equal(h.calls[0].action,'license-usage-history');assert.equal(h.el('usage-time-tab').getAttribute('aria-selected'),'true');
  assert.equal(h.run("document.activeElement===document.getElementById('usage-time-tab')"),true);
  h.calls[0].resolve({usage:row().usage,history:[]});await h.flush();
  h.run('closeDaily()');assert.deepEqual(h.scrolls.at(-1),[0,321]);
  h.run('aiCreditCell(fixtureRow).children[0].onclick()');
  assert.equal(h.calls[1].action,'license-credit-history');assert.equal(h.el('usage-credits-tab').getAttribute('aria-selected'),'true');
  assert.equal(h.run("document.activeElement===document.getElementById('usage-credits-tab')"),true);
  assert.equal(h.el('daily-dialog').open,true);assert.equal(h.el('usage-statistics').getAttribute('aria-labelledby'),'usage-credits-tab');
  h.calls[1].resolve(creditResponse());await h.flush();
  assert.equal(h.el('daily-used').textContent,'12');assert.equal(h.el('daily-left').textContent,'15');assert.equal(h.el('daily-total').textContent,'80');
  assert.equal(h.el('device-summary-value').textContent,'1 / 2');
});

test('the detail dialog edits the selected name without losing a draft during rerenders',async()=>{
  const h=harness();h.open(row());const input=h.el('daily-user-name'),save=h.el('save-daily-user');
  assert.equal(input.value,'Jamie');assert.equal(save.disabled,true);
  input.value='  Jamie Updated  ';input.oninput();assert.equal(save.disabled,false);
  h.run('renderDaily()');assert.equal(input.value,'  Jamie Updated  ','history and tab rerenders must preserve the draft');
  await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0])),['licenses',{action:'rename-user',id:'one',note:'Jamie Updated'}]);
  assert.equal(h.run('dailyRow.note'),'Jamie Updated');assert.equal(input.value,'Jamie Updated');assert.equal(save.disabled,true);
  assert.equal(h.el('daily-user-status').textContent,'Saved');
});

test('closing and reopening with a fresh row cannot race a second rename ahead of the first request',async()=>{
  const h=harness(),account=row();h.open(account);let finish;h.setMutation(()=>new Promise(resolve=>{finish=resolve;}));
  const input=h.el('daily-user-name');input.value='First saved name';input.oninput();
  const firstSave=h.el('daily-user-form').onsubmit({preventDefault(){}});await h.flush();
  assert.equal(input.disabled,true);h.run('closeDaily()');h.open({...row(),note:'Jamie'});
  assert.equal(h.el('daily-user-name').disabled,true);assert.equal(h.el('save-daily-user').disabled,true);
  await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.equal(h.mutations.length,1,'a second mutation cannot start while the first is in flight');
  finish({ok:true});await firstSave;
  assert.equal(h.el('daily-user-name').disabled,false);assert.equal(h.el('daily-user-name').value,'First saved name');
  h.el('daily-user-name').value='Second name';h.el('daily-user-name').oninput();
  h.setMutation(async()=>({ok:true}));await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.equal(h.mutations.length,2);assert.equal(h.run('dailyRow.note'),'Second name');
});

test('rename lock spans commit and refresh and survives closing after commit',async()=>{
  const h=harness();h.open(row());let finishRefresh;
  h.setRefresh(()=>new Promise(resolve=>{finishRefresh=resolve;}));
  const input=h.el('daily-user-name');input.value='Committed name';input.oninput();
  const save=h.el('daily-user-form').onsubmit({preventDefault(){}});await h.flush();
  assert.equal(h.run('dailyRow.note'),'Committed name');h.run('closeDaily()');h.open({...row(),note:'Old list name'});
  assert.equal(input.value,'Committed name');assert.equal(input.disabled,true);
  await h.el('daily-user-form').onsubmit({preventDefault(){}});assert.equal(h.mutations.length,1);
  finishRefresh();await save;
  assert.equal(h.run('dailyRow.note'),'Committed name');assert.equal(input.value,'Committed name');assert.equal(h.el('save-daily-user').disabled,true);
});

test('failed rename preserves the draft and refresh failure preserves the committed name',async()=>{
  const h=harness();h.open(row());const input=h.el('daily-user-name');input.value='Retry me';input.oninput();
  h.setMutation(async()=>{throw Error('Rename unavailable');});await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.equal(input.value,'Retry me');assert.equal(h.run('dailyRow.note'),'Jamie');assert.equal(h.el('save-daily-user').disabled,false);assert.equal(h.el('daily-user-status').classList.contains('error'),true);
  h.setMutation(async()=>({ok:true}));h.setRefresh(async()=>{throw Error('List unavailable');});
  await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.equal(h.run('dailyRow.note'),'Retry me');assert.equal(h.el('save-daily-user').disabled,true);assert.match(h.el('daily-user-status').textContent,/Saved/);assert.equal(h.el('daily-user-status').classList.contains('error'),false);
});

test('late rename cannot write into another account or a replacement administrator session',async()=>{
  for(const newSession of [false,true]){
    const h=harness();h.open(row());let finish;h.setMutation(()=>new Promise(resolve=>{finish=resolve;}));
    const input=h.el('daily-user-name');input.value='Old session name';input.oninput();const save=h.el('daily-user-form').onsubmit({preventDefault(){}});
    h.run('closeDaily()');if(newSession)h.run('sourceGeneration++');h.open(newSession?row():row('two'));
    finish({ok:true});await save;
    assert.equal(input.value,newSession?'Jamie':'Sam');assert.equal(h.el('daily-user-status').textContent,'');assert.equal(input.disabled,false);
  }
});

test('blank names stay local and report validity instead of sending a rename',async()=>{
  const h=harness();h.open(row());const input=h.el('daily-user-name');input.value='   ';input.oninput();
  await h.el('daily-user-form').onsubmit({preventDefault(){}});
  assert.equal(h.mutations.length,0);assert.equal(input.validationMessage,'Enter a user name.');assert.equal(input.reportedValidity,true);
});

test('only the backdrop closes the detail dialog, while clicks inside its bounds or controls do not',()=>{
  const h=harness();h.open(row());const dialog=h.el('daily-dialog'),input=h.el('daily-user-name');
  dialog.fire('click',{target:dialog,clientX:200,clientY:100});assert.equal(dialog.open,true,'dialog padding is not the backdrop');
  dialog.fire('click',{target:input,clientX:20,clientY:20});assert.equal(dialog.open,true,'a child control never counts as the backdrop');
  dialog.fire('click',{target:dialog,clientX:50,clientY:100});assert.equal(dialog.open,false);assert.equal(h.run('dailyRow'),null);
  assert.deepEqual(h.scrolls.at(-1),[0,321]);
});

test('switching tabs ignores old responses and retains the selected 30-day range',async()=>{
  const h=harness();h.open(row());
  h.el('.history-ranges').onclick({target:h.ranges[1]});
  assert.equal(h.calls[1].values.days,30);
  h.run("switchDailyMode('credits')");assert.equal(h.calls[2].action,'license-credit-history');assert.equal(h.calls[2].values.days,30);
  h.calls[0].resolve({usage:{...row().usage,usedSeconds:999999},history:[]});
  h.calls[1].resolve({usage:{...row().usage,usedSeconds:999998},history:[]});await h.flush();
  assert.equal(h.el('daily-used').textContent,'—');assert.equal(h.el('daily-loading').hidden,false);
  h.calls[2].resolve(creditResponse({days:30,range:summary(30)}));await h.flush();
  assert.equal(h.el('daily-left-label').textContent,'Last 30 days');assert.equal(h.el('daily-left').textContent,'30');
  assert.equal(h.run('dailyRow.usage.usedSeconds'),600);
  let prevented=false;h.el('.usage-tabs').onkeydown({target:h.tabs[1],key:'ArrowLeft',preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.equal(h.calls[3].action,'license-usage-history');assert.equal(h.calls[3].values.days,30);
  assert.equal(h.el('daily-left-label').textContent,'Remaining');assert.equal(h.el('usage-time-tab').tabIndex,0);
  h.calls[3].resolve({usage:row().usage,history:[]});await h.flush();
});

test('range changes and reopening another user cannot display stale credit history',async()=>{
  const h=harness();h.open(row(),'credits');
  h.calls[0].resolve(creditResponse());await h.flush();assert.equal(h.el('history-rows').children.length,5);
  h.el('.history-ranges').onclick({target:h.ranges[1]});
  assert.equal(h.el('history-rows').children.length,0);assert.equal(h.el('daily-left').textContent,'—');
  h.run('closeDaily()');h.open(row('two'),'credits');
  h.calls[1].resolve(creditResponse({total:summary(999)}));await h.flush();
  assert.equal(h.el('daily-user-name').value,'Sam');assert.equal(h.el('daily-total').textContent,'80');
  h.calls[2].resolve(creditResponse({total:summary(4),today:summary(4)}));await h.flush();
  assert.equal(h.el('daily-total').textContent,'4');
});

test('zero, unpriced, partial and unreported dates remain distinct in the credit chart and table',async()=>{
  const h=harness();h.open(row(),'credits');h.calls[0].resolve(creditResponse());await h.flush();
  const rows=h.el('history-rows').children;
  assert.equal(rows[1].children[1].textContent,'0');assert.equal(rows[1].children[3].textContent,'Estimated');
  assert.equal(rows[2].children[1].textContent,'—');assert.equal(rows[2].children[2].textContent,'2');assert.equal(rows[2].children[3].textContent,'Unpriced');
  assert.equal(rows[3].children[1].textContent,'—');assert.equal(rows[3].children[3].textContent,'No report');
  assert.equal(rows[4].children[1].textContent,'3');assert.equal(rows[4].children[3].textContent,'Partial');
  assert.match(rows[4].children[1].title,/incomplete cache/);
  h.el('daily-chart').children[0].onclick();assert.match(h.el('chart-selection').textContent,/2026-10-17.*Partial/);
  assert.match(h.el('history-footnote').textContent,/never reset the assigned credit allowance/);
  assert.deepEqual(h.el('history-columns').children.map(e=>e.textContent),['Date','AI credits','Requests','Coverage']);
});

test('device settings and time-limit editing work from the credit tab without changing the statistic',async()=>{
  const h=harness();h.open(row(),'credits');h.calls[0].resolve(creditResponse());await h.flush();
  h.el('edit-devices').onclick();assert.equal(h.el('device-settings').hidden,false);
  h.el('device-limit-edit').value='3';await h.el('save-device-limit').onclick();
  assert.equal(h.mutations[0][1].action,'set-device-limit');assert.equal(h.el('device-summary-value').textContent,'1 / 3');
  assert.equal(h.run('dailyMode'),'credits');
  h.el('edit-daily').onclick();assert.equal(h.el('daily-settings').hidden,false);
  assert.equal(h.el('edit-daily-mode-time').checked,true);assert.equal(h.el('edit-daily-hours').value,2);
  h.el('cancel-daily-edit').onclick();assert.equal(h.el('daily-settings').hidden,true);
});

test('credit history errors never fall back to unrelated time data or prevent a tab retry',async()=>{
  const h=harness();h.open(row(),'credits');h.calls[0].reject(Error('Offline fixture'));await h.flush();
  assert.equal(h.el('daily-error').textContent,'Offline fixture');assert.equal(h.el('daily-error').hidden,false);
  assert.equal(h.el('daily-used').textContent,'—');assert.equal(h.el('history-rows').children.length,0);
  h.run("switchDailyMode('time')");assert.equal(h.el('daily-error').hidden,true);
  h.calls[1].resolve({usage:row().usage,history:[]});await h.flush();assert.equal(h.el('daily-used').textContent,'10 min');
});

test('the user row has no edit pen and reserves more width before the activation code',()=>{
  const userCell=source.slice(source.indexOf('function sourceUserCell('),source.indexOf('function fitSourceToken('));
  assert.doesNotMatch(userCell,/className='edit-user'/);assert.match(userCell,/line\.append\(tag,name\)/);
  assert.match(source,/class="edit-user edit-source"/,'token-source editing remains available');
  assert.doesNotMatch(page,/id="edit-user-dialog"/);assert.match(page,/id="daily-user-name"/);
  assert.match(style,/\.user-inline\{display:grid;grid-template-columns:16px 18px minmax\(0,1fr\);/);
  assert.match(style,/\.table-wrap>table col:nth-child\(1\)\{width:14\.5%\}/);
  assert.match(style,/\.table-wrap>table col:nth-child\(2\)\{width:29\.4%\}/);
});


test('quota create inputs submit exactly one mode and ignore inactive stale values',()=>{
  const h=harness();h.el('daily-reset').value='04:00';h.el('daily-hours').value='2';h.el('daily-minutes').value='15';h.el('daily-credits').value='800.25';
  h.run("setQuotaMode('daily-','time')");
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('dailyCreateValues()'))),{quotaMode:'time',dailyLimit:135,creditLimit:null,resetTime:'04:00'});
  assert.equal(h.el('daily-credit-field').hidden,true);assert.equal(h.el('daily-credits').disabled,true);assert.equal(h.el('daily-credits').required,false);
  h.run("setQuotaMode('daily-','credits')");
  h.el('daily-hours').value='bad';h.el('daily-minutes').value='bad';
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('dailyCreateValues()'))),{quotaMode:'credits',dailyLimit:null,creditLimit:800.25});
  assert.equal(h.el('daily-time-fields').hidden,true);assert.equal(h.el('daily-hours').required,false);assert.equal(h.el('daily-credits').required,true);
  assert.equal(h.el('daily-reset-fields').hidden,true);assert.equal(h.el('daily-reset').disabled,true);assert.equal(h.el('daily-reset').required,false);
  h.run("setQuotaMode('daily-','none')");h.el('daily-reset').value='bad';h.el('daily-credits').value='bad';
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('dailyCreateValues()'))),{quotaMode:'none',dailyLimit:null,creditLimit:null});
  assert.equal(h.el('daily-reset-fields').hidden,true);assert.equal(h.el('daily-reset').required,false);
});

test('credit quota entry rejects invalid precision and bounds while retaining time validation',()=>{
  const h=harness();h.run("setQuotaMode('daily-','credits')");h.el('daily-reset').value='00:00';
  for(const value of ['', '0', '-1', '0.001', '1000000.01', '1e3', 'Infinity']){h.el('daily-credits').value=value;assert.throws(()=>h.run('dailyCreateValues()'),/Invalid credit limit/);}
  for(const value of ['0.01','10.25','1000000']){h.el('daily-credits').value=value;assert.equal(h.run('dailyCreateValues().creditLimit'),Number(value));}
  h.el('daily-reset').value='24:01';assert.equal(h.run('dailyCreateValues().creditLimit'),1000000);
  h.run("setQuotaMode('daily-','time')");assert.throws(()=>h.run('dailyCreateValues()'),/Invalid reset/);
  h.run("setQuotaMode('daily-','time')");h.el('daily-reset').value='00:00';h.el('daily-hours').value='24';h.el('daily-minutes').value='1';
  assert.throws(()=>h.run('dailyCreateValues()'),/Invalid limit/);
});

function creditQuota(extra={}){
  const mode=extra.mode||'credits',lifetime=mode==='credits';
  return {mode,scope:lifetime?'lifetime':mode==='time'?'daily':'none',settingsVersion:2,revision:5,
    periodStart:lifetime?null:1792512000,periodEnd:lifetime?null:1792598400,resetTime:lifetime?null:'04:00',pendingResetTime:null,nextResetAt:lifetime?null:1792598400,
    creditLimit:100,usedCredits:80,remainingCredits:20,exhausted:false,accountingBlocked:false,unpricedRequests:0,incompleteRequests:0,validUntil:1792512060,...extra};
}

test('credit policy shows cumulative use and assigned total without a reset while time remains an independent statistic',async()=>{
  const h=harness(),r={...row(),daily_limit_minutes:null,usage:{...row().usage,limitSeconds:null},quota_mode:'credits',credit_limit:100,quota:creditQuota()};
  h.open(r,'credits');h.calls[0].resolve(creditResponse({quota:creditQuota()}));await h.flush();
  assert.equal(h.el('daily-rule').textContent,'100 AI credits total');
  assert.equal(h.el('daily-used-label').textContent,'Used');assert.equal(h.el('daily-used').textContent,'80');
  assert.equal(h.el('daily-total-label').textContent,'Assigned');assert.equal(h.el('daily-total').textContent,'100');
  assert.doesNotMatch(h.el('daily-period').textContent,/Period:|Today:|Reset/);
  assert.equal(h.el('daily-left-label').textContent,'Remaining');assert.equal(h.el('daily-left').textContent,'20');
  h.run("switchDailyMode('time')");h.calls[1].resolve({usage:r.usage,quota:creditQuota(),history:[]});await h.flush();
  assert.equal(h.el('daily-left-label').textContent,'Time limit');assert.equal(h.el('daily-left').textContent,'Not applied');assert.match(h.el('daily-rule').textContent,/100 AI credits/);
});

test('saving a credit-to-time switch clears the other cap without resetting either usage total',async()=>{
  const h=harness(),r={...row(),usage:{...row().usage,limitSeconds:null},quota:creditQuota(),quota_mode:'credits',credit_limit:100};
  h.open(r,'credits');h.calls[0].resolve(creditResponse({quota:creditQuota()}));await h.flush();
  h.el('edit-daily').onclick();assert.equal(h.el('edit-daily-mode-credits').checked,true);assert.equal(h.el('edit-daily-credits').value,100);
  h.run("setQuotaMode('edit-daily-','time')");h.el('edit-daily-hours').value='2';h.el('edit-daily-minutes').value='0';h.el('edit-daily-reset').value='04:00';h.el('edit-daily-credits').value='bad';
  h.setMutation(async()=>({usage:row().usage,quota:creditQuota({mode:'time',creditLimit:null,remainingCredits:null,settingsVersion:3})}));
  const saving=h.el('daily-settings').onsubmit({preventDefault(){}});await h.flush();
  const values=h.mutations[0][1];assert.equal(values.quotaMode,'time');assert.equal(values.dailyLimit,120);assert.equal(values.creditLimit,null);
  assert.equal(h.run('dailyRow.quota.usedCredits'),80);assert.equal(h.run('dailyRow.usage.totalSeconds'),3600);
  h.calls[1].resolve(creditResponse({quota:creditQuota({mode:'time',creditLimit:null,remainingCredits:null,settingsVersion:3})}));await saving;
  assert.match(h.el('daily-rule').textContent,/02 hr 00 min \/ day/);assert.equal(h.run('dailyMode'),'credits');
});

test('credit exhaustion and unknown costs pause access without pretending a disabled code can reset to active',async()=>{
  const h=harness(),r={...row(),status:'active',quota:creditQuota({usedCredits:110,remainingCredits:0,exhausted:true})};
  h.open(r,'credits');h.calls[0].resolve(creditResponse({quota:r.quota}));await h.flush();
  assert.match(h.el('daily-rule-note').textContent,/Credit limit reached/);assert.doesNotMatch(h.el('daily-rule-note').textContent,/next reset/);assert.equal(h.el('daily-left').textContent,'0');
  h.run("dailyRow.quota.accountingBlocked=true;renderDaily()");assert.equal(h.el('daily-left').textContent,'Unverified');assert.match(h.el('daily-rule-note').textContent,/fully verified/);
  h.run("dailyRow.status='disabled';renderDaily()");assert.match(h.el('daily-rule-note').textContent,/Quota changes do not enable/);
});

test('only time exhaustion is labelled Daily limit and credit cells have no decorative warning dot',()=>{
  const h=harness();
  h.run("fixture={device_hash:'bound',status:'active',expires_at:null,quota_mode:'credits',quota:{mode:'credits',exhausted:true},usage:{quotaExhausted:true}}");
  assert.equal(h.run('licenseState(fixture)'), 'credit-limit');
  h.run('fixture.quota.exhausted=false');assert.equal(h.run('licenseState(fixture)'), 'bound');
  h.run("fixture.quota.mode='time'");assert.equal(h.run('licenseState(fixture)'), 'quota');
  h.run("fixture.status='disabled'");assert.equal(h.run('licenseState(fixture)'), 'disabled');
  h.run("partial={id:'x',note:'Fixture',ai_credits:{estimatedCredits:12,pricedRequests:1,reportedRequests:2,unpricedRequests:1}}");
  assert.equal(h.run('aiCreditCell(partial).children[0].children.length'), 2);
  assert.match(h.run('aiCreditCell(partial).children[0].title'), /excluded/);
});

test('raising the lifetime assignment retains consumed credits and never submits a daily reset',async()=>{
  const h=harness(),r={...row(),usage:{...row().usage,limitSeconds:null},quota:creditQuota(),quota_mode:'credits',credit_limit:100};
  h.open(r,'credits');h.calls[0].resolve(creditResponse({quota:creditQuota()}));await h.flush();
  h.el('edit-daily').onclick();h.el('edit-daily-credits').value='200';h.el('edit-daily-reset').value='invalid-stale-time';
  h.setMutation(async()=>({usage:r.usage,quota:creditQuota({creditLimit:200,remainingCredits:120,settingsVersion:3})}));
  const saving=h.el('daily-settings').onsubmit({preventDefault(){}});await h.flush();
  const payload=h.mutations[0][1];assert.equal(payload.creditLimit,200);assert.equal('resetTime' in payload,false);assert.equal('dailyCreditLimit' in payload,false);
  assert.equal(h.run('dailyRow.quota.usedCredits'),80);
  h.calls[1].resolve(creditResponse({quota:creditQuota({creditLimit:200,remainingCredits:120,settingsVersion:3})}));await saving;
  assert.equal(h.el('daily-used').textContent,'80');assert.equal(h.el('daily-left').textContent,'120');assert.equal(h.el('daily-total').textContent,'200');
});

test('WorkBuddy is independently assignable and drafts survive history rerenders',async()=>{
  const h=harness(),services={codex:false,claude:false,grok:false,antigravity:false,workbuddy:false};
  const account={...row(),services,servicesVersion:8};h.open(account);
  h.el('account-service-workbuddy').checked=true;h.el('account-service-workbuddy').onchange();
  h.run('renderDaily()');
  assert.equal(h.el('account-service-workbuddy').checked,true);assert.equal(h.el('account-no-services').hidden,true);
  assert.equal(h.el('save-services').hidden,false);
  h.setMutation(async()=>({services:{...services,workbuddy:true},servicesVersion:9}));
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(h.mutations[0][1])),{action:'set-services',id:'one',services:{...services,workbuddy:true},expectedServicesVersion:8});
  assert.equal(h.el('account-services-result').textContent,'Saved');
  h.run('closeDaily()');h.open(account);assert.equal(h.el('account-service-workbuddy').checked,true);
  for(const app of ['codex','claude','grok','antigravity'])assert.equal(h.el('account-service-'+app).checked,false);
});

test('WorkBuddy save rejects missing confirmation, locks replaced accounts, and exists in both selectors',async()=>{
  const h=harness(),services={codex:false,claude:false,grok:false,antigravity:false,workbuddy:false};
  h.open({...row(),services,servicesVersion:1});
  h.el('account-service-workbuddy').checked=true;h.el('account-service-workbuddy').onchange();
  h.setMutation(async()=>({services:{codex:false,claude:false,grok:false,antigravity:false},servicesVersion:2}));
  await h.el('account-services').onsubmit({preventDefault(){}});
  assert.match(h.el('account-services-result').textContent,/could not be confirmed/);
  assert.equal(h.el('account-service-workbuddy').checked,true);
  h.run('closeDaily()');h.open({...row(),status:'replaced',services});
  assert.equal(h.el('account-service-workbuddy').disabled,true);
  for(const prefix of ['issue','account'])assert.ok(page.includes('id="'+prefix+'-service-workbuddy"'));
  h.el('issue-service-workbuddy').checked=true;h.el('issue-service-workbuddy').onchange();
  assert.equal(h.el('issue-no-services').hidden,true);
  assert.equal(h.run("readServiceChoices('issue').workbuddy"),true);
});
