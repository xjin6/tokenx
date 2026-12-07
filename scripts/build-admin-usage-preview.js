// Build a self-contained review page with DEMO records and no server requests.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const pub = path.join(root, 'services/cloudflare/public');
const read = name => fs.readFileSync(path.join(pub, name), 'utf8');
let html = read('index.html');
html = html.replace(/<link\b[^>]*\brel="(?:apple-touch-icon|manifest)"[^>]*>/g, '');
let js = read('admin.js');
const css = read('admin.css');
// Build the standalone Accounts mock first. The integrated review adds its own
// offline Support frame and navigation after this page has been generated.
html = html.replace(/<link\b[^>]*\bhref="\/admin-support\.css"[^>]*>/g, '')
  .replace(/<script\b[^>]*\bsrc="\/admin-support\.js"[^>]*>[\s\S]*?<\/script>/g, '')
  .replace(/<div class="admin-header-actions">\s*<nav id="admin-navigation"[^>]*>[\s\S]*?<\/nav>\s*(<button id="logout"[^>]*>[\s\S]*?<\/button>)\s*<\/div>/, '$1')
  .replace(/<div id="admin-support-panel"[^>]*>\s*<iframe\b[^>]*>[\s\S]*?<\/iframe>\s*<\/div>\s*/, '')
  .replace(/<div id="workspace"[^>]*>/, opening => opening
    .replace(/\srole="tabpanel"/, '').replace(/\saria-labelledby="admin-accounts"/, ''));
if (/id="(?:admin-navigation|admin-support-panel|admin-support-frame)"/.test(html)) {
  throw Error('Cannot remove production Support integration from the offline preview');
}
js = js.replace(/window\.dispatchEvent\(new CustomEvent\('tokenx-admin-session',\{detail:\{signedIn:(?:true|false)\}\}\)\);/g, '');
const mock = `
const previewNow=Math.floor(Date.now()/1000);
let previewOrderRevision=0;
const demoRecords=[
 {id:'demo-alex',note:'Alex Chen',prefix:'TX-DEMO1',code:'TX-DEMO1-A12B3-C45D6-E78F9-012AB-34CDE-56F78-90ABC',status:'active',device_hash:null,expires_at:previewNow+7*86400,created_at:previewNow-86400,activated_at:null,last_verified_at:null,usage_tracked:0,usage_seconds:0,usage_last_seen_at:null,usage_online:0},
 {id:'demo-jamie',note:'Jamie Park',prefix:'TX-DEMO2',code:'TX-DEMO2-BC123-DE456-F7890-AB12C-DE34F-56789-012AB',status:'active',device_hash:'demo-device',expires_at:null,created_at:previewNow-2*86400,activated_at:previewNow-86400,last_verified_at:previewNow-300,usage_tracked:1,usage_seconds:6600,usage_last_seen_at:previewNow-60,usage_online:1},
 {id:'demo-sam',note:'Sam Rivera',prefix:'TX-DEMO3',code:'TX-DEMO3-23ABC-45DEF-67890-AB123-CD456-EF789-012AB',status:'disabled',device_hash:'demo-device-2',expires_at:previewNow+3*86400,created_at:previewNow-3*86400,activated_at:previewNow-2*86400,last_verified_at:previewNow-3600,usage_tracked:1,usage_seconds:2700,usage_last_seen_at:previewNow-3600,usage_online:0},
 {id:'demo-morgan',note:'Morgan Lee',prefix:'TX-DEMO4',code:'TX-DEMO4-89ABC-DE012-34567-89ABC-DE012-34567-89ABC',status:'active',device_hash:'demo-device-3',expires_at:null,created_at:previewNow-4*86400,activated_at:previewNow-3*86400,last_verified_at:previewNow-86400,usage_tracked:1,usage_seconds:36000,usage_last_seen_at:previewNow-86400,usage_online:0}
];
function previewPeriod(resetTime='00:00'){
 const minutes=Number(resetTime.slice(0,2))*60+Number(resetTime.slice(3));
 let start=Math.floor((previewNow+8*3600)/86400)*86400-8*3600+minutes*60;
 if(start>previewNow)start-=86400;
 return {start,end:start+86400};
}
function previewDate(seconds){return new Date((seconds+8*3600)*1000).toISOString().slice(0,10);}
function preparePreviewRow(row,options={}){
 row.services??=options.services||{codex:true,claude:options.index===1,grok:options.index===1,antigravity:options.index===1};
 row.servicesVersion??=0;
 row.ai_credits??={estimatedCredits:null,pricedRequests:0,unpricedRequests:0,incompleteRequests:0,reportedRequests:0,inputTokens:0,outputTokens:0,cachedInputTokens:0,cacheWriteTokens:0,firstReportedAt:null,lastReportedAt:null,pricingVersion:'preview'};
 row.quota_mode=options.quotaMode||(options.dailyLimit!=null?'time':'none');row.credit_limit=row.quota_mode==='credits'?options.creditLimit??100:null;
 row.daily_limit_minutes=row.quota_mode==='time'?options.dailyLimit??120:null;row.daily_reset_time=options.resetTime||'00:00';row.daily_pending_reset_time=null;
 const period=previewPeriod(row.daily_reset_time),used=options.todayUsed??0,tracked=!!row.usage_tracked;
 row.dailyHistory=[];
 if(tracked)for(let i=0;i<30;i++){
   if(i===4)continue;
   const limit=i>12?10800:row.daily_limit_minutes===null?null:row.daily_limit_minutes*60;
   row.dailyHistory.push({date:previewDate(period.start-i*86400),periodStart:period.start-i*86400,periodEnd:period.end-i*86400,usedSeconds:i===0?used:Math.min(limit??10800,((i*37+(options.index||0)*23)%121)*60),limitSeconds:limit,tracked:true});
 }
 if(options.todayUsed!==undefined)row.usage_seconds=row.dailyHistory.reduce((sum,d)=>sum+d.usedSeconds,0);
 row.usage={tracked,limitSeconds:row.daily_limit_minutes===null?null:row.daily_limit_minutes*60,usedSeconds:used,remainingSeconds:row.daily_limit_minutes===null?null:Math.max(0,row.daily_limit_minutes*60-used),totalSeconds:row.usage_seconds||0,resetTime:row.daily_reset_time,pendingResetTime:null,nextResetAt:period.end,periodStart:period.start,periodEnd:period.end,quotaExhausted:row.daily_limit_minutes!==null&&used>=row.daily_limit_minutes*60,active:!!row.usage_online,timezone:'Asia/Shanghai'};
 updatePreviewQuota(row);return row;
}
function updatePreviewQuota(row){
 const previous=row.quota||{},period=row.usage,counts=row.ai_credits||{};
 const creditMode=row.quota_mode==='credits',used=counts.estimatedCredits??0,remaining=creditMode?Math.max(0,row.credit_limit-used):null;
 row.quota={mode:row.quota_mode,scope:creditMode?'lifetime':row.quota_mode==='time'?'daily':'none',settingsVersion:previous.settingsVersion||0,revision:counts.reportedRequests||0,
   periodStart:creditMode?null:period.periodStart,periodEnd:creditMode?null:period.periodEnd,resetTime:creditMode?null:row.daily_reset_time,pendingResetTime:creditMode?null:row.daily_pending_reset_time,nextResetAt:creditMode?null:period.periodEnd,
   creditLimit:row.credit_limit,usedCredits:used,remainingCredits:remaining,exhausted:creditMode&&remaining===0,accountingBlocked:creditMode&&(counts.unpricedRequests||0)>0,
   unpricedRequests:counts.unpricedRequests||0,incompleteRequests:counts.incompleteRequests||0,validUntil:previewNow+60};
}
demoRecords.forEach((row,i)=>{row.source_id=i%2?'source-b':'default';row.sort_position=i;row.device_limit=i===1?2:1;row.bound_devices=row.device_hash?1:0;preparePreviewRow(row,{quotaMode:i===0?'none':i===1?'time':'credits',dailyLimit:i===1?120:null,creditLimit:i>1?100:null,resetTime:i===2?'04:00':'00:00',todayUsed:[0,6600,2700,7200][i],index:i});if(i===2)row.status='active';});
function emptyPreviewCredits(){return {estimatedCredits:null,pricedRequests:0,unpricedRequests:0,incompleteRequests:0,reportedRequests:0,inputTokens:0,outputTokens:0,cachedInputTokens:0,cacheWriteTokens:0,firstReportedAt:null,lastReportedAt:null,pricingVersion:'preview'};}
function sumPreviewCredits(items){
 const summary=emptyPreviewCredits();let micros=0;
 for(const item of items){
   for(const key of ['pricedRequests','unpricedRequests','incompleteRequests','reportedRequests','inputTokens','outputTokens','cachedInputTokens','cacheWriteTokens'])summary[key]+=item[key]||0;
   if(item.estimatedCredits!==null)micros+=Math.round(item.estimatedCredits*1000000);
   if(item.firstReportedAt!==null)summary.firstReportedAt=summary.firstReportedAt===null?item.firstReportedAt:Math.min(summary.firstReportedAt,item.firstReportedAt);
   if(item.lastReportedAt!==null)summary.lastReportedAt=summary.lastReportedAt===null?item.lastReportedAt:Math.max(summary.lastReportedAt,item.lastReportedAt);
 }
 summary.estimatedCredits=summary.pricedRequests?micros/1000000:null;return summary;
}
function previewCreditDay(ago,amount,priced,unpriced=0,incomplete=0){
 const at=previewNow-ago*86400,counts=amount===0?0:priced;
 return {...emptyPreviewCredits(),date:previewDate(at),tracked:true,estimatedCredits:amount,pricedRequests:priced,unpricedRequests:unpriced,incompleteRequests:incomplete,reportedRequests:priced+unpriced,inputTokens:counts*12000,outputTokens:counts*700,cachedInputTokens:counts*4000,cacheWriteTokens:counts*120,firstReportedAt:at-60,lastReportedAt:at};
}
demoRecords[0].creditHistory=[];
demoRecords[1].creditHistory=[[0,78.30,5],[1,154.22,10],[2,96.41,6],[3,132.60,9],[5,90.10,6],[6,65.75,4],[8,210.25,14],[12,164.55,11],[18,102.25,7],[29,154.30,12]].map((value,i)=>previewCreditDay(value[0],Math.round((value[1]*100+(i===0 ? .25 : 0))*100)/100,value[2]));
demoRecords[2].creditHistory=[previewCreditDay(0,40.12,5,0,2),previewCreditDay(1,46.30,7,0,2)];
demoRecords[3].creditHistory=[previewCreditDay(0,110,8)];
for(const row of demoRecords){row.ai_credits=sumPreviewCredits(row.creditHistory);updatePreviewQuota(row);}
const demoSources=[
 {id:'default',key:'A',name:'Account A',configured:true,available:true,usage:{creditsUsed:324157,entitlement:1000000,unlimited:false,resetDate:'2026-11-01',fetchedAt:previewNow}},
 {id:'source-b',key:'B',name:'Account B',configured:true,available:true,usage:{creditsUsed:780000,entitlement:1000000,unlimited:false,resetDate:'2026-11-01',fetchedAt:previewNow}},
 {id:'source-c',key:'C',name:'Account C',configured:true,available:true,usage:null,usageError:'usage_unavailable'}
];
function previewQuotaPolicy(body){
 const mode=body.quotaMode||(body.dailyLimit!=null?'time':'none'),minutes=body.dailyLimit??null,credits=body.creditLimit??null;
 if(!['none','time','credits'].includes(mode)||minutes!==null&&credits!==null||mode!=='time'&&minutes!==null||mode!=='credits'&&credits!==null)throw Error('Choose one usage limit mode.');
 if(mode==='time'&&(!Number.isInteger(minutes)||minutes<1||minutes>1440))throw Error('Choose a time limit between 1 minute and 24 hours.');
 if(mode==='credits'&&(!Number.isFinite(credits)||credits<=0||credits>1000000||Math.abs(credits*100-Math.round(credits*100))>0.000001))throw Error('Choose a positive credit allowance with at most two decimals.');
 if(mode==='time'&&!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.resetTime||'00:00'))throw Error('Choose a valid daily reset time.');
 return {mode,minutes,credits};
}
async function api(route,body,method){
 if(route.startsWith('licenses?')){
   const query=new URLSearchParams(route.split('?')[1]);
   const mode=query.get('sort')||sortValue;const rows=[...demoRecords].sort(mode==='custom'?(a,b)=>a.sort_position-b.sort_position:compareRecords(mode));
   const start=Number(query.get('offset'))||0;return {licenses:rows.slice(start,start+100),orderRevision:previewOrderRevision};
 }
 if(route==='upstream-check'){
   if(body.action==='license-usage-history'){const row=demoRecords.find(r=>r.id===body.id);if(!row)throw Error('Record not found');return {ok:true,usage:{...row.usage},quota:{...row.quota},history:row.dailyHistory.filter(d=>d.periodStart>=row.usage.periodStart-(body.days-1)*86400).map(d=>({...d})),serverTime:previewNow};}
   if(body.action==='license-credit-history'){
     const row=demoRecords.find(r=>r.id===body.id);if(!row)throw Error('Record not found');
     const days=body.days??7;if(![7,30].includes(days))throw Error('Choose 7 or 30 days.');
     const history=Array.from({length:days},(_,i)=>{const date=previewDate(previewNow-i*86400),record=(row.creditHistory||[]).find(d=>d.date===date);return record?{...record}:{date,tracked:false,...emptyPreviewCredits()};});
     return {ok:true,serverTime:previewNow,quota:{...row.quota},timezone:'Asia/Shanghai',days,fromDate:history[history.length-1].date,toDate:history[0].date,total:{...row.ai_credits},today:{...history[0]},range:sumPreviewCredits(history),history};
   }
   if(body.action==='list-sources')return {sources:demoSources.map(s=>({...s,assignedCount:demoRecords.filter(r=>r.source_id===s.id&&r.status!=='replaced').length}))};
   const source=demoSources.find(s=>s.id===(body.sourceId||'default'));if(!source)throw Error('Source not found');
   if(body.action==='rename-source'){source.name=body.name;return {ok:true};}
   if(body.action==='reveal-source-token')return {token:'gho_DEMO_ONLY_NOT_REAL_'+source.key+'0123456789ABCDEF012345'};
   if(body.action==='source-usage')return {usage:source.usage,usageStale:false,usageError:source.usageError||null};
   return {models:['demo-model']};
 }
 if(route==='licenses'){
   if(body.action==='set-services'){
     const row=demoRecords.find(r=>r.id===body.id);
     if(!row||row.status==='replaced')throw Error('Record unavailable');
     if(body.expectedServicesVersion!==row.servicesVersion)throw Object.assign(Error('Services changed.'),{code:'services_changed'});
     row.services={...body.services};row.servicesVersion++;
     return {ok:true,id:row.id,services:{...row.services},servicesVersion:row.servicesVersion};
   }
   if(body.action==='set-device-limit'){const row=demoRecords.find(r=>r.id===body.id);if(!row)throw Error('Record not found');if(!Number.isInteger(body.deviceLimit)||body.deviceLimit<Math.max(1,row.bound_devices||0)||body.deviceLimit>100)throw Error('Choose a valid device allowance, at least the linked count.');row.device_limit=body.deviceLimit;return {ok:true};}
   if(body.action==='reorder-users'){if(body.revision!==previewOrderRevision)throw Error('Order changed. Refresh and try again.');body.ids.forEach((id,i)=>{const row=demoRecords.find(r=>r.id===id);if(row)row.sort_position=i;});return {ok:true,orderRevision:++previewOrderRevision};}

   if(body.action==='set-daily-limit'){
     const row=demoRecords.find(r=>r.id===body.id);if(!row)throw Error('Record not found');
     const value=previewQuotaPolicy(body);row.quota_mode=value.mode;row.credit_limit=value.credits;row.daily_limit_minutes=value.minutes;
     if(value.mode==='time')row.daily_pending_reset_time=(body.resetTime||'00:00')===row.daily_reset_time?null:body.resetTime||'00:00';
     Object.assign(row.usage,{limitSeconds:value.minutes===null?null:value.minutes*60,remainingSeconds:value.minutes===null?null:Math.max(0,value.minutes*60-row.usage.usedSeconds),quotaExhausted:value.minutes!==null&&row.usage.usedSeconds>=value.minutes*60,pendingResetTime:row.daily_pending_reset_time});
     row.quota.settingsVersion++;updatePreviewQuota(row);
     if(row.usage.quotaExhausted||row.quota.exhausted||row.quota.accountingBlocked)row.usage_online=0;
     const current=row.dailyHistory.find(d=>d.periodStart===row.usage.periodStart);if(current)current.limitSeconds=row.usage.limitSeconds;
     return {ok:true,usage:{...row.usage},quota:{...row.quota}};
   }
   if(body.action==='rename-user'){const row=demoRecords.find(r=>r.id===body.id);if(!row)throw Error('Record not found');row.note=body.note;return {ok:true};}
   const policy=previewQuotaPolicy(body);const codes=[];for(let i=0;i<body.count;i++){
     const id='demo-'+crypto.randomUUID(),code='TX-DEMO-'+crypto.randomUUID().toUpperCase();
     demoRecords.unshift(preparePreviewRow({id,code,device_limit:body.deviceLimit||1,bound_devices:0,sort_position:Math.min(0,...demoRecords.map(r=>r.sort_position))-1,prefix:'TX-DEMO',note:body.note||'Demo user',source_id:body.sourceId||'default',status:'active',device_hash:null,expires_at:body.expiresAt,created_at:previewNow+i,activated_at:null,last_verified_at:null,usage_tracked:0,usage_seconds:0,usage_last_seen_at:null,usage_online:0},{quotaMode:policy.mode,dailyLimit:policy.minutes,creditLimit:policy.credits,resetTime:body.resetTime,services:body.services}));previewOrderRevision++;codes.push({id,code});
   }return {codes};
 }
 const [,id,operation]=route.split('/'),row=demoRecords.find(r=>r.id===id);
 if(!row)throw Error('Demo record not found.');
 if(method==='DELETE'){demoRecords.splice(demoRecords.indexOf(row),1);previewOrderRevision++;return {ok:true};}
 if(operation==='disable'||operation==='enable'){row.status=operation==='disable'?'disabled':'active';row.usage_online=0;}
 if(operation==='renew'){row.expires_at=body.expiresAt;updatePreviewQuota(row);}
 if(operation==='store-code')row.code=body.code;
 if(operation==='replace'){row.status='replaced';row.usage_online=0;return (await api('licenses',{note:row.note,count:1,expiresAt:row.expires_at,sourceId:row.source_id,deviceLimit:row.device_limit,quotaMode:row.quota_mode,dailyLimit:row.daily_limit_minutes,creditLimit:row.credit_limit,resetTime:row.daily_pending_reset_time||row.daily_reset_time,services:row.services})).codes[0];}
 return {ok:true};
}
`;
const apiStart = js.indexOf('async function api(');
const apiEnd = js.indexOf('async function action(', apiStart);
if (apiStart < 0 || apiEnd < 0) throw Error('Cannot locate administrator API adapter');
js = js.slice(0, apiStart) + mock + js.slice(apiEnd);
js += "\nsecret='offline-preview';$('login').hidden=true;$('workspace').hidden=false;$('logout').hidden=true;refresh();\n";
if (/\bfetch\s*\(|sendBeacon|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage/.test(js)) throw Error('Preview must remain offline and in memory');
const adminStyle = /<link\b(?=[^>]*\brel="stylesheet")(?=[^>]*\bhref="\/admin\.css")[^>]*>/;
const adminScript = /<script\b[^>]*\bsrc="\/admin\.js"[^>]*>[\s\S]*?<\/script>/;
if (!adminStyle.test(html) || !adminScript.test(html)) throw Error('Cannot locate administrator assets to inline');
html = html.replace(adminStyle, () => '<style>'+css+'</style>').replace(adminScript, '');
for (const [url, name] of [['/tokenx.svg','tokenx.svg'],['/tokenx-wordmark.svg','tokenx-wordmark.svg']]) {
  const data = 'data:image/svg+xml;base64,'+Buffer.from(read(name)).toString('base64');
  const references = html.match(new RegExp(url.replace(/\./g,'\\.')+'(?:\\?v=\\d+)?','g')) || [];
  for (const reference of new Set(references)) html = html.split(reference).join(data);
}
html = html.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">');
html = html.replace('TokenX · Admin</title>', 'TokenX · Accounts preview</title>');
html = html.replace('<p>Admin console</p>', '<p>Admin console · LOCAL PREVIEW</p>');
html = html.replace('</body>', () => '<p class="preview-note" style="max-width:1280px;margin:0 auto;padding:0 20px 28px;color:#9493a8;font-size:11px">LOCAL PREVIEW · All accounts, credits and codes are simulated. Changes reset on reload.</p><script>'+js.replace(/<\/script/gi,'<\\/script')+'</script></body>');
if (/<(?:script|iframe)\b[^>]*\bsrc\s*=|<link\b[^>]*\brel="stylesheet"/.test(html)) throw Error('Offline preview retained an external asset');
const out = path.join(root, 'output/preview/admin-usage-preview.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('Built local usage preview:', out);
