// Preview the production interface through an isolated, offline data adapter.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'build-admin-usage-preview.js')]);
const directory=path.join(__dirname,'../output/preview');
const html=fs.readFileSync(path.join(directory,'admin-usage-preview.html'),'utf8').replace('TokenX · Usage preview','TokenX · Sources preview');
const output=path.join(directory,'admin-sources-preview.html');
fs.writeFileSync(output,html);console.log(output);
