'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin-support.js'),'utf8');
function harness(hash=''){
 const elements=new Map(),events={},posts=[],calls=[],frames=[];
 let response=async()=>({ok:true,status:200,json:async()=>({ok:true,tickets:[],counts:{pending:2}})}),uuid=0;
 const element=id=>{if(!elements.has(id))elements.set(id,{hidden:false,style:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},addEventListener(){},focus(){},getBoundingClientRect(){return {top:150,height:Number.parseFloat(this.style.height)||760};}});return elements.get(id);};
 const child={postMessage:(data,origin)=>posts.push({data,origin})};element('admin-support-frame').contentWindow=child;
 const win={innerHeight:800,addEventListener:(type,fn)=>(events[type]??=[]).push(fn)};
 const context=vm.createContext({window:win,document:{hidden:false,getElementById:element,addEventListener(){}},$:element,location:{origin:'https://tokenx.example',hash},URL,JSON,AbortSignal,crypto:{randomUUID:()=>String(++uuid)},requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},setInterval(){},message(){},fetch:async(url,options)=>{calls.push({url,options});return response(url,options);}});
 const run=code=>vm.runInContext(code,context),fire=(type,event)=>{for(const fn of events[type]||[])fn(event);};
 context.signOut=()=>{run("secret=''");fire('tokenx-admin-session',{detail:{signedIn:false}});};
 run("let secret='MEMORY-ONLY-ADMIN-PASSWORD';");run(script);
 const receive=(data,{origin='https://tokenx.example',source=child}={})=>fire('message',{origin,source,data:{channel:'tokenx-admin-support-v1',session:run('supportSessionId'),...data}});
 const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();while(frames.length)frames.shift()();};
 const signIn=()=>fire('tokenx-admin-session',{detail:{signedIn:true}});
 return {run,element,posts,calls,receive,flush,signIn,fire,signOut:context.signOut,respond:fn=>{response=fn;}};
}
test('Support reuses the verified administrator session without sending the password to its frame',async()=>{
 const h=harness();h.signIn();await h.flush();h.element('admin-support').onclick();h.receive({type:'ready'});await h.flush();
 assert.equal(h.element('admin-support-frame').src,'/support?admin=1');
 assert.ok(h.posts.some(p=>p.data.type==='session-start'));
 assert.ok(h.posts.every(p=>p.origin==='https://tokenx.example'));
 assert.ok(!JSON.stringify(h.posts).includes('MEMORY-ONLY-ADMIN-PASSWORD'));
 h.calls.length=0;h.receive({type:'request',requestId:'reply-1',path:'tickets/TXS-123/messages',method:'POST',body:{body:'Customer reply'}});await h.flush();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'/admin/api/support/tickets/TXS-123/messages');
 assert.equal(h.calls[0].options.headers.Authorization,'Bearer MEMORY-ONLY-ADMIN-PASSWORD');
 assert.ok(h.posts.some(p=>p.data.type==='response'&&p.data.requestId==='reply-1'));
 h.element('admin-accounts').onclick();h.element('admin-support').onclick();assert.equal(h.element('admin-support-frame').src,'/support?admin=1');
 h.signOut();assert.equal(h.element('admin-support-frame').src,'about:blank');assert.equal(h.element('admin-navigation').hidden,true);
});
test('Support broker rejects foreign frames, origins, old sessions and non-Support endpoints',async()=>{
 const h=harness();h.signIn();await h.flush();h.element('admin-support').onclick();h.receive({type:'ready'});await h.flush();h.calls.length=0;
 const request={type:'request',requestId:'test',path:'tickets?offset=0&filter=all&q=hello',method:'GET'};
 h.receive(request,{origin:'https://attacker.example'});h.receive(request,{source:{}});h.receive({...request,session:'expired'});
 for(const requestPath of ['../licenses','tickets/../../licenses','tickets/TXS-123/approve?x=1','tickets?password=secret','tickets/TXS-123/reset'])h.receive({...request,path:requestPath});
 await h.flush();assert.equal(h.calls.length,0);
 h.receive(request);await h.flush();assert.equal(h.calls.length,1);
 let resolve;h.respond(()=>new Promise(r=>{resolve=r;}));h.receive({...request,requestId:'slow'});await h.flush();const before=h.posts.filter(p=>p.data.type==='response').length;const oldSession=h.run('supportSessionId');h.signOut();
 resolve({ok:true,status:200,json:async()=>({ok:true,tickets:[]})});await h.flush();assert.equal(h.posts.filter(p=>p.data.type==='response').length,before);
 h.receive({...request,session:oldSession});assert.equal(h.calls.length,2);
});
test('Support frame grows and shrinks, and dialog geometry follows the visible parent viewport',async()=>{
 const h=harness();h.signIn();await h.flush();h.element('admin-support').onclick();h.receive({type:'ready'});await h.flush();
 h.receive({type:'content-size',height:1600});await h.flush();assert.equal(h.element('admin-support-frame').style.height,'1600px');
 h.receive({type:'content-size',height:700});await h.flush();assert.equal(h.element('admin-support-frame').style.height,'700px');
 assert.ok(h.posts.some(p=>p.data.type==='host-viewport'&&p.data.top===0&&p.data.height===650));
 for(const height of [NaN,Infinity,-1,0,100001,'800'])h.receive({type:'content-size',height});await h.flush();assert.equal(h.element('admin-support-frame').style.height,'700px');
 h.element('admin-accounts').onclick();h.receive({type:'content-size',height:1900});await h.flush();assert.equal(h.element('admin-support-frame').style.height,'700px');
 h.receive({type:'attention',count:7});assert.equal(h.element('admin-support-count').textContent,7);
});

test('Email Support link opens the inbox only after administrator authentication',async()=>{
 const h=harness('#support');
 assert.equal(h.run('supportSignedIn'),false);assert.equal(h.element('admin-support-frame').src,undefined);
 h.fire('hashchange',{});assert.equal(h.element('admin-support-frame').src,undefined);
 h.signIn();await h.flush();assert.equal(h.element('admin-support-frame').src,'/support?admin=1');assert.equal(h.element('workspace').hidden,true);
 h.element('admin-accounts').onclick();assert.equal(h.element('workspace').hidden,false);
 h.fire('hashchange',{});await h.flush();assert.equal(h.element('workspace').hidden,true);
 h.signOut();h.fire('hashchange',{});assert.equal(h.element('admin-support-frame').src,'about:blank');
});

test('Support broker permits only bounded recipient search and exact outbound messages',async()=>{
 const h=harness();h.signIn();await h.flush();h.element('admin-support').onclick();h.receive({type:'ready'});await h.flush();h.calls.length=0;
 const body={licenseId:'11111111-1111-4111-8111-111111111111',requestId:'22222222-2222-4222-8222-222222222222',title:'Plan update',body:'A message for the client'};
 h.receive({type:'request',requestId:'recipients',path:'recipients?q=Jamie&offset=0',method:'GET'});h.receive({type:'request',requestId:'outbound',path:'outbound',method:'POST',body});await h.flush();assert.equal(h.calls.length,2);assert.equal(h.calls[1].url,'/admin/api/support/outbound');
 for(const mutation of [{path:'recipients?secret=x',method:'GET'},{path:'outbound?x=1',method:'POST',body},{path:'outbound',method:'GET'},{path:'outbound',method:'POST',body:{...body,role:'admin'}},{path:'outbound',method:'POST',body:{...body,body:'x'.repeat(4001)}},{path:'outbound',method:'POST',body:{...body,licenseId:'../../licenses'}}])h.receive({type:'request',requestId:'rejected',...mutation});
 await h.flush();assert.equal(h.calls.length,2);assert.ok(!JSON.stringify(h.posts).includes('MEMORY-ONLY-ADMIN-PASSWORD'));
});
