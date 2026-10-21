// Entirely offline review: no activation, device binding or production requests.
const customOrder=demoRecords.map(row=>row.id);
demoRecords.forEach((row,i)=>{row.deviceLimit=i===1?2:1;row.boundDevices=row.device_hash?1:0;});
demoRecords[0].note='Alexandra Chen';demoRecords[1].note='Jamie';demoRecords[2].note='Sam Rivera';demoRecords[3].note='Morgan Lee — Design';
demoRecords[1].usage_seconds=240;demoRecords[1].usage.totalSeconds=240;demoRecords[1].usage.usedSeconds=240;demoRecords[1].usage.remainingSeconds=6960;
demoRecords[1].dailyHistory=[{...demoRecords[1].dailyHistory[0],usedSeconds:240}];
const originalCompare=compareRecords;
compareRecords=mode=>mode==='custom'?(a,b)=>customOrder.indexOf(a.id)-customOrder.indexOf(b.id):originalCompare(mode);
const originalDuration=usageDuration;
usageDuration=seconds=>{const text=originalDuration(seconds);return /^\d min$/.test(text)?'0'+text:text;};
const originalUserCell=sourceUserCell;
sourceUserCell=row=>{
  const td=originalUserCell(row);td.dataset.userId=row.id;
  const handle=button('',()=>{});handle.className='drag-handle';handle.title='Drag to reorder · Arrow keys to move';handle.setAttribute('aria-label','Reorder '+(row.note||'user'));handle.setAttribute('aria-describedby','custom-sort-help');
  handle.innerHTML='<svg viewBox="0 0 12 18" fill="currentColor" aria-hidden="true"><circle cx="3" cy="4" r="1.2"/><circle cx="9" cy="4" r="1.2"/><circle cx="3" cy="9" r="1.2"/><circle cx="9" cy="9" r="1.2"/><circle cx="3" cy="14" r="1.2"/><circle cx="9" cy="14" r="1.2"/></svg>';
  td.querySelector('.user-inline').prepend(handle);return td;
};
const originalApi=api;
api=async(route,body,method)=>{
  const creating=route==='licenses'&&body&&!body.action;
  const limit=creating?Number($('device-count').value):null;
  if(creating&&(!Number.isSafeInteger(limit)||limit<1))throw Error('Choose at least one allowed device.');
  const result=await originalApi(route,body,method);
  if(creating){for(const issued of result.codes){const row=demoRecords.find(r=>r.id===issued.id);row.deviceLimit=limit;row.boundDevices=0;customOrder.unshift(row.id);}}
  return result;
};
function commitCustomOrder(focusId){
  const ids=[...$('rows').children].map(tr=>tr.querySelector('[data-user-id]')?.dataset.userId).filter(Boolean);
  customOrder.splice(0,customOrder.length,...ids,...customOrder.filter(id=>!ids.includes(id)));
  sortValue='custom';$('sort-label').textContent='Custom';
  $('sort-menu').querySelectorAll('[role=option]').forEach(option=>option.setAttribute('aria-selected',String(option.dataset.value==='custom')));
  $('sort-status').textContent='Custom order updated.';
  if(focusId)$('rows').querySelector('[data-user-id="'+focusId+'"] .drag-handle')?.focus();
}
let previewDrag=null;
$('rows').addEventListener('pointerdown',event=>{
  const handle=event.target.closest('.drag-handle');if(!handle||event.button!==0)return;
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
  const handle=event.target.closest('.drag-handle');if(!handle||!['ArrowUp','ArrowDown'].includes(event.key))return;
  event.preventDefault();const row=handle.closest('tr'),sibling=event.key==='ArrowUp'?row.previousElementSibling:row.nextElementSibling;if(!sibling)return;
  if(event.key==='ArrowUp')$('rows').insertBefore(row,sibling);else $('rows').insertBefore(sibling,row);
  commitCustomOrder(row.querySelector('[data-user-id]').dataset.userId);
});
const originalRenderDaily=renderDaily;
renderDaily=()=>{
  originalRenderDaily();if(!dailyRow)return;
  const live=demoRecords.find(row=>row.id===dailyRow.id)||dailyRow;
  $('device-bound').textContent=(live.boundDevices||0)+' of '+(live.deviceLimit||1)+' devices linked';
  $('device-limit-edit').value=live.deviceLimit||1;
  $('device-summary-value').textContent=(live.boundDevices||0)+' / '+(live.deviceLimit||1);
  $('edit-devices').setAttribute('aria-label','Edit allowed devices: '+(live.boundDevices||0)+' linked, '+(live.deviceLimit||1)+' allowed');
};
const originalOpenDaily=openDaily;
openDaily=row=>{$('device-save-note').textContent='';$('device-error').textContent='';$('device-settings').hidden=true;$('edit-devices').setAttribute('aria-expanded','false');lockPreviewPage();originalOpenDaily(row);};
$('edit-devices').onclick=()=>{const open=$('device-settings').hidden;$('device-settings').hidden=!open;$('edit-devices').setAttribute('aria-expanded',String(open));if(open)$('device-limit-edit').focus();};
let previewPageLock=null;
function lockPreviewPage(){
  if(previewPageLock)return;
  const body=document.body,props=['position','top','left','right','width'];
  previewPageLock={y:window.scrollY,x:window.scrollX,styles:Object.fromEntries(props.map(key=>[key,body.style[key]]))};
  document.documentElement.classList.add('preview-modal-open');
  Object.assign(body.style,{position:'fixed',top:-previewPageLock.y+'px',left:'0',right:'0',width:'100%'});
}
function unlockPreviewPage(){
  if(!previewPageLock)return;
  const previous=previewPageLock;previewPageLock=null;
  Object.assign(document.body.style,previous.styles);document.documentElement.classList.remove('preview-modal-open');window.scrollTo(previous.x,previous.y);
}
$('daily-dialog').addEventListener('close',unlockPreviewPage);

$('save-device-limit').onclick=async()=>{
  if(!dailyRow)return;
  const limit=Number($('device-limit-edit').value),row=demoRecords.find(r=>r.id===dailyRow.id);
  if(!Number.isSafeInteger(limit)||limit<1){$('device-error').textContent='Choose at least one allowed device.';return;}
  if(limit<(row.boundDevices||0)){$('device-error').textContent=row.boundDevices+' devices are already linked. Choose '+row.boundDevices+' or more.';return;}
  row.deviceLimit=limit;dailyRow.deviceLimit=limit;$('device-error').textContent='';renderDaily();$('device-save-note').textContent='Device limit saved in this preview.';
};
updateCreateSummary();
