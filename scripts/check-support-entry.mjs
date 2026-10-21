// Explicit release self-check: creates and removes only temporary licenses.
// Never run against production without deployment/test authorization.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
const origin=process.argv[2]||'https://auth.tokenx.dns.army';
assert.ok(['https://auth.tokenx.dns.army','https://tokenx-licenses.tokenx-access-5934.workers.dev'].includes(origin)||/^https:\/\/[a-f0-9]{8}-tokenx-licenses\.tokenx-access-5934\.workers\.dev$/.test(origin));
const admin=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.tokenx-admin/cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
const ids=[];let requests=0;
async function api(route,{method='GET',token=admin,body,status=200}={}){requests++;const res=await fetch(origin+route,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(25000)});let data;try{data=await res.json()}catch{throw Error('Invalid JSON '+route+' '+res.status)}assert.equal(res.status,status,route+' '+data.error);return data;}
try{
 for(const route of ['/support','/support.js','/support.css','/support-embed.css','/admin-support.js','/admin-support.css']){const r=await fetch(origin+route,{method:'HEAD',signal:AbortSignal.timeout(25000)});assert.equal(r.status,200,route);assert.match(r.headers.get('Cache-Control'),/no-store/);if(route==='/support'){assert.equal(r.headers.get('X-Frame-Options'),'SAMEORIGIN');assert.match(r.headers.get('Content-Security-Policy'),/frame-ancestors 'self'/);}}
 const make=async()=>{const data=await api('/admin/api/licenses',{method:'POST',body:{count:1,note:'Support release self-check '+crypto.randomUUID().slice(0,8),dailyLimit:120,resetTime:'00:00'},status:201});ids.push(data.codes[0].id);return data.codes[0]};
 const first=await make(),second=await make();
 const login=await api('/support/api/session',{method:'POST',token:'',body:{code:first.code}}),other=await api('/support/api/session',{method:'POST',token:'',body:{code:second.code}});
 assert.equal(login.profile.code,first.code);for(const k of ['note','name','device_key','device_hash','code_digest','code_ciphertext','copilotToken'])assert.ok(!(k in login.profile),'private field '+k);
 let d=await api('/support/api/tickets',{method:'POST',token:login.session,body:{type:'question',title:'Release validation',body:'Synthetic deployment check, no real customer.'},status:201});const ticket=d.ticket;
 await api('/support/api/tickets/'+ticket.id,{token:other.session,status:404});
 d=await api('/admin/api/support/tickets/'+ticket.id);assert.ok(d.profile.note.startsWith('Support release self-check'));
 await api('/admin/api/support/tickets/'+ticket.id+'/messages',{method:'POST',body:{body:'Deployment validation response.'}});
 d=await api('/support/api/tickets/'+ticket.id,{token:login.session});assert.ok(d.ticket.messages.some(m=>m.from==='admin'));
 const reset=await api('/support/api/tickets',{method:'POST',token:login.session,body:{type:'reset',body:'Deployment reset-time validation.',resetTime:'04:00'},status:201});
 d=await api('/admin/api/support/tickets/'+reset.ticket.id+'/approve',{method:'POST',body:{body:'Approved for deployment validation.',version:reset.ticket.version}});
 assert.equal(d.ticket.decisionState,'scheduled');assert.equal(d.profile.reset,'00:00');assert.equal(d.profile.pendingReset,'04:00');assert.equal(d.profile.limitHours,2);
 d=await api('/support/api/tickets/'+reset.ticket.id+'/withdraw',{method:'POST',token:login.session,body:{version:d.ticket.version}});assert.equal(d.ticket.decisionState,'withdrawn');assert.equal(d.profile.pendingReset,null);
 await api('/admin/api/licenses/'+first.id+'/disable',{method:'POST',body:{}});
 d=await api('/support/api/profile',{token:login.session});assert.equal(d.profile.licenseStatus,'disabled');
 const rows=(await api('/admin/api/licenses')).licenses;const row=rows.find(r=>r.id===first.id);assert.equal(row.device_hash,null);assert.equal(row.usage_tracked,0);
 await api('/support/api/session',{method:'DELETE',token:login.session});await api('/support/api/profile',{token:login.session,status:401});
 console.log(JSON.stringify({ok:true,origin,assets:true,customerPrivacy:true,ownership:true,adminReply:true,resetApproveWithdraw:true,disabledSupport:true,noDeviceBinding:true,noUsage:true,sessionRevocation:true,requests}));
}finally{let failures=[];for(const id of ids){try{await api('/admin/api/licenses/'+id,{method:'DELETE'});}catch{failures.push(id)}}if(failures.length){fs.writeFileSync('/tmp/tokenx-support-cleanup-required.json',JSON.stringify({origin,ids:failures}),{mode:0o600});throw Error('Temporary license cleanup remains; IDs stored privately in /tmp/tokenx-support-cleanup-required.json')}console.log('Temporary release-check licenses and Support records removed.');}
