import {loadCreditRates,resolveCreditRate} from './credit-rates.js';
// One authoritative quota policy per activation code. Amounts are stored as
// integer microcredits, separately from connected-time history.
export class QuotaError extends Error {constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const fail=(code,status)=>{throw new QuotaError(code,status);};
const DAY=86400,OFFSET=8*3600;
export const resetText=minute=>String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
export function dailySettings(body){
  // Daily credit allowances were never released. Reject that obsolete field
  // rather than accidentally interpreting a conflicting cap or resetting it.
  if(Object.hasOwn(body,'dailyCreditLimit'))fail('invalid_credit_limit');
  const minutes=body.dailyLimit??null,credits=body.creditLimit??null,reset=body.resetTime??'00:00';
  const mode=body.quotaMode??(credits!==null?'credits':minutes!==null?'time':'none');
  if(!['none','time','credits'].includes(mode)||minutes!==null&&credits!==null
    ||mode==='none'&&(minutes!==null||credits!==null)||mode==='time'&&minutes===null||mode==='credits'&&credits===null)fail('invalid_quota_mode');
  if(credits!==null&&(typeof credits!=='number'||!Number.isFinite(credits)||credits<=0||credits>1000000
    ||Math.abs(credits*100-Math.round(credits*100))>1e-7))fail('invalid_credit_limit');
  if(minutes!==null&&(!Number.isSafeInteger(minutes)||minutes<1||minutes>1440))fail('invalid_daily_limit');
  if(typeof reset!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(reset))fail('invalid_reset_time');
  return {limit:minutes===null?null:minutes*60,creditLimit:credits===null?null:Math.round(credits*1000000),
    minute:mode==='time'?Number(reset.slice(0,2))*60+Number(reset.slice(3)):null};
}
export function dailyPeriod(row,t){
  const pending=row.daily_pending_reset_minute;
  const effective=row.daily_reset_effective_at;
  const applied=pending!==null&&pending!==undefined&&effective!==null&&effective!==undefined&&t>=effective;
  const minute=applied?pending:row.daily_reset_minute??0;
  let start=Math.floor((t+OFFSET-minute*60)/DAY)*DAY-OFFSET+minute*60;
  // Preserve the short transition period even if an admin edits its settings.
  if(row.daily_reset_anchor_at!==null&&row.daily_reset_anchor_at!==undefined&&t>=row.daily_reset_anchor_at)
    start=Math.max(start,row.daily_reset_anchor_at);
  // A changed reset time starts at the old boundary, then adopts the new clock.
  if(applied)start=Math.max(start,effective);
  const end=Math.floor((start+OFFSET-minute*60)/DAY+1)*DAY-OFFSET+minute*60;
  return {start,end,minute,pendingResetTime:!applied&&pending!==null&&pending!==undefined?resetText(pending):null};
}

export async function creditModelPriced(model,env){return resolveCreditRate(model,await loadCreditRates(env))!==null;}
export const quotaMode=row=>row.credit_limit_microcredits!=null?'credits':row.daily_limit_seconds!=null?'time':'none';
export function quotaView(row,record,t){
  const period=dailyPeriod(row,t),mode=quotaMode(row),creditLimit=row.credit_limit_microcredits??null;
  const used=record?.microcredits||0,unpriced=record?.unpriced_requests||0;
  const lifetime=mode==='credits';
  return {mode,scope:lifetime?'lifetime':mode==='time'?'daily':'none',settingsVersion:row.daily_settings_version||0,revision:(record?.priced_requests||0)+unpriced+(record?.reconciliation_revision||0),
    periodStart:lifetime?null:period.start,periodEnd:lifetime?null:period.end,resetTime:lifetime?null:resetText(period.minute),pendingResetTime:lifetime?null:period.pendingResetTime,nextResetAt:lifetime?null:period.end,
    creditLimit:creditLimit===null?null:creditLimit/1000000,usedCredits:used/1000000,
    remainingCredits:creditLimit===null?null:Math.max(0,creditLimit-used)/1000000,
    exhausted:mode==='credits'&&used>=creditLimit,accountingBlocked:mode==='credits'&&unpriced>0,
    // Late telemetry may settle after subscription expiry. Return a valid
    // already-expired permission snapshot so its ACK can clear the queue.
    unpricedRequests:unpriced,incompleteRequests:record?.incomplete_requests||0,validUntil:Math.max(t,Math.min(t+60,lifetime?Infinity:period.end,row.expires_at??Infinity))};
}
export async function quotaSnapshot(env,row,t){
  const record=await env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(row.id).first();
  return quotaView(row,record,t);
}
export async function quotaSummaries(env,rows,t){
  const byId=new Map();
  for(let offset=0;offset<rows.length;offset+=90){
    const ids=rows.slice(offset,offset+90).map(row=>row.id);
    const records=await env.DB.prepare(`SELECT * FROM license_credit_totals WHERE license_id IN (${ids.map(()=>'?').join(',')})`).bind(...ids).all();
    for(const record of records.results)byId.set(record.license_id,record);
  }
  return rows.map(row=>({...row,quota_mode:quotaMode(row),credit_limit:row.credit_limit_microcredits==null?null:row.credit_limit_microcredits/1000000,
    quota:quotaView(row,byId.get(row.id),t)}));
}
