// Local state preview only. This page does not talk to TokenX or its service.
let mode=new URLSearchParams(location.search).get('state')||'active',paused=mode==='paused',connected=true;
const el=id=>document.getElementById(id);
const states={
 active:{used:'01 hr 50 min',limit:'/ 02 hr',remaining:'10 min remaining',fill:92,status:'Active',notice:''},
 paused:{used:'01 hr 50 min',limit:'/ 02 hr',remaining:'10 min remaining',fill:92,status:'Active',notice:''},
 limited:{used:'02 hr 00 min',limit:'/ 02 hr',remaining:'0 min remaining',fill:100,status:'Daily limit reached',notice:'Codex is paused for today. Access resumes Oct 8 at 00:00 Beijing time. Your activation code stays connected.'},
 reset:{used:'0 min',limit:'/ 02 hr',remaining:'02 hr remaining',fill:0,status:'Active',notice:'Your daily allowance has reset. Codex is available again.'},
 unlimited:{used:'03 hr 25 min',limit:'/ No daily limit',remaining:'No daily cap',fill:0,status:'Active',notice:''},
 unsynced:{used:'01 hr 50 min',limit:'/ 02 hr',remaining:'Last known: 10 min',fill:92,status:'Verification paused',notice:'Couldn’t confirm today’s remaining time. Codex is paused until verification succeeds.'},
 disabled:{used:'45 min',limit:'/ 02 hr',remaining:'Access disabled',fill:37.5,status:'Disabled by admin',notice:'Contact your administrator to restore access. The daily reset will not enable this code.'}
};
function render(){
 const s=states[mode]||states.active,blocked=['limited','unsynced','disabled'].includes(mode),on=connected&&!blocked&&!paused;
 el('view-idle').style.display=connected?'none':'flex';el('view-connected').style.display=connected?'flex':'none';el('today-card').hidden=!connected;
 el('today-card').className='today-card '+mode;
 el('today-card').classList.toggle('inactive',!on);
 el('today-used').textContent=s.used;el('today-limit').textContent=s.limit;el('today-remaining').textContent=s.remaining;el('today-fill').style.width=s.fill+'%';
 el('today-remaining').title=mode==='unsynced'?'Last known remaining time: 10 minutes':s.remaining;
 el('today-reset').textContent='Resets 00:00 · UTC+8';el('today-reset').hidden=mode==='unlimited';
 el('today-sync').textContent=mode==='unsynced'?'Last synced 5 min ago':paused&&!blocked?'Paused · not counting':'Synced just now';
 el('today-notice').textContent=s.notice;el('today-notice').hidden=!s.notice;
 el('codex-toggle').classList.toggle('on',on);el('codex-toggle').setAttribute('aria-checked',String(on));el('codex-toggle').setAttribute('aria-disabled',String(blocked));
 if(blocked)el('codex-toggle').setAttribute('aria-describedby','today-notice');else el('codex-toggle').removeAttribute('aria-describedby');
 el('codex-text').textContent=blocked?s.status:paused?'Paused':s.status;el('codex-dot').className='dot '+(on?'dot-green':'dot-gray');
 el('dx').dataset.state=on?'active':'paused';
 el('token-submit').type='button';el('token-submit').textContent=connected?'Disconnect':'Connect';el('token-submit').disabled=false;
}
el('codex-toggle').setAttribute('role','switch');el('codex-toggle').setAttribute('aria-label','Enable Codex');el('codex-toggle').tabIndex=0;
el('codex-toggle').onclick=()=>{if(el('codex-toggle').getAttribute('aria-disabled')==='true')return;paused=!paused;render();};
el('codex-toggle').onkeydown=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();el('codex-toggle').click();}};
el('token-submit').onclick=()=>{connected=!connected;render();};
el('token-area').onsubmit=e=>{e.preventDefault();connected=true;render();};
// All usage states come from demo values, rather than a ticking local counter.
render();
