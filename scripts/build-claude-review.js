'use strict';

// Render the actual client in isolation. The surrounding controls only change
// fixtures in the iframe. The preview has no network or local control API.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));
const output = path.join(root, 'output', 'preview', 'tokenx-services-review.html');
const demoCode = 'TOKENX-PREVIEW-ONLY';

function demoTransport(demoCode) {
  let mode = 'time', connected = true, codex = true, claude = false, grok = false, reached = false;
  let services = { codex: true, claude: true, grok: true };
  let missingApp = false;

  function snapshot() {
    const credits = mode === 'credits';
    return {
      connected, services: {...services}, verified: connected && !reached,
      codexEnabled: connected && codex, effectiveActive: connected && codex && !reached,
      claudeAvailable: true, claudeEnabled: connected && claude,
      claudeEffectiveActive: connected && claude && !reached, desktopLaunchSupported: connected,
      grokEnabled: connected && grok, grokEffectiveActive: connected && grok && !reached,
      claudeDesktopLaunchSupported: connected, grokDesktopLaunchSupported: connected,
      pauseReason: reached ? (credits ? 'credit_limit_reached' : 'daily_limit_reached') : null,
      licenseExpiresAt: Date.parse('2026-12-31T23:59:00+08:00') / 1000,
      quota: {
        mode, creditLimit: credits ? 300 : null, usedCredits: reached ? 300 : 78.3,
        remainingCredits: reached ? 0 : 221.7, exhausted: credits && reached, lastSyncedAgoSeconds: 3,
      },
      usage: {
        tracked: true, limitSeconds: 7200, usedSeconds: reached ? 7200 : 2700,
        remainingSeconds: reached ? 0 : 4500, resetTime: '00:00',
        quotaExhausted: !credits && reached, lastSyncedAgoSeconds: 4,
      },
      inbox: { licenseId: connected ? 'preview' : null, unreadCount: 0 },
      update: { state: 'up-to-date', currentVersion: 'Preview' },
    };
  }

  function stateChanged() {
    applyStatus(snapshot());
    if (!connected) {
      const input = document.getElementById('token-input');
      input.value = demoCode;
      onTokenType();
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'tokenx-review-state') return;
    if (['time', 'credits'].includes(event.data.mode)) mode = event.data.mode;
    if (event.data.services && ['codex','claude','grok'].every(app => typeof event.data.services[app] === 'boolean')) {
      services = {...event.data.services};
      if (!services.codex) codex = false;
      if (!services.claude) claude = false;
      if (!services.grok) grok = false;
    }
    if (typeof event.data.missingApp === 'boolean') missingApp = event.data.missingApp;
    if (['connected', 'paused', 'limit', 'activation'].includes(event.data.scene)) {
      const scene = event.data.scene;
      connected = scene !== 'activation';
      codex = services.codex && connected && scene !== 'paused';
      claude = services.claude && connected && scene !== 'paused';
      grok = services.grok && connected && scene !== 'paused';
      reached = scene === 'limit';
    }
    stateChanged();
    parent.postMessage({type:'tokenx-review-selection',scene:!connected?'activation':reached?'limit':codex||claude||grok?'connected':'paused'},'*');
  });

  return async function demoRequest(route, options = {}) {
    const body = options.body ? JSON.parse(options.body) : {};
    let value = { ok: true };
    if (route === '/api/status') value = snapshot();
    else if (route === '/api/codex/enabled') codex = services.codex && body.enabled === true;
    else if (route === '/api/toggle-claude') claude = services.claude && body.enabled === true;
    else if (route === '/api/toggle-grok') grok = services.grok && body.enabled === true;
    else if (route === '/api/token-login') {
      value.ok = body.token === demoCode;
      if (value.ok) { connected = true; codex = services.codex; claude = false; grok = false; reached = false; }
      else value.reason = 'invalid_code';
    } else if (route === '/api/disconnect') {
      connected = false; codex = false; claude = false; grok = false; reached = false;
    } else if (route.startsWith('/api/inbox')) {
      value = { ok: true, ...snapshot().inbox, messages: [], serverTime: Math.floor(Date.now() / 1000) };
    } else if (route.startsWith('/api/update/')) value.update = snapshot().update;
    else if (['/api/codex/open','/api/claude/open','/api/grok/open'].includes(route)) {
      await new Promise(resolve => setTimeout(resolve,400));
      value = missingApp ? {ok:false,error:'desktop_not_found'} : {ok:true,state:'opened'};
    }
    else if (route !== '/api/heartbeat') throw Error('Unknown preview action');
    if (['/api/disconnect', '/api/token-login', '/api/codex/enabled', '/api/toggle-claude','/api/toggle-grok'].includes(route)) {
      parent.postMessage({ type: 'tokenx-review-selection', scene: !connected ? 'activation' : reached ? 'limit' : codex || claude || grok ? 'connected' : 'paused' }, '*');
      if (!connected) setTimeout(stateChanged, 0);
    }
    return { ok: value.ok !== false, json: async () => value };
  };
}

const standalonePolicy = "default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'";
const app = read('assets/ui.html').toString('utf8')
  .replace('<meta charset="utf-8"/>', '<meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="' + standalonePolicy + '">')
  .replace(/<link rel="manifest"[^>]*>/, '')
  .replace('/tokenx.svg?v=1', 'data:image/svg+xml;base64,' + read('assets/tokenx.svg').toString('base64'))
  .replace('/codex-logo.png', 'data:image/png;base64,' + read('assets/codex.png').toString('base64'))
  .replace(/<a class="dialog-button small-button" href="https:[^"]*"[^>]*>[^<]*<\/a>/, '')
  .replace(/window\.addEventListener\('pagehide'.*$/m, '')
  .replace(/\bfetch\(/g, 'demoRequest(')
  .replace('<script>', () => '<script>\nconst demoRequest = (' + demoTransport.toString() + ')(' + JSON.stringify(demoCode) + ');\n');

if (/\bfetch\s*\(|sendBeacon|XMLHttpRequest|WebSocket|EventSource|(?:href|src)="(?:https?:|\/)/i.test(app)) {
  throw Error('Found a live URL or transport in the preview');
}

const source = JSON.stringify(app).replace(/</g, '\\u003c');
const review = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'">
<title>TokenX · 客户端预览</title><style>
:root { color-scheme: dark; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:#e6edf3; background:#0c1015; }
* { box-sizing:border-box; }
body { margin:0; }
main { min-height:100vh; display:grid; grid-template-columns:minmax(0,402px) minmax(0,208px); justify-content:center; align-content:center; align-items:start; gap:42px; padding:32px 16px; }
.window { min-width:0; border:1px solid #343b46; border-radius:13px; overflow:hidden; box-shadow:0 18px 65px #0005; }
.bar { height:30px; background:#232830; border-bottom:1px solid #333943; color:#bec5d0; display:grid; place-items:center; position:relative; font-size:11px; font-weight:550; }
.dots { position:absolute; left:12px; top:12px; display:flex; gap:6px; }
.dots i { width:7px; height:7px; border-radius:50%; background:#69717d; }
iframe { width:100%; height:576px; display:block; border:0; background:#171c23; }
aside { padding-top:22px; }
h1 { font-size:21px; font-weight:550; letter-spacing:-.04em; margin:0 0 21px; }
fieldset { margin:0 0 20px; padding:0; border:0; }
legend { font-size:11px; margin:0 0 7px; padding:0; color:#a2aab8; }
.choices { display:flex; flex-wrap:wrap; gap:6px; }
button { cursor:pointer; border:1px solid #363d48; border-radius:7px; padding:6px 10px; font:inherit; font-size:12px; color:#bcc4d0; background:#171c23; }
button[aria-pressed=true] { border-color:#5577a1; color:#e4ecff; background:#1c2a3b; }
button:focus-visible { outline:2px solid #58a6ff; outline-offset:3px; }
.checks{display:flex;flex-wrap:wrap;gap:8px 14px}.checks label{display:flex;align-items:center;gap:5px;font-size:12px}.checks input{accent-color:#58a6ff}
a{display:inline-block;margin-top:13px;color:#9bc9ff;font-size:12px;text-decoration:none}a:hover{text-decoration:underline}
small { font-size:11px; color:#8b949e; }
@media(max-width:700px){main{grid-template-columns:minmax(0,402px);padding:16px 8px;gap:18px;}aside{padding:0 4px;}h1{font-size:18px;margin-bottom:12px;}fieldset{margin-bottom:12px;}}
</style></head><body><main>
<section class="window" aria-label="TokenX"><div aria-hidden="true" class="bar"><span class="dots"><i></i><i></i><i></i></span>TokenX</div><iframe title="TokenX 客户端" sandbox="allow-scripts allow-forms"></iframe></section>
<aside><h1>客户端预览</h1>
<fieldset><legend>此码开通的服务</legend><div class="checks"><label><input type="checkbox" data-service="codex" checked>Codex</label><label><input type="checkbox" data-service="claude" checked>Claude</label><label><input type="checkbox" data-service="grok" checked>Grok</label></div></fieldset>
<fieldset><legend>额度</legend><div class="choices"><button data-mode="time" aria-pressed="true">每日时长</button><button data-mode="credits" aria-pressed="false">AI credits</button></div></fieldset>
<fieldset><legend>状态</legend><div class="choices"><button data-scene="connected" aria-pressed="true">已连接</button><button data-scene="paused" aria-pressed="false">已暂停</button><button data-scene="limit" aria-pressed="false">额度用尽</button><button data-scene="activation" aria-pressed="false">激活页</button></div></fieldset>
<fieldset><legend>打开应用时</legend><div class="choices"><button data-launch="ready" aria-pressed="true">正常打开</button><button data-launch="missing" aria-pressed="false">尚未安装</button></div></fieldset>
<small>点击图标模拟打开应用，开关控制连接。激活页已预填示例码。</small><br><a href="tokenx-admin-services-review.html">查看 Admin 服务设置 ↗</a></aside>
</main><script>
const screen=document.querySelector('iframe');screen.srcdoc=${source};
function select(group,value){document.querySelectorAll('[data-'+group+']').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[group]===value)));}
window.addEventListener('message',e=>{if(e.source===screen.contentWindow&&e.data?.type==='tokenx-review-selection')select('scene',e.data.scene);});
document.querySelector('aside').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  const group=b.dataset.mode?'mode':b.dataset.launch?'launch':'scene',value=b.dataset[group];select(group,value);
  screen.contentWindow.postMessage({type:'tokenx-review-state',...(group==='launch'?{missingApp:value==='missing'}:{[group]:value})},'*');
});
document.querySelector('aside').addEventListener('change',event=>{
  if(!event.target.dataset.service)return;
  const services=Object.fromEntries([...document.querySelectorAll('[data-service]')].map(input=>[input.dataset.service,input.checked]));
  screen.contentWindow.postMessage({type:'tokenx-review-state',services},'*');
});
</script></body></html>`;
fs.mkdirSync(path.dirname(output), {recursive:true});
fs.writeFileSync(output, review);
console.log(output);
