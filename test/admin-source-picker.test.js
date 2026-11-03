'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin.js'),'utf8');
const code=script.slice(script.indexOf('let dailySourceSaving='),script.indexOf('const beijingFormatter='));
function harness(){
  const elements=new Map(),calls=[],doc={activeElement:null,addEventListener(){}};let reply=async(_path,body)=>({ok:true,sourceId:body.sourceId}),reload=async()=>{};
  function node(){const attrs={},classes=new Set();return {children:[],dataset:{},hidden:false,disabled:false,textContent:'',
    append(...children){this.children.push(...children);},replaceChildren(...children){this.children=[...children];},
    setAttribute(k,v){attrs[k]=String(v);},getAttribute(k){return attrs[k];},focus(){doc.activeElement=this;},
    querySelectorAll(){return this.children.filter(child=>!child.disabled);},
    classList:{toggle(k,on){on?classes.add(k):classes.delete(k);},contains:k=>classes.has(k)}};}
  const el=id=>{if(!elements.has(id))elements.set(id,node());return elements.get(id);};doc.createElement=node;
  const context=vm.createContext({document:doc,$:el,secret:'test-only',sourceGeneration:0,
    dailyRow:{id:'fixture-one',source_id:'default',status:'active',usage:{totalSeconds:600},ai_credits:{estimatedCredits:40}},dailyMode:'credits',
    sources:[{id:'default',key:'A',name:'Account A with a long display name',available:true},{id:'source-2',key:'B',name:'Account B',available:true},{id:'source-3',key:'C',name:'Account C',available:false}],
    errors:{source_unavailable:'Source unavailable'},button:(text,onclick)=>Object.assign(node(),{textContent:text,onclick}),
    api:async(...args)=>{calls.push(args);return reply(...args);},refresh:()=>reload()});
  const run=text=>vm.runInContext(text,context);run(code);run('resetDailySource();renderDailySource();');
  return {run,el,doc,calls,reply:fn=>{reply=fn;},refresh:fn=>{reload=fn;}};
}

test('compact source trigger exposes the current name and accessible, disabled source options',()=>{
  const h=harness();assert.equal(h.el('daily-source-value').textContent,'A');assert.match(h.el('daily-source-trigger').getAttribute('aria-label'),/long display name/);
  h.run('openDailySource()');const options=h.el('daily-source-menu').children;
  assert.deepEqual(options.map(o=>o.dataset.sourceId),['default','source-2','source-3']);
  assert.equal(options[0].getAttribute('aria-selected'),'true');assert.equal(options[2].disabled,true);
  assert.equal(h.doc.activeElement,options[0]);assert.equal(h.el('daily-source-trigger').getAttribute('aria-expanded'),'true');
});

test('keyboard navigation skips unavailable sources and Escape closes only the picker',()=>{
  const h=harness();h.run('openDailySource()');const menu=h.el('daily-source-menu');let prevented=0,stopped=0;
  const key=k=>menu.onkeydown({key:k,preventDefault(){prevented++;},stopPropagation(){stopped++;}});
  key('ArrowDown');assert.equal(h.doc.activeElement,menu.children[1]);key('ArrowDown');assert.equal(h.doc.activeElement,menu.children[0]);
  key('End');assert.equal(h.doc.activeElement,menu.children[1]);key('Escape');assert.equal(menu.hidden,true);
  assert.equal(h.doc.activeElement,h.el('daily-source-trigger'));assert.equal(stopped,1);assert.equal(prevented,4);
});

test('source change waits for server confirmation, carries the old source, and preserves statistics',async()=>{
  const h=harness();let complete;h.reply(()=>new Promise(resolve=>{complete=resolve;}));
  const work=h.run("changeDailySource('source-2')");assert.equal(h.el('daily-source-value').textContent,'A');assert.equal(h.el('daily-source-trigger').disabled,true);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0])),['licenses',{action:'set-source',id:'fixture-one',sourceId:'source-2',expectedSourceId:'default'}]);
  complete({ok:true,sourceId:'source-2'});await work;
  assert.equal(h.el('daily-source-value').textContent,'B');assert.equal(h.el('daily-source-trigger').disabled,false);
  assert.equal(h.run('dailyRow.usage.totalSeconds'),600);assert.equal(h.run('dailyRow.ai_credits.estimatedCredits'),40);assert.equal(h.run('dailyMode'),'credits');
  assert.match(h.el('daily-source-status').textContent,/next authorization refresh/);
});

test('failed changes keep the original selection and display an error',async()=>{
  const h=harness();h.reply(async()=>{throw Error('Source rejected');});await h.run("changeDailySource('source-2')");
  assert.equal(h.el('daily-source-value').textContent,'A');assert.equal(h.el('daily-source-status').textContent,'Source rejected');
  assert.equal(h.el('daily-source-status').classList.contains('error'),true);assert.equal(h.el('daily-source-trigger').disabled,false);
});

test('a committed change is not rolled back when list refresh fails',async()=>{
  const h=harness();h.refresh(async()=>{throw Error('List unavailable');});await h.run("changeDailySource('source-2')");
  assert.equal(h.el('daily-source-value').textContent,'B');assert.match(h.el('daily-source-status').textContent,/Source saved/);
  assert.equal(h.el('daily-source-status').classList.contains('error'),false);
});

test('a late response cannot update another opened user or signed-out session',async()=>{
  for(const signOut of [false,true]){const h=harness();let complete;h.reply(()=>new Promise(resolve=>{complete=resolve;}));
    const pending=h.run("changeDailySource('source-2')");h.run("resetDailySource();dailyRow={id:'fixture-two',source_id:'default',status:'active'};renderDailySource();");
    if(signOut)h.run("secret='';sourceGeneration++;");complete({ok:true,sourceId:'source-2'});await pending;
    assert.equal(h.run('dailyRow.source_id'),'default');assert.equal(h.el('daily-source-value').textContent,'A');assert.equal(h.el('daily-source-status').textContent,'');
  }
});

test('unavailable targets, replaced codes and selecting the current source cannot submit a mutation',async()=>{
  const h=harness();await h.run("changeDailySource('source-3')");await h.run("changeDailySource('default')");
  h.run("dailyRow.status='replaced';renderDailySource();");await h.run("changeDailySource('source-2')");
  assert.equal(h.calls.length,0);assert.equal(h.el('daily-source-trigger').disabled,true);
});
