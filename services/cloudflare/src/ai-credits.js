import {bundledCreditRates,loadCreditRates,resolveCreditRate} from './credit-rates.js';
import {quotaSnapshot,quotaView} from './quota-policy.js';

// These are estimates from client-reported counters, never GitHub's invoice.
// No prompts, responses, raw activation codes or upstream credentials are kept.
export class CreditError extends Error {
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const fail=(code,status)=>{throw new CreditError(code,status);};
const DAY=86400,OFFSET=8*3600,MAX_TOKEN_COUNT=100000000;
const FIELDS=['microcredits','priced_requests','unpriced_requests','incomplete_requests','provisional_requests','provisional_microcredits',
  'input_tokens','output_tokens','cached_input_tokens','cache_write_tokens'];
const TOKEN_FIELDS=['inputTokens','outputTokens','cachedInputTokens','cacheWriteTokens'];
const IMAGE_FIELDS=['imageInputTokens','cachedImageInputTokens'];
const RECORD_FIELDS=new Set(['model',...TOKEN_FIELDS,...IMAGE_FIELDS,'completedAt']);
const exceeds=(subset,total)=>subset!=null&&total!=null&&subset>total;
export const CREDIT_PRICING_VERSION=bundledCreditRates.version;
export const CREDIT_MAX_BODY=65536;
export const CREDIT_MAX_RECORDS=50;
export const CREDIT_MAX_AGE=30*DAY;
export {creditModelPriced} from './quota-policy.js';

export function creditRecords(value,t){
  if(!Array.isArray(value)||value.length<1||value.length>CREDIT_MAX_RECORDS)fail('invalid_credit_report');
  return value.map(record=>{
    if(!record||typeof record!=='object'||Array.isArray(record)||Object.keys(record).some(key=>!RECORD_FIELDS.has(key)))fail('invalid_credit_report');
    if(typeof record.model!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(record.model))fail('invalid_credit_report');
    if(!Number.isSafeInteger(record.completedAt))fail('invalid_credit_report');
    if(record.completedAt<t-CREDIT_MAX_AGE||record.completedAt>t+300)fail('credit_report_expired',409);
    const normalized={model:record.model};
    const imageFields=IMAGE_FIELDS.filter(field=>Object.hasOwn(record,field));
    for(const field of [...TOKEN_FIELDS,...imageFields]){
      const value=record[field];
      if(value!==null&&(!Number.isSafeInteger(value)||value<0||value>MAX_TOKEN_COUNT))fail('invalid_credit_report');
      normalized[field]=value;
    }
    // inputTokens is normalized total input, including cached reads/writes.
    // Reasoning is already part of outputTokens and is not charged again.
    if(normalized.inputTokens!==null&&(normalized.cachedInputTokens??0)+(normalized.cacheWriteTokens??0)>normalized.inputTokens)fail('invalid_credit_report');
    const {inputTokens:input,cachedInputTokens:cached,imageInputTokens:image,cachedImageInputTokens:cachedImage}=normalized;
    const text=input!=null&&image!=null?input-image:null;
    const cachedText=cached!=null&&cachedImage!=null?cached-cachedImage:null;
    const availableForReads=input==null?null:input-(normalized.cacheWriteTokens??0);
    if(exceeds(image,input)||exceeds(cachedImage,image)||exceeds(cachedImage,cached)||
      exceeds(cachedImage,availableForReads)||exceeds(cachedText,text))fail('invalid_credit_report');
    normalized.completedAt=record.completedAt;
    return normalized;
  });
}

// Both aggregate input and cached input include their image subsets. If the
// provider omits the cached split, charge the least expensive allocation
// consistent with the known counts, and flag ambiguity in the estimate.
function imageInputCost(record, rate) {
  const {inputTokens: input, cachedImageInputTokens: reportedCachedImage} = record;
  const cached = record.cachedInputTokens ?? reportedCachedImage ?? 0;
  const image = record.imageInputTokens ?? (input === cached ? reportedCachedImage : null);
  if (image == null) {
    const cachedImage = reportedCachedImage ?? (rate.cachedImageInput < rate.cachedInput ? cached : 0);
    return {
      cost: (input - cached) * Math.min(rate.input, rate.imageInput)
        + cachedImage * rate.cachedImageInput + (cached - cachedImage) * rate.cachedInput,
      incomplete: input > 0,
    };
  }
  const text = input - image;
  const minCachedImage = Math.max(0, cached - text);
  const maxCachedImage = Math.min(image, cached);
  const largerImageDiscount = rate.imageInput - rate.cachedImageInput >= rate.input - rate.cachedInput;
  const cachedImage = reportedCachedImage ?? (largerImageDiscount ? maxCachedImage : minCachedImage);
  const cachedText = cached - cachedImage;
  // An all-image input with a measured cached-image count also establishes
  // the total cache count, even if the provider omitted its aggregate.
  const missingCache = record.cachedInputTokens == null && (reportedCachedImage == null ? input > 0 : text > 0);
  return {
    cost: (text - cachedText) * rate.input + cachedText * rate.cachedInput
      + (image - cachedImage) * rate.imageInput + cachedImage * rate.cachedImageInput,
    incomplete: missingCache || (reportedCachedImage == null && minCachedImage !== maxCachedImage),
  };
}

function priceMeasurement(record, resolvedRate, pricing){
  const model=resolvedRate?.rate;
  if(!model||record.inputTokens===null||record.outputTokens===null)return {microcredits:0,priced:false,incomplete:false};
  const rate=model.contextThreshold!==null&&record.inputTokens>model.contextThreshold?model.longContext:model.default;
  if(!rate)return {microcredits:0,priced:false,incomplete:false};
  const cached=record.cachedInputTokens??0,writes=record.cacheWriteTokens??0;
  // Models with no separate cache-write rate still charge those tokens at
  // ordinary input pricing. "Not applicable" must not become free input.
  const ordinary=record.inputTokens-cached-(rate.cacheWrite>0?writes:0);
  // USD / 1M tokens → credits / token → integer microcredits. Rounding once
  // per request prevents fractional-credit drift across repeated summaries.
  const inputPrice=rate.imageInput!==undefined?imageInputCost(record,rate):{
    cost:ordinary*rate.input+cached*rate.cachedInput+writes*rate.cacheWrite,
    incomplete:record.cachedInputTokens===null||(rate.cacheWrite>0&&record.cacheWriteTokens===null)};
  const amount=(inputPrice.cost+record.outputTokens*rate.output)/pricing.unitTokens/pricing.creditUsd*1000000;
  const microcredits=Math.round(amount);
  if(!Number.isSafeInteger(microcredits)||microcredits<0)fail('invalid_credit_report');
  return {microcredits,priced:true,incomplete:inputPrice.incomplete};
}

export function estimateCreditRecord(record,pricing=bundledCreditRates){
  return priceMeasurement(record,resolveCreditRate(record.model,pricing),pricing);
}

function empty(){return Object.fromEntries(FIELDS.map(field=>[field,0]));}
function add(target,record,price,provisional){
  target.microcredits+=price.microcredits;
  target.priced_requests+=price.priced?1:0;
  target.unpriced_requests+=price.priced?0:1;
  target.incomplete_requests+=price.incomplete?1:0;
  if(provisional){target.provisional_requests++;target.provisional_microcredits+=price.microcredits;}
  for(const [field,key] of [['input_tokens','inputTokens'],['output_tokens','outputTokens'],['cached_input_tokens','cachedInputTokens'],['cache_write_tokens','cacheWriteTokens']])target[field]+=record[key]??0;
}
export function creditSummary(row){
  const historical=row?.historical_microcredits??0,historicalRequests=row?.historical_estimated_requests??0;
  const reported=(row?.priced_requests||0)+(row?.unpriced_requests||0);
  return {estimatedCredits:row&&(reported===0||row.priced_requests>0||historicalRequests>0)?((row.microcredits??0)+historical)/1000000:null,
    historicalEstimateCredits:historical/1000000,historicalEstimatedRequests:historicalRequests,
    provisionalCredits:(row?.provisional_microcredits??0)/1000000,provisionalRequests:row?.provisional_requests??0,
    pricedRequests:row?.priced_requests||0,unpricedRequests:row?.unpriced_requests||0,
    incompleteRequests:row?.incomplete_requests||0,
    reportedRequests:reported,
    inputTokens:row?.input_tokens||0,outputTokens:row?.output_tokens||0,
    cachedInputTokens:row?.cached_input_tokens||0,cacheWriteTokens:row?.cache_write_tokens||0,
    firstReportedAt:row?.first_reported_at??null,lastReportedAt:row?.last_reported_at??null,
    pricingVersion:row?.pricing_version||CREDIT_PRICING_VERSION};
}
export async function creditSummaries(env,rows){
  const found=new Map();
  for(let offset=0;offset<rows.length;offset+=90){
    const ids=rows.slice(offset,offset+90).map(row=>row.id);
    const result=await env.DB.prepare(`SELECT * FROM license_credit_totals WHERE license_id IN (${ids.map(()=>'?').join(',')})`).bind(...ids).all();
    for(const row of result.results)found.set(row.license_id,row);
  }
  return rows.map(row=>({...row,ai_credits:creditSummary(found.get(row.id))}));
}
const beijingCreditDate=t=>new Date((t+OFFSET)*1000).toISOString().slice(0,10);
function combineCreditRows(rows){
  if(!rows.length)return null;
  const sum=empty();
  sum.historical_microcredits=0;sum.historical_estimated_requests=0;
  for(const row of rows){
    for(const field of FIELDS)sum[field]+=row[field]??0;
    sum.historical_microcredits+=row.historical_microcredits??0;
    sum.historical_estimated_requests+=row.historical_estimated_requests??0;
    sum.first_reported_at=sum.first_reported_at===undefined?row.first_reported_at:Math.min(sum.first_reported_at,row.first_reported_at);
    sum.last_reported_at=sum.last_reported_at===undefined?row.last_reported_at:Math.max(sum.last_reported_at,row.last_reported_at);
    sum.pricing_version=sum.pricing_version===undefined?row.pricing_version:sum.pricing_version===row.pricing_version?sum.pricing_version:'mixed';
  }
  return sum;
}
export async function creditHistory(env,row,days,t){
  if(![7,30].includes(days))fail('invalid_days');
  // Credit observations are grouped by calendar day, independently of the
  // account's time-quota reset clock. Stored microcredits retain their original
  // price; reading a history must never reprice an earlier request.
  const todayStart=Math.floor((t+OFFSET)/DAY)*DAY-OFFSET;
  const toDate=beijingCreditDate(todayStart),fromDate=beijingCreditDate(todayStart-(days-1)*DAY);
  // Read the all-time counter and daily rows together in one D1 transaction,
  // so concurrent client uploads cannot produce a mixed-generation snapshot.
  const [totals,records]=await env.DB.batch([
    env.DB.prepare('SELECT * FROM license_credit_totals WHERE license_id=?').bind(row.id),
    env.DB.prepare('SELECT * FROM license_credit_days WHERE license_id=? AND usage_date>=? AND usage_date<=? ORDER BY usage_date DESC LIMIT 30')
      .bind(row.id,fromDate,toDate)
  ]);
  const byDate=new Map(records.results.map(record=>[record.usage_date,record]));
  const history=Array.from({length:days},(_,i)=>{
    const date=beijingCreditDate(todayStart-i*DAY),summary=creditSummary(byDate.get(date));
    return {date,tracked:summary.reportedRequests>0,...summary};
  });
  return {ok:true,serverTime:t,timezone:'Asia/Shanghai',days,fromDate,toDate,
    total:creditSummary(totals.results[0]),today:creditSummary(byDate.get(toDate)),
    range:creditSummary(combineCreditRows(records.results)),history,quota:quotaView(row,totals.results[0],t)};
}
const operationGuard='EXISTS(SELECT 1 FROM license_credit_batches WHERE license_id=? AND device_hash=? AND batch_id=? AND operation_id=?)';
// A refresh winning the race with an in-flight receipt or settlement makes
// the write a no-op; a new attempt must resolve against the latest catalog.
const catalogGuard='COALESCE((SELECT version FROM credit_rate_catalog WHERE id=1),?)=?';
function summaryStatement(env,table,id,day,summary,t,identity,batchId,operation,version){
  const keys=day===null?['license_id']:['license_id','usage_date'];
  const values=day===null?[id]:[id,day];
  const fields=[...keys,...FIELDS,'first_reported_at','last_reported_at','pricing_version'];
  values.push(...FIELDS.map(field=>summary[field]),t,t,version);
  return env.DB.prepare(`INSERT INTO ${table} (${fields.join(',')})
    SELECT ${fields.map(()=>'?').join(',')} WHERE ${operationGuard}
    ON CONFLICT(${keys.join(',')}) DO UPDATE SET
      ${FIELDS.map(field=>`${field}=${table}.${field}+excluded.${field}`).join(',')},
      last_reported_at=excluded.last_reported_at,
      pricing_version=CASE WHEN ${table}.pricing_version=excluded.pricing_version THEN excluded.pricing_version ELSE 'mixed' END`)
    .bind(...values,identity.id,identity.device_hash,batchId,operation);
}

function summarizeBatch(records,pricing){
  const total=empty(),days=new Map(),groups=new Map();
  for(const record of records){
    const rate=resolveCreditRate(record.model,pricing);
    const price=priceMeasurement(record,rate,pricing);
    const provisional=price.priced&&rate.kind==='proxy';
    const day=beijingCreditDate(record.completedAt);
    if(!days.has(day))days.set(day,empty());
    add(total,record,price,provisional);
    add(days.get(day),record,price,provisional);

    // A later official price can settle both a comparable estimate and a
    // previously unrecognized model. Missing primary measurements cannot be
    // reconstructed by any price table.
    if(rate?.kind==='official'||record.inputTokens===null||record.outputTokens===null||record.model==='unknown')continue;
    const key=day+'/'+record.model;
    if(!groups.has(key))groups.set(key,{day,model:record.model,reference:provisional?rate.model:null,
      microcredits:0,incomplete:0,samples:[]});
    const group=groups.get(key);
    group.microcredits+=price.microcredits;
    group.incomplete+=price.incomplete?1:0;
    const sample=TOKEN_FIELDS.map(field=>record[field]);
    if(IMAGE_FIELDS.some(field=>Object.hasOwn(record,field)))sample.push(...IMAGE_FIELDS.map(field=>record[field]??null));
    group.samples.push(sample);
  }
  return {total,days,groups};
}

function pendingStatement(env,identity,batchId,operation,version,groups){
  return env.DB.prepare(`INSERT INTO credit_repricing_groups
    (license_id,operation_id,usage_date,model,reference_model,request_count,original_microcredits,original_incomplete,original_version,checked_version,samples)
    SELECT ?,?,value->>'$.day',value->>'$.model',value->>'$.reference',json_array_length(value,'$.samples'),
      value->>'$.microcredits',value->>'$.incomplete',?,?,value->'$.samples' FROM json_each(?) WHERE ${operationGuard}`)
    .bind(identity.id,operation,version,version,JSON.stringify([...groups.values()]),identity.id,identity.device_hash,batchId,operation);
}

// The signature and current binding are verified by the route before this
// function. The INSERT repeats the binding guard inside the transaction, so a
// concurrent disable/replacement cannot slip a report into another generation.
export async function recordCredits(env,identity,batchId,records,recordsHash,t){
  if(typeof batchId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(batchId))fail('invalid_credit_report');
  for(let attempt=0;attempt<6;attempt++){
    const [row,pricing]=await Promise.all([env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(identity.id).first(),loadCreditRates(env)]);
    if(!row||row.status==='replaced'||row.binding_version!==identity.binding_version)fail('authorization_changed',409);
    const currentRecords=records.filter(record=>record.completedAt>=(row.usage_reset_at||0));
    const {total,days,groups}=summarizeBatch(currentRecords,pricing);
    const operation=crypto.randomUUID();
    const statements=[env.DB.prepare(`INSERT INTO license_credit_batches
        (license_id,device_hash,batch_id,records_hash,operation_id,pricing_version,received_at)
        SELECT id,?,?,?,?,?,? FROM licenses WHERE id=? AND binding_version=? AND daily_settings_version=? AND status!='replaced'
          AND EXISTS(SELECT 1 FROM license_devices WHERE license_id=licenses.id AND device_hash=?) AND ${catalogGuard}
        ON CONFLICT(license_id,device_hash,batch_id) DO NOTHING`)
      .bind(identity.device_hash,batchId,recordsHash,operation,pricing.version,t,identity.id,identity.binding_version,row.daily_settings_version,
        identity.device_hash,bundledCreditRates.version,pricing.version),
    ];
    if(currentRecords.length){
      statements.push(summaryStatement(env,'license_credit_totals',identity.id,null,total,t,identity,batchId,operation,pricing.version));
      for(const [day,summary] of days)statements.push(summaryStatement(env,'license_credit_days',identity.id,day,summary,t,identity,batchId,operation,pricing.version));
      if(groups.size)statements.push(pendingStatement(env,identity,batchId,operation,pricing.version,groups));
    }
    // D1 batch is one transaction; all summaries share the receipt's unique
    // operation ID. A simultaneous duplicate performs zero counter updates.
    const results=await env.DB.batch(statements);
    const receipt=await env.DB.prepare('SELECT records_hash,pricing_version FROM license_credit_batches WHERE license_id=? AND device_hash=? AND batch_id=?')
      .bind(identity.id,identity.device_hash,batchId).first();
    if(!receipt)continue;
    if(receipt.records_hash!==recordsHash)fail('credit_batch_conflict',409);
    const current=await env.DB.prepare('SELECT * FROM licenses WHERE id=?').bind(identity.id).first();
    if(!current)fail('authorization_changed',403);
    return {ok:true,batchId,duplicate:results[0].meta.changes===0,pricingVersion:receipt.pricing_version,
      serverTime:t,creditQuotaProtocol:2,quota:await quotaSnapshot(env,current,t)};
  }
  fail('credit_report_busy',409);
}

// Scan one bounded page per invocation. Unresolved rows get the current
// checked_version so they never starve a model whose official rate just landed.
export async function reconcileCreditRates(env){
  const pricing=await loadCreditRates(env);
  // Two index seeks avoid paying to scan still-unpublished models every five
  // minutes. Content-addressed catalog versions are not chronological.
  const page=await env.DB.prepare(`SELECT id,model,samples FROM credit_repricing_groups
    WHERE official_microcredits IS NULL AND checked_version<?
    UNION ALL SELECT id,model,samples FROM credit_repricing_groups
    WHERE official_microcredits IS NULL AND checked_version>? LIMIT 32`)
    .bind(pricing.version,pricing.version).all();
  if(!page.results.length)return {checked:0,settled:0};
  const statements=[],skipped=[];
  for(const group of page.results){
    const rate=resolveCreditRate(group.model,pricing);
    if(rate?.kind!=='official'){skipped.push(group.id);continue;}
    let amount=0,incomplete=0;
    for(const [inputTokens,outputTokens,cachedInputTokens,cacheWriteTokens,imageInputTokens,cachedImageInputTokens] of JSON.parse(group.samples)){
      const price=priceMeasurement({inputTokens,outputTokens,cachedInputTokens,cacheWriteTokens,imageInputTokens,cachedImageInputTokens},rate,pricing);
      if(!price.priced)fail('invalid_reconciliation',503);
      amount+=price.microcredits;
      incomplete+=price.incomplete?1:0;
    }
    statements.push(env.DB.prepare(`UPDATE credit_repricing_groups SET official_microcredits=?,official_incomplete=?,
      official_model=?,checked_version=?,samples=NULL WHERE id=? AND official_microcredits IS NULL AND ${catalogGuard}`)
      .bind(amount,incomplete,rate.model,pricing.version,group.id,bundledCreditRates.version,pricing.version));
  }
  const pricedStatements=statements.length;
  if(skipped.length)statements.push(env.DB.prepare(`UPDATE credit_repricing_groups SET checked_version=?
    WHERE id IN (SELECT value FROM json_each(?)) AND official_microcredits IS NULL AND checked_version<>? AND ${catalogGuard}`)
    .bind(pricing.version,JSON.stringify(skipped),pricing.version,bundledCreditRates.version,pricing.version));
  const results=await env.DB.batch(statements);
  return {checked:page.results.length,settled:results.slice(0,pricedStatements).filter(result=>result.meta.changes>0).length};
}

export async function cleanupCredits(env,t){
  // Accepted event timestamps are <=30 days old. Keeping receipts for 90 days
  // means a receipt can never be removed while its original event is valid.
  await env.DB.prepare('DELETE FROM license_credit_batches WHERE received_at<?').bind(t-90*DAY).run();
}
