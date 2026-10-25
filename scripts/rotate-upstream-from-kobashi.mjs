// Run only after the operator completes the new GitHub login (or dashboard update).
// Credentials stay in memory and the Wrangler stdin pipe; never echo them.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';
const args=process.argv.slice(2),manual=args.includes('--already-deployed');
if(!args.includes('--from-kobashi')&&!manual){console.log('Wait for the operator login, then use --from-kobashi or --already-deployed.');process.exit(0);}
const root=path.resolve(import.meta.dirname,'..'),privateDir=path.join(os.homedir(),'.tokenx-admin'),checkpoint=path.join(privateDir,'token-rotation-state.json');
const state=JSON.parse(fs.readFileSync(checkpoint,'utf8'));
if(state.completedAt)throw Error('This rotation checkpoint is already complete.');
if(state.sourceId!=='default'||state.secretName!=='COPILOT_GITHUB_TOKEN')throw Error('Unexpected rotation target.');
const admin=JSON.parse(fs.readFileSync(path.join(privateDir,'cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const save=()=>fs.writeFileSync(checkpoint,JSON.stringify(state,null,2)+'\n',{mode:0o600});
async function api(route,body){const r=await fetch('https://auth.tokenx.dns.army/admin/api/'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+admin,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000),redirect:'error'});const d=await r.json();if(!r.ok)throw Error('Service check failed: '+(d.error||r.status));return d;}
const require=createRequire(import.meta.url),{ensureToolDependencies}=require('./tool-dependencies.js');
const toolDir=process.env.TOKENX_LOCAL_TOOL_CACHE||(await ensureToolDependencies('cloudflare')).directory;
const wrangler=path.join(toolDir,'node_modules/wrangler/bin/wrangler.js');
async function cli(argv,input){return new Promise((resolve,reject)=>{const p=spawn(process.execPath,[wrangler,...argv,'--cwd',path.join(root,'services','cloudflare')],{stdio:['pipe','pipe','pipe'],env:{...process.env,CI:'true'}});let out='';p.stdout.on('data',chunk=>out+=chunk);p.stderr.on('data',()=>{});p.on('error',()=>reject(Error('Unable to start Wrangler.')));p.on('close',code=>code===0?resolve(out):reject(Error('Wrangler operation failed; no credential output retained.')));p.stdin.end(input||'');});}
const current=(await api('upstream-check',{action:'reveal-source-token',sourceId:state.sourceId})).token;
let candidate=current;
if(!manual){
 candidate=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.kobashi/session.json'),'utf8')).github_token;
 if(typeof candidate!=='string'||!/^gh[opusr]_[A-Za-z0-9_]+$/.test(candidate))throw Error('Kobashi has no valid GitHub login token.');
 if(hash(current)!==state.previousTokenHash)throw Error('Server secret changed meanwhile; inspect before proceeding.');
}
if(typeof candidate!=='string'||hash(candidate)===state.previousTokenHash)throw Error('No new token detected; server and cached credentials were not changed.');
// Check GitHub/Copilot directly before changing the existing source Secret.
const r=await fetch('https://api.github.com/copilot_internal/v2/token',{headers:{Authorization:'token '+candidate,'User-Agent':'GitHubCopilotChat/0.38.2','Editor-Version':'vscode/1.110.1','Editor-Plugin-Version':'copilot-chat/0.38.2'},signal:AbortSignal.timeout(15000),redirect:'error'});
if(!r.ok)throw Error('The new token did not pass Copilot validation (HTTP '+r.status+').');
const proof=await r.json();if(typeof proof.token!=='string'||!Number.isFinite(proof.expires_at)||proof.expires_at<=Date.now()/1000)throw Error('Invalid Copilot validation response.');
console.log('New GitHub token passed Copilot validation.');
if(!manual){
 const versions=JSON.parse(await cli(['versions','list','--name','tokenx-licenses','--json']));
 const latest=Array.isArray(versions)?versions[0]:versions.items?.[0];
 if(!latest||latest.id!==state.expectedLatestVersion)throw Error('The latest Worker version changed; inspect it before adding the Secret.');
 const result=await cli(['versions','secret','put',state.secretName,'--name','tokenx-licenses','--message','Rotate existing TokenX upstream credential'],candidate+'\n');
 const match=result.match(/(?:Version ID:|Worker Version ID:|version)\s*([a-f0-9]{8}-[a-f0-9-]{27})/i);
 if(!match)throw Error('Secret upload completed but version ID needs inspection. No production deployment attempted.');
 state.stagedVersion=match[1];save();
 await cli(['versions','deploy',state.stagedVersion+'@100','--yes','--message','Rotate existing upstream credential; retain all license bindings']);
 state.deployedAt=new Date().toISOString();save();console.log('Updated the original source Secret and deployed the new version.');
}
// Allow any request using the preceding deployment to finish before clearing cache.
await new Promise(resolve=>setTimeout(resolve,15000));
await cli(['d1','execute','tokenx-licenses','--remote','--command',"UPDATE sources SET cached_token=NULL,token_expires=0,minted_at=0,usage_json=NULL,usage_checked_at=0,usage_error=NULL WHERE id='default' AND secret_name='COPILOT_GITHUB_TOKEN';"]);
const check=await api('upstream-check',{sourceId:'default'});if(!Array.isArray(check.models)||!check.models.length)throw Error('Upstream returned no available models.');
const mapping=new Map();for(let offset=0;offset<10000;offset+=100){const p=await api('licenses?offset='+offset);for(const row of p.licenses)mapping.set(row.id,row.source_id);if(p.licenses.length<100)break;}
const changed=state.bindings.filter(row=>mapping.get(row.id)!==row.sourceId);
state.completedAt=new Date().toISOString();state.currentTokenHash=hash(candidate);state.modelsAvailable=check.models.length;state.bindingCheck={preserved:state.bindings.length-changed.length,changed:changed.length};save();
console.log(JSON.stringify({updated:true,sourceId:'default',modelsAvailable:check.models.length,preservedRecords:state.bindingCheck.preserved,recordsChangedElsewhere:changed.length}));
