// These are demo navigation signals, never credentials or real authorization.
const supportDocument=__SUPPORT_DOCUMENT__;
const supportChannel='tokenx-admin-support-preview-v1';
const supportFrame=document.getElementById('admin-support-frame');
let previewSignedIn=true,supportLoaded=false,previewPanel='accounts';
let supportViewportFrame=0,lastSupportViewport='';
function updateSupportViewport(){
  supportViewportFrame=0;
  if(!previewSignedIn||!supportLoaded||previewPanel!=='support')return;
  const bounds=supportFrame.getBoundingClientRect(),viewport=window.visualViewport;
  const viewportTop=viewport?.offsetTop||0,viewportHeight=viewport?.height||window.innerHeight;
  const top=Math.max(0,viewportTop-bounds.top),bottom=Math.min(bounds.height,viewportTop+viewportHeight-bounds.top);
  if(bottom<=top)return;
  const visibleTop=Math.round(top),visibleHeight=Math.round(bottom-top),key=visibleTop+':'+visibleHeight;
  if(key===lastSupportViewport)return;
  lastSupportViewport=key;
  // srcdoc has an opaque sandbox origin; identity is checked by source + channel.
  supportFrame.contentWindow.postMessage({channel:supportChannel,type:'host-viewport',top:visibleTop,height:visibleHeight},'*');
}
function scheduleSupportViewport(force=false){
  if(force)lastSupportViewport='';
  if(!supportViewportFrame)supportViewportFrame=requestAnimationFrame(updateSupportViewport);
}
function showAdminPanel(panel){
  if(!previewSignedIn)return;
  previewPanel=panel;
  $('workspace').hidden=panel!=='accounts';$('preview-support-panel').hidden=panel!=='support';$('message').hidden=panel!=='accounts';
  $('preview-accounts').setAttribute('aria-selected',String(panel==='accounts'));
  $('preview-support').setAttribute('aria-selected',String(panel==='support'));
  if(panel==='support'&&!supportLoaded){supportLoaded=true;supportFrame.srcdoc=supportDocument;}
  if(panel==='support')scheduleSupportViewport(true);
}
function sharedPreviewSignOut(){
  previewSignedIn=false;supportLoaded=false;lastSupportViewport='';
  supportFrame.srcdoc='';
  $('preview-support-panel').hidden=true;$('admin-navigation').hidden=true;$('message').hidden=false;
  signOut();$('secret').value='Demo administrator';
}
function demoAdminSignIn(){
  // A fresh offline session resets both demo views and their frame together.
  window.location.reload();
}
$('preview-accounts').onclick=()=>showAdminPanel('accounts');
$('preview-support').onclick=()=>showAdminPanel('support');
$('logout').onclick=sharedPreviewSignOut;
$('login-form').onsubmit=e=>{e.preventDefault();void demoAdminSignIn();};
$('admin-navigation').onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();
  const panel=e.key==='Home'?'accounts':e.key==='End'?'support':previewPanel==='accounts'?'support':'accounts';
  showAdminPanel(panel);$(panel==='accounts'?'preview-accounts':'preview-support').focus();
};
window.addEventListener('message',event=>{
  if(!previewSignedIn||!supportLoaded||event.source!==supportFrame.contentWindow||event.data?.channel!==supportChannel)return;
  const data=event.data;
  if(data.type==='signout')sharedPreviewSignOut();
  if(data.type==='accounts')showAdminPanel('accounts');
  if(data.type==='attention'&&Number.isInteger(data.count)&&data.count>=0&&data.count<=10000){
    $('preview-support-count').textContent=data.count;$('preview-support-count').hidden=data.count===0;
    $('preview-support-count').setAttribute('aria-label',data.count+' requests need attention');
  }
  if(data.type==='content-size'&&previewPanel==='support'&&Number.isFinite(data.height)&&data.height>=1&&data.height<=100000){
    const height=Math.ceil(data.height);
    if(supportFrame.style.height!==height+'px')supportFrame.style.height=height+'px';
    scheduleSupportViewport();
  }
  if(data.type==='viewport-request')scheduleSupportViewport(true);
});
supportFrame.addEventListener('load',()=>scheduleSupportViewport(true));
window.addEventListener('scroll',()=>scheduleSupportViewport(),{passive:true});
window.addEventListener('resize',()=>scheduleSupportViewport(true),{passive:true});
window.visualViewport?.addEventListener('scroll',()=>scheduleSupportViewport(),{passive:true});
window.visualViewport?.addEventListener('resize',()=>scheduleSupportViewport(true),{passive:true});
$('logout').hidden=false;$('admin-navigation').hidden=false;
showAdminPanel('accounts');
