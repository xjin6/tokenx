'use strict';
// Review only: two isolated demo views share one parent-owned mock session.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'output/preview');
const part=name=>fs.readFileSync(path.join(__dirname,'support-preview',name),'utf8');
execFileSync(process.execPath,[path.join(__dirname,'build-admin-usage-preview.js')]);
execFileSync(process.execPath,[path.join(__dirname,'build-support-preview.js')]);
let html=fs.readFileSync(path.join(output,'admin-usage-preview.html'),'utf8');
let support=fs.readFileSync(path.join(output,'tokenx-support-preview.html'),'utf8');
support=support.replace('</style>',()=>part('admin-embed.css')+'</style>');
const boot="applyLanguage();switchView('customer');";
if(!support.includes(boot))throw Error('Missing support startup');
support=support.replace(boot,()=>"language='en';applyLanguage();switchView('admin');\n"+part('admin-embed.js'));
// No real password/session crosses the frame boundary or appears in a URL.
const shell=part('admin-shell.js').replace('__SUPPORT_DOCUMENT__',()=>JSON.stringify(support).replace(/</g,'\\u003c'));
function replace(before,after){if(!html.includes(before))throw Error('Missing admin insertion point: '+before.slice(0,70));html=html.replace(before,()=>after);}
replace('</style>',part('admin-shell.css')+'</style>');
replace('TokenX · Usage preview','TokenX · Admin & Support preview');
replace('<button id="logout" class="quiet" hidden>Sign out</button>',`<div class="admin-header-actions"><nav id="admin-navigation" role="tablist" aria-label="Administrator sections"><button id="preview-accounts" type="button" role="tab" aria-controls="workspace" aria-selected="true">Accounts</button><button id="preview-support" type="button" role="tab" aria-controls="preview-support-panel" aria-selected="false"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4h12v9H9l-5 3V4Z" stroke-linejoin="round"/><path d="M7 7h6M7 10h4" stroke-linecap="round"/></svg>Support<span id="preview-support-count" aria-label="2 requests need attention">2</span></button></nav><button id="logout" class="quiet" hidden>Sign out</button></div>`);
replace('<p id="message"',`<div id="preview-support-panel" role="tabpanel" aria-labelledby="preview-support" hidden><p class="shared-session-note"><span class="session-dot"></span>Demo administrator · Same signed-in session</p><iframe id="admin-support-frame" title="Administrator support inbox" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"></iframe></div>\n<p id="message"`);
replace('<label for="secret">Administrator password</label><input id="secret" type="password" autocomplete="off" required><button class="primary">Sign in</button>', '<label for="secret">Preview session</label><input id="secret" type="text" value="Demo administrator" readonly><button class="primary">Enter demo admin</button>');
replace('<p>Sign in with your administrator password.</p>','<p>One demo sign-in opens Accounts and Support.</p>');
replace('Your password stays in this page until you sign out or close it.','Local preview only. Do not enter a real administrator password.');
replace('</body>','<script>'+shell.replace(/<\/script/gi,'<\\/script')+'</script></body>');
const filename=path.join(output,'tokenx-admin-support-preview.html');fs.writeFileSync(filename,html);console.log(filename);
