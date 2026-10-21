'use strict';
// This broker is the only place Support requests use the administrator password.
// Only the exact same-origin frame and the narrow Support API allowlist are accepted.
const supportChannel='tokenx-admin-support-v1';
const supportFrame=document.getElementById('admin-support-frame');
let supportSignedIn=false,supportLoaded=false,supportPanel='accounts',supportSessionId='',supportViewportFrame=0,lastSupportViewport='',supportCountGeneration=0,supportRequests=0;
function postSupport(type,values={}){if(supportLoaded&&supportFrame.contentWindow)supportFrame.contentWindow.postMessage({channel:supportChannel,type,session:supportSessionId,...values},location.origin);}
function setSupportCount(count){if(!Number.isInteger(count)||count<0||count>10000000)return;$('admin-support-count').textContent=count;$('admin-support-count').hidden=count===0;$('admin-support-count').setAttribute('aria-label',count+' requests need attention');}
function updateSupportViewport(){
 supportViewportFrame=0;if(!supportSignedIn||!supportLoaded||supportPanel!=='support')return;
 const bounds=supportFrame.getBoundingClientRect(),viewport=window.visualViewport,viewportTop=viewport?.offsetTop||0,viewportHeight=viewport?.height||window.innerHeight;
 const top=Math.max(0,viewportTop-bounds.top),bottom=Math.min(bounds.height,viewportTop+viewportHeight-bounds.top);if(bottom<=top)return;
 const visibleTop=Math.round(top),visibleHeight=Math.round(bottom-top),key=visibleTop+':'+visibleHeight;if(key===lastSupportViewport)return;lastSupportViewport=key;postSupport('host-viewport',{top:visibleTop,height:visibleHeight});
}
function scheduleSupportViewport(force=false){if(force)lastSupportViewport='';if(!supportViewportFrame)supportViewportFrame=requestAnimationFrame(updateSupportViewport);}
function showAdminPanel(panel){
 if(!supportSignedIn||!['accounts','support'].includes(panel))return;supportPanel=panel;
 $('workspace').hidden=panel!=='accounts';$('admin-support-panel').hidden=panel!=='support';$('message').hidden=panel!=='accounts';
 for(const name of ['accounts','support']){const button=$('admin-'+name);button.setAttribute('aria-selected',String(panel===name));button.tabIndex=panel===name?0:-1;}
 if(panel==='support')supportCountGeneration++;
 if(panel==='support'&&!supportLoaded){supportLoaded=true;supportFrame.src='/support?admin=1';}
 else postSupport('host-visible',{visible:panel==='support'});
 if(panel==='support')scheduleSupportViewport(true);else void refreshSupportCount();
}
function resetSupportSession(){
 postSupport('session-end');supportSignedIn=false;supportLoaded=false;supportSessionId='';supportCountGeneration++;lastSupportViewport='';supportPanel='accounts';supportRequests=0;
 supportFrame.removeAttribute('src');supportFrame.src='about:blank';supportFrame.style.height='';$('admin-support-panel').hidden=true;$('admin-navigation').hidden=true;$('message').hidden=false;setSupportCount(0);
}
window.addEventListener('tokenx-admin-session',event=>{
 if(event.detail?.signedIn===true&&secret){resetSupportSession();supportSignedIn=true;supportSessionId=crypto.randomUUID();$('admin-navigation').hidden=false;showAdminPanel(location.hash==='#support'?'support':'accounts');}
 else resetSupportSession();
});
$('admin-accounts').onclick=()=>showAdminPanel('accounts');$('admin-support').onclick=()=>showAdminPanel('support');
window.addEventListener('hashchange',()=>{if(supportSignedIn&&location.hash==='#support')showAdminPanel('support');});
$('admin-navigation').onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const panel=event.key==='Home'?'accounts':event.key==='End'?'support':supportPanel==='accounts'?'support':'accounts';showAdminPanel(panel);$('admin-'+panel).focus();};
function supportRequestAllowed(data){
 if(typeof data.requestId!=='string'||data.requestId.length>100||typeof data.path!=='string'||data.path.length>1200||!['GET','POST'].includes(data.method))return false;
 if(!/^(?:tickets(?:\?|\/|$)|recipients(?:\?|$)|outbound$)/.test(data.path))return false;
 const target=new URL('/admin/api/support/'+data.path,location.origin);
 if(target.origin!==location.origin||target.hash)return false;
 if(target.pathname==='/admin/api/support/recipients'&&data.method==='GET'){
  for(const [key,value] of target.searchParams){if(!['offset','q'].includes(key))return false;if(key==='offset'&&!/^\d{1,7}$/.test(value))return false;if(key==='q'&&value.length>100)return false;}
  return data.body===undefined;
 }
 if(target.pathname==='/admin/api/support/outbound'&&data.method==='POST'&&!target.search){
  const b=data.body;return !!b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>['licenseId','title','body','requestId'].includes(k))&&typeof b.licenseId==='string'&&/^[a-f0-9-]{36}$/.test(b.licenseId)&&typeof b.requestId==='string'&&/^[a-f0-9-]{36}$/.test(b.requestId)&&typeof b.title==='string'&&b.title.trim().length>0&&b.title.length<=120&&typeof b.body==='string'&&b.body.trim().length>0&&b.body.length<=4000;
 }
 if(target.pathname==='/admin/api/support/tickets'&&data.method==='GET'){
  for(const [key,value] of target.searchParams){if(!['offset','filter','q'].includes(key))return false;if(key==='offset'&&!/^\d{1,7}$/.test(value))return false;if(key==='filter'&&!['all','waiting_support','waiting_customer','unread','reset'].includes(value))return false;if(key==='q'&&value.length>100)return false;}
  return data.body===undefined;
 }
 if(target.search)return false;
 if(data.method==='GET')return /^\/admin\/api\/support\/tickets\/[A-Za-z0-9_-]{1,100}$/.test(target.pathname)&&data.body===undefined;
 if(!/^\/admin\/api\/support\/tickets\/[A-Za-z0-9_-]{1,100}\/(messages|resolve|reopen|approve|decline)$/.test(target.pathname))return false;
 if(!data.body||typeof data.body!=='object'||Array.isArray(data.body))return false;
 return JSON.stringify(data.body).length<=12000;
}
async function brokerSupportRequest(data){
 if(!supportRequestAllowed(data)){postSupport('response',{requestId:data.requestId,status:400,result:{ok:false,error:'invalid_request'}});return;}
 if(supportRequests>=8){postSupport('response',{requestId:data.requestId,status:429,result:{ok:false,error:'retry_later'}});return;}
 const currentSession=supportSessionId,authorization=secret;supportRequests++;
 try{
  const response=await fetch('/admin/api/support/'+data.path,{method:data.method,headers:{Authorization:'Bearer '+authorization,...(data.body===undefined?{}:{'Content-Type':'application/json'})},...(data.body===undefined?{}:{body:JSON.stringify(data.body)}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});
  let result;try{result=await response.json();}catch{result={ok:false,error:'service_error'};}
  if(!supportSignedIn||supportSessionId!==currentSession||secret!==authorization)return;
  postSupport('response',{requestId:data.requestId,status:response.status,result});
 }catch{if(supportSignedIn&&supportSessionId===currentSession)postSupport('response',{requestId:data.requestId,status:503,result:{ok:false,error:'network_error'}});}
 finally{if(supportSessionId===currentSession)supportRequests=Math.max(0,supportRequests-1);}
}
window.addEventListener('message',event=>{
 if(!supportSignedIn||!supportLoaded||event.origin!==location.origin||event.source!==supportFrame.contentWindow||event.data?.channel!==supportChannel)return;
 const data=event.data;
 if(data.type==='ready'){postSupport('session-start');postSupport('host-visible',{visible:supportPanel==='support'});scheduleSupportViewport(true);return;}
 if(data.session!==supportSessionId)return;
 if(data.type==='request'){void brokerSupportRequest(data);return;}
 if(data.type==='signout'||data.type==='auth-expired'){signOut();message('Signed out. Please sign in again.');return;}
 if(data.type==='attention')setSupportCount(data.count);
 if(data.type==='content-size'&&supportPanel==='support'&&Number.isFinite(data.height)&&data.height>=1&&data.height<=100000){const height=Math.ceil(data.height);if(supportFrame.style.height!==height+'px')supportFrame.style.height=height+'px';scheduleSupportViewport();}
 if(data.type==='viewport-request')scheduleSupportViewport(true);
});
async function refreshSupportCount(){
 if(!supportSignedIn||!secret||document.hidden)return;
 const generation=++supportCountGeneration,currentSession=supportSessionId,authorization=secret;
 try{const response=await fetch('/admin/api/support/tickets?offset=0&filter=waiting_support',{headers:{Authorization:'Bearer '+authorization},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});if(generation!==supportCountGeneration||currentSession!==supportSessionId)return;if(response.status===401){signOut();message('Your administrator session has ended. Please sign in again.');return;}if(response.ok){const data=await response.json();if(generation===supportCountGeneration&&currentSession===supportSessionId)setSupportCount(data.counts?.pending);}}catch{}
}
supportFrame.addEventListener('load',()=>scheduleSupportViewport(true));
window.addEventListener('scroll',()=>scheduleSupportViewport(),{passive:true});window.addEventListener('resize',()=>scheduleSupportViewport(true),{passive:true});window.visualViewport?.addEventListener('scroll',()=>scheduleSupportViewport(),{passive:true});window.visualViewport?.addEventListener('resize',()=>scheduleSupportViewport(true),{passive:true});
setInterval(()=>{if(supportPanel==='accounts')void refreshSupportCount();},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&supportPanel==='accounts')void refreshSupportCount();});
window.addEventListener('pagehide',()=>resetSupportSession());
