// Explicit one-email integration check using only a synthetic, disabled license.
// Leave the fixture in place until the outbox result has been inspected, then
// rerun with --cleanup. Never print a code, session, API key, or administrator key.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const args=process.argv.slice(2),fixturePath=path.join(os.tmpdir(),'tokenx-support-email-test.json');
const origin=args.find(v=>v.startsWith('https://'));
const allowed=value=>value==='https://auth.tokenx.dns.army'||/^https:\/\/[a-f0-9]{8}-tokenx-licenses\.tokenx-access-5934\.workers\.dev$/.test(value||'');
if(!args.includes('--send-email')&&!args.includes('--cleanup')){
  console.log('Use --send-email with an allowed TokenX origin only when email testing is authorized.');
  console.log('This creates exactly one customer submission. After checking delivery, run --cleanup.');
  process.exit(0);
}
const admin=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.tokenx-admin/cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
async function api(base,route,{body,token=admin,method=body===undefined?'GET':'POST',status=200}={}){
  assert.ok(allowed(base));
  const response=await fetch(base+route,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(25000)});
  let data;try{data=await response.json();}catch{throw Error('Unreadable service response (HTTP '+response.status+').');}
  assert.equal(response.status,status,'Unexpected service status for '+route);return data;
}
if(args.includes('--cleanup')){
  const record=JSON.parse(fs.readFileSync(fixturePath,'utf8'));assert.ok(allowed(record.origin));
  assert.match(record.licenseId,/^[a-f0-9-]{36}$/);
  assert.match(record.note,/^TokenX email self-check [a-f0-9-]{36}$/);
  if(record.ticketId){
    assert.match(record.ticketId,/^TXS-[a-f0-9-]{36}$/);
    const data=await api(record.origin,'/admin/api/support/tickets/'+record.ticketId);
    assert.equal(data.profile.id,record.licenseId);assert.equal(data.profile.note,record.note);
  }else{
    const data=await api(record.origin,'/admin/api/licenses');
    assert.equal(data.licenses.find(row=>row.id===record.licenseId)?.note,record.note,'Could not verify the partial test fixture.');
  }
  await api(record.origin,'/admin/api/licenses/'+record.licenseId,{method:'DELETE'});
  fs.unlinkSync(fixturePath);console.log('Synthetic email-check license, ticket, session and outbox record removed.');process.exit(0);
}
assert.ok(allowed(origin),'Specify the staged or production TokenX origin.');
assert.ok(!fs.existsSync(fixturePath),'An earlier email-check fixture still needs review/cleanup.');
const note='TokenX email self-check '+crypto.randomUUID();
const issued=(await api(origin,'/admin/api/licenses',{body:{count:1,note,expiresAt:Math.floor(Date.now()/1000)+3600},status:201})).codes[0];
const record={origin,licenseId:issued.id,note,createdAt:new Date().toISOString(),recipient:'xjin6@outlook.com'};
fs.writeFileSync(fixturePath,JSON.stringify(record,null,2)+'\n',{mode:0o600});
await api(origin,'/admin/api/licenses/'+issued.id+'/disable',{body:{}});
const login=await api(origin,'/support/api/session',{body:{code:issued.code},token:''});
const data=await api(origin,'/support/api/tickets',{body:{type:'question',title:'TokenX email delivery self-check',body:'这是一封新版邮件格式测试。\n这一行用于确认客户原文的换行会保留。\n\n测试不包含真实客户数据，也不会调用模型。'},token:login.session,status:201});
record.ticketId=data.ticket.id;fs.writeFileSync(fixturePath,JSON.stringify(record,null,2)+'\n',{mode:0o600});
await api(origin,'/support/api/session',{token:login.session,method:'DELETE'});
console.log(JSON.stringify({submitted:true,ticketId:record.ticketId,recipient:record.recipient,fixturePath,note:'Inspect the outbox and confirm mailbox delivery before cleanup.'}));
