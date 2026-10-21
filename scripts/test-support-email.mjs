// Explicit delivery test only. Uses no customer data and never reads admin keys.
import {readFileSync} from 'node:fs';

const recipient='xjin6@outlook.com';
const args=process.argv.slice(2);
if(!args.includes('--send-test')){
  console.log('Ready to test TokenX email delivery to '+recipient+'.');
  console.log('Run with --send-test and RESEND_API_KEY, or --key-file /absolute/private/path.');
  console.log('The default resend.dev sender is only for testing to the Resend account owner.');
  process.exit(0);
}
const keyIndex=args.indexOf('--key-file');
if(keyIndex>=0&&!args[keyIndex+1])throw Error('Missing private key file path.');
const apiKey=(keyIndex>=0?readFileSync(args[keyIndex+1],'utf8'):process.env.RESEND_API_KEY||'').trim();
if(!/^re_[A-Za-z0-9_-]{10,}$/.test(apiKey))throw Error('A Resend API key is required; do not paste it into chat.');
const from=process.env.SUPPORT_EMAIL_FROM||'TokenX <onboarding@resend.dev>';
if(/[\r\n]/.test(from)||from.length>254)throw Error('Invalid sender.');
const link='https://auth.tokenx.dns.army/admin#support';
const payload={
  from,to:[recipient],subject:'TokenX 邮件提醒测试',
  text:'这是一封 TokenX 邮件提醒测试。\n\n收到这封邮件后，即可确认测试发信通道可用。当前尚未开启真实客户提交的自动提醒。\n\n管理后台：'+link+'\n\n本邮件不包含客户消息或激活码。',
  html:'<!doctype html><html lang="zh-CN"><body style="margin:0;padding:24px;background:#0a0c10;color:#e6edf3;font-family:Arial,sans-serif"><div style="max-width:540px;margin:auto;padding:28px;background:#151922;border:1px solid #2e3042;border-radius:12px"><p style="margin-top:0;color:#b19aff;font-size:24px;font-weight:bold">TokenX</p><h1 style="font-size:20px">邮件提醒测试</h1><p style="line-height:1.8">收到这封邮件后，即可确认测试发信通道可用。当前尚未开启真实客户提交的自动提醒。</p><p style="margin:24px 0"><a href="'+link+'" style="display:inline-block;padding:10px 16px;color:#d4c1ff;border:1px solid #796096;border-radius:8px;text-decoration:none">打开管理后台</a></p><p style="font-size:12px;color:#9493a8">本邮件不包含客户消息或激活码。</p></div></body></html>'
};
const result=await fetch('https://api.resend.com/emails',{
  method:'POST',headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','Idempotency-Key':'tokenx-support-test/'+crypto.randomUUID()},
  body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(10000)
});
let data;try{data=await result.json();}catch{throw Error('Email service returned an unreadable response (HTTP '+result.status+').');}
if(!result.ok||typeof data.id!=='string')throw Error('Email service rejected the test (HTTP '+result.status+'). Check the sender, account email and API key in Resend.');
console.log(JSON.stringify({accepted:true,messageId:data.id,recipient,from,note:'Accepted by the provider; inbox delivery still needs confirmation.'}));
