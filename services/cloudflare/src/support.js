import {dailyPeriod,resetText} from './daily-usage.js';
import {quotaMode} from './quota-policy.js';
import {supportEmailEnabled,supportEmailStatement} from './support-email.js';

export class SupportError extends Error {
  constructor(code,status=400,details={}){super(code);this.code=code;this.status=status;this.details=details;}
}
const fail=(code,status,details)=>{throw new SupportError(code,status,details);};
const now=()=>Math.floor(Date.now()/1000),utf8=new TextEncoder();
const SESSION_SECONDS=2*3600,MAX_MESSAGES=500;
const ticketGuard='EXISTS(SELECT 1 FROM support_tickets WHERE id=? AND operation_id=?)';
const dailyGuard='EXISTS(SELECT 1 FROM license_daily_state WHERE license_id=? AND operation_id=?)';
const liveLicense="EXISTS(SELECT 1 FROM licenses WHERE id=support_tickets.license_id AND status!='replaced')";
const activeReset="type='reset' AND decision_state IN ('pending','scheduled')";

function origin(request,url){
  const supplied=request.headers.get('Origin');
  if(supplied&&supplied!==url.origin)fail('invalid_origin',403);
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')fail('invalid_origin',403);
}
function text(value,max=4000){
  if(typeof value!=='string'||!value.trim()||value.trim().length>max)fail('invalid_request');
  return value.trim();
}
function version(body){if(!Number.isSafeInteger(body.version)||body.version<1)fail('invalid_request');return body.version;}
function minute(value){if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))fail('invalid_reset_time');return Number(value.slice(0,2))*60+Number(value.slice(3));}
function canonical(code){return 'TX-'+code.slice(2).match(/.{1,5}/g).join('-');}
function changed(result){return result.meta.changes===1;}

// Atomic fixed-window limits work across Worker isolates and renewed sessions.
async function rate(env,key,limit,seconds,t){
  const result=await env.DB.prepare(`INSERT INTO support_rate_limits(key,started_at,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET started_at=CASE WHEN support_rate_limits.started_at<=? THEN excluded.started_at ELSE support_rate_limits.started_at END,
      count=CASE WHEN support_rate_limits.started_at<=? THEN 1 ELSE support_rate_limits.count+1 END
    WHERE support_rate_limits.started_at<=? OR support_rate_limits.count<?`)
    .bind(key,t,t-seconds,t-seconds,t-seconds,limit).run();
  if(!changed(result))fail('retry_later',429);
}
async function sessionKey(env){return crypto.subtle.importKey('raw',utf8.encode(env.SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function signSession(env,claims,helpers){
  const data=helpers.b64(utf8.encode(JSON.stringify({...claims,purpose:'tokenx-support-v1'})));
  return data+'.'+helpers.b64(await crypto.subtle.sign('HMAC',await sessionKey(env),utf8.encode('support-session:v1:'+data)));
}
async function authenticate(request,env,helpers,t){
  const value=request.headers.get('Authorization')||'';
  if(!value.startsWith('Bearer ')||value.length>2048)fail('invalid_session',401);
  const parts=value.slice(7).split('.');
  if(parts.length!==2)fail('invalid_session',401);
  const [data,sig]=parts;
  let claims;
  try {
    if(!data||!sig||sig.length!==43)fail('invalid_session',401);
    const signature=helpers.unb64(sig),payload=helpers.unb64(data);
    // Reject alternate encodings of the same trailing bytes (nonzero unused
    // Base64 bits). Each issued token has one exact, unpadded representation.
    if(helpers.b64(signature)!==sig||helpers.b64(payload)!==data||!await crypto.subtle.verify('HMAC',await sessionKey(env),signature,utf8.encode('support-session:v1:'+data)))fail('invalid_session',401);
    claims=JSON.parse(new TextDecoder().decode(payload));
    if(claims.purpose!=='tokenx-support-v1'||typeof claims.sid!=='string'||!Number.isSafeInteger(claims.exp)||claims.exp<=t)fail('invalid_session',401);
  }catch{fail('invalid_session',401);}
  const row=await env.DB.prepare(`SELECT s.id AS session_id,s.code_ciphertext AS session_code,s.expires_at AS session_expiry,l.*
    FROM support_sessions s JOIN licenses l ON l.id=s.license_id
    WHERE s.id=? AND s.expires_at=? AND s.expires_at>? AND l.status!='replaced'`).bind(claims.sid,claims.exp,t).first();
  if(!row)fail('invalid_session',401);
  return {role:'customer',id:row.id,sessionId:row.session_id,sessionCode:row.session_code,expiresAt:claims.exp};
}
async function login(request,env,helpers,t){
  const body=await helpers.body(request,16384);
  t=now();
  async function rejected(){
    // A transport relay can share one Cloudflare-visible egress IP among many
    // customers. Its failed attempts must not lock out valid activation codes.
    // Never trust client-supplied forwarded IP headers to identify callers.
    const ip=request.headers.get('CF-Connecting-IP')||'unknown';
    await rate(env,'login-failed:'+await helpers.hmac(env.LICENSE_SECRET,'support-ip:'+ip.slice(0,128)),15,60,t);
    fail('invalid_code',401);
  }
  let normalized,digest;
  try{normalized=helpers.normalizeCode(body.code);digest=await helpers.codeDigest(env,normalized);}catch{return rejected();}
  const row=await env.DB.prepare("SELECT * FROM licenses WHERE code_digest=? AND status!='replaced'").bind(digest).first();
  if(!row)return rejected();
  await rate(env,'session:'+row.id,10,3600,t);
  const sid=crypto.randomUUID(),expiresAt=t+SESSION_SECONDS;
  const encrypted=await (await helpers.codeCipher(env)).encrypt(row.id,canonical(normalized));
  const saved=await env.DB.prepare(`INSERT INTO support_sessions(id,license_id,code_ciphertext,created_at,expires_at)
    SELECT ?,id,?,?,? FROM licenses WHERE id=? AND code_digest=? AND status!='replaced'`)
    .bind(sid,encrypted,t,expiresAt,row.id,digest).run();
  if(!changed(saved))fail('invalid_code',401);
  return helpers.json({ok:true,session:await signSession(env,{sid,exp:expiresAt},helpers),expiresAt,
    profile:await profile(env,row.id,{role:'customer',sessionCode:encrypted},helpers,t)});
}

async function profile(env,id,actor,helpers,t){
  const row=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(id).first();
  if(!row)fail(actor.role==='customer'?'invalid_session':'not_found',actor.role==='customer'?401:404);
  if(actor.role==='customer'&&row.status==='replaced')fail('invalid_session',401);
  const period=dailyPeriod(row,t);
  const pending=await env.DB.prepare(`SELECT id FROM support_tickets WHERE license_id=? AND decision_state='scheduled'
    AND requested_reset_minute=? AND effective_at=? AND effective_at>?`).bind(id,row.daily_pending_reset_minute??-1,row.daily_reset_effective_at??-1,t).first();
  const resetAvailable=quotaMode(row)==='time';
  const out={id:row.id,reset:resetAvailable?resetText(period.minute):null,pendingReset:resetAvailable?period.pendingResetTime:null,
    pendingEffectiveAt:resetAvailable&&period.pendingResetTime?row.daily_reset_effective_at*1000:null,pendingTicketId:resetAvailable?(pending?.id||null):null,resetAvailable,
    limitHours:row.daily_limit_seconds===null?null:row.daily_limit_seconds/3600,
    quotaMode:quotaMode(row),creditLimit:row.credit_limit_microcredits==null?null:row.credit_limit_microcredits/1000000,
    licenseStatus:row.status==='replaced'?'replaced':row.status==='disabled'?'disabled':row.expires_at!==null&&row.expires_at<=t?'expired':'active',
    expiresAt:row.expires_at,expires:row.expires_at===null?null:new Date((row.expires_at+8*3600)*1000).toISOString().slice(0,10)};
  if(actor.role==='admin')out.note=row.note;
  else out.code=await (await helpers.codeCipher(env)).decrypt(row.id,actor.sessionCode);
  return out;
}

function serialize(row,role,messages=[]){
  const out={id:row.id,owner:row.license_id,type:row.type,title:row.title,status:row.status,
    created:row.created_at*1000,updated:row.updated_at*1000,version:row.version,
    messageCount:row.message_count,read:{customer:row.customer_read,admin:row.admin_read},
    unread:role==='customer'?row.customer_read<row.message_count:row.admin_read<row.message_count,messages};
  if(row.type==='reset')Object.assign(out,{currentReset:resetText(row.current_reset_minute),requestedReset:resetText(row.requested_reset_minute),
    decisionState:row.decision_state,effectiveAt:row.effective_at===null?null:row.effective_at*1000,supersededBy:row.superseded_by});
  if(role==='admin')out.note=row.note||'';
  return out;
}
function message(row){return row.sender==='system'?{from:'system',time:row.created_at*1000,key:row.event_key,values:JSON.parse(row.event_values||'{}')}:
  {from:row.sender,time:row.created_at*1000,text:row.body};}
function messageStatement(env,id,ordinal,sender,body,t,op,key=null,values={},guard=ticketGuard,guardId=id){
  return env.DB.prepare(`INSERT INTO support_messages(ticket_id,ordinal,sender,body,event_key,event_values,created_at)
    SELECT ?,?,?,?,?,?,? WHERE ${guard}`).bind(id,ordinal,sender,body,key,key?JSON.stringify(values):null,t,guardId,op);
}
async function owned(env,id,actor){
  const row=await env.DB.prepare(`SELECT s.*,l.note FROM support_tickets s JOIN licenses l ON l.id=s.license_id
    WHERE s.id=? ${actor.role==='customer'?"AND s.license_id=? AND l.status!='replaced'":''}`)
    .bind(id,...(actor.role==='customer'?[actor.id]:[])).first();
  if(!row)fail('not_found',404);
  return row;
}
async function resetConflict(env,id,exclude=''){
  const found=await env.DB.prepare(`SELECT id FROM support_tickets WHERE license_id=? AND id!=? AND ${activeReset}`).bind(id,exclude).first();
  if(found)fail('reset_conflict',409,{existingTicketId:found.id});
}

// Scheduling metadata is authoritative in the existing daily module. A direct
// administrator settings change can supersede a support approval. Reconcile
// with a guarded statement so an old read cannot overwrite a concurrent action.
async function settle(env,owner,t){
  const rows=await env.DB.prepare(`SELECT s.*,l.daily_pending_reset_minute,l.daily_reset_effective_at,l.daily_settings_version
    FROM support_tickets s JOIN licenses l ON l.id=s.license_id WHERE s.decision_state='scheduled'
    AND (s.effective_at<=? OR s.requested_reset_minute IS NOT l.daily_pending_reset_minute OR s.effective_at IS NOT l.daily_reset_effective_at)
    ${owner?'AND s.license_id=?':''} LIMIT 100`)
    .bind(t,...(owner?[owner]:[])).all();
  for(const row of rows.results){
    const matches=row.daily_pending_reset_minute===row.requested_reset_minute&&row.daily_reset_effective_at===row.effective_at;
    // Once the stored boundary has passed, a later admin edit must not rewrite
    // the historical fact that this approval became effective at that boundary.
    const state=row.effective_at<=t?'applied':matches?null:'superseded';
    if(!state)continue;
    const op=crypto.randomUUID(),count=row.message_count<MAX_MESSAGES?1:0;
    const statements=[env.DB.prepare(`UPDATE support_tickets SET decision_state=?,version=version+1,operation_id=?,updated_at=?,message_count=message_count+?
      WHERE id=? AND version=? AND decision_state='scheduled'
      AND EXISTS(SELECT 1 FROM licenses WHERE id=? AND daily_settings_version=?)`)
      .bind(state,op,t,count,row.id,row.version,row.license_id,row.daily_settings_version)];
    if(count)statements.push(messageStatement(env,row.id,row.message_count+1,'system',null,t,op,state==='applied'?'appliedReset':'resetSettingsChanged',state==='applied'?{effective:row.effective_at*1000}:{}));
    await env.DB.batch(statements);
  }
}

async function detail(env,id,actor,helpers,t){
  let row=await owned(env,id,actor);
  // An admin inbox may contain more than one cleanup batch; always settle the
  // selected owner's record before displaying or deciding it.
  if(row.decision_state==='scheduled'){await settle(env,row.license_id,t);row=await owned(env,id,actor);}
  const column=actor.role==='customer'?'customer_read':'admin_read';
  const rows=await env.DB.prepare('SELECT * FROM support_messages WHERE ticket_id=? AND ordinal<=? ORDER BY ordinal LIMIT 500').bind(id,row.message_count).all();
  if(row[column]<row.message_count){
    await env.DB.prepare(`UPDATE support_tickets SET ${column}=MAX(${column},?) WHERE id=? AND license_id=? ${actor.role==='customer'?`AND ${liveLicense}`:''}`)
      .bind(row.message_count,id,row.license_id).run();
    row[column]=row.message_count;
  }
  return {ok:true,ticket:serialize(row,actor.role,rows.results.map(message)),profile:await profile(env,row.license_id,actor,helpers,t)};
}
async function list(env,url,actor,t){
  const raw=url.searchParams.get('offset')||'0',q=(url.searchParams.get('q')||'').trim().toLowerCase(),filter=url.searchParams.get('filter')||'all';
  if(!/^\d{1,7}$/.test(raw)||q.length>100||!['all','waiting_support','waiting_customer','unread','reset'].includes(filter))fail('invalid_request');
  const offset=Number(raw),column=actor.role==='customer'?'customer_read':'admin_read';
  const ownership=actor.role==='customer'?"s.license_id=? AND l.status!='replaced'":'1=1';
  const ownerArgs=actor.role==='customer'?[actor.id]:[];
  const clauses=[ownership],args=[...ownerArgs];
  if(filter==='reset')clauses.push("s.type='reset'");
  else if(filter==='unread')clauses.push(`s.${column}<s.message_count`);
  else if(filter!=='all'){clauses.push('s.status=?');args.push(filter);}
  if(q){
    clauses.push(`(instr(lower(COALESCE(s.title,'')),?)>0 OR instr(lower(s.id),?)>0
      OR (s.type='reset' AND instr(printf('%02d:%02d',s.requested_reset_minute/60,s.requested_reset_minute%60),?)>0)
      ${actor.role==='admin'?'OR instr(lower(l.note),?)>0':''})`);
    args.push(q,q,q,...(actor.role==='admin'?[q]:[]));
  }
  const [rows,counts]=await Promise.all([
    env.DB.prepare(`SELECT s.*,l.note FROM support_tickets s JOIN licenses l ON l.id=s.license_id WHERE ${clauses.join(' AND ')} ORDER BY s.updated_at DESC,s.id ASC LIMIT 51 OFFSET ?`).bind(...args,offset).all(),
    env.DB.prepare(`SELECT SUM(CASE WHEN s.status='waiting_support' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN s.type='reset' AND s.decision_state='pending' THEN 1 ELSE 0 END) AS reset,
      SUM(CASE WHEN s.${column}<s.message_count THEN 1 ELSE 0 END) AS unread
      FROM support_tickets s JOIN licenses l ON l.id=s.license_id WHERE ${ownership}`).bind(...ownerArgs).first()
  ]);
  return {ok:true,tickets:rows.results.slice(0,50).map(row=>serialize(row,actor.role)),offset,hasMore:rows.results.length>50,
    counts:{pending:counts.pending||0,reset:counts.reset||0,unread:counts.unread||0}};
}

function insertTicket(env,{id,owner,type,title,requested,current,t,op},guard='1=1',guardArgs=[]){
  return env.DB.prepare(`INSERT INTO support_tickets(id,license_id,type,title,decision_state,current_reset_minute,requested_reset_minute,
    operation_id,message_count,customer_read,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,1,1,?,? WHERE ${guard}`)
    .bind(id,owner,type,title,type==='reset'?'pending':null,type==='reset'?current:null,type==='reset'?requested:null,op,t,t,...guardArgs);
}
async function create(env,body,actor,t){
  if(actor.role!=='customer'||!['question','feedback','reset'].includes(body.type))fail('invalid_request');
  const content=text(body.body),title=body.type==='reset'?null:text(body.title,160),requested=body.type==='reset'?minute(body.resetTime):null;
  const row=await env.DB.prepare("SELECT * FROM licenses WHERE id=? AND status!='replaced'").bind(actor.id).first();
  if(!row)fail('invalid_session',401);
  const period=dailyPeriod(row,t);
  if(body.type==='reset'){
    if(quotaMode(row)!=='time')fail('reset_not_available',409);
    await resetConflict(env,actor.id);
    if(requested===period.minute)fail('same_reset',409);
    if(period.pendingResetTime)fail('reset_schedule_exists',409);
  }
  await rate(env,'create:'+actor.id,6,3600,t);
  const id='TXS-'+crypto.randomUUID(),op=crypto.randomUUID();
  const statements=[
    insertTicket(env,{id,owner:actor.id,type:body.type,title,requested,current:period.minute,t,op},
      `EXISTS(SELECT 1 FROM licenses WHERE id=? AND status!='replaced' AND daily_settings_version=?)
       ${body.type==='reset'?`AND NOT EXISTS(SELECT 1 FROM support_tickets WHERE license_id=? AND ${activeReset})`:''}`,
      [actor.id,row.daily_settings_version,...(body.type==='reset'?[actor.id]:[])]),
    messageStatement(env,id,1,'customer',content,t,op)
  ];
  if(supportEmailEnabled(env))statements.push(supportEmailStatement(env,{id:op,ticketId:id,event:'created',ticketType:body.type,note:row.note,content,t},ticketGuard,[id,op]));
  const result=await env.DB.batch(statements);
  if(!changed(result[0])){if(body.type==='reset')await resetConflict(env,actor.id);fail('ticket_changed',409);}
  return {id,notificationId:op};
}
async function recipients(env,url,t){
  for(const key of url.searchParams.keys())if(!['q','offset'].includes(key))fail('invalid_request');
  const query=(url.searchParams.get('q')||'').trim(),raw=url.searchParams.get('offset')||'0';
  if(query.length>100||!/^\d{1,7}$/.test(raw))fail('invalid_request');
  const offset=Number(raw),q=query.toLowerCase();
  const result=await env.DB.prepare(`SELECT id,note,prefix,status,expires_at FROM licenses WHERE status!='replaced'
    AND (?='' OR instr(lower(note),?)>0 OR instr(lower(prefix),?)>0)
    ORDER BY CASE WHEN TRIM(note)='' THEN 1 ELSE 0 END,note COLLATE NOCASE,id LIMIT 51 OFFSET ?`).bind(q,q,q,offset).all();
  return {recipients:result.results.slice(0,50).map(row=>({id:row.id,note:row.note,prefix:row.prefix,
    status:row.status==='disabled'?'disabled':row.expires_at!==null&&row.expires_at<=t?'expired':'active'})),
    nextOffset:result.results.length>50?offset+50:null};
}
async function outbound(env,body,actor,helpers,t){
  if(Object.keys(body).some(key=>!['licenseId','title','body','requestId'].includes(key))
    ||typeof body.licenseId!=='string'||!/^[a-f0-9-]{36}$/.test(body.licenseId)
    ||typeof body.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(body.requestId))fail('invalid_request');
  const title=text(body.title,120),content=text(body.body),id='TXS-'+body.requestId;
  const owner=await env.DB.prepare("SELECT id FROM licenses WHERE id=? AND status!='replaced'").bind(body.licenseId).first();
  if(!owner)fail('not_found',404);
  const existing=()=>env.DB.prepare(`SELECT s.license_id,s.title,m.body,m.sender FROM support_tickets s
    JOIN support_messages m ON m.ticket_id=s.id AND m.ordinal=1 WHERE s.id=?`).bind(id).first();
  const matches=row=>row&&row.license_id===body.licenseId&&row.title===title&&row.body===content&&row.sender==='admin';
  let previous=await existing();
  if(previous){if(!matches(previous))fail('request_conflict',409);return {...await detail(env,id,actor,helpers,t),ticketId:id,duplicate:true};}
  await rate(env,'outbound:admin',60,60,t);
  const result=await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO support_tickets(id,license_id,type,title,status,version,operation_id,message_count,customer_read,admin_read,created_at,updated_at)
      SELECT ?,id,'question',?,'waiting_customer',1,?,1,0,1,?,? FROM licenses WHERE id=? AND status!='replaced'`)
      .bind(id,title,body.requestId,t,t,body.licenseId),
    env.DB.prepare(`INSERT OR IGNORE INTO support_messages(ticket_id,ordinal,sender,body,created_at)
      SELECT id,1,'admin',?,? FROM support_tickets WHERE id=? AND license_id=? AND operation_id=? AND title=?`)
      .bind(content,t,id,body.licenseId,body.requestId,title),
  ]);
  previous=await existing();
  if(!matches(previous))fail(previous?'request_conflict':'not_found',previous?409:404);
  if(changed(result[0]))await env.DB.prepare('INSERT INTO admin_events(action,license_id,created_at) VALUES(?,?,?)').bind('support-outbound',body.licenseId,t).run();
  return {...await detail(env,id,actor,helpers,t),ticketId:id,duplicate:!changed(result[0])};
}
async function ordinary(env,row,action,body,actor,t){
  const content=action==='messages'?text(body.body):null;
  if(action==='messages'&&row.status==='resolved')fail('ticket_resolved',409);
  if(action==='resolve'&&row.type==='reset'&&['pending','scheduled'].includes(row.decision_state))fail('reset_active',409);
  // Reserve room to decide and then withdraw a live reset request.
  const ceiling=row.type==='reset'&&['pending','scheduled'].includes(row.decision_state)?MAX_MESSAGES-2:MAX_MESSAGES;
  if(action==='messages'&&row.message_count>=ceiling)fail('message_limit',409);
  const op=crypto.randomUUID(),column=actor.role==='customer'?'customer_read':'admin_read',added=content?1:0;
  const status=action==='resolve'?'resolved':actor.role==='customer'?'waiting_support':'waiting_customer';
  const statements=[env.DB.prepare(`UPDATE support_tickets SET status=?,version=version+1,operation_id=?,updated_at=?,
    ${column}=message_count+?,message_count=message_count+? WHERE id=? AND license_id=? AND version=? AND ${liveLicense}`)
    .bind(status,op,t,added,added,row.id,row.license_id,row.version)];
  if(content)statements.push(messageStatement(env,row.id,row.message_count+1,actor.role,content,t,op));
  if(actor.role==='customer'&&supportEmailEnabled(env))statements.push(supportEmailStatement(env,
    {id:op,ticketId:row.id,event:action==='messages'?'reply':action,ticketType:row.type,note:row.note,content,t},ticketGuard,[row.id,op]));
  if(!changed((await env.DB.batch(statements))[0]))fail('ticket_changed',409);
  return {id:row.id,notificationId:op};
}

// A shared daily-state CAS coordinates support decisions with usage reports and
// direct administrator edits. No quota, lease, cumulative counter, expiry,
// status, binding, or device column is ever changed by these transactions.
async function resetAction(env,initial,action,body,actor,t){
  const expected=version(body),content=['reset','approve','decline'].includes(action)?text(body.body):null;
  const requested=action==='reset'?minute(body.resetTime):null;
  if(initial.type!=='reset'||initial.version!==expected)fail('ticket_changed',409);
  if(['approve','decline'].includes(action)&&actor.role!=='admin')fail('not_found',404);
  if(['reset','withdraw'].includes(action)&&actor.role!=='customer')fail('not_found',404);
  // Resubmission and replacement create new tickets too; the per-license
  // creation budget must not be bypassed by repeatedly withdrawing a request.
  if(action==='reset'&&initial.decision_state!=='pending')await rate(env,'create:'+initial.license_id,6,3600,t);
  for(let attempt=0;attempt<6;attempt++){
    const ticket=await owned(env,initial.id,actor);
    if(ticket.version!==expected)fail('ticket_changed',409);
    const row=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(ticket.license_id).first();
    if(!row||row.status==='replaced')fail('already_replaced',409);
    if(['reset','approve'].includes(action)&&quotaMode(row)!=='time')fail('reset_not_available',409);
    const period=dailyPeriod(row,t),state=ticket.decision_state;
    if(['approve','decline'].includes(action)&&state!=='pending')fail('ticket_changed',409);
    if(action==='withdraw'&&!['pending','scheduled'].includes(state))fail('ticket_changed',409);
    if(action==='reset'&&state==='superseded')fail('ticket_changed',409);
    if(state==='scheduled'&&(ticket.effective_at<=t||row.daily_pending_reset_minute!==ticket.requested_reset_minute||row.daily_reset_effective_at!==ticket.effective_at))fail('ticket_changed',409);
    if(action==='reset'){
      await resetConflict(env,row.id,ticket.id);
      if(requested===period.minute)fail('same_reset',409);
      if(state==='scheduled'&&requested===ticket.requested_reset_minute)fail('unchanged_scheduled',409);
      if(state!=='scheduled'&&period.pendingResetTime)fail('reset_schedule_exists',409);
    }
    if(action==='approve'){
      if(period.pendingResetTime)fail('reset_schedule_exists',409);
      if(ticket.requested_reset_minute===period.minute)fail('same_reset',409);
    }
    const replace=action==='reset'&&state!=='pending';
    const added=replace?(state==='scheduled'&&ticket.message_count<MAX_MESSAGES?1:0):
      action==='reset'?2:action==='withdraw'&&ticket.message_count>=MAX_MESSAGES?0:1;
    if(ticket.message_count+added>(action==='reset'&&state==='pending'?MAX_MESSAGES-2:MAX_MESSAGES))fail('message_limit',409);
    const stored=await env.DB.prepare('SELECT revision FROM license_daily_state WHERE license_id=?').bind(row.id).first();
    if(!stored)fail('service_not_configured',503);
    const op=crypto.randomUUID(),newId=replace?'TXS-'+crypto.randomUUID():ticket.id;
    const statements=[env.DB.prepare(`UPDATE license_daily_state SET revision=revision+1,operation_id=? WHERE license_id=? AND revision=?
      AND EXISTS(SELECT 1 FROM licenses WHERE id=? AND daily_settings_version=? AND status!='replaced')
      AND EXISTS(SELECT 1 FROM support_tickets WHERE id=? AND license_id=? AND version=? AND decision_state=?)
      ${replace?`AND NOT EXISTS(SELECT 1 FROM support_tickets WHERE license_id=? AND id!=? AND ${activeReset})`:''}`)
      .bind(op,row.id,stored.revision,row.id,row.daily_settings_version,ticket.id,row.id,expected,state,...(replace?[row.id,ticket.id]:[]))];
    const scheduling=action==='approve'||state==='scheduled'&&['reset','withdraw'].includes(action);
    if(scheduling)statements.push(env.DB.prepare(`UPDATE licenses SET daily_reset_minute=?,daily_pending_reset_minute=?,daily_reset_effective_at=?,
      daily_reset_anchor_at=?,daily_settings_version=daily_settings_version+1 WHERE id=? AND ${dailyGuard}`)
      .bind(period.minute,action==='approve'?ticket.requested_reset_minute:null,action==='approve'?period.end:null,period.start,row.id,row.id,op));
    if(replace){
      if(state==='scheduled'){
        statements.push(env.DB.prepare(`UPDATE support_tickets SET decision_state='superseded',status='resolved',superseded_by=?,version=version+1,
          operation_id=?,updated_at=?,customer_read=message_count+?,message_count=message_count+? WHERE id=? AND ${dailyGuard}`)
          .bind(newId,op,t,added,added,ticket.id,row.id,op));
        if(added)statements.push(messageStatement(env,ticket.id,ticket.message_count+1,'system',null,t,op,'replacedReset',{id:newId},dailyGuard,row.id));
      }
      statements.push(insertTicket(env,{id:newId,owner:row.id,type:'reset',title:null,requested,current:period.minute,t,op},dailyGuard,[row.id,op]));
      statements.push(messageStatement(env,newId,1,'customer',content,t,op,null,{},dailyGuard,row.id));
    }else{
      const nextState={approve:'scheduled',decline:'declined',withdraw:'withdrawn',reset:'pending'}[action];
      const status=action==='withdraw'?'resolved':action==='reset'?'waiting_support':'waiting_customer';
      const column=actor.role==='customer'?'customer_read':'admin_read';
      statements.push(env.DB.prepare(`UPDATE support_tickets SET decision_state=?,status=?,requested_reset_minute=?,effective_at=?,version=version+1,
        operation_id=?,updated_at=?,${column}=message_count+?,message_count=message_count+? WHERE id=? AND ${dailyGuard}`)
        .bind(nextState,status,action==='reset'?requested:ticket.requested_reset_minute,action==='approve'?period.end:ticket.effective_at,
          op,t,added,added,ticket.id,row.id,op));
      if(action==='withdraw'){if(added)statements.push(messageStatement(env,ticket.id,ticket.message_count+1,'system',null,t,op,'withdrewReset',{},dailyGuard,row.id));}
      else{
        statements.push(messageStatement(env,ticket.id,ticket.message_count+1,actor.role,content,t,op,null,{},dailyGuard,row.id));
        if(action==='reset')statements.push(messageStatement(env,ticket.id,ticket.message_count+2,'system',null,t,op,'changedReset',
          {from:resetText(ticket.requested_reset_minute),to:resetText(requested)},dailyGuard,row.id));
      }
    }
    statements.push(env.DB.prepare(`INSERT INTO admin_events(action,license_id,created_at) SELECT ?,?,? WHERE ${dailyGuard}`)
      .bind('support-'+action,row.id,t,row.id,op));
    if(actor.role==='customer'&&supportEmailEnabled(env))statements.push(supportEmailStatement(env,
      {id:op,ticketId:newId,event:replace?'resubmit':action,ticketType:'reset',note:row.note,content,t},dailyGuard,[row.id,op]));
    const result=await env.DB.batch(statements);
    if(changed(result[0]))return {id:newId,notificationId:op};
  }
  fail('support_busy',409);
}

export async function support(request,env,url,helpers,admin=false){
  origin(request,url);
  const t=now(),base=admin?'/admin/api/support':'/support/api';
  if(!admin&&url.pathname===base+'/session'&&request.method==='POST')return login(request,env,helpers,t);
  const actor=admin?{role:'admin'}:await authenticate(request,env,helpers,t);
  if(admin&&url.pathname===base+'/recipients'&&request.method==='GET')return helpers.json(await recipients(env,url,t));
  if(admin&&url.pathname===base+'/outbound'&&request.method==='POST'){
    const data=await helpers.body(request,16384),result=await outbound(env,data,actor,helpers,now());
    return helpers.json(result,result.duplicate?200:201);
  }
  if(!admin&&url.pathname===base+'/session'&&request.method==='DELETE'){
    await env.DB.prepare('DELETE FROM support_sessions WHERE id=? AND license_id=?').bind(actor.sessionId,actor.id).run();
    return helpers.json({ok:true});
  }
  await settle(env,actor.id,t);
  if(!admin&&url.pathname===base+'/profile'&&request.method==='GET')return helpers.json({ok:true,profile:await profile(env,actor.id,actor,helpers,t)});
  if(url.pathname===base+'/tickets'){
    if(request.method==='GET')return helpers.json(await list(env,url,actor,t));
    if(request.method==='POST'&&!admin){
      const body=await helpers.body(request,16384);
      // A slowly streamed body must not schedule against a period that ended
      // while the server was receiving it.
      const writeAt=now();if(actor.expiresAt<=writeAt)fail('invalid_session',401);
      await settle(env,actor.id,writeAt);
      await rate(env,'write:'+actor.id,30,60,writeAt);
      const {id,notificationId}=await create(env,body,actor,writeAt);
      helpers.notifyEmail?.(notificationId);
      return helpers.json(await detail(env,id,actor,helpers,writeAt),201);
    }
  }
  const path=url.pathname.slice(base.length),match=/^\/tickets\/(TXS-[a-f0-9-]{36})(?:\/(messages|resolve|reopen|reset|withdraw|approve|decline))?$/.exec(path);
  if(!match)fail('not_found',404);
  const [,id,action]=match;
  if(!action&&request.method==='GET')return helpers.json(await detail(env,id,actor,helpers,t));
  if(request.method!=='POST'||!action)fail('not_found',404);
  const initial=await owned(env,id,actor),body=await helpers.body(request,16384),writeAt=now();
  if(!admin&&actor.expiresAt<=writeAt)fail('invalid_session',401);
  await settle(env,initial.license_id,writeAt);
  const row=await owned(env,id,actor);
  await rate(env,'write:'+(admin?'admin':actor.id),admin?120:30,60,writeAt);
  const result=['messages','resolve','reopen'].includes(action)?await ordinary(env,row,action,body,actor,writeAt):
    await resetAction(env,row,action,body,actor,writeAt);
  if(!admin)helpers.notifyEmail?.(result.notificationId);
  return helpers.json(await detail(env,result.id,actor,helpers,writeAt));
}

export async function cleanupSupport(env,t){
  await env.DB.prepare('DELETE FROM support_sessions WHERE expires_at<=?').bind(t).run();
  await env.DB.prepare('DELETE FROM support_rate_limits WHERE started_at<?').bind(t-86400).run();
}
