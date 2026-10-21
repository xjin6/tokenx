'use strict';
// Shared in-memory preview data. Nothing is sent to a real service.
const support=document.getElementById('support-screen'),client=document.getElementById('client-screen'),session='preview-administrator',channel='tokenx-admin-support-v1',clientChannel='tokenx-communications-preview';
const people=[{id:'11111111-1111-4111-8111-111111111111',note:'Jamie Park',prefix:'TX-DEMO1',status:'active'},{id:'22222222-2222-4222-8222-222222222222',note:'Alex Chen',prefix:'TX-DEMO2',status:'active'}];
let customer=people[0].id,connected=true,codexEnabled=true,seq=1;
const now=()=>Math.floor(Date.now()/1000),copy=value=>JSON.parse(JSON.stringify(value));
const threads=[],inbox=[];
let update={state:'available',currentVersion:'2.2.0',version:'2.2.1',notes:'• Messages from TokenX Support now appear in the app.\n• Updates can be downloaded and installed here.\n• Your activation and settings stay in place.',progress:0,error:null};
function newThread(person,title,body,requestId){
 const existing=threads.find(t=>t.id==='TXS-'+requestId);if(existing)return existing;
 const at=Date.now(),ticket={id:'TXS-'+requestId,owner:person.id,note:person.note,type:'question',title,status:'waiting_customer',created:at,updated:at,version:1,messageCount:1,read:{customer:0,admin:1},unread:false,messages:[{from:'admin',time:at,text:body}]};threads.unshift(ticket);inbox.unshift({id:seq++,licenseId:person.id,ticketId:ticket.id,title,body,createdAt:Math.floor(at/1000),readAt:null});return ticket;
}
newThread(people[0],'Welcome to the new message inbox','你好！以后套餐提醒、使用建议和工单回复，都可以直接在 TokenX 里查看。\n\n这是一条本地预览消息，不会发送给真实客户。','33333333-3333-4333-8333-333333333333');
function profile(person){return {id:person.id,note:person.note,quotaMode:'credits',creditLimit:300,reset:null,limitHours:null,licenseStatus:'active',expiresAt:1795276740};}
function detail(ticket){return {ok:true,ticket:copy(ticket),ticketId:ticket.id,profile:profile(people.find(p=>p.id===ticket.owner))};}
function counts(){return {pending:threads.filter(t=>t.status==='waiting_support').length,reset:0,unread:0};}
function supportRequest(path,body,method){
 const url=new URL('/'+path,location.origin),offset=Number(url.searchParams.get('offset'))||0,q=(url.searchParams.get('q')||'').toLowerCase();
 if(url.pathname==='/recipients'&&method==='GET'){const found=people.filter(p=>(p.note+' '+p.prefix).toLowerCase().includes(q));return {recipients:found.slice(offset,offset+50),nextOffset:null};}
 if(path==='outbound'&&method==='POST'){const person=people.find(p=>p.id===body.licenseId);if(!person)throw Error('not_found');return detail(newThread(person,body.title,body.body,body.requestId));}
 if(url.pathname==='/tickets'&&method==='GET'){const filter=url.searchParams.get('filter')||'all';const found=threads.filter(t=>(filter==='all'||(filter==='unread'?t.unread:filter==='reset'?t.type==='reset':t.status===filter))&&(t.title+' '+t.note+' '+t.id).toLowerCase().includes(q));return {ok:true,tickets:found.slice(offset,offset+50).map(t=>({...copy(t),messages:[]})),offset,hasMore:false,counts:counts()};}
 const match=/^tickets\/(TXS-[a-f0-9-]+)(?:\/(messages|resolve|reopen))?$/.exec(path),ticket=match&&threads.find(t=>t.id===match[1]);if(!ticket)throw Error('not_found');
 if(method==='GET')return detail(ticket);
 if(match[2]==='messages'){ticket.messages.push({from:'admin',time:Date.now(),text:body.body});ticket.updated=Date.now();ticket.messageCount++;ticket.read.admin=ticket.messageCount;ticket.version++;ticket.status='waiting_customer';inbox.unshift({id:seq++,licenseId:ticket.owner,ticketId:ticket.id,title:ticket.title,body:body.body,createdAt:now(),readAt:null});}
 else if(match[2]==='resolve')ticket.status='resolved';else if(match[2]==='reopen')ticket.status='waiting_support';else throw Error('invalid_request');return detail(ticket);
}
function clientInbox(before){const rows=inbox.filter(m=>m.licenseId===customer&&(!before||m.id<before));return {licenseId:customer,messages:copy(rows.slice(0,50)).map(({licenseId,...m})=>m),nextBefore:rows.length>50?rows[49].id:null,unreadCount:inbox.filter(m=>m.licenseId===customer&&m.readAt===null).length,serverTime:now()};}
function clientRequest(route,body){
 if(route==='/api/status')return {connected,codexEnabled,verified:true,version:update.currentVersion,inbox:{licenseId:connected?customer:null,unreadCount:connected?clientInbox().unreadCount:0},update:copy(update)};
 if(route==='/api/inbox'||route==='/api/inbox/refresh'){if(!connected)throw Error('not_activated');return clientInbox(body?.before);}
 if(route==='/api/inbox/read'){for(const item of inbox)if(item.licenseId===customer&&body.ids.includes(item.id))item.readAt=now();return {ok:true,licenseId:customer,unreadCount:clientInbox().unreadCount,serverTime:now()};}
 if(route==='/api/update/check'){update.state=update.currentVersion===update.version?'up-to-date':'available';update.error=null;return {update:copy(update)};}
 if(route==='/api/update/download'){if(update.state!=='available')throw Error('invalid_request');update.state='downloading';update.progress=0;const timer=setInterval(()=>{update.progress=Math.min(100,update.progress+20);if(update.progress===100){clearInterval(timer);update.state='ready';}},450);return {update:copy(update)};}
 if(route==='/api/update/install'){if(update.state!=='ready'||body.confirm!==true||body.version!==update.version)throw Error('invalid_request');update.state='installing';setTimeout(()=>{update.currentVersion=update.version;update.state='up-to-date';update.notes='';},1600);return {update:copy(update)};}
 if(route==='/api/toggle-codex'){codexEnabled=!codexEnabled;return {ok:true,codexEnabled};}if(route==='/api/disconnect'){connected=false;return {ok:true};}if(route==='/api/token-login'){connected=true;return {ok:true,codexEnabled};}return {ok:true};
}
function toSupport(type,values={}){support.contentWindow.postMessage({channel,type,session,...values},location.origin);}
window.addEventListener('message',event=>{
 if(event.origin!==location.origin)return;const data=event.data;
 if(event.source===support.contentWindow&&data?.channel===channel){
  if(data.type==='ready'){toSupport('session-start');toSupport('host-viewport',{top:0,height:800});return;}
  if(data.session!==session)return;
  if(data.type==='request'){try{toSupport('response',{requestId:data.requestId,status:200,result:supportRequest(data.path,data.body,data.method)});}catch(error){toSupport('response',{requestId:data.requestId,status:400,result:{ok:false,error:error.message}});}return;}
  if(data.type==='content-size')toSupport('host-viewport',{top:0,height:800});if(data.type==='viewport-request')toSupport('host-viewport',{top:0,height:800});return;
 }
 if(event.source===client.contentWindow&&data?.channel===clientChannel){
  if(data.type==='focus-support'){support.scrollIntoView({behavior:'smooth',block:'start'});return;}
  if(data.type!=='request')return;try{event.source.postMessage({channel:clientChannel,type:'response',id:data.id,status:200,result:clientRequest(data.route,data.body)},location.origin);}catch(error){event.source.postMessage({channel:clientChannel,type:'response',id:data.id,status:400,result:{ok:false,error:error.message}},location.origin);}
 }
});
for(const button of document.querySelectorAll('[data-customer]'))button.onclick=()=>{customer=people[Number(button.dataset.customer)].id;for(const b of document.querySelectorAll('[data-customer]'))b.setAttribute('aria-pressed',String(b===button));};
support.src='support-communications-screen.html?admin=1';client.src='tokenx-communications-screen.html?state=credits';
