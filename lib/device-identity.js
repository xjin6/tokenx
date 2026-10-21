const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { resolveWindowsDeviceHelper } = require('./windows-device-helper');
function derToRaw(input) {
  const data=Buffer.from(input,'base64');let pos=0;
  function length(){let n=data[pos++];if(n&128){const size=n&127;if(size>2)throw Error('invalid_signature');n=0;for(let i=0;i<size;i++)n=(n<<8)|data[pos++];}return n;}
  if(data[pos++]!==48||length()!==data.length-pos)throw Error('invalid_signature');
  const parts=[];
  for(let i=0;i<2;i++){if(data[pos++]!==2)throw Error('invalid_signature');const len=length();let part=data.subarray(pos,pos+len);pos+=len;while(part.length>32&&part[0]===0)part=part.subarray(1);if(part.length>32)throw Error('invalid_signature');parts.push(Buffer.concat([Buffer.alloc(32-part.length),part]));}
  if(pos!==data.length)throw Error('invalid_signature');return Buffer.concat(parts).toString('base64url');
}
function createDeviceIdentity(options={}) {
  const helperName=process.platform==='win32'?'tokenx-device-key.exe':'tokenx-device-key';
  const externalHelper=options.helperPath||(process.pkg?path.join(path.dirname(process.execPath),helperName):path.join(__dirname,'../output/native',helperName));
  if(options.testNamespace!==undefined&&!/^test-[a-zA-Z0-9-]{1,75}$/.test(options.testNamespace))throw Object.assign(Error('invalid_request'),{code:'invalid_request'});
  function call(action,values={}) {
    if(process.platform!=='darwin'&&process.platform!=='win32')throw Object.assign(Error('platform_not_supported'),{code:'platform_not_supported'});
    // Resolve and verify before every native invocation. Packaged Windows never
    // trusts a separate executable beside the app; no manual helper is needed.
    const helper=process.platform==='win32'&&process.pkg&&!options.helperPath
      ?resolveWindowsDeviceHelper({cacheRoot:options.helperCacheRoot}):externalHelper;
    if(!fs.existsSync(helper))throw Object.assign(Error('device_helper_missing'),{code:'device_helper_missing'});
    let result;
    try {result=execFileSync(helper,[],{input:JSON.stringify({action,...(options.testNamespace?{testNamespace:options.testNamespace}:{}),...values}),encoding:'utf8',timeout:20000,maxBuffer:16384,windowsHide:true,stdio:['pipe','pipe','pipe']});}
    catch(error){result=error.stdout||'';}
    let data;try{data=JSON.parse(result);}catch{throw Object.assign(Error('device_store_unavailable'),{code:'device_store_unavailable'});}
    if(!data.ok)throw Object.assign(Error(data.error),{code:data.error});return data;
  }
  return {
    identity(create=false){return call('identity',{create});},
    sign(message){
      const result=call('sign',{message});
      if(result.signatureFormat==='ieee-p1363'){
        const raw=Buffer.from(result.signature,'base64');
        if(raw.length!==64)throw Object.assign(Error('invalid_signature'),{code:'invalid_signature'});
        return raw.toString('base64url');
      }
      if(result.signatureFormat&&result.signatureFormat!=='der')throw Object.assign(Error('invalid_signature'),{code:'invalid_signature'});
      return derToRaw(result.signature);
    },
    readSession(){const raw=call('read-session').session;if(!raw)return null;try{return JSON.parse(raw);}catch{throw Object.assign(Error('invalid_session'),{code:'invalid_session'});}},
    writeSession(session){call('write-session',{session:JSON.stringify(session)});},
    deleteSession(){call('delete-session');}
  };
}
module.exports={createDeviceIdentity,derToRaw};
