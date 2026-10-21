// Reuse the shipped UI with the offline adapter; no production API calls.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'build-admin-usage-preview.js')]);
const out=path.join(__dirname,'../output/preview/admin-devices-preview.html');
const html=fs.readFileSync(path.join(__dirname,'../output/preview/admin-usage-preview.html'),'utf8').replace('TokenX · Usage preview','TokenX · Credits & access preview');
fs.writeFileSync(out,html);console.log(out);
