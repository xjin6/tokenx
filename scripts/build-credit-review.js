'use strict';
// Production UI with an in-memory transport, never a live license or API.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'output/preview');
fs.mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [path.join(__dirname, 'build-admin-usage-preview.js')]);
let admin = fs.readFileSync(path.join(out, 'admin-usage-preview.html'), 'utf8');
admin = admin.replace('TokenX · Usage preview', 'TokenX · AI credits review');
admin = admin.replace('<button id="logout"', '<a class="quiet" href="tokenx-credit-review.html" style="white-space:nowrap;font-size:12px;text-decoration:none">Client preview ↗</a><button id="logout"');
fs.writeFileSync(path.join(out, 'admin-credit-preview.html'), admin);

let client = fs.readFileSync(path.join(root, 'assets/ui.html'), 'utf8');
client = client.replace(/<link rel="manifest"[^>]*>/g, '');
client = client.replace('/codex-logo.png', 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'assets/codex.png')).toString('base64'));
client = client.replace('/tokenx.svg?v=1', 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(root, 'assets/tokenx.svg')).toString('base64'));
const adapter = `
const previewState = new URLSearchParams(location.search).get('state') || 'credits';
const previewNow = Math.floor(Date.now()/1000);
const creditMode=previewState.startsWith('credit');
const resetMinute=creditMode?240:0;
const periodStart=Math.floor((previewNow+28800-resetMinute*60)/86400)*86400-28800+resetMinute*60;
let previewData = { connected:true, verified:true, codexEnabled:true, licenseExpiresAt:1795276740,
  usage:{tracked:true,usedSeconds:5400,totalSeconds:345600,limitSeconds:creditMode?null:10800,remainingSeconds:creditMode?null:5400,resetTime:creditMode?'04:00':'00:00',periodStart,periodEnd:periodStart+86400,nextResetAt:periodStart+86400,quotaExhausted:false,lastSyncedAgoSeconds:8},
  quota:{mode:creditMode?'credits':'time',scope:creditMode?'lifetime':'daily',settingsVersion:2,revision:14,periodStart:creditMode?null:periodStart,periodEnd:creditMode?null:periodStart+86400,resetTime:creditMode?null:'00:00',pendingResetTime:null,nextResetAt:creditMode?null:periodStart+86400,creditLimit:creditMode?300:null,usedCredits:78.3,remainingCredits:creditMode?221.7:null,exhausted:false,accountingBlocked:false,unpricedRequests:0,incompleteRequests:0,validUntil:previewNow+60,fresh:true,lastSyncedAgoSeconds:8} };
if(previewState==='paused'||previewState==='credit-paused')previewData.codexEnabled=false;
if(previewState==='unlimited'){previewData.licenseExpiresAt=null;previewData.quota.mode='none';previewData.quota.scope='none';previewData.usage.limitSeconds=null;previewData.usage.remainingSeconds=null;}
if(previewState==='unknown')delete previewData.licenseExpiresAt;
if(previewState==='limited'){
  previewData.verified=false;previewData.pauseReason='daily_limit_reached';
  Object.assign(previewData.usage,{usedSeconds:10800,remainingSeconds:0,quotaExhausted:true});
}
if(previewState==='credit-exhausted'){
  previewData.verified=false;previewData.pauseReason='credit_limit_reached';
  Object.assign(previewData.quota,{usedCredits:302.15,remainingCredits:0,exhausted:true});
}
if(previewState==='credit-unverified'){
  previewData.verified=false;previewData.pauseReason='credit_usage_unavailable';
  Object.assign(previewData.quota,{accountingBlocked:true,unpricedRequests:1});
}
if(previewState==='credit-offline'){
  previewData.verified=false;previewData.pauseReason='credit_usage_unavailable';
  Object.assign(previewData.quota,{validUntil:previewNow-1,fresh:false,syncError:'verification_unavailable'});
}
if(previewState==='idle')previewData.connected=false;
previewData.inbox={licenseId:'preview-client',unreadCount:0};previewData.update={state:'up-to-date',currentVersion:'2.2.0'};
async function previewRequest(route){
  if(route.startsWith('/api/update/'))return {ok:true,json:async()=>({update:previewData.update})};
  if(route.startsWith('/api/inbox'))return {ok:true,json:async()=>({licenseId:'preview-client',messages:[],unreadCount:0,nextBefore:null,serverTime:previewNow})};
  if(route==='/api/toggle-codex')previewData.codexEnabled=!previewData.codexEnabled;
  if(route==='/api/disconnect')previewData.connected=false;
  if(route==='/api/token-login'){previewData.connected=true;previewData.codexEnabled=true;}
  return {ok:true,json:async()=>route==='/api/status'?structuredClone(previewData):{ok:true,codexEnabled:previewData.codexEnabled}};
}
`;
let firstScript=true;
client = client.replace(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g, (_, script) => {
  script = script.replace(/\bfetch\(/g, 'previewRequest(');
  script = script.replace(/^window\.addEventListener\('pagehide'.*$/m, '');
  const prefix=firstScript?adapter:'';firstScript=false;return '<script>' + prefix + script + '</script>';
});
if (/\bfetch\s*\(|sendBeacon|XMLHttpRequest|WebSocket|EventSource|<link rel="manifest"/.test(client)) throw Error('Client preview contains live transport');
fs.writeFileSync(path.join(out, 'tokenx-credit-screen.html'), client);

const review = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TokenX · Client review</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0a0c10;color:#e6edf3;font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}header{max-width:1020px;margin:auto;padding:28px 24px;display:flex;justify-content:space-between;align-items:center;gap:20px}header a{color:#58a6ff;text-decoration:none;white-space:nowrap;font-size:12px}.eyebrow{color:#58a6ff;font-size:10px;letter-spacing:.16em}h1{font-size:23px;font-weight:550;margin:6px 0}p{color:#8b949e;font-size:12px;margin:0}main{max-width:1020px;margin:auto;padding:8px 24px 40px;display:grid;grid-template-columns:430px 1fr;gap:48px;align-items:start}.window{border:1px solid #30363d;border-radius:15px;overflow:hidden;box-shadow:0 22px 70px #0006;background:#161b22}.window-bar{height:33px;background:#21262d;border-bottom:1px solid #30363d;display:flex;align-items:center;justify-content:center;color:#8b949e;font-size:11px;position:relative}.dots{position:absolute;left:13px;display:flex;gap:6px}.dots i{width:7px;height:7px;border-radius:50%;background:#484f58}iframe{display:block;border:0;width:100%;height:616px}.review-panel{padding-top:30px}.review-panel h2{font-size:16px;margin:0 0 16px;font-weight:500}.states{display:flex;flex-direction:column;gap:8px}.states button{font:inherit;font-size:12px;text-align:left;border:1px solid #30363d;color:#c9d1d9;background:transparent;border-radius:8px;padding:11px 13px;cursor:pointer}.states button:hover,.states button[aria-pressed=true]{border-color:#58a6ff80;background:#58a6ff12;color:#e6edf3}.description{font-size:13px;color:#a6afb9;margin:20px 0;line-height:1.9}.note{border-top:1px solid #30363d;padding-top:18px;font-size:11px;line-height:1.9}button:focus-visible,a:focus-visible{outline:2px solid #58a6ff;outline-offset:3px}@media(max-width:800px){main{display:flex;flex-direction:column;align-items:center;gap:22px}.window{width:430px;max-width:100%}.review-panel{width:430px;max-width:100%;padding:0}.states{display:grid;grid-template-columns:1fr 1fr}header{padding:22px 18px}h1{font-size:20px}main{padding:8px 12px 32px}}
</style></head><body><header><div><span class="eyebrow">TOKENX · LOCAL PREVIEW</span><h1>One account. One allowance mode.</h1><p>Daily time or total AI credits, integrated into the original TokenX panel.</p></div><a href="admin-credit-preview.html">Admin preview ↗</a></header>
<main><div class="window"><div class="window-bar"><div class="dots"><i></i><i></i><i></i></div>TokenX</div><iframe id="screen" src="tokenx-credit-screen.html?state=credits" title="TokenX app preview"></iframe></div><aside class="review-panel"><h2>Preview a state</h2><div class="states"><button data-state="credits" aria-pressed="true">AI credits · 221.7 remaining</button><button data-state="active" aria-pressed="false">Time · 1 hr 30 min remaining</button><button data-state="credit-paused" aria-pressed="false">AI credits · paused</button><button data-state="credit-exhausted" aria-pressed="false">AI credits · allowance reached</button><button data-state="credit-unverified" aria-pressed="false">AI credits · usage unavailable</button><button data-state="credit-offline" aria-pressed="false">AI credits · verification unavailable</button><button data-state="unlimited" aria-pressed="false">No limit</button><button data-state="limited" aria-pressed="false">Time · allowance reached</button></div><p id="description" class="description">AI credits 是分配给该 code 的总额度。已用 78.3，剩余 221.7；跨天、修改重置时间或延长到期日，都不会补回额度。</p><p class="note">LOCAL PREVIEW · Simulated data only.<br>Each account uses one mode: no limit, daily time, or total AI credits. Daily resets apply only to time. Plan expiration still applies in either mode.</p></aside></main>
<script>const descriptions={credits:'AI credits 是分配给该 code 的总额度。已用 78.3，剩余 221.7；跨天、修改重置时间或延长到期日，都不会补回额度。',active:'时间模式沿用已定稿的布局：按 Codex 开启时长计费，包含空闲。与 AI credits 限额互斥。','credit-paused':'暂停后，卡片显示 inactive 状态。用量保留，套餐到期时间继续适用。','credit-exhausted':'总额度用尽后暂停新请求，管理员提高分配的总额度后才能继续。已经进行中的请求可能使最终消耗超过额度。','credit-unverified':'用量无法核对时暂停新请求并保留激活会话，需管理员核对；跨天不会清除这个状态。','credit-offline':'无法及时核对剩余额度时，暂停访问并将剩余额度显示为 —；恢复连接后重新校验。',unlimited:'不限额模式保留用量统计；示例账号也没有套餐到期日。',limited:'时间额度用尽后暂停 Codex，并在下一个重置点恢复。'};document.querySelector('.states').onclick=e=>{const b=e.target.closest('[data-state]');if(!b)return;document.querySelectorAll('[data-state]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));document.getElementById('screen').src='tokenx-credit-screen.html?state='+b.dataset.state;document.getElementById('description').textContent=descriptions[b.dataset.state];};</script></body></html>`;
fs.writeFileSync(path.join(out, 'tokenx-credit-review.html'), review);
console.log(path.join(out, 'admin-credit-preview.html'));
console.log(path.join(out, 'tokenx-credit-review.html'));
