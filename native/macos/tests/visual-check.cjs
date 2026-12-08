// Builds isolated test renderers. Only the historical reference links WebKit.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'tokenx-native-ui-'));
const output=path.resolve(process.argv[2]||path.join(scratch,'output'));
fs.mkdirSync(output,{recursive:true});
function run(bin,args){const r=spawnSync(bin,args,{cwd:root,stdio:'inherit',timeout:120000});if(r.error)throw r.error;if(r.status!==0)throw Error(bin+' failed '+r.status);}
run('xcrun',['swiftc','-framework','Cocoa','-framework','WebKit',path.join(__dirname,'visual-reference.swift'),'-o',path.join(scratch,'reference')]);
run(path.join(scratch,'reference'),[path.join(root,'assets'),output]);
const bundle=path.join(scratch,'TokenX Visual Test.app','Contents');fs.mkdirSync(path.join(bundle,'MacOS'),{recursive:true});fs.mkdirSync(path.join(bundle,'Resources'),{recursive:true});
for(const name of ['tokenx-wordmark.png','claude.png','codex.png','codex-menu.png','grok.png','antigravity.png','workbuddy.png','workbuddy-menu.png','theme-sun.png','theme-moon.png','native-messages.json'])fs.copyFileSync(path.join(root,'assets',name),path.join(bundle,'Resources',name));
fs.writeFileSync(path.join(bundle,'Info.plist'),'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>visual</string><key>CFBundleIdentifier</key><string>com.xjin6.tokenx.visual-test</string><key>CFBundlePackageType</key><string>APPL</string><key>TokenXVersion</key><string>3.0.0</string></dict></plist>');
const main=path.join(scratch,'main.swift');fs.writeFileSync(main,fs.readFileSync(path.join(root,'native/macos/main.swift'),'utf8').split('\nlet app = NSApplication.shared\n')[0]+'\n'+fs.readFileSync(path.join(__dirname,'visual-native.swift'),'utf8'));
run('xcrun',['swiftc','-O','-framework','Cocoa',main,'-o',path.join(bundle,'MacOS','visual')]);run(path.join(bundle,'MacOS','visual'),[output]);
console.log('Native/reference visual artifacts: '+output);
