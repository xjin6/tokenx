// The sandboxed demo frame has no access to the parent page or real credentials.
const previewHost=window.parent;
const supportEmbedChannel='tokenx-admin-support-preview-v1';
function notifyHost(type,values={}){if(previewHost!==window)previewHost.postMessage({channel:supportEmbedChannel,type,...values},'*');}
$('signout').onclick=()=>notifyHost('signout');
const attentionObserver=new MutationObserver(()=>notifyHost('attention',{count:Number($('pending-count').textContent)||0}));
attentionObserver.observe($('pending-count'),{childList:true,characterData:true,subtree:true});
notifyHost('attention',{count:Number($('pending-count').textContent)||0});

// Measure the normal flow, not scrollHeight: scrollHeight is at least the iframe
// viewport height and would prevent the frame from shrinking after navigation.
let supportSizeFrame=0,lastSupportHeight=0;
function reportSupportSize(){
  supportSizeFrame=0;
  const height=Math.ceil(document.body.getBoundingClientRect().height)+2;
  if(height<1||height>100000||height===lastSupportHeight)return;
  lastSupportHeight=height;notifyHost('content-size',{height});
}
function scheduleSupportSize(force=false){if(force)lastSupportHeight=0;if(!supportSizeFrame)supportSizeFrame=requestAnimationFrame(reportSupportSize);}
const supportSizeObserver=new ResizeObserver(()=>scheduleSupportSize());
supportSizeObserver.observe(document.body);
window.addEventListener('load',()=>scheduleSupportSize());
document.fonts?.ready.then(()=>scheduleSupportSize());

// A tall auto-sized frame has a much taller viewport than the browser window.
// Keep its modal dialogs inside the portion visible in the parent document.
window.addEventListener('message',event=>{
  if(event.source!==previewHost||event.data?.channel!==supportEmbedChannel||event.data.type!=='host-viewport')return;
  const {top,height}=event.data;
  if(!Number.isFinite(top)||!Number.isFinite(height)||top<0||top>100000||height<1||height>20000)return;
  document.documentElement.style.setProperty('--host-visible-top',top+'px');
  document.documentElement.style.setProperty('--host-visible-height',height+'px');
  scheduleSupportSize(true);
});
const supportDialogObserver=new MutationObserver(()=>notifyHost('viewport-request'));
document.querySelectorAll('dialog').forEach(dialog=>supportDialogObserver.observe(dialog,{attributes:true,attributeFilter:['open']}));
scheduleSupportSize();notifyHost('viewport-request');
