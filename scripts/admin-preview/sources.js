// All values are examples. This file is injected only into the offline preview.
const previewSources=[
  {id:'default',key:'A',name:'Account A',token:'gho_DEMO_ACCOUNT_A_NOT_A_REAL_TOKEN',used:324157,limit:10000000,reset:'2026-11-01',available:true},
  {id:'account-b',key:'B',name:'Account B',token:'gho_DEMO_ACCOUNT_B_NOT_A_REAL_TOKEN',used:7800000,limit:10000000,reset:'2026-11-01',available:true},
  {id:'account-c',key:'C',name:'Account C',token:'gho_DEMO_ACCOUNT_C_NOT_A_REAL_TOKEN',used:null,limit:null,reset:null,available:false}
];
let selectedSource='default',editingUserId=null,editingSourceId=null;
demoRecords.forEach((row,i)=>{row.source_id=i%2?'account-b':'default';});
const editSVG='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m12.5 4 3.5 3.5M4 12.5 13.5 3a1.8 1.8 0 0 1 2.5 0l1 1a1.8 1.8 0 0 1 0 2.5L7.5 16l-4.5 1z" stroke-linejoin="round"/></svg>';
function previewUserCell(row){
  const td=cell('','user-cell'),line=document.createElement('div');line.className='user-inline';
  const source=previewSources.find(s=>s.id===row.source_id)||previewSources[0];
  const tag=document.createElement('span');tag.className='source-key';tag.textContent=source.key;tag.title='Token source: '+source.name;tag.setAttribute('aria-label','Token source: '+source.name);
  const name=document.createElement('span');name.className='user-name';name.textContent=row.note||'No name';name.title=row.note||'No name';
  const edit=button('',()=>{editingUserId=row.id;$('edit-user-name').value=row.note||'';$('edit-user-dialog').showModal();$('edit-user-name').focus();});
  edit.className='edit-user';edit.innerHTML=editSVG;edit.title='Edit user name';edit.setAttribute('aria-label','Edit user name for '+(row.note||row.prefix));
  line.append(tag,name,edit);td.append(line);return td;
}
function renderSources(){
  $('source-cards').replaceChildren();
  for(const source of previewSources){
    const count=demoRecords.filter(r=>r.source_id===source.id&&r.status!=='replaced').length;
    const card=document.createElement('article');card.className='source-card';
    const percent=source.available?source.used/source.limit*100:null;
    // Editable labels and token values are assigned via textContent below.
    card.innerHTML=`<div class="source-card-head"><h3><span class="source-key">${source.key}</span><span class="source-name"></span><button type="button" class="edit-user edit-source"></button></h3><span class="source-status ${source.available?'':'unavailable'}">${source.available?'Connected':'Unavailable'}</span></div>
      <div class="source-token"><code></code><button type="button" class="reveal-token" aria-label="Show GitHub token" aria-pressed="false"></button><button type="button" class="copy-token" aria-label="Copy GitHub token"></button></div>
      <div class="credit-values ${source.available?'':'unavailable'}"><span class="credit-used">${source.available?source.used.toLocaleString('en-US'):'Usage unavailable'}</span><span class="credit-limit">${source.available?'/ '+source.limit.toLocaleString('en-US'):''}</span><span class="credit-percent">${source.available?percent.toFixed(1)+'%':''}</span></div>
      <div class="credit-track ${source.available?'':'unknown'}">${source.available?`<div class="credit-fill" style="width:${Math.min(percent,100)}%"></div>`:''}</div>
      <div class="credit-meta"><span>${source.available?'AI credits used':'No usage snapshot'}</span><span>${source.reset?'Resets '+source.reset:'Try checking the connection'}</span></div>
      <div class="source-card-footer"><span>${count} assigned code${count===1?'':'s'}</span><button type="button" class="source-check-button">Check connection</button></div><div class="source-check" role="status">${source.available?'Demo snapshot · '+date(previewNow):'No data available. This does not mean zero usage.'}</div>`;
    const name=card.querySelector('.source-name');name.textContent=source.name;name.title=source.name;
    const edit=card.querySelector('.edit-source');edit.innerHTML=editSVG;edit.title='Edit account name';edit.setAttribute('aria-label','Edit account name for '+source.name);
    edit.onclick=()=>{editingSourceId=source.id;$('edit-source-name').value=source.name;$('edit-source-name').setCustomValidity('');$('edit-source-dialog').showModal();$('edit-source-name').focus();};
    const token=card.querySelector('.source-token code'),reveal=card.querySelector('.reveal-token'),copy=card.querySelector('.copy-token');
    const eye='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z"/><circle cx="10" cy="10" r="2"/></svg>';
    let revealed=false;token.textContent='gho_••••••••••••••••';reveal.innerHTML=eye;reveal.title='Show GitHub token';
    reveal.onclick=()=>{revealed=!revealed;token.textContent=revealed?source.token:'gho_••••••••••••••••';reveal.title=revealed?'Hide GitHub token':'Show GitHub token';reveal.setAttribute('aria-label',reveal.title);reveal.setAttribute('aria-pressed',String(revealed));};
    copy.innerHTML=copySVG;copy.title='Copy GitHub token';copy.onclick=async()=>{try{await navigator.clipboard.writeText(source.token);message('GitHub token copied. Demo value only.');}catch{if(!revealed)reveal.click();message('Select the token to copy it manually.');}};
    card.querySelector('.source-check-button').onclick=()=>{card.querySelector('.source-check').textContent=source.available?'Demo check passed · Models available':'Demo check failed · Account needs attention';};
    $('source-cards').append(card);
  }
}
function closeSourceMenu(){$('source-menu').hidden=true;$('source-trigger').setAttribute('aria-expanded','false');}
function renderSourceMenu(){
  $('source-menu').replaceChildren();
  for(const source of previewSources){
    const item=button(source.name,()=>{selectedSource=source.id;$('source-value').textContent=source.name;renderSourceMenu();closeSourceMenu();$('source-trigger').focus();});
    item.setAttribute('role','option');item.setAttribute('aria-selected',String(source.id===selectedSource));
    if(!source.available){item.disabled=true;const hint=document.createElement('small');hint.textContent='Unavailable';item.append(hint);}
    $('source-menu').append(item);
  }
}
$('source-trigger').onclick=()=>{const open=$('source-menu').hidden;$('source-menu').hidden=!open;$('source-trigger').setAttribute('aria-expanded',String(open));if(open)$('source-menu').querySelector('[aria-selected="true"]').focus();};
$('source-menu').onkeydown=e=>{
  const items=[...$('source-menu').querySelectorAll('button:not(:disabled)')],i=items.indexOf(document.activeElement);
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus();}
};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('source-menu').hidden){closeSourceMenu();$('source-trigger').focus();}});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.source-picker'))closeSourceMenu();});
$('refresh-usage').onclick=()=>{renderSources();message('Demo usage refreshed. No live account was contacted.');};
function closeEditUser(){editingUserId=null;$('edit-user-dialog').close();$('edit-user-name').value='';}
$('cancel-edit-user').onclick=closeEditUser;
$('edit-user-dialog').addEventListener('cancel',()=>{editingUserId=null;$('edit-user-name').value='';});
$('edit-user-form').onsubmit=e=>{e.preventDefault();action(async()=>{const name=$('edit-user-name').value.trim();if(!name){$('edit-user-name').setCustomValidity('Enter a user name.');$('edit-user-name').reportValidity();return;}await api('licenses/'+editingUserId+'/edit',{note:name});closeEditUser();await refresh();message('User name updated in this preview.');});};
$('edit-user-name').oninput=()=>{$('edit-user-name').setCustomValidity('');};
function closeEditSource(){editingSourceId=null;$('edit-source-dialog').close();$('edit-source-name').value='';}
$('cancel-edit-source').onclick=closeEditSource;
$('edit-source-dialog').addEventListener('cancel',()=>{editingSourceId=null;$('edit-source-name').value='';});
$('edit-source-name').oninput=()=>{$('edit-source-name').setCustomValidity('');};
$('edit-source-form').onsubmit=e=>{e.preventDefault();action(async()=>{
  const name=$('edit-source-name').value.trim();
  if(!name){$('edit-source-name').setCustomValidity('Enter an account name.');$('edit-source-name').reportValidity();return;}
  const source=previewSources.find(s=>s.id===editingSourceId);if(!source)return;
  source.name=name;closeEditSource();renderSourceMenu();
  $('source-value').textContent=previewSources.find(s=>s.id===selectedSource).name;
  await refresh();message('Account name updated in this preview.');
});};
renderSourceMenu();
