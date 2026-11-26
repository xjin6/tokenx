import {resetText,dailyPeriod,quotaMode,quotaSnapshot,quotaSummaries,creditModelPriced} from './quota-policy.js';
import {checkUsageServices,serviceSnapshot} from './license-services.js';
// Server-authorized connected time. Finite limits reserve at most sixty seconds;
// unlimited accounts retain a five-minute cadence to control database costs.
// A received stop refunds the unused part. A missing stop cannot grant free time
// on restart and never bills the subsequent offline interval.
export class DailyError extends Error {
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const fail=(code,status)=>{throw new DailyError(code,status);};
const DAY=86400,OFFSET=8*3600,LIMITED_LEASE=60,UNLIMITED_LEASE=300;
export {resetText,dailySettings,dailyPeriod} from './quota-policy.js';
const stateValue=stored=>JSON.parse(stored?.state_json||'{}');
function refundable(state,t){return state.active?Math.max(0,(state.leaseUntil||0)-t):0;}
function deviceStates(state,row){return state.devices|| (state.runId&&row.device_hash?{[row.device_hash]:state}:{});}
function unusedFor(state,row,t,period){return Object.values(deviceStates(state,row)).reduce((sum,value)=>sum+(period===undefined||value.periodStart===period?refundable(value,t):0),0);}
function snapshot(row,state,record,total,t,deviceHash){
  const period=dailyPeriod(row,t),unused=unusedFor(state,row,t);
  const used=Math.max(0,(record?.used_seconds||0)-unusedFor(state,row,t,period.start));
  const limit=row.daily_limit_seconds??null;
  const remaining=limit===null?null:Math.max(0,limit-used);
  return {tracked:!!record,limitSeconds:limit,usedSeconds:used,remainingSeconds:remaining,
    totalSeconds:Math.max(0,total-unused),resetTime:resetText(period.minute),pendingResetTime:period.pendingResetTime,
    nextResetAt:period.end,periodStart:period.start,periodEnd:period.end,quotaExhausted:remaining===0,
    active:Object.entries(deviceStates(state,row)).some(([hash,value])=>(!deviceHash||hash===deviceHash)&&value.active&&value.leaseUntil>t&&value.bindingVersion===row.binding_version&&row.status==='active'&&(row.expires_at===null||row.expires_at>t)),
    timezone:'Asia/Shanghai'};
}
async function context(env,row,t,deviceHash){
  const period=dailyPeriod(row,t);
  // Read revision and counters in ONE SQLite snapshot. Independent reads could
  // pair a new revision with an old counter and incorrectly pass the CAS.
  const stored=await env.DB.prepare(`SELECT s.*,p.period_start AS recorded_period_start,p.used_seconds,u.total_seconds
    FROM license_daily_state s
    LEFT JOIN license_daily_periods p ON p.license_id=s.license_id AND p.period_start=?
    LEFT JOIN license_usage u ON u.license_id=s.license_id WHERE s.license_id=?`).bind(period.start,row.id).first();
  if(!stored)fail('service_not_configured',503);
  const record=stored.recorded_period_start===null?null:{used_seconds:stored.used_seconds};
  const allState={devices:deviceStates(stateValue(stored),row)};
  return {stored,allState,state:allState.devices[deviceHash||row.device_hash]||{},deviceHash,period,record,total:stored.total_seconds||0};
}
async function response(env,row,ctx,t,runId){
  const usage=snapshot(row,ctx.allState,ctx.record,ctx.total,t,ctx.deviceHash);
  const deadline=usage.active&&(!runId||runId===ctx.state.runId)?ctx.state.leaseUntil:null;
  const limited=usage.limitSeconds!==null||quotaMode(row)==='credits';
  const interval=limited?50:290,grace=limited?5:10;
  return {ok:true,usageProtocol:2,creditQuotaProtocol:2,...serviceSnapshot(row,row.serviceProtocol??1),serverTime:t,licenseExpiresAt:row.expires_at,quota:await quotaSnapshot(env,row,t),usage,quotaExhausted:usage.quotaExhausted,
    usageLeaseExpiresAt:deadline,reportAfter:deadline?Math.max(1,Math.min(interval,deadline-t-grace)):interval};
}
export async function dailySnapshot(env,row,t,deviceHash){return response(env,row,await context(env,row,t,deviceHash),t);}

export async function dailySummaries(env,rows,t){
  if(!rows.length)return [];
  // Stay below D1's parameter ceiling even for a full 100-license page.
  const chunks=[];for(let offset=0;offset<rows.length;offset+=90)chunks.push(rows.slice(offset,offset+90));
  const fetched=await Promise.all(chunks.map(async chunk=>{
    const placeholders=chunk.map(()=>'?').join(','),ids=chunk.map(row=>row.id);
    return Promise.all([
      env.DB.prepare(`SELECT * FROM license_daily_state WHERE license_id IN (${placeholders})`).bind(...ids).all(),
      env.DB.prepare(`SELECT * FROM license_daily_periods WHERE license_id IN (${placeholders}) AND period_end>?`).bind(...ids,t).all()
    ]);
  }));
  const states={results:fetched.flatMap(([states])=>states.results)},periods={results:fetched.flatMap(([,periods])=>periods.results)};
  const byId=new Map(states.results.map(row=>[row.license_id,stateValue(row)]));
  const byPeriod=new Map(periods.results.map(row=>[row.license_id+':'+row.period_start,row]));
  return quotaSummaries(env,rows.map(row=>{
    const period=dailyPeriod(row,t),state=byId.get(row.id)||{};
    const usage=snapshot(row,state,byPeriod.get(row.id+':'+period.start),row.usage_seconds||0,t);
    return {...row,daily_limit_minutes:row.daily_limit_seconds===null?null:row.daily_limit_seconds/60,
      daily_reset_time:usage.resetTime,daily_pending_reset_time:usage.pendingResetTime,usage,
      usage_seconds:usage.totalSeconds,usage_online:Object.keys(deviceStates(state,row)).length?(usage.active?1:0):row.usage_online};
  }),t);
}
export async function dailyHistory(env,row,days,t,deviceHash){
  if(![7,30].includes(days))fail('invalid_days');
  const ctx=await context(env,row,t,deviceHash),out=await response(env,row,ctx,t);
  const records=await env.DB.prepare(`SELECT * FROM license_daily_periods
    WHERE license_id=? AND period_end>? ORDER BY period_start DESC LIMIT 1001`).bind(row.id,t-days*DAY).all();
  out.historyTruncated=records.results.length>1000;
  if(out.historyTruncated)records.results.length=1000;
  out.history=records.results.map(record=>({periodStart:record.period_start,periodEnd:record.period_end,
    date:new Date((record.period_start+OFFSET)*1000).toISOString().slice(0,10),
    usedSeconds:Math.max(0,record.used_seconds-unusedFor(ctx.allState,row,t,record.period_start)),
    limitSeconds:record.limit_seconds,tracked:true}));
  return out;
}

function guardStatement(env,row,ctx,next,op,t,authorized=true){
  return env.DB.prepare(`UPDATE license_daily_state SET state_json=?,revision=revision+1,operation_id=?
    WHERE license_id=? AND revision=? AND EXISTS(SELECT 1 FROM licenses WHERE id=?
      AND daily_settings_version=? AND services_version=? ${authorized?"AND status='active' AND binding_version=? AND (expires_at IS NULL OR expires_at>?) AND EXISTS(SELECT 1 FROM license_devices WHERE license_id=licenses.id AND device_hash=?)":''})`)
    .bind(JSON.stringify(next),op,row.id,ctx.stored.revision,row.id,row.daily_settings_version,row.services_version,
      ...(authorized?[row.binding_version,t,ctx.deviceHash]:[]));
}
const operationGuard='EXISTS(SELECT 1 FROM license_daily_state WHERE license_id=? AND operation_id=?)';
function periodStatement(env,row,period,used,t,op){
  return env.DB.prepare(`INSERT INTO license_daily_periods
    (license_id,period_start,period_end,reset_minute,limit_seconds,used_seconds,first_reported_at,last_reported_at)
    SELECT ?,?,?,?,?,?,?,? WHERE ${operationGuard}
    ON CONFLICT(license_id,period_start) DO UPDATE SET
      used_seconds=excluded.used_seconds,
      limit_seconds=excluded.limit_seconds,last_reported_at=excluded.last_reported_at`)
    .bind(row.id,period.start,period.end,period.minute,row.daily_limit_seconds??null,used,t,t,row.id,op);
}
function authorized(row,version,t){
  if(!row)fail('invalid_code',401);
  if(row.status!=='active')fail('license_disabled',403);
  if(row.expires_at!==null&&row.expires_at<=t)fail('license_expired',403);
  if(row.binding_version!==version)fail('device_mismatch',403);
}
export async function dailyReport(env,identity,report,t){
  for(let attempt=0;attempt<6;attempt++){
    const row=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(identity.id).first();
    authorized(row,identity.binding_version,t);
    row.serviceProtocol=identity.serviceProtocol??1;
    checkUsageServices(row,identity.serviceProtocol,report);
    if(!await env.DB.prepare('SELECT device_hash FROM license_devices WHERE license_id=? AND device_hash=?').bind(row.id,identity.device_hash).first())fail('device_mismatch',403);
    const ctx=await context(env,row,t,identity.device_hash);
    if(quotaMode(row)==='credits'&&report.event!=='stop'){
      if(report.creditQuotaProtocol!==2)fail('authorization_changed',403);
      if(report.model!==undefined&&!(await creditModelPriced(report.model,env)))fail('model_pricing_unavailable',403);
    }
    if(report.event==='status'){
      const out=await (report.days?dailyHistory(env,row,report.days,t,identity.device_hash):response(env,row,ctx,t));
      if(report.service!==undefined){
        const confirmed=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(row.id).first();
        authorized(confirmed,identity.binding_version,t);
        checkUsageServices(confirmed,identity.serviceProtocol,report);
        if(confirmed.services_version!==row.services_version||confirmed.daily_settings_version!==row.daily_settings_version)continue;
      }
      return out;
    }
    const same=ctx.state.runId===report.runId&&ctx.state.bindingVersion===row.binding_version;
    // The current run's sequence is already committed with its reservation.
    // Keep the run registry for starts/stops, avoiding one read and one write on
    // each heartbeat while retaining replay protection for all prior run IDs.
    const run=same?{sequence:ctx.state.sequence,binding_version:ctx.state.bindingVersion}:
      await env.DB.prepare('SELECT * FROM license_daily_runs WHERE license_id=? AND run_id=?').bind(row.id,report.runId).first();
    if(run?.device_hash&&run.device_hash!==identity.device_hash)fail('usage_run_closed',409);
    if(run&&run.binding_version===row.binding_version&&report.sequence<=run.sequence)return {...await response(env,row,ctx,t,report.runId),duplicate:true};
    if(report.event==='start'){
      if(run||report.sequence!==1)fail('usage_run_closed',409);
    }else if(!same||ctx.state.closed||!run)fail('usage_run_closed',409);
    // Only the matching run may release its reservation. A new run cannot know
    // whether the old process still holds a valid lease, so an abandoned lease
    // stays charged (at most its granted lease). This also prevents restart loops
    // from granting overlapping leases and then refunding all of them.
    const refund=same?refundable(ctx.state,t):0;
    const currentRefund=ctx.state.periodStart===ctx.period.start?refund:0;
    const used=Math.max(0,(ctx.record?.used_seconds||0)-currentRefund);
    const creditMode=quotaMode(row)==='credits',creditQuota=creditMode?await quotaSnapshot(env,row,t):null;
    const lease=row.daily_limit_seconds===null&&!creditMode?UNLIMITED_LEASE:LIMITED_LEASE;
    const capacity=row.daily_limit_seconds===null?lease:Math.max(0,row.daily_limit_seconds-used);
    const duration=report.event==='stop'||creditQuota&&(creditQuota.exhausted||creditQuota.accountingBlocked)?0:Math.max(0,Math.min(lease,capacity,ctx.period.end-t,(row.expires_at??Infinity)-t));
    const next={runId:report.runId,sequence:report.sequence,bindingVersion:row.binding_version,
      periodStart:ctx.period.start,leaseStart:t,leaseUntil:t+duration,active:duration>0,closed:report.event==='stop'};
    const op=crypto.randomUUID(),delta=duration-refund;
    const allNext={devices:{...ctx.allState.devices,[identity.device_hash]:next}};
    const statements=[guardStatement(env,row,ctx,allNext,op,t),periodStatement(env,row,ctx.period,used+duration,t,op)];
    if(refund>currentRefund){
      statements.push(env.DB.prepare(`UPDATE license_daily_periods SET used_seconds=MAX(0,used_seconds-?)
        WHERE license_id=? AND period_start=? AND ${operationGuard}`).bind(refund-currentRefund,row.id,ctx.state.periodStart,row.id,op));
    }
    statements.push(env.DB.prepare(`INSERT INTO license_usage
      (license_id,total_seconds,last_seen_at,active,run_id,sequence,sent_at,binding_version)
      SELECT ?,?,?,?,?,?,?,? WHERE ${operationGuard}
      ON CONFLICT(license_id) DO UPDATE SET total_seconds=MAX(0,license_usage.total_seconds+excluded.total_seconds),
        last_seen_at=excluded.last_seen_at,active=excluded.active,run_id=excluded.run_id,sequence=excluded.sequence,
        sent_at=excluded.sent_at,binding_version=excluded.binding_version`)
      .bind(row.id,delta,t,next.active?1:0,report.runId,report.sequence,t,row.binding_version,row.id,op));
    if(report.event!=='heartbeat')statements.push(env.DB.prepare(`INSERT INTO license_daily_runs(license_id,run_id,binding_version,sequence,updated_at,device_hash)
      SELECT ?,?,?,?,?,? WHERE ${operationGuard}
      ON CONFLICT(license_id,run_id) DO UPDATE SET sequence=excluded.sequence,updated_at=excluded.updated_at`)
      .bind(row.id,report.runId,row.binding_version,report.sequence,t,identity.device_hash,row.id,op));
    const results=await env.DB.batch(statements);
    if(results[0].meta.changes!==1)continue;
    return response(env,row,{...ctx,state:next,allState:allNext,record:{used_seconds:used+duration},total:ctx.total+delta},t,report.runId);
  }
  fail('usage_busy',409);
}

export async function setDailyLimit(env,id,settings,t){
  for(let attempt=0;attempt<6;attempt++){
    const row=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(id).first();
    if(!row)fail('not_found',404);
    if(row.status==='replaced')fail('already_replaced',409);
    const ctx=await context(env,row,t),op=crypto.randomUUID();
    const editSchedule=settings.minute!==null&&settings.minute!==undefined;
    const changed=editSchedule&&settings.minute!==ctx.period.minute;
    const nextRow={...row,daily_limit_seconds:settings.limit,credit_limit_microcredits:settings.creditLimit??null,
      daily_reset_minute:editSchedule?ctx.period.minute:row.daily_reset_minute,
      daily_pending_reset_minute:editSchedule?(changed?settings.minute:null):row.daily_pending_reset_minute,
      daily_reset_effective_at:editSchedule?(changed?ctx.period.end:null):row.daily_reset_effective_at,
      daily_reset_anchor_at:editSchedule?ctx.period.start:row.daily_reset_anchor_at,
      daily_settings_version:row.daily_settings_version+1};
    // Record support approvals at the same instant a direct admin edit changes
    // their schedule. Lazy reads after the old boundary cannot reconstruct
    // whether a cancelled approval ever took effect.
    const supportChanged=`license_id=? AND decision_state='scheduled'
      AND (effective_at<=? OR requested_reset_minute IS NOT ? OR effective_at IS NOT ?) AND ${operationGuard}`;
    const supportArgs=[id,t,nextRow.daily_pending_reset_minute,nextRow.daily_reset_effective_at,id,op];
    const results=await env.DB.batch([
      guardStatement(env,row,ctx,ctx.allState,op,t,false),
      env.DB.prepare(`INSERT INTO support_messages(ticket_id,ordinal,sender,event_key,event_values,created_at)
        SELECT id,message_count+1,'system',CASE WHEN effective_at<=? THEN 'appliedReset' ELSE 'resetSettingsChanged' END,
          CASE WHEN effective_at<=? THEN json_object('effective',effective_at*1000) ELSE '{}' END,?
        FROM support_tickets WHERE ${supportChanged} AND message_count<500`).bind(t,t,t,...supportArgs),
      env.DB.prepare(`UPDATE support_tickets SET decision_state=CASE WHEN effective_at<=? THEN 'applied' ELSE 'superseded' END,
        version=version+1,operation_id=?,updated_at=?,message_count=MIN(500,message_count+1) WHERE ${supportChanged}`)
        .bind(t,op,t,...supportArgs),
      env.DB.prepare(`UPDATE licenses SET daily_limit_seconds=?,credit_limit_microcredits=?,daily_reset_minute=?,daily_pending_reset_minute=?,
        daily_reset_effective_at=?,daily_reset_anchor_at=?,daily_settings_version=daily_settings_version+1 WHERE id=? AND ${operationGuard}`)
        .bind(settings.limit,settings.creditLimit??null,nextRow.daily_reset_minute,nextRow.daily_pending_reset_minute,nextRow.daily_reset_effective_at,nextRow.daily_reset_anchor_at,id,id,op),
      env.DB.prepare(`UPDATE license_daily_periods SET limit_seconds=? WHERE license_id=? AND period_start=? AND ${operationGuard}`)
        .bind(settings.limit,id,ctx.period.start,id,op)
    ]);
    if(results[0].meta.changes===1)return response(env,nextRow,ctx,t);
  }
  fail('usage_busy',409);
}
