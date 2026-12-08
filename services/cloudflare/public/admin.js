'use strict';
let secret='',offset=0,busy=false,savedCodeId=null,renewId=null,sortValue='custom';
const $=id=>document.getElementById(id);
const errors={
  invalid_device_limit:'Choose between 1 and 100 allowed devices.',
  device_limit_below_bound:'The limit cannot be lower than the number of linked devices.',
  order_changed:'The user list changed elsewhere. Refresh and drag again.',
  unauthorized:'The administrator password is incorrect.',
  not_found:'The record no longer exists. Refresh the list and try again.',
  service_not_configured:'The verification service is not fully configured.',
  source_not_configured:'Add COPILOT_GITHUB_TOKEN to your Cloudflare Secrets first.',
  source_token_format:'Enter only the GitHub token, without a Bearer prefix, quotes, or embedded whitespace.',
  source_unavailable:'The upstream account is unavailable. Check its configuration.',
  source_assignment_changed:'This code’s source changed elsewhere. Refresh the user list and try again.',
  source_switch_pending:'The token source changed during authorization. Please try again shortly.',
  github_token_unauthorized:'GitHub rejected the token (401). Check that the token is complete and valid.',
  github_token_forbidden:'GitHub refused to issue a Copilot credential (403). Check the token type, subscription, and access restrictions.',
  github_token_network_error:'Cloudflare could not reach the GitHub credential endpoint. Try again later.',
  github_token_timeout:'The GitHub credential request timed out. Try again later.',
  github_token_redirect:'The GitHub credential endpoint returned an unexpected redirect. Your token was not forwarded.',
  github_token_invalid_response:'GitHub did not return a valid temporary Copilot credential.',
  github_token_http_error:'The GitHub credential endpoint is temporarily unavailable.',
  copilot_models_unauthorized:'Copilot rejected the temporary credential (401).',
  copilot_models_forbidden:'Copilot refused access to its model list (403). Check the account permissions.',
  copilot_models_network_error:'Cloudflare could not reach the Copilot model endpoint.',
  copilot_models_timeout:'The Copilot model request timed out. Try again later.',
  copilot_models_redirect:'The Copilot model endpoint returned an unexpected redirect.',
  copilot_models_invalid_response:'Copilot returned an invalid model list.',
  copilot_models_http_error:'The Copilot model endpoint is temporarily unavailable.',
  upstream_rate_limited:'The upstream service is receiving too many requests. Try again later.',
  service_unavailable:'The verification service encountered an internal error. Please try again later.',
  entry_upstream_timeout:'The access gateway timed out while contacting the verification service. Please try again shortly.',
  entry_upstream_unavailable:'The access gateway could not reach the verification service. Please try again shortly.',
  entry_upstream_invalid_response:'The access gateway received an incomplete or invalid service response. Please try again shortly.',
  entry_upstream_redirect:'The access gateway received an unexpected service redirect. Please try again later.',
  upstream_busy:'The upstream credential is refreshing. Try again in a moment.',
  usage_busy:'Usage is updating. Try again in a moment.',
  already_replaced:'This code has been replaced and cannot be enabled again.',
  invalid_expiry:'The expiration date must be in the future.',
  authorization_changed:'This record has changed. Refresh the list and try again.',
  code_does_not_match:'That code does not match this record. Paste the original code for this user.',
  invalid_code:'That activation code is not valid. Check the complete code.',
  invalid_count:'Choose between 1 and 100 codes.',
  invalid_daily_limit:'Choose a daily limit between 1 minute and 24 hours.',
  invalid_credit_limit:'Choose 0.01 to 1,000,000 AI credits, with at most two decimal places.',
  invalid_quota_mode:'Choose one usage limit mode: No limit, Time, or AI credits.',
  invalid_reset_time:'Use a 24-hour reset time, such as 00:00 or 04:00.',
  services_changed:'The service selection changed elsewhere. Check the current selection and try again.',
  invalid_services:'Choose a valid service selection.',
  invalid_request:'Check the information you entered and try again.'
};
let messageOwner='',messageRevision=0;
function message(text,error=false,owner=''){messageOwner=owner;messageRevision++;$('message').textContent=text;$('message').classList.toggle('error',error);}
async function api(path,body,method){
  const authorization=secret;
  let r;
  try{r=await fetch('/admin/api/'+path,{method:method||(body===undefined?'GET':'POST'),headers:{Authorization:'Bearer '+secret,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store'});}
  catch{throw Error('Cannot reach the verification service. Check your connection and try again.');}
  let d;try{d=await r.json();}catch{
    if([502,503,504].includes(r.status))throw Error((r.status===504?errors.entry_upstream_timeout:errors.entry_upstream_unavailable)+' (HTTP '+r.status+')');
    throw Error('The service returned an invalid response (HTTP '+r.status+'). Please try again.');
  }
  if(secret!==authorization)throw Error('Your administrator session has changed.');
  if(!r.ok)throw Object.assign(Error(errors[d.error]||'The operation could not be completed (HTTP '+r.status+'). Please try again.'),{code:d.error});
  return d;
}
async function action(fn){if(busy)return;busy=true;try{await fn();}catch(e){message(e.message,true);}finally{busy=false;}}
function date(seconds){return seconds?localDateInput(seconds).replace('T',' '):'—';}
function usageDuration(seconds){
  const value=Number(seconds),minutes=Math.floor(Math.max(0,Number.isFinite(value)?value:0)/60);
  if(minutes<60)return String(minutes).padStart(2,'0')+' min';
  return String(Math.floor(minutes/60)).padStart(2,'0')+' hr '+String(minutes%60).padStart(2,'0')+' min';
}
function aiCreditView(usage){
  const reported=Number.isSafeInteger(usage?.reportedRequests)&&usage.reportedRequests>0?usage.reportedRequests:0;
  const unpriced=Number.isSafeInteger(usage?.unpricedRequests)&&usage.unpricedRequests>0?usage.unpricedRequests:0;
  const incomplete=Number.isSafeInteger(usage?.incompleteRequests)&&usage.incompleteRequests>0?usage.incompleteRequests:0;
  const priced=Number.isSafeInteger(usage?.pricedRequests)&&usage.pricedRequests>0?usage.pricedRequests:0;
  const historical=Math.min(unpriced,Math.max(0,usage?.historicalEstimatedRequests||0));
  const provisional=Math.min(priced,Math.max(0,usage?.provisionalRequests||0));
  const excluded=unpriced-historical;
  const value=usage?.estimatedCredits;
  const known=reported>0&&(priced>0||historical>0)&&typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const partial=reported>0&&(excluded>0||incomplete>0||provisional>0||historical>0);
  if(!known)return {text:'—',partial,title:reported>0
    ? 'No estimate available. '+reported.toLocaleString('en-US')+' reported '+(reported===1?'request has':'requests have')+' no usable token count or model price.'
    : 'No AI usage reported yet. Tracking begins in the updated TokenX client.'};
  const exact=value.toLocaleString('en-US',{maximumFractionDigits:6});
  const text=value>0&&value<0.01?'< 0.01':value.toLocaleString('en-US',value>=1000000?{notation:'compact',maximumFractionDigits:2}:{maximumFractionDigits:2});
  const covered=priced-provisional;
  const coverage=covered.toLocaleString('en-US')+' '+(covered===1?'request':'requests')+' priced at published rates';
  const details=[];
  if(provisional)details.push('Provisional: '+provisional.toLocaleString('en-US')+' using comparable model rates ('+
    Number(usage.provisionalCredits||0).toLocaleString('en-US',{maximumFractionDigits:2})+' credits).');
  if(historical)details.push('Historical estimate: '+historical.toLocaleString('en-US')+' previously unpriced ('+
    Number(usage.historicalEstimateCredits||0).toLocaleString('en-US',{maximumFractionDigits:2})+' credits, reporting only).');
  if(excluded)details.push(excluded.toLocaleString('en-US')+' '+(excluded===1?'request is':'requests are')+' excluded because usage or pricing is missing.');
  if(incomplete)details.push(incomplete.toLocaleString('en-US')+' priced '+(incomplete===1?'request has':'requests have')+' incomplete cache details; unspecified cache tokens were treated as ordinary input.');
  return {text,partial,title:'Estimated AI credits: '+exact+' · '+coverage+' · '+(details.length?details.join(' · '):'Based on reported tokens and published model prices.')};
}
function aiCreditCell(row){
  const view=aiCreditView(row.ai_credits),td=cell('','ai-credit-cell');
  const link=button('',()=>openDaily(row,'credits'));link.className='daily-usage-link ai-credit-link';
  link.title=view.title+' · View credit history';link.setAttribute('aria-label','View AI credit usage for '+(row.note||row.prefix));
  const value=document.createElement('span');value.textContent=view.text;link.append(value);
  const arrow=document.createElement('span');arrow.className='usage-chevron';arrow.textContent='›';arrow.setAttribute('aria-hidden','true');link.append(arrow);td.append(link);
  return td;
}
function licenseState(row,at=Date.now()/1000){
  if(row.status==='replaced')return 'replaced';
  if(row.status==='disabled')return 'disabled';
  if(row.expires_at&&row.expires_at<=at)return 'expired';
  const mode=row.quota?.mode||row.quota_mode||(row.credit_limit!=null?'credits':row.daily_limit_minutes!=null||row.usage?.limitSeconds!=null?'time':'none');
  if(mode==='credits'&&row.quota?.accountingBlocked)return 'accounting';
  if(mode==='credits'&&row.quota?.exhausted)return 'credit-limit';
  if(mode==='time'&&row.usage?.quotaExhausted)return 'quota';
  return row.device_hash?'bound':'unused';
}
const nameCollator=new Intl.Collator('zh-Hans-CN-u-co-pinyin',{sensitivity:'base',numeric:true});
function compareRecords(mode){
  return (a,b)=>{
    const left=(a.note||'').trim(),right=(b.note||'').trim();
    const byName=()=>nameCollator.compare(left,right)||String(a.id).localeCompare(String(b.id));
    if(mode==='name_asc'||mode==='name_desc'){
      if(!left&&right)return 1;if(left&&!right)return -1;
      return (mode==='name_desc'?-1:1)*byName();
    }
    if(mode==='activated_asc'||mode==='activated_desc'){
      if(a.activated_at==null&&b.activated_at!=null)return 1;
      if(a.activated_at!=null&&b.activated_at==null)return -1;
      if(a.activated_at==null&&b.activated_at==null)return byName();
      return (mode==='activated_desc'?-1:1)*(a.activated_at-b.activated_at)||byName();
    }
    return (b.created_at||0)-(a.created_at||0)||byName();
  };
}
function openFullCode(row){$('full-code-user').textContent=row.note||row.prefix;$('full-code-value').textContent=row.code;$('full-code-dialog').showModal();}
function closeFullCode(){$('full-code-value').textContent='';$('full-code-user').textContent='';$('full-code-dialog').close();}
function codes(records){$('codes').value=records.map(r=>r.code).join('\n');$('issued-summary').textContent=records.length+' code'+(records.length===1?'':'s')+' created · Saved to your list';$('copy').textContent=records.length===1?'Copy code':'Copy all';$('issued').hidden=false;}

const calendarState={};
const calendarBindings=[['expiry','expiry-calendar','expiry-calendar-button','expiry-calendar-label'],['renew-expiry','renew-calendar','renew-calendar-button','renew-calendar-label']];
const monthNames=['January','February','March','April','May','June','July','August','September','October','November','December'];
function isoLocalDate(d){const pad=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
function parseLocalDate(value){if(!value)return null;const [y,m,d]=value.split('-').map(Number);return new Date(y,m-1,d);}
function updateCalendarLabel(binding){const value=$(binding[0]).value;$(binding[3]).textContent=value?parseLocalDate(value).toLocaleDateString('en-US',{year:'numeric',month:'short',day:'numeric'}):'Choose a date';}
function buildCalendar(binding){
  const [inputId,popoverId,buttonId,labelId]=binding,popover=$(popoverId),state=calendarState[popoverId];popover.replaceChildren();
  const head=document.createElement('div');head.className='calendar-head';
  const prev=button('‹',()=>{state.month=new Date(state.month.getFullYear(),state.month.getMonth()-1,1);buildCalendar(binding);});prev.className='calendar-nav';prev.setAttribute('aria-label','Previous month');
  const title=document.createElement('strong');title.textContent=monthNames[state.month.getMonth()]+' '+state.month.getFullYear();
  const next=button('›',()=>{state.month=new Date(state.month.getFullYear(),state.month.getMonth()+1,1);buildCalendar(binding);});next.className='calendar-nav';next.setAttribute('aria-label','Next month');head.append(prev,title,next);popover.append(head);
  const grid=document.createElement('div');grid.className='calendar-grid';const today=new Date();const selected=$(inputId).value;
  for(const day of ['S','M','T','W','T','F','S']){const label=document.createElement('div');label.className='calendar-weekday';label.textContent=day;grid.append(label);}
  const first=new Date(state.month.getFullYear(),state.month.getMonth(),1);const start=new Date(first.getFullYear(),first.getMonth(),1-first.getDay());
  for(let i=0;i<42;i++){const d=new Date(start.getFullYear(),start.getMonth(),start.getDate()+i),value=isoLocalDate(d);const item=button(String(d.getDate()),()=>{ $(inputId).value=value;updateCalendarLabel(binding);popover.hidden=true;$(buttonId).setAttribute('aria-expanded','false');});item.className='calendar-day';if(d.getMonth()!==state.month.getMonth())item.classList.add('outside');if(value===isoLocalDate(today))item.classList.add('today');if(value===selected)item.classList.add('selected');item.setAttribute('aria-label',d.toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric'}));grid.append(item);}
  popover.append(grid);const footer=document.createElement('div');footer.className='calendar-footer';const clear=button('Clear',()=>{$(inputId).value='';updateCalendarLabel(binding);popover.hidden=true;$(buttonId).setAttribute('aria-expanded','false');});const goToday=button('Today',()=>{const v=isoLocalDate(today);$(inputId).value=v;state.month=new Date(today.getFullYear(),today.getMonth(),1);updateCalendarLabel(binding);buildCalendar(binding);popover.hidden=true;$(buttonId).setAttribute('aria-expanded','false');});footer.append(clear,goToday);popover.append(footer);
}
for(const binding of calendarBindings){const [inputId,popoverId,buttonId]=binding;const trigger=$(buttonId);trigger.onclick=()=>{for(const other of calendarBindings){if(other[1]!==popoverId){$(other[1]).hidden=true;$(other[2]).setAttribute('aria-expanded','false');}}if($(popoverId).hidden){
   const selected=parseLocalDate($(inputId).value)||new Date();calendarState[popoverId]={month:new Date(selected.getFullYear(),selected.getMonth(),1)};buildCalendar(binding);
   const popover=$(popoverId),rect=trigger.getBoundingClientRect();popover.hidden=false;trigger.setAttribute('aria-expanded','true');
   const box=popover.getBoundingClientRect(),gap=7,edge=12;
   const topBelow=rect.bottom+gap,topAbove=rect.top-box.height-gap;
   const top=topBelow+box.height<=window.innerHeight-edge?topBelow:Math.max(edge,topAbove);
   const left=Math.max(edge,Math.min(rect.left,window.innerWidth-box.width-edge));
   popover.style.top=top+'px';popover.style.left=left+'px';
 }else{$(popoverId).hidden=true;trigger.setAttribute('aria-expanded','false');}};trigger.setAttribute('aria-expanded','false');updateCalendarLabel(binding);}
function closeCalendars(){for(const binding of calendarBindings){const popover=$(binding[1]);if(!popover.hidden){popover.hidden=true;$(binding[2]).setAttribute('aria-expanded','false');}}}
document.addEventListener('pointerdown',event=>{for(const binding of calendarBindings){const popover=$(binding[1]),trigger=$(binding[2]);if(!popover.hidden&&!popover.contains(event.target)&&!trigger.contains(event.target)){popover.hidden=true;trigger.setAttribute('aria-expanded','false');}}});
window.addEventListener('resize',closeCalendars,{passive:true});
document.addEventListener('scroll',closeCalendars,true);

const copySVG='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></svg>';
const checkSVG='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>';
async function copyCode(value,button){
 try{await navigator.clipboard.writeText(value);const icon=button.classList.contains('copy-icon');const before=button.innerHTML;button.innerHTML=icon?checkSVG:'Copied';button.classList.add('copied');button.title='Copied';setTimeout(()=>{button.innerHTML=before;button.classList.remove('copied');button.title='Copy code';},1500);message('Copied to clipboard.');}
 catch{message('Clipboard access was blocked. Select the code and copy it manually.',true);}
}
function cell(text,className=''){const td=document.createElement('td');td.className=className;td.textContent=text;return td;}
function button(label,handler){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=handler;return b;}
function localDateInput(seconds){
  const d=new Date(seconds*1000);const pad=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
function expirationValue(dateId,timeId,optional=false){
  const day=$(dateId).value,time=$(timeId).value.trim();
  if(!day)return optional?null:NaN;
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time))return NaN;
  return Math.floor(new Date(day+'T'+time).getTime()/1000);
}
function openRenew(row){
  renewId=row.id;$('renew-user').textContent=row.note||row.prefix;
  const value=localDateInput(row.expires_at||Math.floor(Date.now()/1000)+30*86400);
  $('renew-expiry').value=value.slice(0,10);$('renew-time').value=value.slice(11);updateCalendarLabel(calendarBindings[1]);
  $('renew-unlimited').checked=row.expires_at===null;
  syncRenewFields();
  $('renew-error').textContent='';$('renew-dialog').showModal();
}
function syncRenewFields(){
  const unlimited=$('renew-unlimited').checked;
  $('renew-expiry').disabled=unlimited;$('renew-calendar-button').disabled=unlimited;$('renew-time').disabled=unlimited;
  $('renew-time').required=!unlimited;
  if(unlimited)closeCalendars();
}
function closeRenew(){renewId=null;closeCalendars();$('renew-error').textContent='';$('renew-dialog').close();}
function openSavedCode(row){savedCodeId=row.id;$('saved-code').value='';$('saved-code-error').textContent='';$('saved-code-dialog').showModal();$('saved-code').focus();}
function closeSavedCode(){savedCodeId=null;$('saved-code').value='';$('saved-code-error').textContent='';$('saved-code-dialog').close();}
async function refresh(){
  await loadSources();
  const d=await api('licenses?offset='+offset+'&sort='+encodeURIComponent(sortValue));
  orderRevision=d.orderRevision;
  if(!secret)return;
  if(dailyRow){const latest=d.licenses.find(row=>row.id===dailyRow.id);if(latest)Object.assign(dailyRow,latest);}
  $('rows').replaceChildren();
  for(const row of d.licenses){
    const tr=document.createElement('tr');
    const user=sourceUserCell(row);tr.append(user);
    const codeCell=cell('','code-cell');
    if(row.code){
      const text=document.createElement('code');text.className='activation-code';text.textContent=row.code;text.title=row.code;text.tabIndex=0;text.setAttribute('role','button');text.setAttribute('aria-label','View full code for '+(row.note||row.prefix));text.onclick=()=>openFullCode(row);text.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openFullCode(row);}};
      const copy=button('',()=>copyCode(row.code,copy));copy.className='copy-icon';copy.innerHTML=copySVG;copy.title='Copy code';copy.setAttribute('aria-label','Copy activation code for '+(row.note||row.prefix));
      const line=document.createElement('div');line.className='code-inline';line.append(text,copy);codeCell.append(line);
    }else{
      const prefix=document.createElement('div');prefix.className='legacy-code';prefix.textContent=row.prefix+'…';
      prefix.title='Older code: add your saved original to display it here.';
      const line=document.createElement('div');line.className='legacy-inline';const add=button('Add code',()=>openSavedCode(row));add.title='Add saved original code';line.append(prefix,add);codeCell.append(line);
    }
    tr.append(codeCell);
    const state=licenseState(row);
    const status=cell('');const badge=document.createElement('span');badge.className='badge '+state;badge.textContent={quota:'Daily limit','credit-limit':'Credit limit',accounting:'Usage check',replaced:'Replaced',disabled:'Disabled',expired:'Expired',bound:'Active',unused:'Unused'}[state];if(state==='bound')badge.title='Activated and bound to a device. The usage dot indicates recent online activity.';status.append(badge);tr.append(status);
    const usage=cell('','usage-cell');
    usage.append(dailyUsageButton(row));tr.append(usage,aiCreditCell(row));
    const expiry=cell('','date-cell expiry-cell');const expiryValue=document.createElement('div');expiryValue.textContent=row.expires_at?date(row.expires_at):'No expiration';
    expiry.append(expiryValue);
    const lastSeen=Math.max(row.usage_last_seen_at||0,row.last_verified_at||0);
    const seen=cell(date(lastSeen),'date-cell');seen.title='Last successful contact. Usage report: '+date(row.usage_last_seen_at)+' · Authorization verified: '+date(row.last_verified_at);tr.append(expiry,seen);
    const actions=cell('','actions-cell');
    if(row.status!=='replaced'){
      const renew=button('Renew',()=>openRenew(row));renew.className='renew-action';renew.setAttribute('aria-label','Renew expiration for '+(row.note||row.prefix));actions.append(renew);
      const operation=row.status==='disabled'?'enable':'disable';
      const toggle=button(operation==='enable'?'Enable':'Disable',()=>action(async()=>{
        if(operation==='disable'&&!confirm('Disable this activation code?'))return;
        await api('licenses/'+row.id+'/'+operation,{});await refresh();message('Updated successfully.');
      }));toggle.className='toggle-action';actions.append(toggle);
    }
    const deleteButton=button('',()=>action(async()=>{
      if(!confirm('Delete this activation-code record permanently? This cannot be undone.'))return;
      await api('licenses/'+row.id,undefined,'DELETE');await refresh();message('Record deleted.');
    }));deleteButton.innerHTML='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3.5 5.5h13M8 5.5V3.7h4v1.8m-6.5 0 .7 10.8h7.6l.7-10.8M8 8.5v5.2m4-5.2v5.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';deleteButton.className='delete-action';deleteButton.title='Delete record';deleteButton.setAttribute('aria-label','Delete record for '+(row.note||row.prefix));actions.append(deleteButton);
    tr.append(actions);$('rows').append(tr);
  }
  if(!d.licenses.length){const tr=document.createElement('tr');const td=cell('No activation codes yet. Create your first code above.','empty-state');td.colSpan=8;tr.append(td);$('rows').append(tr);}
  $('previous').disabled=offset===0;$('next').disabled=d.licenses.length<100;$('page').textContent='Page '+(offset/100+1);
}
function signOut(){tokenFitObserver.disconnect();secret='';window.dispatchEvent(new CustomEvent('tokenx-admin-session',{detail:{signedIn:false}}));sourceGeneration++;sources=[];$('source-cards').replaceChildren();$('source-menu').replaceChildren();closeEditSource();$('secret').value='';$('codes').value='';$('issued').hidden=true;$('rows').replaceChildren();closeSavedCode();closeRenew();closeFullCode();closeDaily();$('workspace').hidden=true;$('login').hidden=false;$('logout').hidden=true;}
$('login-form').onsubmit=e=>{e.preventDefault();action(async()=>{secret=$('secret').value.trim();await refresh();$('secret').value='';$('login').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;message('');window.dispatchEvent(new CustomEvent('tokenx-admin-session',{detail:{signedIn:true}}));void refreshUsage();});};
$('logout').onclick=()=>{signOut();message('Signed out.');};
$('issue-form').onsubmit=e=>{
  e.preventDefault();action(async()=>{
    if(!sources.some(s=>s.id===selectedSource&&s.available))throw Error('Choose an available token source.');
    const expiresAt=expirationValue('expiry','expiry-time',true);
    if(expiresAt!==null&&(!Number.isFinite(expiresAt)||expiresAt<=Date.now()/1000))throw Error('Choose a future date and a 24-hour time in HH:mm format.');
    const deviceLimit=Number($('device-count').value);if(!Number.isInteger(deviceLimit)||deviceLimit<1||deviceLimit>100)throw Error(errors.invalid_device_limit);
    const total=Number($('count').value);if(!Number.isInteger(total)||total<1||total>100)throw Error(errors.invalid_count);
    const daily=dailyCreateValues();
    const services=readServiceChoices('issue');
    const generated=[];
    for(let start=0;start<total;start+=10){
      const d=await api('licenses',{note:$('note').value.trim()+(total>10?' '+(start+1)+'–'+Math.min(start+10,total):''),count:Math.min(10,total-start),expiresAt,sourceId:selectedSource,deviceLimit,services,...daily});
      generated.push(...d.codes);codes(generated);
    }
    offset=0;await refresh();message('Created '+generated.length+' activation code'+(generated.length===1?'':'s')+'.');
  });
};
$('renew-unlimited').onchange=()=>{syncRenewFields();$('renew-error').textContent='';};
// Select the existing HH:mm value on focus so typing replaces a full field.
// Also accept 4 digits from mobile number keyboards, then normalize on blur.
for(const id of ['expiry-time','renew-time','daily-reset','edit-daily-reset']){
  $(id).onfocus=()=>$(id).select();
  $(id).onblur=()=>{const value=$(id).value.trim();if(/^\d{4}$/.test(value))$(id).value=value.slice(0,2)+':'+value.slice(2);if(id==='daily-reset')updateCreateLimit();};
}
$('renew-form').onsubmit=e=>{
  e.preventDefault();action(async()=>{
    if(!renewId)return;
    const expiresAt=$('renew-unlimited').checked?null:expirationValue('renew-expiry','renew-time');
    if(expiresAt!==null&&(!Number.isFinite(expiresAt)||expiresAt<=Date.now()/1000)){$('renew-error').textContent='Choose a future date and a 24-hour time in HH:mm format.';return;}
    try{await api('licenses/'+renewId+'/renew',{expiresAt});}
    catch(error){$('renew-error').textContent=error.message;return;}
    closeRenew();await refresh();message('Expiration updated.');
  });
};
$('cancel-renew').onclick=closeRenew;
$('renew-dialog').addEventListener('cancel',()=>{renewId=null;$('renew-error').textContent='';});
$('saved-code-form').onsubmit=e=>{
  e.preventDefault();action(async()=>{
    if(!savedCodeId)return;
    try{await api('licenses/'+savedCodeId+'/store-code',{code:$('saved-code').value.trim()});}
    catch(error){$('saved-code-error').textContent=error.message;return;}
    closeSavedCode();await refresh();message('Saved code restored. Its status and device binding are unchanged.');
  });
};
$('cancel-saved-code').onclick=closeSavedCode;
$('saved-code-dialog').addEventListener('cancel',()=>{savedCodeId=null;$('saved-code').value='';});
$('copy').onclick=()=>copyCode($('codes').value,$('copy'));
$('clear-codes').onclick=()=>{$('codes').value='';$('issued').hidden=true;};


function setSort(value){
  if(busy)return;
  const option=$('sort-menu').querySelector('[data-value="'+value+'"]');if(!option)return;
  sortValue=value;$('sort-label').textContent=option.textContent;
  for(const item of $('sort-menu').querySelectorAll('[role="option"]'))item.setAttribute('aria-selected',String(item===option));
  $('sort-menu').hidden=true;$('sort-trigger').setAttribute('aria-expanded','false');offset=0;action(refresh);
}
$('sort-trigger').onclick=()=>{const open=$('sort-menu').hidden;$('sort-menu').hidden=!open;$('sort-trigger').setAttribute('aria-expanded',String(open));};
$('sort-menu').onclick=event=>{const option=event.target.closest('[data-value]');if(option)setSort(option.dataset.value);};
$('sort-trigger').onkeydown=event=>{if(event.key==='Escape'){$('sort-menu').hidden=true;$('sort-trigger').setAttribute('aria-expanded','false');}};
document.addEventListener('pointerdown',event=>{if(!$('sort-menu').hidden&&!event.target.closest('.sort-picker')){$('sort-menu').hidden=true;$('sort-trigger').setAttribute('aria-expanded','false');}});
$('close-full-code').onclick=closeFullCode;
$('copy-full-code').onclick=()=>copyCode($('full-code-value').textContent,$('copy-full-code'));
$('full-code-dialog').addEventListener('cancel',()=>{$('full-code-value').textContent='';$('full-code-user').textContent='';});
$('refresh').onclick=()=>action(refresh);
$('previous').onclick=()=>action(async()=>{offset=Math.max(0,offset-100);await refresh();});
$('next').onclick=()=>action(async()=>{offset+=100;await refresh();});
window.addEventListener('pagehide',signOut);

// Source management uses the same administrator transport as connection checks.
let sources=[],selectedSource='default',editingSourceId=null,sourceGeneration=0,usageLoading=false;
const editSVG='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m12.5 4 3.5 3.5M4 12.5 13.5 3a1.8 1.8 0 0 1 2.5 0l1 1a1.8 1.8 0 0 1 0 2.5L7.5 16l-4.5 1z" stroke-linejoin="round"/></svg>';
const eyeSVG='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z"/><circle cx="10" cy="10" r="2"/></svg>';
const sourceApi=(action,values={})=>api('upstream-check',{action,...values});
async function loadSources(){
  const generation=sourceGeneration,d=await sourceApi('list-sources');
  if(!secret||generation!==sourceGeneration)return;
  sources=d.sources;
  if(!sources.some(s=>s.id===selectedSource&&s.available))selectedSource=sources.find(s=>s.available)?.id||'';
  $('source-value').textContent=sources.find(s=>s.id===selectedSource)?.name||'No available source';
  renderSources();renderSourceMenu();
}
function sourceUserCell(row){
  const td=cell('','user-cell'),line=document.createElement('div');line.className='user-inline';
  const source=sources.find(s=>s.id===row.source_id);
  const tag=document.createElement('span');tag.className='source-key';tag.textContent=source?.key||'?';tag.title='Token source: '+(source?.name||row.source_id);tag.setAttribute('aria-label',tag.title);
  const name=button(row.note||'No name',()=>openDaily(row));
  name.className='user-name';name.title=row.note||'No name';
  name.setAttribute('aria-label','View account details for '+(row.note||row.prefix));
  line.append(tag,name);td.append(line);return td;
}
function fitSourceToken(token){
  if(!token.isConnected)return;
  const revealed=token.parentElement.querySelector('.reveal-token')?.getAttribute('aria-pressed')==='true';
  token.style.fontSize='12px';token.style.letterSpacing=revealed?'0px':'1px';
  if(!revealed||token.clientWidth<=0)return;
  // Measure rendered text locally; never truncate or modify the copied value.
  const range=document.createRange();range.selectNodeContents(token);
  const width=range.getBoundingClientRect().width;range.detach();
  if(width>token.clientWidth-2)token.style.fontSize=Math.floor(1200*(token.clientWidth-2)/width)/100+'px';
}
const tokenFitObserver=new ResizeObserver(entries=>{for(const entry of entries)fitSourceToken(entry.target);});
function renderSources(){
  tokenFitObserver.disconnect();
  $('source-cards').replaceChildren();
  for(const source of sources){
    const card=document.createElement('article');card.className='source-card';
    card.innerHTML='<div class="source-card-head"><h3><span class="source-key"></span><span class="source-name"></span><button type="button" class="edit-user edit-source"></button></h3><span class="source-status"></span></div>'+
      '<div class="source-token"><code>gh••••••••••••••••</code><button type="button" class="reveal-token" aria-pressed="false"></button><button type="button" class="copy-token"></button></div>'+
      '<div class="credit-values"><span class="credit-used"></span><span class="credit-limit"></span><span class="credit-percent"></span></div><div class="credit-track"><div class="credit-fill"></div></div>'+
      '<div class="credit-meta"><span class="credit-kind"></span><span class="credit-reset"></span></div><div class="source-card-footer"><span class="assigned-count"></span><button type="button" class="source-check-button">Check connection</button></div><div class="source-check" role="status"></div>';
    const find=selector=>card.querySelector(selector),usage=source.usage;
    find('.source-key').textContent=source.key;find('.source-name').textContent=source.name;find('.source-name').title=source.name;
    const status=source.credentialError?'Credential invalid':!source.available?'Unavailable':source.usageError?'Usage unavailable':source.usageStale?'Last snapshot':usage?'Connected':'Ready';
    find('.source-status').textContent=status;find('.source-status').classList.toggle('unavailable',!source.available||!!source.usageError);
    find('.credit-values').classList.toggle('unavailable',!usage);
    find('.credit-used').textContent=usage?usage.creditsUsed.toLocaleString('en-US'):'Usage unavailable';
    find('.credit-limit').textContent=usage?(usage.unlimited?' / Unlimited':' / '+usage.entitlement.toLocaleString('en-US')):'';
    const percent=usage&&!usage.unlimited?usage.creditsUsed/usage.entitlement*100:null;
    find('.credit-percent').textContent=percent===null?'':percent.toFixed(1)+'%';
    find('.credit-track').classList.toggle('unknown',percent===null);find('.credit-fill').hidden=percent===null;
    if(percent!==null)find('.credit-fill').style.width=Math.min(100,Math.max(0,percent))+'%';
    find('.credit-kind').textContent=usage?'AI credits used':'No usage snapshot';
    find('.credit-reset').textContent=usage?.resetDate?'Resets '+usage.resetDate:usage?'Reset date unavailable':'Refresh to check usage';
    find('.assigned-count').textContent=source.assignedCount+' assigned code'+(source.assignedCount===1?'':'s');
    find('.source-check').textContent=usage?(source.usageError?'Last available · ':'Updated ')+date(usage.fetchedAt):source.usageError?'Usage could not be read. Try again later.':'No usage data yet.';
    const edit=find('.edit-source');edit.innerHTML=editSVG;edit.title='Edit account name';edit.setAttribute('aria-label','Edit account name for '+source.name);
    edit.onclick=()=>{editingSourceId=source.id;$('edit-source-name').setCustomValidity('');$('edit-source-name').value=source.name;$('edit-source-dialog').showModal();$('edit-source-name').focus();};
    const token=find('.source-token code'),reveal=find('.reveal-token'),copy=find('.copy-token');
    let revealed=false,tokenBusy=false;
    reveal.innerHTML=eyeSVG;reveal.title='Show GitHub token';reveal.setAttribute('aria-label',reveal.title);
    reveal.onclick=async()=>{
      if(tokenBusy)return;
      if(revealed){revealed=false;token.textContent='gh••••••••••••••••';reveal.title='Show GitHub token';reveal.setAttribute('aria-label',reveal.title);reveal.setAttribute('aria-pressed','false');fitSourceToken(token);return;}
      tokenBusy=true;reveal.disabled=true;
      try{const d=await sourceApi('reveal-source-token',{sourceId:source.id});if(!secret||!card.isConnected)return;token.textContent=d.token;revealed=true;reveal.title='Hide GitHub token';reveal.setAttribute('aria-label',reveal.title);reveal.setAttribute('aria-pressed','true');fitSourceToken(token);}
      catch(e){message(e.message,true);}finally{tokenBusy=false;reveal.disabled=!source.configured;}
    };
    copy.innerHTML=copySVG;copy.title='Copy GitHub token';copy.setAttribute('aria-label',copy.title);
    copy.onclick=async()=>{if(tokenBusy)return;tokenBusy=true;copy.disabled=true;try{
      const d=await sourceApi('reveal-source-token',{sourceId:source.id});if(!secret||!card.isConnected)return;
      try{await navigator.clipboard.writeText(d.token);message('GitHub token copied.');}
      catch{token.textContent=d.token;revealed=true;reveal.title='Hide GitHub token';reveal.setAttribute('aria-label',reveal.title);reveal.setAttribute('aria-pressed','true');fitSourceToken(token);message('Select the token to copy it manually.');}
    }catch(e){message(e.message,true);}finally{tokenBusy=false;copy.disabled=!source.configured;}};
    reveal.disabled=copy.disabled=!source.configured;
    find('.source-check-button').disabled=!source.configured||source.enabled===false;
    find('.source-check-button').onclick=()=>action(async()=>{const target=find('.source-check');target.textContent='Checking connection…';try{const d=await api('upstream-check',{sourceId:source.id});target.textContent='Verified · '+d.models.length+' OpenAI models available';source.credentialError=null;source.available=true;find('.source-status').textContent='Connected';find('.source-status').classList.remove('unavailable');if(!selectedSource){selectedSource=source.id;$('source-value').textContent=source.name;}renderSourceMenu();}catch(e){target.textContent=e.message;find('.source-status').textContent='Check failed';find('.source-status').classList.add('unavailable');throw e;}});
    $('source-cards').append(card);tokenFitObserver.observe(token);
  }
}
async function refreshUsage({reloadSources=false}={}){
  if(usageLoading||!secret||$('workspace').hidden)return;
  usageLoading=true;$('refresh-usage').disabled=true;
  const generation=sourceGeneration,revision=messageRevision;
  let failure=null,completed=0;
  try{
    if(reloadSources)await loadSources();
    const queue=sources.filter(s=>s.configured&&s.enabled!==false).map(s=>s.id);
    const run=async()=>{while(queue.length&&secret&&generation===sourceGeneration){const id=queue.shift();try{
      const d=await sourceApi('source-usage',{sourceId:id});if(!secret||generation!==sourceGeneration)return;
      const source=sources.find(s=>s.id===id);if(source)Object.assign(source,d);renderSources();completed++;
      if(d.usageError)failure=errors[d.usageError]||'Usage could not be updated. The last available snapshot has been kept.';
    }catch(e){failure=e.message;}}};
    await Promise.all([run(),run()]);
    // Source refresh can reconcile the actual GitHub credit counter into each
    // license. Reload the user list so it never keeps the pre-reconciliation
    // values until the separate table Refresh button is clicked.
    if(completed&&secret&&generation===sourceGeneration)await refresh();
  }catch(e){failure=e.message;}
  finally{
    if(secret&&generation===sourceGeneration){
      // A successful refresh clears only its own old error. A concurrent user
      // action owns any newer message, and one failed account keeps the error.
      if(messageRevision===revision||messageOwner==='usage'){
        if(failure)message(failure,true,'usage');
        else if(completed&&messageOwner==='usage')message('');
      }
      usageLoading=false;$('refresh-usage').disabled=false;
    }else usageLoading=false;
  }
}
function closeSourceMenu(){$('source-menu').hidden=true;$('source-trigger').setAttribute('aria-expanded','false');}
function renderSourceMenu(){
  $('source-menu').replaceChildren();
  for(const source of sources){
    const item=button(source.name,()=>{selectedSource=source.id;$('source-value').textContent=source.name;renderSourceMenu();closeSourceMenu();$('source-trigger').focus();});
    item.setAttribute('role','option');item.setAttribute('aria-selected',String(source.id===selectedSource));
    if(!source.available){item.disabled=true;const hint=document.createElement('small');hint.textContent='Unavailable';item.append(hint);}
    $('source-menu').append(item);
  }
}
$('source-trigger').onclick=()=>{const open=$('source-menu').hidden;$('source-menu').hidden=!open;$('source-trigger').setAttribute('aria-expanded',String(open));if(open)$('source-menu').querySelector('[aria-selected="true"]')?.focus();};
$('source-menu').onkeydown=e=>{const items=[...$('source-menu').querySelectorAll('button:not(:disabled)')],i=items.indexOf(document.activeElement);if(items.length&&(e.key==='ArrowDown'||e.key==='ArrowUp')){e.preventDefault();items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus();}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('source-menu').hidden){closeSourceMenu();$('source-trigger').focus();}});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.source-picker'))closeSourceMenu();});
$('refresh-usage').onclick=()=>action(()=>refreshUsage({reloadSources:true}));
setInterval(()=>{if(!document.hidden)void refreshUsage();},60000);
function closeEditSource(){editingSourceId=null;$('edit-source-dialog').close();$('edit-source-name').value='';}
$('cancel-edit-source').onclick=closeEditSource;
$('edit-source-dialog').addEventListener('cancel',()=>{editingSourceId=null;$('edit-source-name').value='';});
$('edit-source-name').oninput=()=>{$('edit-source-name').setCustomValidity('');};
$('edit-source-form').onsubmit=e=>{e.preventDefault();action(async()=>{
  const name=$('edit-source-name').value.trim();if(!name){$('edit-source-name').setCustomValidity('Enter an account name.');$('edit-source-name').reportValidity();return;}
  await sourceApi('rename-source',{sourceId:editingSourceId,name});closeEditSource();await refresh();message('Account name updated.');
});};

// Daily periods and quota are authoritative server values, in Beijing (UTC+8).
let dailyRow=null,dailyRange=7,dailyHistory=[],selectedDay=null,dailyGeneration=0,dailySaving=false,dailyMode='time',dailyCredits=null,dailyNameDraft=null;
const dailyNameSaves=new Map();
let dailySourceSaving=false,dailySourceGeneration=0;
function dailySourceStatus(text,error=false){const status=$('daily-source-status');status.textContent=text;status.hidden=!text;status.classList.toggle('error',error);}
function closeDailySource(focus=false){$('daily-source-menu').hidden=true;$('daily-source-trigger').setAttribute('aria-expanded','false');if(focus)$('daily-source-trigger').focus();}
function resetDailySource(){dailySourceGeneration++;dailySourceSaving=false;closeDailySource();dailySourceStatus('');}
function renderDailySource(){
  if(!dailyRow)return;
  const source=sources.find(s=>s.id===dailyRow.source_id),label=source?.key||'?';
  $('daily-source-value').textContent=label;
  const title='Source '+label+': '+(source?.name||dailyRow.source_id||'Unavailable');
  const trigger=$('daily-source-trigger');trigger.title=title;trigger.setAttribute('aria-label',title+'. Change token source');
  trigger.disabled=dailySourceSaving||dailyRow.status==='replaced'||!sources.length;
  trigger.setAttribute('aria-busy',String(dailySourceSaving));
}
function renderDailySourceMenu(){
  const menu=$('daily-source-menu');menu.replaceChildren();
  for(const source of sources){
    const selected=source.id===dailyRow?.source_id,item=button('',()=>{closeDailySource(true);void changeDailySource(source.id);});
    item.setAttribute('role','option');item.setAttribute('aria-selected',String(selected));item.dataset.sourceId=source.id;
    const key=document.createElement('span');key.className='source-key';key.textContent=source.key;
    const name=document.createElement('span');name.className='source-option-name';name.textContent=source.name;
    if(!source.available){const hint=document.createElement('small');hint.textContent='Unavailable';name.append(hint);item.disabled=true;}
    item.append(key,name);if(selected){const check=document.createElement('span');check.className='source-option-check';check.textContent='✓';check.setAttribute('aria-hidden','true');item.append(check);}
    menu.append(item);
  }
}
function openDailySource(last=false){
  if(!dailyRow||$('daily-source-trigger').disabled)return;
  renderDailySourceMenu();$('daily-source-menu').hidden=false;$('daily-source-trigger').setAttribute('aria-expanded','true');
  const enabled=[...$('daily-source-menu').querySelectorAll('button:not(:disabled)')];
  (last?enabled.at(-1):enabled.find(item=>item.getAttribute('aria-selected')==='true')||enabled[0])?.focus();
}
async function changeDailySource(sourceId){
  if(!dailyRow||dailySourceSaving||dailyRow.status==='replaced'||sourceId===dailyRow.source_id)return;
  if(!sources.some(s=>s.id===sourceId&&s.available)){dailySourceStatus(errors.source_unavailable,true);return;}
  const row=dailyRow,generation=sourceGeneration,operation=++dailySourceGeneration;
  const current=()=>!!secret&&sourceGeneration===generation&&operation===dailySourceGeneration&&dailyRow?.id===row.id;
  dailySourceSaving=true;closeDailySource();dailySourceStatus('Checking and updating source…');renderDailySource();
  let saved=false;
  try{
    const result=await api('licenses',{action:'set-source',id:row.id,sourceId,expectedSourceId:row.source_id});
    if(!secret||sourceGeneration!==generation)return;
    if(result.sourceId!==sourceId)throw Error('The source update could not be confirmed. Refresh the page to check.');
    saved=true;row.source_id=result.sourceId;if(current())dailyRow.source_id=result.sourceId;
    // Refresh source card counts and the source badge in the user list.
    await refresh();
    if(current())dailySourceStatus('Source updated. Connected devices switch on their next authorization refresh; reconnect TokenX to apply sooner.');
  }catch(error){
    if(!secret||sourceGeneration!==generation)return;
    if(!saved){try{await refresh();}catch{}}
    if(current())dailySourceStatus(saved?'Source saved. Refresh the page to update the user list.':error.message,!saved);
  }finally{if(current()){dailySourceSaving=false;renderDailySource();}}
}
$('daily-source-trigger').onclick=()=>{$('daily-source-menu').hidden?openDailySource():closeDailySource();};
$('daily-source-trigger').onkeydown=e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();openDailySource(e.key==='ArrowUp');}};
$('daily-source-menu').onkeydown=e=>{
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeDailySource(true);return;}
  if(e.key==='Tab'){closeDailySource();return;}
  const items=[...$('daily-source-menu').querySelectorAll('button:not(:disabled)')],index=items.indexOf(document.activeElement);
  if(!items.length||!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
  e.preventDefault();items[e.key==='Home'?0:e.key==='End'?items.length-1:(index+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus();
};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.daily-source-picker'))closeDailySource();});
const beijingFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function beijingDate(seconds){
  if(!Number.isFinite(seconds))return '—';
  const parts=Object.fromEntries(beijingFormatter.formatToParts(new Date(seconds*1000)).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day+' '+parts.hour+':'+parts.minute;
}
function knownUsage(seconds){return seconds==null?'—':usageDuration(seconds);}
function dailyValues(row){
  const usage=row.usage||{};
  return {...usage,limitSeconds:usage.limitSeconds===undefined?(row.daily_limit_minutes==null?null:row.daily_limit_minutes*60):usage.limitSeconds,
    resetTime:usage.resetTime||row.daily_reset_time||'00:00',pendingResetTime:usage.pendingResetTime||row.daily_pending_reset_time||null};
}
const QUOTA_MODES=['none','time','credits'];
function selectedQuotaMode(prefix){return QUOTA_MODES.find(mode=>$(prefix+'mode-'+mode).checked)||'none';}
function quotaValues(row){
  const usage=dailyValues(row),q=row.quota||{};
  const mode=QUOTA_MODES.includes(q.mode)?q.mode:QUOTA_MODES.includes(row.quota_mode)?row.quota_mode:row.credit_limit!=null?'credits':usage.limitSeconds!==null?'time':'none';
  return {...q,mode,creditLimit:q.creditLimit===undefined?row.credit_limit??null:q.creditLimit,
    resetTime:mode==='time'?(q.resetTime||usage.resetTime):null,pendingResetTime:mode==='time'?(q.pendingResetTime||usage.pendingResetTime||null):null};
}
function creditAmount(value){return Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:2}):'—';}
function quotaRule(row){
  const q=quotaValues(row),u=dailyValues(row);
  return q.mode==='credits'?creditAmount(q.creditLimit)+' AI credits total':q.mode==='time'?usageDuration(u.limitSeconds)+' / day · Resets at '+q.resetTime:'No usage limit';
}
function setQuotaMode(prefix,mode){
  for(const value of QUOTA_MODES)$(prefix+'mode-'+value).checked=value===mode;
  toggleDailyInputs(prefix);
}
function readDailyInputs(prefix){
  const mode=selectedQuotaMode(prefix);
  const value={quotaMode:mode,dailyLimit:null,creditLimit:null};
  if(mode==='time'){
    const reset=String($(prefix+'reset').value).trim()||'00:00';
    if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(reset))throw Error(errors.invalid_reset_time);
    value.resetTime=reset;
    const hours=Number($(prefix+'hours').value),minutes=Number($(prefix+'minutes').value);
    if(!$(prefix+'hours').value||!$(prefix+'minutes').value||!Number.isInteger(hours)||!Number.isInteger(minutes)||hours<0||hours>24||minutes<0||minutes>59||hours*60+minutes<=0||hours*60+minutes>1440)throw Error(errors.invalid_daily_limit);
    value.dailyLimit=hours*60+minutes;
  }else if(mode==='credits'){
    const text=String($(prefix+'credits').value).trim(),credits=Number(text);
    if(!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(text)||!Number.isFinite(credits)||credits<=0||credits>1000000)throw Error(errors.invalid_credit_limit);
    value.creditLimit=credits;
  }
  return value;
}
function dailyCreateValues(){return readDailyInputs('daily-');}
function toggleDailyInputs(prefix){
  const mode=selectedQuotaMode(prefix);
  $(prefix+'time-fields').hidden=mode!=='time';$(prefix+'credit-field').hidden=mode!=='credits';$(prefix+'reset-fields').hidden=mode!=='time';
  for(const suffix of ['hours','minutes']){$(prefix+suffix).disabled=mode!=='time';$(prefix+suffix).required=mode==='time';}
  $(prefix+'credits').disabled=mode!=='credits';$(prefix+'credits').required=mode==='credits';
  $(prefix+'reset').disabled=mode!=='time';$(prefix+'reset').required=mode==='time';
  if(prefix==='edit-daily-')$('edit-credit-note').hidden=mode!=='credits';
}
function updateCreateLimit(){
  toggleDailyInputs('daily-');
  const error=$('daily-create-error');
  try{
    dailyCreateValues();error.textContent='';error.hidden=true;
  }catch(e){error.textContent=e.message;error.hidden=false;}
}
for(const suffix of ['mode-none','mode-time','mode-credits','hours','minutes','credits','reset'])$('daily-'+suffix).addEventListener('input',updateCreateLimit);
function dailyUsageButton(row){
  const b=button('',()=>openDaily(row));b.className='daily-usage-link';b.setAttribute('aria-label','View daily usage for '+(row.note||row.prefix));
  const dot=document.createElement('span');dot.className='usage-dot'+(row.usage_online?' online':'');dot.setAttribute('aria-label',row.usage_tracked?(row.usage_online?'Online':'Offline'):'No usage reports');
  const value=document.createElement('span');value.textContent=row.usage_tracked?usageDuration(row.usage_seconds):'—';
  const arrow=document.createElement('span');arrow.className='usage-chevron';arrow.textContent='›';arrow.setAttribute('aria-hidden','true');b.append(dot,value,arrow);
  const usage=dailyValues(row);
  b.title=(row.usage_tracked?'All-time connected time: '+usageDuration(row.usage_seconds):'No usage reports received. Connected time is unknown.')+' · '+quotaRule(row)+' · View usage and settings';
  return b;
}
function resetDailyName(row=null){
  const input=$('daily-user-name'),status=$('daily-user-status'),save=$('save-daily-user');
  const pending=row&&dailyNameSaves.get(row.id),sameSession=pending&&pending.authorization===secret&&pending.generation===sourceGeneration;
  dailyNameDraft=row?{id:row.id,original:row.note||'',dirty:false,saving:!!pending}:null;
  input.value=sameSession?pending.name:row?.note||'';input.disabled=!!pending;input.setCustomValidity('');
  status.textContent='';status.classList.remove('error');save.textContent=pending?'Saving…':'Save';save.disabled=!row||!!pending;
}
function renderDailyName(){
  if(!dailyRow)return;
  if(!dailyNameDraft||dailyNameDraft.id!==dailyRow.id)resetDailyName(dailyRow);
  const draft=dailyNameDraft,input=$('daily-user-name'),save=$('save-daily-user');
  draft.saving=dailyNameSaves.has(draft.id);
  if(!draft.dirty&&!draft.saving){
    const current=dailyRow.note||'';
    if(current!==draft.original){draft.original=current;input.value=current;}
  }
  draft.dirty=input.value.trim()!==draft.original;
  input.disabled=draft.saving;save.disabled=draft.saving||!draft.dirty;save.textContent=draft.saving?'Saving…':'Save';
}
function openDaily(row,mode='time'){
  serviceDraft=null;
  $('account-services-result').textContent='';
  resetDailySource();
  dailyRow=row;dailyRange=7;selectedDay=null;dailyHistory=[];dailyCredits=null;dailyMode=mode==='credits'?'credits':'time';resetDailyName(row);
  $('daily-settings').hidden=true;$('daily-error').hidden=true;$('daily-edit-error').textContent='';
  renderDaily();$('daily-dialog').showModal();$(dailyMode==='credits'?'usage-credits-tab':'usage-time-tab').focus();void loadDailyHistory();
}
function closeDaily(){resetDailySource();dailyGeneration++;dailyRow=null;dailyHistory=[];dailyCredits=null;dailySaving=false;resetDailyName();$('daily-settings').hidden=true;$('daily-dialog').close();}
$('daily-user-name').oninput=()=>{
  $('daily-user-name').setCustomValidity('');$('daily-user-status').textContent='';$('daily-user-status').classList.remove('error');
  if(dailyNameDraft){dailyNameDraft.dirty=$('daily-user-name').value.trim()!==dailyNameDraft.original;renderDailyName();}
};
$('daily-user-form').onsubmit=async event=>{
  event.preventDefault();
  const row=dailyRow,draft=dailyNameDraft,input=$('daily-user-name'),status=$('daily-user-status');
  if(!row||!draft)return;
  if(dailyNameSaves.has(row.id)){status.textContent='Saving the previous name…';renderDailyName();return;}
  const name=input.value.trim();
  if(!name||name.length>180){input.setCustomValidity(!name?'Enter a user name.':'Use at most 180 characters.');input.reportValidity();return;}
  if(name===draft.original){renderDailyName();return;}
  const operation={name,authorization:secret,generation:sourceGeneration};
  const currentSession=()=>secret===operation.authorization&&sourceGeneration===operation.generation;
  const showSaved=(text='Saved')=>{
    if(!currentSession())return;
    row.note=name;
    // Reopening uses a fresh table-row object. Match the durable account ID,
    // not the old object/draft, while the per-account operation remains locked.
    if(dailyRow?.id===row.id&&dailyNameDraft?.id===row.id){
      dailyRow.note=name;dailyNameDraft.original=name;dailyNameDraft.dirty=false;input.value=name;
      status.textContent=text;status.classList.remove('error');
    }
  };
  dailyNameSaves.set(row.id,operation);draft.saving=true;status.textContent='';status.classList.remove('error');renderDailyName();let saved=false;
  try{
    await api('licenses',{action:'rename-user',id:row.id,note:name});saved=true;
    if(!currentSession())return;
    showSaved();await refresh();
    if(!currentSession())return;
    showSaved();message('User name updated.');
  }catch(error){
    if(!currentSession())return;
    if(saved)showSaved('Saved. Refresh the list to confirm.');
    else if(dailyRow?.id===row.id&&dailyNameDraft?.id===row.id){status.textContent=error.message;status.classList.add('error');}
    message(saved?'User name updated, but the list could not refresh.':error.message,!saved);
  }finally{
    if(dailyNameSaves.get(row.id)===operation)dailyNameSaves.delete(row.id);
    if(dailyRow?.id===row.id&&dailyNameDraft)renderDailyName();
  }
};
async function loadDailyHistory(){
  if(!dailyRow)return;
  const id=dailyRow.id,generation=++dailyGeneration,days=dailyRange,mode=dailyMode;
  $('daily-loading').hidden=false;$('daily-error').hidden=true;$('daily-chart').setAttribute('aria-busy','true');
  $('daily-loading').textContent=mode==='credits'?'Loading AI credit usage…':'Loading daily usage…';
  try{
    const d=await sourceApi(mode==='credits'?'license-credit-history':'license-usage-history',{id,days});
    if(!secret||generation!==dailyGeneration||dailyRow?.id!==id||dailyMode!==mode)return;
    if(d.quota)dailyRow.quota=d.quota;
    if(mode==='credits'){dailyCredits=d;dailyRow.ai_credits=d.total;}
    else{dailyRow.usage=d.usage;dailyHistory=d.history||[];}
    renderDaily();
  }catch(error){
    if(generation!==dailyGeneration||dailyRow?.id!==id||dailyMode!==mode)return;
    $('daily-error').textContent=error.message;$('daily-error').hidden=false;
  }finally{if(generation===dailyGeneration){$('daily-loading').hidden=true;$('daily-chart').setAttribute('aria-busy','false');}}
}
function switchDailyMode(mode,focus=false){
  if(!dailyRow||dailySaving||!['time','credits'].includes(mode))return;
  if(dailyMode!==mode){dailyGeneration++;dailyMode=mode;selectedDay=null;dailyHistory=[];dailyCredits=null;renderDaily();void loadDailyHistory();}
  if(focus)$(mode==='credits'?'usage-credits-tab':'usage-time-tab').focus();
}
document.querySelector('.usage-tabs').onclick=e=>{const tab=e.target.closest('[data-usage-mode]');if(tab)switchDailyMode(tab.dataset.usageMode);};
document.querySelector('.usage-tabs').onkeydown=e=>{
  const tab=e.target.closest('[data-usage-mode]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  e.preventDefault();switchDailyMode(e.key==='Home'?'time':e.key==='End'?'credits':dailyMode==='time'?'credits':'time',true);
};
function historyDays(usage){
  const current=Number.isFinite(usage.periodStart)?beijingDate(usage.periodStart).slice(0,10):dailyHistory[0]?.date;
  if(!current)return [];
  const start=Date.parse(current+'T00:00:00Z');
  return Array.from({length:dailyRange},(_,i)=>{
    const date=new Date(start-i*86400000).toISOString().slice(0,10);
    const periods=dailyHistory.filter(day=>day.date===date).sort((a,b)=>b.periodStart-a.periodStart);
    return periods.length?periods:[{date,usedSeconds:null,limitSeconds:null,tracked:false}];
  }).flat();
}
const historyKey=day=>String(day.periodStart??day.date);
const historyLabel=day=>Number.isFinite(day.periodStart)?beijingDate(day.periodStart):day.date;
function renderDaily(){
  if(!dailyRow)return;
  renderDailyName();
  renderAccountServices();
  renderDailySource();
  const row=dailyRow,usage=dailyValues(row),quota=quotaValues(row),tracked=usage.tracked===true||usage.tracked===1;
  $('daily-period').textContent=Number.isFinite(usage.periodStart)&&Number.isFinite(usage.periodEnd)?'Today: '+beijingDate(usage.periodStart)+' → '+beijingDate(usage.periodEnd)+' · Beijing (UTC+8)':'Daily periods use Beijing time (UTC+8).';
  $('daily-used').textContent=tracked?knownUsage(usage.usedSeconds):'—';
  $('daily-left').textContent=usage.limitSeconds===null?'No limit':tracked?knownUsage(usage.remainingSeconds):'—';
  $('daily-total').textContent=row.usage_tracked||usage.totalSeconds>0?knownUsage(usage.totalSeconds??row.usage_seconds):'—';
  $('daily-rule').textContent=quotaRule(row);
  const blocked=row.status!=='active'||row.expires_at&&row.expires_at*1000<=Date.now();
  let note=blocked?'Access is disabled, replaced, or expired. Quota changes do not enable it.':
    quota.mode==='credits'&&quota.accountingBlocked?'Credit usage could not be fully verified. Review the missing usage before continuing.':
    quota.mode==='credits'&&quota.exhausted?'Credit limit reached. Increase the assigned total to continue.':
    quota.mode==='time'&&usage.quotaExhausted?'Daily limit reached. Access resumes at the next reset.':
    quota.mode==='credits'?'Credits are drawn from the assigned total across all devices. No automatic reset.':quota.mode==='none'?'Usage is recorded without a cap.':'Access pauses when today’s allowance is used up.';
  if(quota.mode==='time'&&quota.pendingResetTime)note+=' Reset changes to '+quota.pendingResetTime+' after this period.';
  $('daily-rule-note').textContent=note;
  $('edit-daily').disabled=row.status==='replaced'||dailySaving;
  for(const b of document.querySelectorAll('[data-days]'))b.setAttribute('aria-pressed',String(Number(b.dataset.days)===dailyRange));
  for(const tab of document.querySelectorAll('[data-usage-mode]')){const selected=tab.dataset.usageMode===dailyMode;tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;tab.disabled=dailySaving;}
  $('usage-statistics').setAttribute('aria-labelledby',dailyMode==='credits'?'usage-credits-tab':'usage-time-tab');
  $('usage-statistics').classList.toggle('credit-statistics',dailyMode==='credits');
  $('daily-used-label').textContent='Today used';$('daily-left-label').textContent=dailyMode==='credits'?'Last '+dailyRange+' days':quota.mode==='credits'?'Time limit':'Remaining';
  $('daily-total-label').textContent='All-time total';
  if(dailyMode==='time'&&quota.mode==='credits')$('daily-left').textContent='Not applied';
  for(const id of ['daily-used','daily-left','daily-total']){$(id).removeAttribute('title');$(id).classList.remove('partial-estimate');}
  if(dailyMode==='credits'){renderCreditHistory();return;}
  setHistoryColumns(['Period starting','Time used','Daily limit','Result']);
  $('daily-chart').setAttribute('aria-label','Daily connected time');
  $('history-footnote').textContent='Each period starts at its recorded reset time in Beijing (UTC+8). “No report” is unknown, not zero. Earlier all-time usage cannot be split into days. Historical limits belong to their own periods.';
  const days=historyDays(usage),max=Math.max(120*60,...days.map(d=>d.tracked?d.usedSeconds||0:0));
  $('daily-chart').replaceChildren();$('daily-chart').classList.toggle('month',dailyRange===30);
  for(const [i,d] of [...days].reverse().entries()){
    const known=d.tracked&&d.usedSeconds!==null,text=historyLabel(d)+' · '+(known?knownUsage(d.usedSeconds):'No report');
    const b=button('',()=>{selectedDay=historyKey(d);renderDaily();const row=[...$('history-rows').children].find(tr=>tr.dataset.period===historyKey(d));row?.scrollIntoView({block:'nearest'});});
    b.setAttribute('aria-label',text);b.title=text;b.setAttribute('aria-pressed',String(selectedDay===historyKey(d)));
    const bar=document.createElement('span');bar.className='bar'+(!known?' unknown':d.limitSeconds!==null&&d.usedSeconds>=d.limitSeconds?' capped':'');bar.style.height=Math.max(2,(known?d.usedSeconds:0)/max*92)+'px';
    const label=document.createElement('span');label.className='bar-label';label.textContent=dailyRange===7?d.date.slice(5):i%5===0||i===days.length-1?d.date.slice(8):'·';
    b.append(bar,label);$('daily-chart').append(b);
  }
  const selected=days.find(d=>historyKey(d)===selectedDay);
  $('chart-selection').textContent=selected?historyLabel(selected)+' · '+(selected.tracked&&selected.usedSeconds!==null?knownUsage(selected.usedSeconds)+' used':'No report received'):'Select a day to see its exact time.';
  $('history-rows').replaceChildren();
  for(const d of days){
    const known=d.tracked&&d.usedSeconds!==null,capped=known&&d.limitSeconds!==null&&d.usedSeconds>=d.limitSeconds;
    const tr=document.createElement('tr');tr.dataset.period=historyKey(d);tr.classList.toggle('selected',historyKey(d)===selectedDay);
    tr.append(cell(historyLabel(d)),cell(known?knownUsage(d.usedSeconds):'—'),cell(!known?'—':d.limitSeconds===null?'No limit':knownUsage(d.limitSeconds)),cell(!known?'No report':capped?'Limit reached':d.usedSeconds===0?'No time used':'Within limit','daily-result'+(capped?' capped':'')));
    $('history-rows').append(tr);
  }
}
let serviceDraft=null;
function readServiceChoices(prefix){
  return {codex:$(prefix+'-service-codex').checked,claude:$(prefix+'-service-claude').checked,grok:$(prefix+'-service-grok').checked,antigravity:$(prefix+'-service-antigravity').checked,workbuddy:$(prefix+'-service-workbuddy').checked};
}
function grantsFor(row){return row.services?{codex:row.services.codex===true,claude:row.services.claude===true,grok:row.services.grok===true,antigravity:row.services.antigravity===true,workbuddy:row.services.workbuddy===true}:{codex:true,claude:false,grok:false,antigravity:false,workbuddy:false};}
function renderAccountServices(){
  const row=dailyRow;
  if(!row)return;
  if(!serviceDraft||serviceDraft.row!==row){
    serviceDraft={row,version:row.servicesVersion??0,dirty:false,saving:false};
  }
  if(!serviceDraft.dirty){
    const grants=grantsFor(row);
    $('account-service-codex').checked=grants.codex===true;
    $('account-service-claude').checked=grants.claude===true;
    $('account-service-grok').checked=grants.grok===true;
    $('account-service-antigravity').checked=grants.antigravity===true;
    $('account-service-workbuddy').checked=grants.workbuddy===true;
    serviceDraft.version=row.servicesVersion??0;
  }
  const selected=readServiceChoices('account');
  const disabled=row.status==='replaced'||serviceDraft.saving;
  $('account-service-codex').disabled=disabled;
  $('account-service-claude').disabled=disabled;
  $('account-service-grok').disabled=disabled;
  $('account-service-antigravity').disabled=disabled;
  $('account-service-workbuddy').disabled=disabled;
  $('account-no-services').hidden=selected.codex||selected.claude||selected.grok||selected.antigravity||selected.workbuddy;
  $('save-services').hidden=!serviceDraft.dirty;
  $('save-services').disabled=disabled;
}
for(const app of ['codex','claude','antigravity','grok','workbuddy']){
  $('issue-service-'+app).onchange=()=>{
    const choices=readServiceChoices('issue');
    $('issue-no-services').hidden=choices.codex||choices.claude||choices.grok||choices.antigravity||choices.workbuddy;
  };
  $('account-service-'+app).onchange=()=>{
    if(!dailyRow||!serviceDraft||serviceDraft.saving)return;
    const selected=readServiceChoices('account'),saved=grantsFor(dailyRow);
    serviceDraft.dirty=selected.codex!==saved.codex||selected.claude!==saved.claude||selected.grok!==saved.grok||selected.antigravity!==saved.antigravity||selected.workbuddy!==saved.workbuddy;
    $('account-services-result').textContent='';
    renderAccountServices();
  };
}
$('account-services').onsubmit=async event=>{
  event.preventDefault();
  if(!dailyRow||!serviceDraft?.dirty||serviceDraft.saving||dailyRow.status==='replaced')return;
  const row=dailyRow,draft=serviceDraft,services=readServiceChoices('account');
  const current=()=>!!secret&&dailyRow===row&&serviceDraft===draft;
  const feedback=$('account-services-result');
  draft.saving=true;feedback.classList.remove('error');feedback.textContent='Saving…';renderAccountServices();
  try{
    const result=await api('licenses',{action:'set-services',id:row.id,services,expectedServicesVersion:draft.version});
    if(!Number.isSafeInteger(result.servicesVersion)||result.services?.codex!==services.codex||result.services?.claude!==services.claude||result.services?.grok!==services.grok||result.services?.antigravity!==services.antigravity||result.services?.workbuddy!==services.workbuddy){
      throw Error('The service selection could not be confirmed. Reopen account details and try again.');
    }
    row.services=result.services;row.servicesVersion=result.servicesVersion;
    if(!current())return;
    draft.dirty=false;feedback.textContent='Saved';
  }catch(error){
    if(!current())return;
    if(error.code==='services_changed'){
      try{await refresh();}catch{}
      if(!current())return;
      draft.dirty=false;
    }
    feedback.textContent=error.message;feedback.classList.add('error');
  }finally{
    if(current()){draft.saving=false;renderAccountServices();}
  }
};
function setHistoryColumns(labels){
  $('history-columns').replaceChildren();for(const label of labels){const th=document.createElement('th');th.textContent=label;$('history-columns').append(th);}
}
function creditCoverage(summary){
  if(!summary?.reportedRequests)return 'No report';
  if(!summary.pricedRequests&&!summary.historicalEstimatedRequests)return 'Unpriced';
  if((summary.unpricedRequests||0)>(summary.historicalEstimatedRequests||0)||summary.incompleteRequests)return 'Partial';
  if(summary.provisionalRequests)return 'Provisional';
  if(summary.historicalEstimatedRequests)return 'Historical estimate';
  return 'Estimated';
}
function creditMetric(id,summary){
  const view=aiCreditView(summary);$(id).textContent=view.text;$(id).title=view.title;
}
function renderCreditHistory(){
  const data=dailyCredits,days=data?.history||[],quota=quotaValues(dailyRow),limited=quota.mode==='credits';
  if(limited){
    $('daily-period').textContent='Total assigned AI credits · Shared across all devices';
    $('daily-used-label').textContent='Used';$('daily-left-label').textContent='Remaining';$('daily-total-label').textContent='Assigned';
    $('daily-used').textContent=creditAmount(quota.usedCredits);
    $('daily-left').textContent=quota.accountingBlocked?'Unverified':creditAmount(quota.remainingCredits);
    $('daily-total').textContent=creditAmount(quota.creditLimit);
    $('daily-total').title='Total assigned credits. Increasing this total adds available credit without clearing recorded usage.';
    for(const id of ['daily-used','daily-left']){
      $(id).title=quota.accountingBlocked?'Some requests have no usable usage or price. Access needs review.':'Calculated cumulative usage across all devices; no daily reset.';
    }
  }else{
    $('daily-period').textContent=data?.toDate?'Today: '+data.toDate+' · AI credits · Beijing (UTC+8)':'AI credits · Beijing calendar days (UTC+8)';
    creditMetric('daily-used',data?.today);creditMetric('daily-left',data?.range);
    creditMetric('daily-total',data?.total||dailyRow.ai_credits);
  }
  setHistoryColumns(['Date','AI credits','Requests','Coverage']);
  $('daily-chart').setAttribute('aria-label','Daily estimated AI credits');
  $('history-footnote').textContent='Provisional estimates use comparable model rates until GitHub publishes a price. Historical estimates appear in reports only. Partial coverage indicates missing price or token details. Beijing calendar dates never reset the assigned credit allowance.';
  $('daily-chart').replaceChildren();$('daily-chart').classList.toggle('month',dailyRange===30);
  const maximum=Math.max(1,...days.map(d=>Number.isFinite(d.estimatedCredits)?d.estimatedCredits:0));
  for(const [i,d] of [...days].reverse().entries()){
    const view=aiCreditView(d),known=view.text!=='—',text=d.date+' · '+(known?view.text+' AI credits':creditCoverage(d));
    const b=button('',()=>{selectedDay=d.date;renderDaily();const item=[...$('history-rows').children].find(tr=>tr.dataset.period===d.date);item?.scrollIntoView({block:'nearest'});});
    b.setAttribute('aria-label',text);b.title=text+' · '+view.title;b.setAttribute('aria-pressed',String(selectedDay===d.date));
    const bar=document.createElement('span');bar.className='bar'+(!known?' unknown':view.partial?' partial':'');bar.style.height=Math.max(2,(known?d.estimatedCredits:0)/maximum*92)+'px';
    const label=document.createElement('span');label.className='bar-label';label.textContent=dailyRange===7?d.date.slice(5):i%5===0||i===days.length-1?d.date.slice(8):'·';
    b.append(bar,label);$('daily-chart').append(b);
  }
  const selected=days.find(d=>d.date===selectedDay),selection=selected?aiCreditView(selected):null;
  $('chart-selection').textContent=selected?selected.date+' · '+(selection.text==='—'?creditCoverage(selected):selection.text+' AI credits · '+creditCoverage(selected)):'Select a day to see its credit usage.';
  $('history-rows').replaceChildren();
  for(const d of days){
    const view=aiCreditView(d),coverage=creditCoverage(d),tr=document.createElement('tr');tr.dataset.period=d.date;tr.classList.toggle('selected',d.date===selectedDay);
    const credits=cell(view.text);credits.title=view.title;
    const result=cell(coverage,'daily-result'+(view.partial?' partial':''));result.title=view.title;
    tr.append(cell(d.date),credits,cell(d.reportedRequests?d.reportedRequests.toLocaleString('en-US'):'—'),result);$('history-rows').append(tr);
  }
}
document.querySelector('.history-ranges').onclick=e=>{const b=e.target.closest('[data-days]');if(b&&dailyRow&&!dailySaving&&Number(b.dataset.days)!==dailyRange){dailyRange=Number(b.dataset.days);selectedDay=null;dailyHistory=[];dailyCredits=null;renderDaily();void loadDailyHistory();}};
$('close-daily').onclick=closeDaily;
function isDialogBackdropClick(event,dialog){
  if(event.target!==dialog)return false;
  const bounds=dialog.getBoundingClientRect();
  return event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom;
}
$('daily-dialog').addEventListener('click',event=>{if(isDialogBackdropClick(event,$('daily-dialog')))closeDaily();});
$('daily-dialog').addEventListener('cancel',event=>{event.preventDefault();closeDaily();});
$('edit-daily').onclick=()=>{
  if(!dailyRow)return;
  const usage=dailyValues(dailyRow),minutes=(usage.limitSeconds??7200)/60;
  const quota=quotaValues(dailyRow);setQuotaMode('edit-daily-',quota.mode);
  $('edit-daily-hours').value=Math.floor(minutes/60);$('edit-daily-minutes').value=minutes%60;
  $('edit-daily-credits').value=quota.creditLimit??1000;
  $('edit-daily-reset').value=usage.pendingResetTime||usage.resetTime;
  $('daily-edit-error').textContent='';toggleDailyInputs('edit-daily-');$('daily-settings').hidden=false;$('edit-daily-mode-'+quota.mode).focus();
};
for(const suffix of ['mode-none','mode-time','mode-credits'])$('edit-daily-'+suffix).onchange=()=>{toggleDailyInputs('edit-daily-');$('daily-edit-error').textContent='';};
$('cancel-daily-edit').onclick=()=>{$('daily-settings').hidden=true;$('daily-edit-error').textContent='';};
$('daily-settings').onsubmit=async e=>{
  e.preventDefault();if(!dailyRow||dailySaving)return;
  let value;try{value=readDailyInputs('edit-daily-');}catch(error){$('daily-edit-error').textContent=error.message;return;}
  const row=dailyRow;dailySaving=true;dailyGeneration++;$('save-daily').disabled=true;$('daily-edit-error').textContent='';renderDaily();
  try{
    const d=await api('licenses',{action:'set-daily-limit',id:row.id,...value});
    if(!secret||dailyRow?.id!==row.id)return;
    row.usage=d.usage;row.quota=d.quota;row.quota_mode=value.quotaMode;row.credit_limit=value.creditLimit;row.daily_limit_minutes=value.dailyLimit;row.daily_pending_reset_time=d.quota?.pendingResetTime||d.usage?.pendingResetTime||null;
    $('daily-settings').hidden=true;renderDaily();await refresh();await loadDailyHistory();message('Usage limit updated. Recorded time and AI credit usage are preserved.');
  }catch(error){if(dailyRow?.id===row.id){const target=$('daily-settings').hidden?$('daily-error'):$('daily-edit-error');target.textContent=error.message;target.hidden=false;}}
  finally{dailySaving=false;$('save-daily').disabled=false;if(dailyRow)renderDaily();}
};
updateCreateLimit();

// Account device allowance and persisted manual order.
let orderRevision=null;
const originalUserCell=sourceUserCell;
sourceUserCell=row=>{
  const td=originalUserCell(row);td.dataset.userId=row.id;
  const handle=button('',()=>{});handle.className='drag-handle';handle.title='Drag to reorder · Arrow keys to move';handle.setAttribute('aria-label','Reorder '+(row.note||'user'));
  handle.innerHTML='<svg viewBox="0 0 12 18" fill="currentColor" aria-hidden="true"><circle cx="3" cy="4" r="1.2"/><circle cx="9" cy="4" r="1.2"/><circle cx="3" cy="9" r="1.2"/><circle cx="9" cy="9" r="1.2"/><circle cx="3" cy="14" r="1.2"/><circle cx="9" cy="14" r="1.2"/></svg>';
  td.querySelector('.user-inline').prepend(handle);return td;
};

async function commitCustomOrder(focusId){
  if(busy||!secret)return;
  const ids=[...$('rows').children].map(tr=>tr.querySelector('[data-user-id]')?.dataset.userId).filter(Boolean);
  busy=true;
  try{
    const d=await api('licenses',{action:'reorder-users',ids,revision:orderRevision});
    orderRevision=d.orderRevision;sortValue='custom';$('sort-label').textContent='Custom';
    $('sort-menu').querySelectorAll('[role=option]').forEach(option=>option.setAttribute('aria-selected',String(option.dataset.value==='custom')));
    $('sort-status').textContent='Custom order saved.';
    await refresh();
    if(focusId)$('rows').querySelector('[data-user-id="'+focusId+'"] .drag-handle')?.focus();
  }catch(error){message(error.message,true);try{await refresh();}catch{} }
  finally{busy=false;}
}
let previewDrag=null;
$('rows').addEventListener('pointerdown',event=>{
  const handle=event.target.closest('.drag-handle');if(!handle||event.button!==0||busy)return;
  const row=handle.closest('tr');previewDrag={handle,row,y:event.clientY,moved:false};handle.setPointerCapture(event.pointerId);event.preventDefault();
});
$('rows').addEventListener('pointermove',event=>{
  if(!previewDrag)return;const {row}=previewDrag;
  if(!previewDrag.moved&&Math.abs(event.clientY-previewDrag.y)<5)return;
  previewDrag.moved=true;row.classList.add('dragging');
  const target=[...$('rows').children].find(other=>other!==row&&event.clientY<other.getBoundingClientRect().top+other.getBoundingClientRect().height/2);
  if(target)$('rows').insertBefore(row,target);else $('rows').append(row);
  previewDrag.handle.setPointerCapture(event.pointerId);
});
$('rows').addEventListener('pointerup',()=>{if(!previewDrag)return;const {row,moved}=previewDrag;previewDrag=null;row.classList.remove('dragging');if(moved)commitCustomOrder();});
$('rows').addEventListener('pointercancel',()=>{if(!previewDrag)return;previewDrag.row.classList.remove('dragging');previewDrag=null;void refresh();});
$('rows').addEventListener('keydown',event=>{
  const handle=event.target.closest('.drag-handle');if(!handle||busy||!['ArrowUp','ArrowDown'].includes(event.key))return;
  event.preventDefault();const row=handle.closest('tr'),sibling=event.key==='ArrowUp'?row.previousElementSibling:row.nextElementSibling;if(!sibling)return;
  if(event.key==='ArrowUp')$('rows').insertBefore(row,sibling);else $('rows').insertBefore(sibling,row);
  commitCustomOrder(row.querySelector('[data-user-id]').dataset.userId);
});

const originalRenderDaily=renderDaily;
renderDaily=()=>{
  originalRenderDaily();if(!dailyRow)return;
  const count=dailyRow.bound_devices||0,limit=dailyRow.device_limit||1;
  $('device-bound').textContent=count+' of '+limit+' devices linked';
  if(document.activeElement!==$('device-limit-edit'))$('device-limit-edit').value=limit;
  $('device-summary-value').textContent=count+' / '+limit;
  $('edit-devices').setAttribute('aria-label','Edit allowed devices: '+count+' linked, '+limit+' allowed');
  $('edit-devices').disabled=dailyRow.status==='replaced';
};
const originalOpenDaily=openDaily;
openDaily=(row,mode='time')=>{$('device-save-note').textContent='';$('device-error').textContent='';$('device-settings').hidden=true;$('edit-devices').setAttribute('aria-expanded','false');lockAdminPage();originalOpenDaily(row,mode);};
$('edit-devices').onclick=()=>{const open=$('device-settings').hidden;$('device-settings').hidden=!open;$('edit-devices').setAttribute('aria-expanded',String(open));if(open)$('device-limit-edit').focus();};
let adminPageLock=null;
function lockAdminPage(){
  if(adminPageLock)return;
  const body=document.body,props=['position','top','left','right','width'];
  adminPageLock={y:window.scrollY,x:window.scrollX,styles:Object.fromEntries(props.map(key=>[key,body.style[key]]))};
  document.documentElement.classList.add('admin-modal-open');
  Object.assign(body.style,{position:'fixed',top:-adminPageLock.y+'px',left:'0',right:'0',width:'100%'});
}
function unlockAdminPage(){
  if(!adminPageLock)return;
  const previous=adminPageLock;adminPageLock=null;
  Object.assign(document.body.style,previous.styles);document.documentElement.classList.remove('admin-modal-open');window.scrollTo(previous.x,previous.y);
}
$('daily-dialog').addEventListener('close',unlockAdminPage);


$('save-device-limit').onclick=async()=>{
  if(!dailyRow||$('save-device-limit').disabled)return;
  const row=dailyRow,limit=Number($('device-limit-edit').value);
  if(!Number.isInteger(limit)||limit<1||limit>100){$('device-error').textContent=errors.invalid_device_limit;return;}
  $('save-device-limit').disabled=true;$('device-error').textContent='';
  try{
    await api('licenses',{action:'set-device-limit',id:row.id,deviceLimit:limit});
    if(!secret||dailyRow?.id!==row.id)return;
    row.device_limit=limit;await refresh();renderDaily();$('device-save-note').textContent='Device limit saved.';
  }catch(error){if(dailyRow?.id===row.id)$('device-error').textContent=error.message;}
  finally{$('save-device-limit').disabled=false;}
};
