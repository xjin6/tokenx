const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/support.js'),'utf8');
const script=source.slice(source.indexOf('// Proactive messages use'),source.indexOf('// The parent owns administrator authentication.'));
function harness(){
 const elements=new Map(),calls=[];let response=async()=>({recipients:[],nextOffset:null}),uuid=0;
 const make=()=>({value:'',textContent:'',hidden:false,open:false,children:[],attrs:{},append(...x){this.children.push(...x);},replaceChildren(...x){this.children=[...x];},setAttribute(k,v){this.attrs[k]=v;},focus(){},showModal(){this.open=true;},close(){this.open=false;},reset(){}});
 const $=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id);};
 const context=vm.createContext({$,view:'admin',requestBusy:false,sessionGeneration:1,URLSearchParams,Number,JSON,clearTimeout(){},setTimeout(){},crypto:{randomUUID:()=>String(++uuid).padStart(36,'0')},el:(tag,css,text)=>{const e=make();e.tagName=tag;e.className=css;e.textContent=text;return e;},tr:(key,values={})=>key+JSON.stringify(values),notice:(id,key)=>{$(id).textContent=key||'';},showError:(id,error)=>{$(id).textContent=error.message;},toast(){},afterMutation:async()=>{},loadList:async()=>{},openTicket:async()=>{},request:async(route,body)=>{calls.push({route,body});return response(route,body);}});
 vm.runInContext(script,context);const run=js=>vm.runInContext(js,context);return {$,calls,run,respond:fn=>{response=fn;}};
}
const recipient={id:'11111111-1111-4111-8111-111111111111',note:'Private administrator note',prefix:'TX-DEMO',status:'active'};
test('outbound submit sends the selected license ID and text, not the private recipient remark',async()=>{
 const h=harness();h.$('outbound-dialog').open=true;h.respond(async(route)=>route.startsWith('recipients')?{recipients:[recipient],nextOffset:null}:{ticket:{id:'TXS-preview'}});await h.run('loadRecipients()');h.$('outbound-recipients').children[0].onclick();h.$('outbound-subject').value='Plan update';h.$('outbound-body').value='The message\nsecond line';await h.$('outbound-form').onsubmit({preventDefault(){}});const call=h.calls.find(c=>c.route==='outbound');assert.equal(call.body.licenseId,recipient.id);assert.equal(call.body.body,'The message\nsecond line');assert.equal(JSON.stringify(call.body).includes(recipient.note),false);assert.equal(h.$('outbound-dialog').open,false);
});
test('retrying an unchanged outgoing message reuses its idempotency ID',async()=>{
 const h=harness();h.$('outbound-dialog').open=true;h.run('outboundSelected='+JSON.stringify(recipient));h.$('outbound-subject').value='A';h.$('outbound-body').value='B';h.respond(async()=>{throw Error('network_error');});await h.$('outbound-form').onsubmit({preventDefault(){}});await h.$('outbound-form').onsubmit({preventDefault(){}});assert.equal(h.calls[0].body.requestId,h.calls[1].body.requestId);h.$('outbound-body').value='Edited';await h.$('outbound-form').onsubmit({preventDefault(){}});assert.notEqual(h.calls[1].body.requestId,h.calls[2].body.requestId);
});
test('a recipient response after closing the compose dialog is discarded',async()=>{
 const h=harness();h.$('outbound-dialog').open=true;let finish;h.respond(()=>new Promise(resolve=>{finish=resolve;}));const pending=h.run('loadRecipients()');h.run('closeOutbound()');finish({recipients:[recipient],nextOffset:null});await pending;assert.equal(h.$('outbound-recipients').children.length,0);
});
