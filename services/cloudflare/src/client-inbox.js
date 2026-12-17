export class InboxError extends Error {
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const fail=(code,status)=>{throw new InboxError(code,status);};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const utf8=new TextEncoder();
const live="l.status!='replaced' AND l.binding_version=? AND d.device_hash=?";

async function rate(env,id,device,t){
  const key='inbox:'+id+':'+device;
  const result=await env.DB.prepare(`INSERT INTO support_rate_limits(key,started_at,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET started_at=CASE WHEN support_rate_limits.started_at<=? THEN excluded.started_at ELSE support_rate_limits.started_at END,
    count=CASE WHEN support_rate_limits.started_at<=? THEN 1 ELSE support_rate_limits.count+1 END
    WHERE support_rate_limits.started_at<=? OR support_rate_limits.count<120`).bind(key,t,t-60,t-60,t-60).run();
  if(result.meta.changes!==1)fail('retry_later',429);
}

async function summary(env,s,before,t){
  // One read snapshot covers authorization, rows and the unread count. A left
  // join still proves the bound identity when this page contains no messages.
  const rows=await env.DB.prepare(`SELECT l.id AS license_id,m.id,m.ticket_id,m.title,m.body,m.created_at,r.read_at,
    (SELECT COUNT(*) FROM client_messages x LEFT JOIN client_message_reads y
      ON y.message_id=x.id AND y.device_hash=? WHERE x.license_id=l.id AND y.message_id IS NULL) AS unread_count
    FROM licenses l JOIN license_devices d ON d.license_id=l.id
    LEFT JOIN client_messages m ON m.license_id=l.id AND (? IS NULL OR m.id<?)
    LEFT JOIN client_message_reads r ON r.message_id=m.id AND r.device_hash=d.device_hash
    WHERE l.id=? AND ${live} ORDER BY m.id DESC LIMIT 51`)
    .bind(s.device,before,before,s.id,s.version,s.device).all();
  if(!rows.results.length)fail('authorization_changed',403);
  const items=rows.results.filter(row=>row.id!==null),page=items.slice(0,50);
  return {licenseId:s.id,messages:page.map(row=>({id:row.id,ticketId:row.ticket_id,title:row.title,
    body:row.body,createdAt:row.created_at,readAt:row.read_at})),unreadCount:rows.results[0].unread_count,
    nextBefore:items.length>50?page.at(-1).id:null,serverTime:t};
}

export async function clientInbox(request,env,helpers){
  const envelope=await helpers.body(request,8192),t=Math.floor(Date.now()/1000);
  if(Object.keys(envelope).some(key=>!['message','signature'].includes(key))||typeof envelope.message!=='string'
    ||envelope.message.length>6000||typeof envelope.signature!=='string'||envelope.signature.length>100)fail('invalid_inbox_request');
  let report;try{report=JSON.parse(envelope.message);}catch{fail('invalid_inbox_request');}
  if(!report||typeof report!=='object'||Array.isArray(report)||report.domain!=='tokenx-client-inbox-v1'
    ||!['list','read'].includes(report.action)||!uuid.test(report.requestId)||!Number.isSafeInteger(report.sentAt)
    ||Object.keys(report).some(key=>!['domain','session','action','sentAt','requestId',...(report.action==='read'?['ids']:['before'])].includes(key)))fail('invalid_inbox_request');
  if(Math.abs(report.sentAt-t)>300)fail('inbox_request_expired',409);
  const before=report.before??null;
  if(report.action==='list'&&before!==null&&(!Number.isSafeInteger(before)||before<1))fail('invalid_inbox_request');
  if(report.action==='read'&&(!Array.isArray(report.ids)||report.ids.length<1||report.ids.length>50
    ||report.ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(report.ids).size!==report.ids.length))fail('invalid_inbox_request');
  const s=await helpers.readSession(env,report.session);
  const row=await env.DB.prepare(`SELECT l.id,l.status,l.binding_version,d.device_key FROM licenses l
    JOIN license_devices d ON d.license_id=l.id AND d.device_hash=? WHERE l.id=?`).bind(s.device,s.id).first();
  if(!row||row.status==='replaced'||row.binding_version!==s.version)fail('authorization_changed',403);
  let verified=false;
  try{
    const key=await crypto.subtle.importKey('jwk',JSON.parse(row.device_key),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    verified=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,helpers.unb64(envelope.signature),utf8.encode(envelope.message));
  }catch{}
  if(!verified)fail('invalid_device_proof',401);
  // Listing is a signed, authorized read and runs once per minute while the
  // client is connected. Persist a cross-isolate limit only for the read
  // acknowledgement that can write message state.
  if(report.action==='read')await rate(env,s.id,s.device,t);
  if(report.action==='list')return helpers.json(await summary(env,s,before,t));
  const slots=report.ids.map(()=>'?').join(',');
  const owns=await env.DB.prepare(`SELECT COUNT(*) AS n FROM client_messages WHERE license_id=? AND id IN (${slots})`).bind(s.id,...report.ids).first();
  if(owns.n!==report.ids.length)fail('not_found',404);
  await env.DB.prepare(`INSERT INTO client_message_reads(message_id,license_id,device_hash,read_at)
    SELECT m.id,l.id,d.device_hash,? FROM licenses l JOIN license_devices d ON d.license_id=l.id
    JOIN client_messages m ON m.license_id=l.id WHERE l.id=? AND ${live} AND m.id IN (${slots})
    ON CONFLICT(message_id,device_hash) DO NOTHING`).bind(t,s.id,s.version,s.device,...report.ids).run();
  const current=await summary(env,s,null,t);
  return helpers.json({ok:true,licenseId:s.id,unreadCount:current.unreadCount,serverTime:t});
}
