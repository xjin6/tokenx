// Read-only release validation plus authenticated source checks; never logs keys/codes.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
const origin=process.argv[2];assert.ok(origin==='https://auth.tokenx.dns.army'||/^https:\/\/[a-f0-9]{8}-tokenx-licenses\.tokenx-access-5934\.workers\.dev$/.test(origin||''));
const dir=path.join(os.homedir(),'.tokenx-admin'),secret=JSON.parse(fs.readFileSync(path.join(dir,'cloudflare-secrets.json'),'utf8')).ADMIN_SECRET;
const baseline=JSON.parse(fs.readFileSync(path.join(dir,'credential-guard-baseline.json'),'utf8'));
async function api(route,body){const r=await fetch(origin+'/admin/api/'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+secret,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(25000)});const data=await r.json();assert.equal(r.status,200,'API '+route+' failed');return data;}
const started=Math.floor(Date.now()/1000),check=await api('upstream-check',{sourceId:'default'});
assert.ok(check.models.length>0);assert.ok(check.credentialCheckedAt>=started-2,'Connection check must perform a current credential validation');
const usage=await api('upstream-check',{sourceId:'default',action:'source-usage'});assert.equal(usage.usageError,null);assert.ok(usage.usage);
const sources=await api('upstream-check',{action:'list-sources'});assert.equal(sources.sources.find(s=>s.id==='default').credentialError,null);
const rows=new Map();for(let offset=0;offset<10000;offset+=100){const page=await api('licenses?offset='+offset);for(const row of page.licenses)rows.set(row.id,row);if(page.licenses.length<100)break;}
for(const saved of baseline.records){const row=rows.get(saved.id);assert.ok(row,'An existing activation record is missing');assert.equal(row.source_id,saved.sourceId);assert.equal(row.code?crypto.createHash('sha256').update(row.code).digest('hex'):null,saved.codeHash,'An activation code changed');}
console.log(JSON.stringify({origin,freshCredentialCheck:true,modelsAvailable:check.models.length,currentUsageAvailable:true,preservedActivationRecords:baseline.records.length}));
