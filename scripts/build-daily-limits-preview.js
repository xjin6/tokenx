'use strict';
// Isolated review artifacts. No production files, credentials or APIs are used.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'output/preview');
const part=name=>fs.readFileSync(path.join(__dirname,'daily-preview',name),'utf8');
execFileSync(process.execPath,[path.join(__dirname,'build-admin-usage-preview.js')]);
let admin=fs.readFileSync(path.join(out,'admin-usage-preview.html'),'utf8');
function swap(before,after){if(!admin.includes(before))throw Error('Missing insertion: '+before.slice(0,70));admin=admin.replace(before,()=>after);}
// The admin preview uses the production UI with an in-memory API adapter.
swap('TokenX · Usage preview','TokenX · Daily limits preview');
swap('</style>','.review-nav{display:flex;gap:16px;align-items:center;font-size:11px;color:var(--muted)}.review-nav a{color:var(--accent);text-decoration:none}@media(max-width:760px){.review-nav{flex-direction:column;gap:4px;align-items:flex-end}.review-nav>span{display:none}}</style>');
swap('<button id="logout"', '<nav class="review-nav"><span>Daily limits · Preview</span><a href="tokenx-daily-review.html">Client preview ↗</a></nav><button id="logout"');
fs.writeFileSync(path.join(out,'admin-daily-limits-preview.html'),admin);

let client=fs.readFileSync(path.join(root,'assets/ui.html'),'utf8');
client=client.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link rel="manifest"[^>]*>/g,'');
// This historical preview covers time limits only. Newer communication
// controls and their live Support link do not belong in its offline adapter.
client=client.replace(/<nav class="client-tools"[^>]*>[\s\S]*?<\/nav>/g,'');
client=client.replace(/<dialog id="(?:inbox|update)-dialog"[^>]*>[\s\S]*?<\/dialog>/g,'');
client=client.replace(/\s+on(?:click|input|submit)="[^"]*"/g,'');
client=client.replace('/codex-logo.png','data:image/png;base64,'+fs.readFileSync(path.join(root,'assets/codex.png')).toString('base64'));
client=client.replace('/tokenx.svg?v=1','data:image/svg+xml;base64,'+fs.readFileSync(path.join(root,'assets/tokenx.svg')).toString('base64'));
client=client.replace('</style>',()=>part('client.css')+'</style>');
// Keep usage inside the original Codex panel, sharing its surface and borders.
const connectedEnd='    </div>\n  </div>\n  <div class="connection-actions">';
if(!client.includes('id="today-card"')){
  if(!client.includes(connectedEnd))throw Error('Cannot locate the connected Codex panel');
  client=client.replace(connectedEnd,()=>part('client-usage.html')+connectedEnd);
}
client=client.replace('</body>',()=>'<script>'+part('client.js')+'</script></body>');
fs.writeFileSync(path.join(out,'tokenx-daily-screen.html'),client);
fs.writeFileSync(path.join(out,'tokenx-daily-review.html'),part('client-review.html'));
for(const [name,html] of [['admin',admin],['client',client]])if(/\bfetch\s*\(|sendBeacon|https?:\/\//.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g,'')))throw Error(name+' preview contains external transport');
console.log('Built admin-daily-limits-preview.html and tokenx-daily-review.html');
