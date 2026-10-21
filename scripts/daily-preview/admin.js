// Review-only state. October 7, 15:40 Beijing is the fixed example clock.
let dailyRow=null,dailyRange=7,selectedDay=null;
const periodDate=(offset=0)=>new Date(Date.UTC(2026,9,7+offset)).toISOString().slice(0,10);
const timeLabel=minutes=>minutes===null?'—':usageDuration(minutes*60);
function prepareDailyRow(row,index){
  row.dailyLimit=index===0?180:index===2?60:120;row.resetTime=index===2?'04:00':'00:00';row.periodOffset=0;
  row.todayUsed=[0,110,45,120][index];row.dailyHistory=[];
  if(index!==0)for(let i=0;i<30;i++){const limit=i>12?180:row.dailyLimit;row.dailyHistory.push({date:periodDate(-i),reset:row.resetTime,used:i===0?row.todayUsed:i===4?null:Math.min(limit,(index*23+i*37)%121),limit});}
  row.usage_seconds=row.dailyHistory.reduce((sum,d)=>sum+(d.used||0)*60,0);row.usage_tracked=index!==0?1:0;
  if(index===3)row.usage_online=0;
}
demoRecords.forEach(prepareDailyRow);
function readDailyInputs(prefix){
  if(!$(prefix+'enabled').checked)return {dailyLimit:null,resetTime:$(prefix+'reset').value||'00:00'};
  const hours=Number($(prefix+'hours').value),minutes=Number($(prefix+'minutes').value),reset=$(prefix+'reset').value.trim();
  if(!Number.isInteger(hours)||!Number.isInteger(minutes)||hours<0||hours>24||minutes<0||minutes>59||hours*60+minutes<=0||hours*60+minutes>1440)throw Error('Choose a daily limit between 1 minute and 24 hours.');
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(reset))throw Error('Use a 24-hour reset time, such as 00:00 or 04:00.');
  return {dailyLimit:hours*60+minutes,resetTime:reset};
}
function dailyCreateValues(){return readDailyInputs('daily-');}
function toggleDailyInputs(prefix){const disabled=!$(prefix+'enabled').checked;for(const suffix of ['hours','minutes','reset'])$(prefix+suffix).disabled=disabled;}
function updateCreateSummary(){
  toggleDailyInputs('daily-');try{const value=dailyCreateValues();$('daily-create-summary').textContent=value.dailyLimit===null?'No daily time limit. The code expiration still applies.':timeLabel(value.dailyLimit)+' per day · Pauses at the limit · Available again at '+value.resetTime+' Beijing.';}catch(e){$('daily-create-summary').textContent=e.message;}
}
for(const suffix of ['enabled','hours','minutes','reset'])$('daily-'+suffix).addEventListener('input',updateCreateSummary);
function dailyUsageButton(row){
  const b=button('',()=>openDaily(row));b.className='daily-usage-link';b.setAttribute('aria-label','View daily usage for '+row.note);
  const dot=document.createElement('span');dot.className='usage-dot'+(row.usage_online?' online':'');
  const value=document.createElement('span');value.textContent=row.usage_tracked?usageDuration(row.usage_seconds):'—';
  const arrow=document.createElement('span');arrow.className='usage-chevron';arrow.textContent='›';b.append(dot,value,arrow);
  b.title='Daily limit: '+(row.dailyLimit==null?'No limit':timeLabel(row.dailyLimit))+' · View usage and settings';return b;
}
function openDaily(row){
  dailyRow=row;dailyRange=7;selectedDay=null;
  row.dailyHistory??=[];row.resetTime??='00:00';row.periodOffset??=row.resetTime>'15:40'?-1:0;row.todayUsed??=0;
  $('daily-settings').hidden=true;renderDaily();$('daily-dialog').showModal();
}
function renderDaily(){
  const row=dailyRow,date=periodDate(row.periodOffset),reset=row.pendingReset||row.resetTime;
  $('daily-user').textContent=row.note||'Unnamed user';
  $('daily-period').textContent='Today: '+date+' '+row.resetTime+' → '+periodDate(row.periodOffset+1)+' '+reset+' · Beijing (UTC+8)';
  $('daily-used').textContent=row.usage_tracked?timeLabel(row.todayUsed):'—';
  $('daily-left').textContent=row.dailyLimit==null?'No limit':row.usage_tracked?timeLabel(Math.max(0,row.dailyLimit-row.todayUsed)):'—';
  $('daily-total').textContent=row.usage_tracked?usageDuration(row.usage_seconds):'—';
  $('daily-rule').textContent=(row.dailyLimit==null?'No daily limit':timeLabel(row.dailyLimit)+' / day')+' · Resets at '+reset;
  const manuallyBlocked=row.status!=='active'||row.expires_at&&row.expires_at*1000<Date.now();
  $('daily-rule-note').textContent=manuallyBlocked?'Access is disabled or expired. A daily reset will not enable it.':row.dailyLimit!=null&&row.todayUsed>=row.dailyLimit?'Daily limit reached. Access resumes at the next reset.':'Access pauses when today’s allowance is used up.';
  if(row.dailyLimit==null&&!manuallyBlocked)$('daily-rule-note').textContent='Usage is recorded without a daily cap.';
  for(const b of document.querySelectorAll('[data-days]'))b.setAttribute('aria-pressed',String(Number(b.dataset.days)===dailyRange));
  const days=Array.from({length:dailyRange},(_,i)=>{const date=periodDate(row.periodOffset-i);return row.dailyHistory.find(d=>d.date===date)||{date,reset:row.resetTime,used:null,limit:null};});
  const max=Math.max(120,...days.map(d=>d.used||0));$('daily-chart').replaceChildren();$('daily-chart').classList.toggle('month',dailyRange===30);
  for(const [i,d] of [...days].reverse().entries()){
    const text=d.date+' · '+(d.used===null?'No report':timeLabel(d.used));
    const b=button('',()=>{selectedDay=d.date;renderDaily();});b.setAttribute('aria-label',text);b.title=text;b.setAttribute('aria-pressed',String(selectedDay===d.date));
    const bar=document.createElement('span');bar.className='bar'+(d.used===null?' unknown':d.limit!=null&&d.used>=d.limit?' capped':'');bar.style.height=Math.max(2,(d.used||0)/max*92)+'px';
    const label=document.createElement('span');label.className='bar-label';label.textContent=dailyRange===7?d.date.slice(5):i%5===0||i===29?d.date.slice(8):'·';
    b.append(bar,label);$('daily-chart').append(b);
  }
  const selected=days.find(d=>d.date===selectedDay);
  $('chart-selection').textContent=selected?selected.date+' · '+(selected.used===null?'No report received':timeLabel(selected.used)+' used'):'Select a day to see its exact time.';
  $('history-rows').replaceChildren();
  for(const d of days){
    const tr=document.createElement('tr');tr.classList.toggle('selected',d.date===selectedDay);
    const capped=d.used!==null&&d.limit!==null&&d.used>=d.limit;
    tr.append(cell(d.date+' '+d.reset),cell(timeLabel(d.used)),cell(d.used===null?'—':d.limit===null?'No limit':timeLabel(d.limit)),cell(d.used===null?'No report':capped?'Limit reached':d.used===0?'No time used':'Within limit','daily-result'+(capped?' capped':'')));$('history-rows').append(tr);
  }
}
document.querySelector('.history-ranges').onclick=e=>{const b=e.target.closest('[data-days]');if(b){dailyRange=Number(b.dataset.days);selectedDay=null;renderDaily();}};
$('close-daily').onclick=()=>{$('daily-dialog').close();dailyRow=null;};
$('daily-dialog').addEventListener('cancel',()=>{dailyRow=null;});
$('edit-daily').onclick=()=>{
  $('edit-daily-enabled').checked=dailyRow.dailyLimit!=null;
  $('edit-daily-hours').value=Math.floor((dailyRow.dailyLimit??120)/60);$('edit-daily-minutes').value=(dailyRow.dailyLimit??120)%60;
  $('edit-daily-reset').value=dailyRow.pendingReset||dailyRow.resetTime;
  toggleDailyInputs('edit-daily-');$('daily-settings').hidden=false;
};
$('edit-daily-enabled').onchange=()=>toggleDailyInputs('edit-daily-');
$('cancel-daily-edit').onclick=()=>{$('daily-settings').hidden=true;};
$('daily-settings').onsubmit=async e=>{
  e.preventDefault();let value;try{value=readDailyInputs('edit-daily-');}catch(error){$('daily-settings').querySelector('.hint').textContent=error.message;return;}
  dailyRow.dailyLimit=value.dailyLimit;if(value.resetTime!==dailyRow.resetTime)dailyRow.pendingReset=value.resetTime;
  const current=dailyRow.dailyHistory.find(d=>d.date===periodDate(dailyRow.periodOffset));if(current)current.limit=value.dailyLimit;
  if(dailyRow.dailyLimit!==null&&dailyRow.todayUsed>=dailyRow.dailyLimit)dailyRow.usage_online=0;
  $('daily-settings').hidden=true;renderDaily();await refresh();message('Preview saved. Reset-time changes take effect at the next daily reset.');
};
$('simulate-reset').onclick=async()=>{
  dailyRow.periodOffset++;dailyRow.resetTime=dailyRow.pendingReset||dailyRow.resetTime;delete dailyRow.pendingReset;
  dailyRow.todayUsed=0;dailyRow.usage_tracked=1;dailyRow.usage_online=0;
  dailyRow.dailyHistory.unshift({date:periodDate(dailyRow.periodOffset),reset:dailyRow.resetTime,used:0,limit:dailyRow.dailyLimit});
  selectedDay=null;renderDaily();await refresh();message('Preview moved to the next daily period. Manually disabled and expired codes remain blocked.');
};
updateCreateSummary();
