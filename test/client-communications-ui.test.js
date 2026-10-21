const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../assets/ui.html'),'utf8');
const source=html.match(/<script id="client-communications">([\s\S]*?)<\/script>/)[1];
function harness(){
 const elements=new Map(),calls=[];let respond=async()=>({ok:true,json:async()=>({})});
 const make=()=>({attrs:{},style:{},children:[],hidden:false,disabled:false,open:false,textContent:'',setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=[...items];},focus(){this.focused=true;},showModal(){this.open=true;},close(){this.open=false;}});
 const element=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id);};
 const context=vm.createContext({window:{},document:{getElementById:element,createElement:make},Intl,Date,Number,Math,Error,fetch:async(route,options)=>{calls.push({route,options});return respond(route,options);}});
 vm.runInContext(source,context);const status=data=>context.window.tokenxCommunications.status(data);const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
 return {element,status,calls,flush,respond:fn=>{respond=fn;}};
}
const message={id:1,ticketId:'ticket-1',title:'<img src=x onerror=alert(1)>',body:'Keep this message as plain text.\nSecond line.',createdAt:1792570000,readAt:null};
test('opening the inbox fetches without marking read; opening a message acknowledges only its ID',async()=>{
 const h=harness();h.respond(async route=>({ok:true,json:async()=>route==='/api/inbox/read'?{licenseId:'A',unreadCount:0,serverTime:1792570300}:{licenseId:'A',messages:[message],unreadCount:1,nextBefore:null}}));
 h.status({connected:true,inbox:{licenseId:'A',unreadCount:1}});h.element('inbox-open').onclick();await h.flush();
 assert.deepEqual(h.calls.map(c=>c.route),['/api/inbox/refresh']);assert.equal(h.element('inbox-list').children.length,1);assert.equal(h.element('inbox-list').children[0].children[0].textContent,message.title);
 h.element('inbox-list').children[0].onclick();await h.flush();assert.equal(h.element('inbox-body').textContent,message.body);assert.deepEqual(JSON.parse(h.calls[1].options.body),{ids:[1]});assert.equal(h.element('inbox-badge').hidden,true);
});
test('an inbox response from an old activation cannot populate the new customer UI',async()=>{
 const h=harness();let resolve;h.respond(()=>new Promise(r=>{resolve=r;}));h.status({connected:true,inbox:{licenseId:'A',unreadCount:1}});h.element('inbox-open').onclick();await h.flush();
 h.status({connected:true,inbox:{licenseId:'B',unreadCount:0}});resolve({ok:true,json:async()=>({licenseId:'A',messages:[message],unreadCount:1,nextBefore:null})});await h.flush();assert.equal(h.element('inbox-list').children.length,0);assert.equal(h.element('inbox-body').textContent,'');
});
test('install is a second explicit action and binds confirmation to the offered version',async()=>{
 const h=harness();h.respond(async()=>({ok:true,json:async()=>({update:{state:'installing',currentVersion:'2.2.0',version:'2.2.1'}})}));
 h.status({connected:true,update:{state:'ready',currentVersion:'2.2.0',version:'2.2.1'}});h.element('update-install').onclick();await h.flush();assert.equal(h.calls.length,0);assert.equal(h.element('update-confirm').hidden,false);
 h.element('update-confirm-install').onclick();await h.flush();assert.equal(h.calls[0].route,'/api/update/install');assert.deepEqual(JSON.parse(h.calls[0].options.body),{confirm:true,version:'2.2.1'});
});
test('a changed release cancels the previous install confirmation',async()=>{
 const h=harness();h.status({connected:true,update:{state:'ready',version:'2.2.1'}});h.element('update-install').onclick();h.status({connected:true,update:{state:'ready',version:'2.2.2'}});h.element('update-confirm-install').onclick();await h.flush();assert.equal(h.calls.length,0);assert.equal(h.element('update-confirm').hidden,true);
});
test('a status poll with no inbox change does not recreate focused list controls',async()=>{
 const h=harness();h.respond(async()=>({ok:true,json:async()=>({licenseId:'A',messages:[message],unreadCount:1,nextBefore:null})}));const status={connected:true,inbox:{licenseId:'A',unreadCount:1}};h.status(status);h.element('inbox-open').onclick();await h.flush();const button=h.element('inbox-list').children[0];h.status(status);assert.equal(h.element('inbox-list').children[0],button);
});

test('a response revealing a changed account clears cached message content immediately',async()=>{
 const h=harness();let account='A';h.respond(async()=>({ok:true,json:async()=>({licenseId:account,messages:account==='A'?[message]:[],unreadCount:account==='A'?1:0,nextBefore:null})}));
 h.status({connected:true,inbox:{licenseId:'A',unreadCount:1}});h.element('inbox-open').onclick();await h.flush();assert.equal(h.element('inbox-list').children.length,1);
 account='B';h.element('inbox-refresh').onclick();await h.flush();assert.equal(h.element('inbox-list').children.length,0);assert.equal(h.element('inbox-body').textContent,'');
});
