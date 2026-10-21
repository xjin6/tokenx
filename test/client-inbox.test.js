const test=require('node:test');
const assert=require('node:assert/strict');
const {ClientInbox}=require('../lib/client-inbox');
const message=(id=1)=>({id,ticketId:'TXS-11111111-1111-4111-8111-111111111111',title:'Support',body:'Hello <script>plain text</script>',createdAt:100,readAt:null});
function setup(transport){let now=200;const client={generation:1,session:{licenseId:'license-a',session:'test-only-session'},serviceUrl:'https://test.invalid/',serverNow:()=>now};
const signed=[];const inbox=new ClientInbox({client,device:{sign(value){signed.push(JSON.parse(value));return 'test-proof';}},transport});return {client,inbox,signed,advance(n){now+=n;}};}
const response=(data={})=>({status:200,body:{licenseId:'license-a',serverTime:200,unreadCount:1,messages:[message()],nextBefore:null,...data}});
test('inbox uses a signed device session, polls independently and only marks explicit opens read',async()=>{
let calls=0;const app=setup(async(url,body)=>{calls++;assert.equal(url,'https://test.invalid/v1/inbox');assert.equal(body.signature,'test-proof');const p=JSON.parse(body.message);assert.equal(p.domain,'tokenx-client-inbox-v1');assert.equal(p.session,'test-only-session');return response(p.action==='read'?{unreadCount:0}:{});});
await app.inbox.tick();assert.equal(calls,1);assert.equal(app.inbox.snapshot().messages[0].readAt,null);await app.inbox.tick();assert.equal(calls,1);
await app.inbox.read([1]);assert.equal(app.inbox.snapshot().messages[0].readAt,200);assert.equal(app.inbox.status().unreadCount,0);
app.advance(61);await app.inbox.tick();assert.equal(calls,3);assert.equal(app.inbox.snapshot().messages[0].readAt,200,'stale list cannot unread a locally acknowledged message');
assert.equal(app.inbox.snapshot().messages[0].note,undefined);
});
test('changing or disconnecting a license clears cached messages and ignores a late response',async()=>{
let release;const app=setup(()=>new Promise(resolve=>{release=resolve;}));const pending=app.inbox.refresh();await new Promise(setImmediate);app.client.generation++;app.client.session={licenseId:'license-b',session:'other-session'};assert.equal(app.inbox.status().licenseId,'license-b');release(response());await pending;assert.deepEqual(app.inbox.snapshot().messages,[]);assert.equal(app.inbox.status().error,null);
app.client.session=null;assert.equal(app.inbox.status().licenseId,null);assert.equal(app.inbox.status().unreadCount,0);
});
test('cross-license or malformed replies cannot enter the inbox and cannot change model authorization',async()=>{
for(const result of [response({licenseId:'license-b'}),response({messages:[{...message(),body:'x'.repeat(4001)}]}),response({messages:[message(),message()]}),response({unreadCount:-1})]){
const app=setup(async()=>result);await app.inbox.refresh();assert.equal(app.inbox.status().error,'invalid_service_response');assert.deepEqual(app.inbox.snapshot().messages,[]);assert.equal(app.client.session.licenseId,'license-a');}
});
test('refresh and read races keep the newest unread count and preserve paginated older messages',async()=>{
let pending;let count=0;const app=setup(async(url,b)=>{const report=JSON.parse(b.message);if(report.action==='read')return response({unreadCount:0});if(++count===1)return response({messages:[message(20)],nextBefore:20});if(count===2)return new Promise(resolve=>{pending=resolve;});return response({messages:[message(10)],nextBefore:null,unreadCount:0});});
await app.inbox.refresh();const refresh=app.inbox.refresh();await new Promise(setImmediate);await app.inbox.read([20]);pending(response({messages:[message(20)],nextBefore:20}));await refresh;assert.equal(app.inbox.status().unreadCount,0);assert.equal(app.inbox.snapshot().messages[0].readAt,200);
await app.inbox.refresh({before:20});assert.deepEqual(app.inbox.snapshot().messages.map(m=>m.id),[20,10]);
});
test('network failures are isolated and terminal inbox errors clear private message contents',async()=>{
let result=response();const app=setup(async()=>{if(result instanceof Error)throw result;return result;});await app.inbox.refresh();result=Error('network with private details');await app.inbox.refresh();assert.equal(app.inbox.status().error,'inbox_unavailable');assert.equal(app.inbox.snapshot().messages.length,1);result={status:403,body:{error:'device_mismatch'}};await app.inbox.refresh();assert.equal(app.inbox.snapshot().messages.length,0);assert.equal(app.client.session.licenseId,'license-a');
});

test('existing Support titles up to160 characters remain readable in the desktop inbox',async()=>{
const app=setup(async()=>response({messages:[{...message(),title:'题'.repeat(160)}]}));await app.inbox.refresh();assert.equal(app.inbox.status().error,null);assert.equal(app.inbox.snapshot().messages[0].title.length,160);
const invalid=setup(async()=>response({messages:[{...message(),title:'x'.repeat(161)}]}));await invalid.inbox.refresh();assert.equal(invalid.inbox.status().error,'invalid_service_response');
});
