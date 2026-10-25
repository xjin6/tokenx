const RECIPIENT='xjin6@outlook.com';
const ADMIN_URL='https://auth.tokenx.dns.army/admin#support';
const ENDPOINT='https://api.resend.com/emails';
const DAY_CAP=90,MONTH_CAP=2700,UNKNOWN_SECONDS=23*3600,LEASE_SECONDS=90;
const now=()=>Math.floor(Date.now()/1000);
const events={created:'客户提交新工单',reply:'客户回复工单',reset:'客户修改重置申请',resubmit:'客户重新提交重置申请',withdraw:'客户撤回重置申请',resolve:'客户标记工单已解决',reopen:'客户重新打开工单'};
const types={question:'问题咨询',feedback:'意见反馈',reset:'重置时间申请'};
const englishTypes={question:'Question',feedback:'Feedback',reset:'Reset Time Request'};
const englishEvents={created:'The customer submitted a new ticket.',reply:'The customer replied to the ticket.',reset:'The customer updated the reset time request.',resubmit:'The customer resubmitted the reset time request.',withdraw:'The customer withdrew the reset time request.',resolve:'The customer marked the ticket as resolved.',reopen:'The customer reopened the ticket.'};

export const supportEmailEnabled=env=>env.SUPPORT_EMAIL_ENABLED==='1';

// Administrative labels may contain pasted credentials; redact common formats.
// Customer message content is separately snapshotted verbatim as requested.
export function redactSupportEmailNote(value,env={}){
  let note=typeof value==='string'?value:'';
  for(const name of ['ADMIN_SECRET','LICENSE_SECRET','SESSION_SECRET','COPILOT_GITHUB_TOKEN','RESEND_API_KEY']){
    const secret=env[name];if(typeof secret==='string'&&secret.length>=8)note=note.split(secret).join('[已隐藏]');
  }
  return note.replace(/TX(?:[\s-]*[A-Z0-9]){20,}/gi,'[已隐藏激活码]')
    .replace(/(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk[-_][A-Za-z0-9_-]+|re_[A-Za-z0-9_-]+)/gi,'[已隐藏密钥]')
    .replace(/(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,}){1,2}/g,'[已隐藏会话]')
    .replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,200);
}

export function supportEmailStatement(env,{id,ticketId,event,ticketType,note,content,t},guard,guardArgs){
  const label=redactSupportEmailNote(note,env).replace(/\[已隐藏(?:激活码|密钥|会话)?\]/g,'[redacted]');
  return env.DB.prepare(`INSERT INTO support_email_outbox(id,ticket_id,event,ticket_type,customer_note,message_content,created_at,next_attempt_at,template_version)
    SELECT ?,?,?,?,?,?,?,?,2 WHERE ${guard}`)
    .bind(id,ticketId,event,ticketType,label,content??englishEvents[event],t,t,...guardArgs);
}

function sender(env){
  const from=typeof env.SUPPORT_EMAIL_FROM==='string'?env.SUPPORT_EMAIL_FROM.trim():'';
  // Production only accepts a bare address on the operator's verified domain.
  // The Resend onboarding sender belongs solely in a separate manual test.
  if(!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(from))return null;
  if(/@(?:[^@]*\.)?resend\.dev$/i.test(from))return null;
  return from;
}

function escapeHtml(value){return String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));}

function mail(row,from){
  if(row.template_version===2){
    const fields=[['Type',englishTypes[row.ticket_type]],['Customer',row.customer_note||'Not provided'],
      ['Content',row.message_content],['Ticket',row.ticket_id],
      ['Time',new Date((row.created_at+8*3600)*1000).toISOString().slice(0,19).replace('T',' ')+' (Beijing time, UTC+8)']];
    const text=fields.map(([label,value])=>label+':'+(label==='Content'?'\n':' ')+value).join('\n\n')+'\n\nOpen Support Inbox: '+ADMIN_URL;
    const html='<html lang="en"><body><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#222;overflow-wrap:anywhere">'+
      fields.map(([label,value])=>'<p style="margin:0 0 20px"><strong>'+label+':</strong>'+(label==='Content'?'<br>':' ')+escapeHtml(value).replace(/\r\n|\r|\n/g,'<br>')+'</p>').join('')+
      '<p style="margin:0"><a href="'+ADMIN_URL+'">Open Support Inbox</a></p></div></body></html>';
    return {from,to:[RECIPIENT],subject:'Customer Support · '+englishTypes[row.ticket_type],text,html};
  }
  const event=events[row.event];
  if(row.message_content!==null&&row.message_content!==undefined){
    return {from,to:[RECIPIENT],subject:'[TokenX] '+event+' · '+types[row.ticket_type],text:[
      '类型：'+types[row.ticket_type],
      '客户：'+(row.customer_note||'未填写'),
      '内容：\n'+row.message_content,
      '工单：'+row.ticket_id,
      '时间：'+new Date((row.created_at+8*3600)*1000).toISOString().slice(0,19).replace('T',' ')+'（北京时间 UTC+8）',
      '打开后台查看：'+ADMIN_URL
    ].join('\n\n')};
  }
  // Do not change payloads already attempted with the old idempotency key.
  return {from,to:[RECIPIENT],subject:'[TokenX] '+event+' · '+types[row.ticket_type],text:[event,'提交类型：'+types[row.ticket_type],'工单：'+row.ticket_id,
    '客户备注：'+(row.customer_note||'未填写'),'时间（北京时间 UTC+8）：'+new Date((row.created_at+8*3600)*1000).toISOString().slice(0,19).replace('T',' '),
    '', '打开后台查看：'+ADMIN_URL].join('\n')};
}

function period(t){
  const d=new Date(t*1000),iso=d.toISOString();
  return {day:iso.slice(0,10),month:iso.slice(0,7),nextDay:Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+1)/1000,
    nextMonth:Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)/1000};
}

function backoff(attempts){return [300,900,3600,10800,21600][Math.min(Math.max(attempts-1,0),4)];}
function retryAfter(response,t){
  const raw=response.headers.get('Retry-After');if(!raw)return 0;
  const seconds=/^\d+$/.test(raw)?Number(raw):(Date.parse(raw)/1000-t);
  return Number.isFinite(seconds)?Math.max(0,Math.min(seconds,21600)):0;
}

async function acceptedId(response){
  if(!response.body)return null;
  const reader=response.body.getReader(),chunks=[];let length=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      length+=value.byteLength;if(length>8192){await reader.cancel();return null;}chunks.push(value);
    }
    const bytes=new Uint8Array(length);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    return typeof result?.id==='string'&&result.id.trim()&&result.id.length<=200?result.id.trim():null;
  }catch{return null;}finally{reader.releaseLock();}
}

async function attempt(env,row,from){
  const t=now(),lease=crypto.randomUUID();
  const claimed=await env.DB.prepare(`UPDATE support_email_outbox SET lease_token=?,lease_until=?
    WHERE id=? AND state='pending' AND next_attempt_at<=? AND lease_until<=?
      AND (uncertain_since IS NULL OR uncertain_since>?)`)
    .bind(lease,t+LEASE_SECONDS,row.id,t,t,t-UNKNOWN_SECONDS).run();
  if(claimed.meta.changes!==1)return;
  row=await env.DB.prepare('SELECT * FROM support_email_outbox WHERE id=? AND lease_token=?').bind(row.id,lease).first();
  if(!row)return;
  const p=period(now());
  const reserved=await env.DB.prepare(`UPDATE support_email_budget SET day_key=?,
    day_attempts=CASE WHEN day_key=? THEN day_attempts+1 ELSE 1 END,month_key=?,
    month_attempts=CASE WHEN month_key=? THEN month_attempts+1 ELSE 1 END
    WHERE id=1 AND day_key<=? AND month_key<=?
      AND (day_key!=? OR day_attempts<?) AND (month_key!=? OR month_attempts<?)
      AND EXISTS(SELECT 1 FROM support_email_outbox WHERE id=? AND lease_token=?)`)
    .bind(p.day,p.day,p.month,p.month,p.day,p.month,p.day,DAY_CAP,p.month,MONTH_CAP,row.id,lease).run();
  if(reserved.meta.changes!==1){
    const budget=await env.DB.prepare('SELECT * FROM support_email_budget WHERE id=1').first();
    const next=budget?.month_key===p.month&&budget.month_attempts>=MONTH_CAP?p.nextMonth:
      budget?.day_key===p.day&&budget.day_attempts>=DAY_CAP?p.nextDay:now()+300;
    await env.DB.prepare(`UPDATE support_email_outbox SET lease_token=NULL,lease_until=0,next_attempt_at=?,last_error='budget_exhausted'
      WHERE id=? AND lease_token=?`).bind(next,row.id,lease).run();
    return;
  }
  // Persist uncertainty before network I/O: a terminated invocation must not
  // retry an ambiguous send after Resend's 24-hour idempotency window expires.
  const attemptAt=now();
  const started=await env.DB.prepare(`UPDATE support_email_outbox SET attempts=attempts+1,
    first_attempt_at=COALESCE(first_attempt_at,?),uncertain_since=COALESCE(uncertain_since,?),from_address=COALESCE(from_address,?)
    WHERE id=? AND lease_token=?`).bind(attemptAt,attemptAt,from,row.id,lease).run();
  if(started.meta.changes!==1)return;
  const sendAt=now(),sendPeriod=period(sendAt);
  if(sendPeriod.day!==p.day||sendPeriod.month!==p.month){
    // A reservation made just before midnight cannot fund a send in the next
    // window. Keep the conservative old-window count, but defer this attempt.
    await env.DB.prepare(`UPDATE support_email_outbox SET attempts=attempts-1,first_attempt_at=?,uncertain_since=?,
      from_address=?,lease_token=NULL,lease_until=0,next_attempt_at=?,last_error='budget_period_changed'
      WHERE id=? AND lease_token=?`).bind(row.first_attempt_at,row.uncertain_since,row.from_address,sendAt,row.id,lease).run();return;
  }
  if(row.uncertain_since!==null&&row.uncertain_since<=sendAt-UNKNOWN_SECONDS){
    await env.DB.prepare(`UPDATE support_email_outbox SET state='needs_review',lease_token=NULL,lease_until=0,
      last_error='acceptance_unknown' WHERE id=? AND lease_token=?`).bind(row.id,lease).run();return;
  }
  let response;
  try{
    // workerd supports manual/follow, not redirect:error. Never follow a
    // redirect carrying the provider authorization header.
    response=await fetch(ENDPOINT,{method:'POST',redirect:'manual',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json',
      'Idempotency-Key':'tokenx-support/'+row.id},body:JSON.stringify(mail(row,row.from_address||from)),signal:AbortSignal.timeout(8000)});
  }catch{
    await failed(env,row,lease,attemptAt,'network_error',false,backoff(row.attempts+1));return;
  }
  if(response.ok){
    // Read at most 8 KiB and retain only the provider ID. An invalid success
    // response is ambiguous, and must retry with the same idempotency key.
    const providerId=await acceptedId(response);
    if(!providerId){await failed(env,row,lease,attemptAt,'provider_invalid_response',false,backoff(row.attempts+1));return;}
    await env.DB.prepare(`UPDATE support_email_outbox SET state='sent',sent_at=?,provider_id=?,uncertain_since=NULL,
      lease_token=NULL,lease_until=0,last_error=NULL WHERE id=? AND lease_token=?`).bind(now(),providerId,row.id,lease).run();
    return;
  }
  // Error bodies may contain sensitive diagnostics: do not read or log them.
  if(response.body)await response.body.cancel().catch(()=>{});
  if(response.status===409){
    await env.DB.prepare(`UPDATE support_email_outbox SET state='needs_review',lease_token=NULL,lease_until=0,
      last_error='idempotency_conflict' WHERE id=? AND lease_token=?`).bind(row.id,lease).run();return;
  }
  const definitive=response.status>=400&&response.status<500;
  const error=response.status>=300&&response.status<400?'provider_redirect':response.status===429?'provider_rate_limit':definitive?'provider_rejected':'provider_unavailable';
  const delay=Math.max(definitive&&response.status!==429?21600:backoff(row.attempts+1),retryAfter(response,attemptAt));
  await failed(env,row,lease,attemptAt,error,definitive,delay);
}

async function failed(env,row,lease,t,error,definitive,delay){
  // A later definite rejection cannot erase an earlier ambiguous acceptance.
  const uncertain=definitive?row.uncertain_since:(row.uncertain_since??t);
  const next=uncertain===null?t+delay:Math.min(t+delay,uncertain+UNKNOWN_SECONDS);
  await env.DB.prepare(`UPDATE support_email_outbox SET lease_token=NULL,lease_until=0,next_attempt_at=?,
    uncertain_since=?,last_error=? WHERE id=? AND lease_token=?`).bind(next,uncertain,error,row.id,lease).run();
}

export async function flushSupportEmail(env,eventId=null){
  if(!supportEmailEnabled(env))return;
  const t=now();
  await env.DB.prepare(`UPDATE support_email_outbox SET state='needs_review',lease_token=NULL,lease_until=0,last_error='acceptance_unknown'
    WHERE id IN (SELECT id FROM support_email_outbox WHERE state='pending' AND uncertain_since<=? AND lease_until<=? LIMIT 50)`)
    .bind(t-UNKNOWN_SECONDS,t).run();
  const from=sender(env);
  if(!from||typeof env.RESEND_API_KEY!=='string'||!env.RESEND_API_KEY.trim())return;
  const rows=await env.DB.prepare(`SELECT * FROM support_email_outbox WHERE state='pending' AND next_attempt_at<=? AND lease_until<=?
    ${eventId?'AND id=?':''} ORDER BY next_attempt_at,id LIMIT ?`).bind(t,t,...(eventId?[eventId]:[]),eventId?1:3).all();
  for(const row of rows.results){
    try{await attempt(env,row,from);}catch{console.error(JSON.stringify({event:'support_email_error',category:'storage',notificationId:row.id}));}
  }
}

export function scheduleSupportEmail(env,ctx,eventId){
  if(!supportEmailEnabled(env)||!ctx?.waitUntil)return;
  try{ctx.waitUntil(flushSupportEmail(env,eventId).catch(()=>{console.error(JSON.stringify({event:'support_email_error',category:'background'}));}));}
  catch{console.error(JSON.stringify({event:'support_email_error',category:'schedule'}));}
}

export async function cleanupSupportEmail(env,t){
  await env.DB.prepare("DELETE FROM support_email_outbox WHERE state='sent' AND sent_at<?").bind(t-30*86400).run();
}
