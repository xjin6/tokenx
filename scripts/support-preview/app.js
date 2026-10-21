'use strict';
// Offline demo only: no authentication, persisted data, or service calls.
const $=id=>document.getElementById(id);
const customer={id:'demo-customer',code:'TX-DEMO1-A12B3-C45D6-E78F9-012AB-34CDE-56F78-90ABC',reset:'00:00',pendingReset:null,pendingEffectiveAt:null,pendingTicketId:null,limitHours:2,licenseStatus:'active',expires:'2026-11-07'};
let view='customer',language='zh',filter='all',selectedId='TXS-1042',requestType='question',decision=null,renderedReplyKey=null,editingRequestId=null,withdrawId=null;
// Private notes belong to the administrator view, not the customer profile.
const adminNotes=new Map([['demo-customer','陈安'],['demo-other','Jamie Park']]);
const adminNoteFor=ticket=>adminNotes.get(ticket.owner)||ticket.id;
const replyDrafts=new Map(),notices=new Map();
const selectedByView={customer:'TXS-1042',admin:'TXS-1041'};
const translations={
 zh:{
  documentTitle:'TokenX · 客户支持预览',previewNotice:'本地预览 · 模拟数据，不连接线上',previewViews:'预览视角',loginView:'登录页',customerView:'客户视角',adminView:'管理员视角',
  customerBrand:'客户中心',adminBrand:'管理中心 · 客户支持',signOut:'退出',supportEyebrow:'TOKENX 客户支持',loginTitle:'有问题，在这里聊。',loginIntro:'使用自己的激活码，查看回复和提交申请。',activationCode:'TokenX 激活码',enterPortal:'进入客户中心',loginNote:'登录客户中心不会占用设备名额，也不会开始计时。',demoHint:'预览无需真实激活码',demoSignIn:'使用示例账号 →',
  customerEyebrow:'客户支持',adminEyebrow:'客户支持管理',customerTitle:'你的问题，我们一起解决。',adminTitle:'客户请求',customerDescription:'查看处理进度、继续交流，或提交新的反馈。',adminDescription:'回复客户，并处理重置时间调整申请。',newRequest:'＋ 新建请求',currentAccount:'Token Code',dailyLimit:'每日额度',dailyLimitValue:'2 小时',dailyReset:'每日重置 · 北京时间 UTC+8',requestReset:'申请调整重置时间 ↗',needsAttention:'需要处理',resetRequests:'重置时间申请',adminStripHint:'回复和处理结果都会保存在客户中心。',
  customerListTitle:'我的请求',adminListTitle:'收件箱',searchRequests:'搜索请求',filterRequests:'筛选请求',requests:'请求列表',requestDetails:'请求详情',customerSearch:'搜索标题或编号',adminSearch:'搜索标题、客户或编号',filterAll:'全部',filterPending:'待处理',filterReplied:'有回复',questionType:'使用问题',feedbackType:'产品反馈',resetType:'重置时间',resetTypeAction:'调整重置时间',
  pending:'等待处理',replied:'有新回复',resolved:'已解决',approved:'已批准',declined:'未批准',noRequests:'没有符合条件的请求。',selectRequest:'选择一条请求查看对话。',currentReset:'当前重置',requestedReset:'申请改为',timezone:'北京时间 · UTC+8',timezone24h:'24 小时制 · 北京时间 UTC+8',resetPendingTitle:'下次原定重置后改为 {time}（北京时间 UTC+8）',resetApprovedHint:'已批准，将在下次原定重置时生效；今日已用时长保留。时间均为北京时间（UTC+8）。',resetDeclinedHint:'申请未通过，重置时间保持不变。时间均为北京时间（UTC+8）。',resetPendingHint:'等待管理员处理。批准前设置不变，时间均为北京时间（UTC+8）。',
  supportName:'TokenX 支持',you:'你',resetApprovedSystem:'重置时间申请已批准',resetDeclinedSystem:'重置时间申请未通过',customerReplyLabel:'补充说明',replyCustomer:'回复客户',customerReplyPlaceholder:'继续描述你的问题…',adminReplyPlaceholder:'为这位客户填写回复…',customerReplyHint:'回复会保存在这条请求中。',adminReplyHint:'只有这位客户可以看到你的回复。',customerSend:'发送',adminSend:'发送回复',markResolved:'标记已解决',requestClosed:'这条请求已结束。',reopen:'重新打开',
  newRequestEyebrow:'新建请求',composeTitle:'告诉我们你需要什么帮助',close:'关闭',requestType:'请求类型',currentPrefix:'当前：',resetTimeQuestion:'希望每天几点重置？',requestedResetInput:'申请的每日重置时间，24 小时制',composeResetHint:'批准前保持当前设置；批准后在下次重置边界生效，今日已用时长不会清零。',subject:'标题',subjectPlaceholder:'用一句话说明问题',details:'详细说明',resetReason:'申请原因',bodyPlaceholder:'发生了什么？你希望我们如何帮助你？',resetReasonPlaceholder:'为什么希望调整到这个时间？',composeHint:'请勿填写密码或 GitHub Token。这里无需重复粘贴激活码。',cancel:'取消',submitRequest:'提交请求',
  resetRequestEyebrow:'重置时间申请',approveTitle:'批准重置时间调整',declineTitle:'不予批准重置时间调整',approveChange:'批准调整',decline:'不予批准',declineRequest:'不予批准申请',decisionTiming:'批准只会调整重置时间，今日已用时长、每日额度和设备绑定保持不变。',approveNote:'你的申请已通过。重置时间将在下次原定重置时改为北京时间 {time}（UTC+8），今日已用时长和每日额度保持不变。',declineNote:'暂时无法批准这个重置时间。请补充你的使用需求，我们会继续协助你。',
  loginRequired:'请输入示例激活码 TX-DEMO-USER，或点击“使用示例账号”。',loginInvalid:'此预览只接受 TX-DEMO-USER，或点击“使用示例账号”。请勿输入真实激活码。',subjectRequired:'请填写标题。',bodyRequired:'请填写详细说明。',reasonRequired:'请填写申请原因。',resetInvalid:'请输入有效的 24 小时时间，例如 04:00（北京时间 UTC+8）。',duplicateReset:'你已有一条待处理的重置申请，可以在原请求中补充说明。',sameReset:'这个时间与当前设置相同，无需申请。',replyRequired:'请先填写回复内容。',decisionRequired:'请填写给客户的回复。',requestSubmitted:'请求已提交（仅模拟）。你可以在这里查看后续回复。',customerReplySaved:'补充说明已发送（仅模拟）。',adminReplySaved:'回复已保存在此预览中。',resolvedToast:'已标记为解决。',decisionSaved:'处理结果仅保存在预览中，未修改线上重置设置。',resetTicketTitle:'申请将每日重置时间改为 {time}',
  footer:'仅供 HTML 预览 · 示例账号和请求仅保留在页面内存，刷新后恢复。切换视角用于演示，正式客户页不会显示管理入口。'
 },
 en:{
  documentTitle:'TokenX · Support preview',previewNotice:'LOCAL PREVIEW · Demo data, no live connection',previewViews:'Preview views',loginView:'Sign in',customerView:'Customer view',adminView:'Admin view',
  customerBrand:'Customer portal',adminBrand:'Admin console · Support',signOut:'Sign out',supportEyebrow:'TOKENX SUPPORT',loginTitle:'Let’s work it out together.',loginIntro:'Use your activation code to view replies and submit requests.',activationCode:'TokenX activation code',enterPortal:'Enter customer portal',loginNote:'Signing in does not use a device slot or start your usage timer.',demoHint:'No real activation code needed',demoSignIn:'Use demo account →',
  customerEyebrow:'SUPPORT',adminEyebrow:'CUSTOMER SUPPORT',customerTitle:'Your questions, answered together.',adminTitle:'Customer requests',customerDescription:'Track progress, continue a conversation, or share new feedback.',adminDescription:'Reply to customers and review reset-time requests.',newRequest:'＋ New request',currentAccount:'Token code',dailyLimit:'Daily allowance',dailyLimitValue:'2 hr',dailyReset:'Daily reset · Beijing time UTC+8',requestReset:'Request a reset-time change ↗',needsAttention:'Needs attention',resetRequests:'Reset requests',adminStripHint:'Replies and decisions stay in this customer portal.',
  customerListTitle:'My requests',adminListTitle:'Inbox',searchRequests:'Search requests',filterRequests:'Filter requests',requests:'Requests',requestDetails:'Request details',customerSearch:'Search title or ID',adminSearch:'Search title, customer or ID',filterAll:'All',filterPending:'Pending',filterReplied:'Replied',questionType:'Question',feedbackType:'Feedback',resetType:'Reset time',resetTypeAction:'Change reset time',
  pending:'Awaiting review',replied:'New reply',resolved:'Resolved',approved:'Approved',declined:'Declined',noRequests:'No requests found.',selectRequest:'Select a request to view the conversation.',currentReset:'Current reset',requestedReset:'Requested reset',timezone:'Beijing time · UTC+8',timezone24h:'24-hour time · Beijing UTC+8',resetPendingTitle:'Changes to {time} at the next scheduled reset (Beijing time, UTC+8)',resetApprovedHint:'Approved. Takes effect at the next scheduled reset; today’s usage is retained. All times are Beijing time (UTC+8).',resetDeclinedHint:'Declined. The reset schedule is unchanged. All times are Beijing time (UTC+8).',resetPendingHint:'Pending review. No settings have changed. All times are Beijing time (UTC+8).',
  supportName:'TokenX support',you:'You',resetApprovedSystem:'Reset-time change approved',resetDeclinedSystem:'Reset-time change declined',customerReplyLabel:'Add a message',replyCustomer:'Reply to customer',customerReplyPlaceholder:'Tell us more about your question…',adminReplyPlaceholder:'Write a reply for this customer…',customerReplyHint:'Your reply stays in this request.',adminReplyHint:'Only this customer can see your reply.',customerSend:'Send',adminSend:'Send reply',markResolved:'Mark resolved',requestClosed:'This request is closed.',reopen:'Reopen',
  newRequestEyebrow:'NEW REQUEST',composeTitle:'Tell us how we can help',close:'Close',requestType:'Request type',currentPrefix:'Current: ',resetTimeQuestion:'When should your allowance reset each day?',requestedResetInput:'Requested daily reset time, 24-hour format',composeResetHint:'Your current settings stay in place until approval. The new schedule starts at the next reset boundary; today’s usage is retained.',subject:'Title',subjectPlaceholder:'Describe your question in one sentence',details:'Details',resetReason:'Reason for the change',bodyPlaceholder:'What happened, and how can we help?',resetReasonPlaceholder:'Why would this reset time work better for you?',composeHint:'Do not include passwords or GitHub tokens. You do not need to paste your activation code again.',cancel:'Cancel',submitRequest:'Submit request',
  resetRequestEyebrow:'RESET TIME REQUEST',approveTitle:'Approve reset change',declineTitle:'Decline reset change',approveChange:'Approve change',decline:'Decline',declineRequest:'Decline request',decisionTiming:'Approval changes the reset schedule only. Today’s usage, daily limit and device binding remain intact.',approveNote:'Your request has been approved. Your reset time will change to {time} Beijing time (UTC+8) at the next scheduled reset. Today’s usage and your daily allowance stay the same.',declineNote:'We cannot approve this reset time yet. Please tell us more about your needs so we can continue to help.',
  loginRequired:'Enter the demo activation code TX-DEMO-USER, or choose “Use demo account”.',loginInvalid:'This preview only accepts TX-DEMO-USER, or choose “Use demo account”. Do not enter a real activation code.',subjectRequired:'Please enter a title.',bodyRequired:'Please describe your request.',reasonRequired:'Please explain why you want to change the reset time.',resetInvalid:'Enter a valid 24-hour time, such as 04:00 (Beijing time, UTC+8).',duplicateReset:'You already have a pending reset request. Add any details to that request.',sameReset:'This is already your current reset time; no request is needed.',replyRequired:'Please write a reply first.',decisionRequired:'Please write a reply to the customer.',requestSubmitted:'Request submitted in this preview. You can view future replies here.',customerReplySaved:'Your message was saved in this preview.',adminReplySaved:'Reply saved in this preview.',resolvedToast:'Marked resolved.',decisionSaved:'Decision saved in preview only. No live reset settings were changed.',resetTicketTitle:'Request to change the daily reset time to {time}',
  footer:'HTML review only · Demo accounts and requests stay in page memory and reset on refresh. View switching is for this demo; the customer portal will not show admin access.'
 }
};
const tr=(key,values={})=>translations[language][key].replace(/\{(\w+)\}/g,(_,name)=>values[name]??'');
Object.assign(translations.zh,{
 copyCode:'复制激活码',copiedCode:'激活码已复制。',copyFailed:'未能自动复制，请选中激活码后复制。',backToList:'← 返回请求列表',filterUnread:'未读',unread:'有未读消息',waitingSupport:'待客服回复',waitingCustomer:'待你补充',adminWaitingCustomer:'待客户补充',
 resetAtRequest:'申请时重置',reviewPending:'审核中',scheduled:'已批准 · 待生效',applied:'已生效',withdrawn:'已撤回',superseded:'已被替代',resetDeclined:'未批准',
 resetScheduledDetail:'将在 {effective} 生效；过渡周期到 {next}，之后每天 {time} 重置。今日已用时长保留。',
 resetAppliedDetail:'已于 {effective} 生效，之后每天 {time} 重置。',resetWithdrawnDetail:'申请已撤回，未改变重置时间。',resetSupersededDetail:'已被 {id} 替代。请查看新申请的处理结果。',
 scheduledAccount:'待生效 {time} · {effective}',editReset:'修改申请',editAndResubmit:'修改并重新申请',withdrawReset:'撤回申请',withdrawTitle:'撤回重置申请？',confirmWithdraw:'确认撤回',
 withdrawPending:'撤回后管理员将不再处理这条申请，对话记录会保留。',withdrawScheduled:'已批准的 {time} 调整将取消，当前重置时间仍为 {current}。今日用量和额度保持不变。',
 resetConflict:'你已有审核中或待生效的申请，请查看原记录进行修改或撤回。',viewExisting:'查看已有申请',viewReplacement:'查看替代申请',editResetTitle:'修改重置时间申请',
 editScheduledHint:'提交后会撤回原来的批准，并创建新的待审核申请。当前重置时间保持不变。',editPendingHint:'修改会保留在同一条请求中，并重新通知管理员。',
 changedReset:'客户将申请时间从 {from} 改为 {to}。',withdrewReset:'客户撤回了重置申请。',replacedReset:'原申请已被 {id} 替代，原定调整已取消。',
 appliedReset:'重置时间于 {effective} 生效。',conversationWaiting:'对话状态：{state}',licenseStatus:'码状态',licenseActive:'有效',licenseDisabled:'已停用',licenseExpired:'已到期',expiresLabel:'到期',pendingResetLabel:'待生效',hoursValue:'{hours} 小时/日',currentResetLabel:'当前重置',
 requestUpdated:'申请已更新，等待管理员处理。',requestWithdrawn:'申请已撤回，当前设置没有改变。',unchangedScheduled:'这就是已批准的时间，无需重复申请。',withdrawToKeepCurrent:'如果要保留当前重置时间，请关闭此窗口并选择“撤回申请”。',decisionConflict:'这条申请的状态已变化，请关闭弹窗并重新查看。',
 resetRejectedConversation:'申请未通过，但你仍可在此补充说明，或修改后重新申请。',modifySubmit:'提交修改',newRequestEyebrow:'新建请求'
});
Object.assign(translations.en,{
 copyCode:'Copy activation code',copiedCode:'Activation code copied.',copyFailed:'Could not copy automatically. Select the code to copy it.',backToList:'← Back to requests',filterUnread:'Unread',unread:'Unread message',waitingSupport:'Awaiting support',waitingCustomer:'Awaiting your reply',adminWaitingCustomer:'Awaiting customer',
 resetAtRequest:'Reset when requested',reviewPending:'Under review',scheduled:'Approved · Scheduled',applied:'Applied',withdrawn:'Withdrawn',superseded:'Superseded',resetDeclined:'Declined',
 resetScheduledDetail:'Effective {effective}. The transition period ends {next}, then resets daily at {time}. Today’s usage is retained.',
 resetAppliedDetail:'Applied {effective}. Resets daily at {time}.',resetWithdrawnDetail:'Withdrawn. The reset schedule was not changed.',resetSupersededDetail:'Replaced by {id}. View the new request for its decision.',
 scheduledAccount:'Scheduled {time} · {effective}',editReset:'Edit request',editAndResubmit:'Edit and resubmit',withdrawReset:'Withdraw request',withdrawTitle:'Withdraw reset request?',confirmWithdraw:'Confirm withdrawal',
 withdrawPending:'This request will no longer need review. The conversation is kept.',withdrawScheduled:'The approved change to {time} will be cancelled. The current reset remains {current}; today’s usage and allowance stay the same.',
 resetConflict:'You already have a request under review or scheduled. Open it to edit or withdraw.',viewExisting:'View existing request',viewReplacement:'View replacement',editResetTitle:'Edit reset-time request',
 editScheduledHint:'Submitting withdraws the previous approval and creates a new request for review. Your current reset time stays unchanged.',editPendingHint:'The change stays in this request and notifies the administrator.',
 changedReset:'The customer changed the requested time from {from} to {to}.',withdrewReset:'The customer withdrew the reset request.',replacedReset:'Replaced by {id}; the previously scheduled change was cancelled.',
 appliedReset:'The reset-time change took effect {effective}.',conversationWaiting:'Conversation: {state}',licenseStatus:'Code status',licenseActive:'Active',licenseDisabled:'Disabled',licenseExpired:'Expired',expiresLabel:'Expires',pendingResetLabel:'Scheduled',hoursValue:'{hours} hr/day',currentResetLabel:'Current reset',
 requestUpdated:'Request updated and awaiting review.',requestWithdrawn:'Request withdrawn. Current settings are unchanged.',unchangedScheduled:'This is already the approved time; no new request is needed.',withdrawToKeepCurrent:'To keep the current reset time, close this dialog and choose Withdraw request.',decisionConflict:'This request has changed. Close this dialog and review its current state.',
 resetRejectedConversation:'The request was declined. You can still add details here or edit and resubmit.',modifySubmit:'Submit changes',newRequestEyebrow:'NEW REQUEST'
});
const demoTime=value=>new Date('2026-'+value.replace(' ','T')+':00+08:00').getTime();
const profiles=new Map([[customer.id,customer],['demo-other',{id:'demo-other',reset:'04:00',pendingReset:null,limitHours:6,licenseStatus:'active',expires:'2026-11-15'}]]);
const tickets=[
 {id:'TXS-1042',owner:customer.id,type:'question',title:'Windows 上连接后，应该怎么打开 Codex？',status:'waiting_customer',updated:demoTime('10-07 14:20'),messages:[{from:'customer',time:demoTime('10-07 13:48'),text:'我已经输入激活码并连接了 TokenX，Codex 开关也是开启的。接下来直接打开 Codex 就可以吗？'},{from:'admin',time:demoTime('10-07 14:20'),text:'是的。先保持 TokenX 运行，然后完整退出并重新打开 Codex。如果仍显示原来的配置，可以把你看到的提示文字发在这里，我们继续排查。'}]},
 {id:'TXS-1041',owner:customer.id,type:'reset',status:'waiting_support',decisionState:'pending',updated:demoTime('10-07 12:36'),currentReset:'00:00',requestedReset:'04:00',messages:[{from:'customer',time:demoTime('10-07 12:36'),text:'我经常工作到凌晨，希望每日额度在北京时间 04:00 重置，方便连续完成工作。每日时长上限保持不变。'}]},
 {id:'TXS-1038',owner:customer.id,type:'feedback',title:'希望暂停时能更明显地显示停止计时',status:'resolved',updated:demoTime('10-06 18:05'),messages:[{from:'customer',time:demoTime('10-06 16:40'),text:'暂停开关后，用量区可以变灰吗？这样比较容易确认已经停止计时。'},{from:'admin',time:demoTime('10-06 18:05'),text:'谢谢反馈。新版中暂停后的用量会变灰，并显示 Paused · not counting。'}]},
 {id:'TXS-1043',owner:'demo-other',type:'question',title:'Can I change to a new computer?',status:'waiting_support',updated:demoTime('10-07 14:35'),messages:[{from:'customer',time:demoTime('10-07 14:35'),text:'I have a new laptop. Could you help me move my activation?'}]}
];
for(const ticket of tickets)ticket.read={customer:ticket.status==='waiting_customer'?1:ticket.messages.length,admin:ticket.status==='waiting_support'?0:ticket.messages.length};
const timeFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function timestamp(value,full=false){const p=Object.fromEntries(timeFormatter.formatToParts(value).map(part=>[part.type,part.value]));return (full?p.year+'-':'')+p.month+'-'+p.day+' '+p.hour+':'+p.minute+(full?' · UTC+8':'');}
function nextReset(time,now=Date.now()){const [h,m]=time.split(':').map(Number),offset=8*3600000,minute=(h*60+m)*60000;return (Math.floor((now+offset-minute)/86400000)+1)*86400000-offset+minute;}
const el=(tag,className,text)=>{const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
const mobile=()=>matchMedia('(max-width:620px)').matches;
const current=()=>visibleTickets().find(t=>t.id===selectedId);
const visibleTickets=()=>view==='admin'?tickets:tickets.filter(t=>t.owner===customer.id);
const titleFor=t=>t.type==='reset'?tr('resetTicketTitle',{time:t.requestedReset}):t.title;
const isUnread=(t,role=view)=>t.messages.slice(t.read?.[role]||0).some(m=>m.from!==role);
const markRead=t=>{t.read??={};t.read[view]=t.messages.length;};
const activeReset=(owner,exclude)=>tickets.find(t=>t.owner===owner&&t.id!==exclude&&t.type==='reset'&&['pending','scheduled'].includes(t.decisionState));
const statusName=t=>tr(t.status==='resolved'?'resolved':t.status==='waiting_support'?'waitingSupport':view==='admin'?'adminWaitingCustomer':'waitingCustomer');
const decisionName=t=>tr(({pending:'reviewPending',scheduled:'scheduled',applied:'applied',declined:'resetDeclined',withdrawn:'withdrawn',superseded:'superseded'})[t.decisionState]||'reviewPending');
function notice(id,key,values={}){if(key)notices.set(id,{key,values});else notices.delete(id);$(id).textContent=key?tr(key,values):'';}
function toast(key){notice('toast',key);}
function saveReplyDraft(){if(renderedReplyKey)replyDrafts.set(renderedReplyKey,$('reply-text').value);}
function systemMessage(ticket,key,values={}){ticket.messages.push({from:'system',key,values,time:Date.now()});ticket.updated=Date.now();}
function settleSchedules(){
 let changed=false;
 for(const profile of profiles.values()){
  if(profile.pendingReset&&profile.pendingEffectiveAt<=Date.now()){
   const ticket=tickets.find(t=>t.id===profile.pendingTicketId);
   profile.reset=profile.pendingReset;profile.pendingReset=null;profile.pendingEffectiveAt=null;profile.pendingTicketId=null;
   if(ticket&&ticket.decisionState==='scheduled'){ticket.decisionState='applied';systemMessage(ticket,'appliedReset',{effective:timestamp(ticket.effectiveAt,true)});}
   changed=true;
  }
 }
 return changed;
}
function clearScheduled(ticket){const profile=profiles.get(ticket.owner);if(profile?.pendingTicketId===ticket.id){profile.pendingReset=null;profile.pendingEffectiveAt=null;profile.pendingTicketId=null;}}
function updateViewLabels(){
 const admin=view==='admin';$('brand-label').textContent=tr(admin?'adminBrand':'customerBrand');$('signout').textContent=tr('signOut');
 $('page-eyebrow').textContent=tr(admin?'adminEyebrow':'customerEyebrow');$('page-title').textContent=tr(admin?'adminTitle':'customerTitle');$('page-description').textContent=tr(admin?'adminDescription':'customerDescription');
 $('list-title').textContent=tr(admin?'adminListTitle':'customerListTitle');$('ticket-search').placeholder=tr(admin?'adminSearch':'customerSearch');
}
function updateComposeLabels(){
 const editing=tickets.find(t=>t.id===editingRequestId),conflict=requestType==='reset'&&activeReset(customer.id,editingRequestId);
 $('compose-title').textContent=tr(editing?'editResetTitle':'composeTitle');
 $('submit-request').textContent=tr(editing?'modifySubmit':'submitRequest');
 $('compose-body-label').textContent=tr(requestType==='reset'?'resetReason':'details');$('compose-body').placeholder=tr(requestType==='reset'?'resetReasonPlaceholder':'bodyPlaceholder');$('compose-current-reset').textContent=customer.reset;
 $('reset-edit-note').hidden=!editing;$('reset-edit-note').textContent=editing?tr(editing.decisionState==='scheduled'?'editScheduledHint':'editPendingHint'):'';
 $('view-existing-reset').hidden=!conflict;
}
function updateDecisionLabels(){
 if(!decision)return;const ticket=tickets.find(t=>t.id===decision.id);if(!ticket)return;
 const effective=nextReset(profiles.get(ticket.owner).reset);
 $('decision-title').textContent=tr(decision.approve?'approveTitle':'declineTitle');
 $('decision-description').textContent=adminNoteFor(ticket)+' · '+ticket.currentReset+' → '+ticket.requestedReset+' · '+tr('timezone')+(decision.approve?' · '+timestamp(effective,true):'');
 $('decision-timing').hidden=!decision.approve;$('confirm-decision').textContent=tr(decision.approve?'approveChange':'declineRequest');
 if(!decision.edited){decision.suggested=tr(decision.approve?'approveNote':'declineNote',{time:ticket.requestedReset});$('decision-note').value=decision.suggested;}
}
function updateWithdrawLabels(){
 const ticket=tickets.find(t=>t.id===withdrawId);if(ticket)$('withdraw-description').textContent=tr(ticket.decisionState==='scheduled'?'withdrawScheduled':'withdrawPending',{time:ticket.requestedReset,current:profiles.get(ticket.owner).reset});
}
function applyLanguage(){
 document.documentElement.lang=language==='zh'?'zh-CN':'en';document.title=tr('documentTitle');
 for(const n of document.querySelectorAll('[data-i18n]'))n.textContent=tr(n.dataset.i18n);
 for(const n of document.querySelectorAll('[data-i18n-aria-label]'))n.setAttribute('aria-label',tr(n.dataset.i18nAriaLabel));
 for(const n of document.querySelectorAll('[data-i18n-placeholder]'))n.placeholder=tr(n.dataset.i18nPlaceholder);
 for(const b of document.querySelectorAll('[data-language]')){b.textContent=language==='zh'?'English':'中文';b.lang=language==='zh'?'en':'zh-CN';b.setAttribute('aria-label',language==='zh'?'Switch interface to English':'切换界面为中文');b.title=b.getAttribute('aria-label');}
 for(const [id,{key,values}] of notices)$(id).textContent=tr(key,values);
 updateViewLabels();updateComposeLabels();updateDecisionLabels();updateWithdrawLabels();render();
}
function switchView(next){
 // The preview role switch must not leave an administrator note in a dialog.
 for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
 decision=null;editingRequestId=null;withdrawId=null;
 $('decision-description').textContent='';$('decision-note').value='';
 saveReplyDraft();if(view!=='login')selectedByView[view]=selectedId;view=next;selectedId=selectedByView[next]||null;filter='all';$('ticket-search').value='';$('activation-code').value='';notice('login-error');notice('reply-error');toast();
 $('workspace').dataset.mobileView='list';
 $('login').hidden=view!=='login';$('workspace').hidden=view==='login';$('signout').hidden=view==='login';
 for(const b of document.querySelectorAll('[data-view]'))b.setAttribute('aria-pressed',String(b.dataset.view===view));
 const admin=view==='admin';$('new-ticket').hidden=admin;$('account-strip').hidden=admin;$('admin-strip').hidden=!admin;
 if(!visibleTickets().some(t=>t.id===selectedId))selectedId=visibleTickets()[0]?.id||null;
 updateViewLabels();render();
}
function openTicket(id){
 if(!visibleTickets().some(t=>t.id===id))return;
 selectedId=id;$('workspace').dataset.mobileView='detail';markRead(current());render();
 if(mobile()){document.querySelector('.conversation').scrollIntoView({block:'start'});$('ticket-title').focus({preventScroll:true});}
}
function render(){
 if(view==='login')return;settleSchedules();
 const open=current();if(open&&(!mobile()||$('workspace').dataset.mobileView==='detail'))markRead(open);
 $('pending-count').textContent=tickets.filter(t=>t.status==='waiting_support').length;
 $('reset-count').textContent=tickets.filter(t=>t.type==='reset'&&t.decisionState==='pending').length;
 $('account-code').textContent=customer.code;$('account-reset').textContent=customer.reset;$('account-reset-note').hidden=!customer.pendingReset;
 $('account-reset-note').textContent=customer.pendingReset?tr('scheduledAccount',{time:customer.pendingReset,effective:timestamp(customer.pendingEffectiveAt,true)}):'';
 $('account-reset').title=tr('timezone');
 $('filters').replaceChildren();
 const filters=view==='admin'?[['all','filterAll'],['waiting_support','needsAttention'],['unread','filterUnread'],['reset','resetType']]:[['all','filterAll'],['waiting_customer','waitingCustomer'],['unread','filterUnread']];
 for(const [key,name] of filters){const b=el('button','',tr(name));b.type='button';b.setAttribute('aria-pressed',String(filter===key));b.dataset.filter=key;b.onclick=()=>{filter=key;selectedId=null;$('workspace').dataset.mobileView='list';render();};$('filters').append(b);}
 const query=$('ticket-search').value.trim().toLowerCase();
 const rows=visibleTickets().filter(t=>(filter==='all'||filter==='reset'&&t.type==='reset'||filter==='unread'&&isUnread(t)||t.status===filter)&&[titleFor(t),t.id,view==='admin'?adminNoteFor(t):''].join(' ').toLowerCase().includes(query)).sort((a,b)=>b.updated-a.updated);
 $('ticket-count').textContent=rows.length;$('tickets').replaceChildren();
 for(const t of rows){
  const b=el('button','request-item');b.type='button';b.dataset.ticket=t.id;b.setAttribute('aria-current',String(selectedId===t.id));b.setAttribute('aria-label',t.id+' '+titleFor(t));b.onclick=()=>openTicket(t.id);
  const top=el('div','item-top');top.append(el('span','',tr(t.type+'Type')),el('span','badge '+t.status,statusName(t)));
  const title=el('h3');if(isUnread(t)){const dot=el('span','unread-dot');dot.setAttribute('role','img');dot.setAttribute('aria-label',tr('unread'));title.append(dot);}title.append(document.createTextNode(titleFor(t)));
  b.append(top,title);if(t.type==='reset')b.append(el('p','request-summary-state',decisionName(t)));
  const meta=el('p','',(view==='admin'?adminNoteFor(t):t.id)+' · '+timestamp(t.updated));meta.title=timestamp(t.updated,true);b.append(meta);$('tickets').append(b);
 }
 if(!rows.length)$('tickets').append(el('p','empty-list',tr('noRequests')));
 renderDetail();
}
function renderContext(t){
 $('customer-context').hidden=view!=='admin';$('customer-context').replaceChildren();if(view!=='admin')return;
 const p=profiles.get(t.owner),expired=Date.now()>Date.parse(p.expires+'T23:59:59+08:00');
 const fields=[[tr('licenseStatus'),tr(expired?'licenseExpired':p.licenseStatus==='active'?'licenseActive':'licenseDisabled')],[tr('dailyLimit'),tr('hoursValue',{hours:p.limitHours})],[tr('expiresLabel'),p.expires],[tr('currentResetLabel'),p.reset+' · UTC+8']];
 if(p.pendingReset)fields.push([tr('pendingResetLabel'),p.pendingReset+' · '+timestamp(p.pendingEffectiveAt,true)]);
 for(const [label,value] of fields){const item=el('span');item.append(el('small','',label+' '),el('strong','',value));$('customer-context').append(item);}
}
function renderDetail(){
 const t=current(),replyKey=t?view+':'+t.id:null;
 if(replyKey!==renderedReplyKey){saveReplyDraft();renderedReplyKey=replyKey;$('reply-text').value=replyDrafts.get(replyKey)||'';notice('reply-error');}
 $('ticket-detail').hidden=!t;$('ticket-empty').hidden=!!t;$('ticket-empty').textContent=tr('selectRequest');if(!t)return;
 $('ticket-id').textContent=t.id;$('ticket-type').textContent=tr(t.type+'Type');$('ticket-owner').textContent=view==='admin'?'· '+adminNoteFor(t):'';$('ticket-title').textContent=titleFor(t);
 $('ticket-status').textContent=statusName(t);$('ticket-status').className='badge '+t.status;
 renderContext(t);
 $('reset-summary').hidden=t.type!=='reset';$('decision-actions').hidden=!(view==='admin'&&t.type==='reset'&&t.decisionState==='pending');
 $('reset-request-actions').hidden=t.type!=='reset'||view!=='customer';
 if(t.type==='reset'){
  $('reset-from').textContent=t.currentReset;$('reset-to').textContent=t.requestedReset;$('reset-decision-badge').textContent=decisionName(t);$('reset-decision-badge').className='badge '+t.decisionState;
  const key={pending:'resetPendingHint',scheduled:'resetScheduledDetail',applied:'resetAppliedDetail',declined:'resetRejectedConversation',withdrawn:'resetWithdrawnDetail',superseded:'resetSupersededDetail'}[t.decisionState];
  $('reset-explanation').textContent=tr(key,{effective:t.effectiveAt?timestamp(t.effectiveAt,true):'',next:t.effectiveAt?timestamp(nextReset(t.requestedReset,t.effectiveAt),true):'',time:t.requestedReset,id:t.supersededBy||''});
  $('withdraw-reset').hidden=!['pending','scheduled'].includes(t.decisionState);
  $('edit-reset').hidden=t.decisionState==='superseded';$('edit-reset').textContent=tr(['pending','scheduled'].includes(t.decisionState)?'editReset':'editAndResubmit');
  $('view-replacement').hidden=!t.supersededBy;
 }
 $('messages').replaceChildren();
 for(const m of t.messages){
  if(m.from==='system'){$('messages').append(el('p','system-message',tr(m.key,m.values)));continue;}
  const item=el('article','message '+m.from),meta=el('div','message-meta'),time=el('time','',timestamp(m.time));time.dateTime=new Date(m.time).toISOString();time.title=timestamp(m.time,true);time.setAttribute('aria-label',time.title);
  meta.append(el('strong','',m.from==='admin'?tr('supportName'):(view==='admin'?adminNoteFor(t):tr('you'))),time);item.append(meta,el('div','message-body',m.text));$('messages').append(item);
 }
 // A reset decision never closes the conversation by itself.
 const closed=t.status==='resolved';$('reply-form').hidden=closed;$('closed-ticket').hidden=!closed;
 $('reply-label').textContent=tr(view==='admin'?'replyCustomer':'customerReplyLabel');$('reply-text').placeholder=tr(view==='admin'?'adminReplyPlaceholder':'customerReplyPlaceholder');$('reply-hint').textContent=tr(view==='admin'?'adminReplyHint':'customerReplyHint');$('send-reply').textContent=tr(view==='admin'?'adminSend':'customerSend');
 $('resolve-ticket').hidden=t.type==='reset'&&['pending','scheduled'].includes(t.decisionState);$('reopen-ticket').hidden=false;
}
document.querySelector('.review-bar nav').onclick=e=>{const b=e.target.closest('[data-view]');if(b)switchView(b.dataset.view);};
for(const b of document.querySelectorAll('[data-language]'))b.onclick=()=>{language=language==='zh'?'en':'zh';applyLanguage();};
$('copy-account-code').onclick=async()=>{try{await navigator.clipboard.writeText(customer.code);toast('copiedCode');}catch{toast('copyFailed');}};
$('ticket-search').oninput=render;$('reply-text').oninput=()=>notice('reply-error');
$('back-to-list').onclick=()=>{saveReplyDraft();$('workspace').dataset.mobileView='list';render();document.querySelector('.request-list').scrollIntoView({block:'start'});};
$('signout').onclick=()=>switchView('login');$('demo-signin').onclick=()=>switchView('customer');
$('login-form').onsubmit=e=>{e.preventDefault();const code=$('activation-code').value.trim();if(code!=='TX-DEMO-USER'&&code!==customer.code){notice('login-error',code?'loginInvalid':'loginRequired');$('activation-code').focus();return;}switchView('customer');};
function setType(type){
 requestType=type;for(const b of document.querySelectorAll('[data-type]'))b.setAttribute('aria-pressed',String(type===b.dataset.type));
 document.querySelector('.type-picker').hidden=!!editingRequestId;
 $('compose-reset').hidden=type!=='reset';$('compose-subject-wrap').hidden=type==='reset';$('compose-subject').required=type!=='reset';$('requested-reset').required=type==='reset';$('requested-reset').disabled=type!=='reset';updateComposeLabels();notice('compose-error');
}
function compose(type,ticket=null){
 if(type==='reset'&&!ticket){const existing=activeReset(customer.id);if(existing){openTicket(existing.id);toast('resetConflict');return;}}
 $('compose-form').reset();editingRequestId=ticket?.id||null;setType(type);if(ticket)$('requested-reset').value=ticket.requestedReset;
 $('compose-dialog').showModal();(type==='reset'?$('requested-reset'):$('compose-subject')).focus();
}
$('new-ticket').onclick=()=>compose('question');$('request-reset').onclick=()=>compose('reset');
document.querySelector('.type-picker').onclick=e=>{const b=e.target.closest('[data-type]');if(b)setType(b.dataset.type);};
function closeCompose(){$('compose-dialog').close();$('compose-form').reset();editingRequestId=null;notice('compose-error');}
$('close-compose').onclick=closeCompose;$('cancel-compose').onclick=closeCompose;$('compose-dialog').oncancel=()=>{editingRequestId=null;notice('compose-error');};
$('view-existing-reset').onclick=()=>{const existing=activeReset(customer.id);if(existing){closeCompose();openTicket(existing.id);}};
$('edit-reset').onclick=()=>{const t=current();if(t?.owner===customer.id)compose('reset',t);};
$('view-replacement').onclick=()=>{const t=current();if(t?.supersededBy)openTicket(t.supersededBy);};
$('requested-reset').onfocus=()=>{$('requested-reset').select();};
function normalizeReset(){const v=$('requested-reset').value.trim();$('requested-reset').value=/^\d{4}$/.test(v)?v.slice(0,2)+':'+v.slice(2):v;return $('requested-reset').value;}
$('requested-reset').onblur=normalizeReset;
function makeTicket(type,subject,body,reset){
 const id='TXS-'+(1044+tickets.filter(t=>t.id>'TXS-1043').length),now=Date.now();
 const row={id,owner:customer.id,type,title:type==='reset'?null:subject,status:'waiting_support',updated:now,messages:[{from:'customer',time:now,text:body}],read:{customer:1,admin:0}};
 if(type==='reset')Object.assign(row,{decisionState:'pending',currentReset:customer.reset,requestedReset:reset});
 tickets.unshift(row);return row;
}
$('compose-form').onsubmit=e=>{
 e.preventDefault();settleSchedules();const body=$('compose-body').value.trim(),reset=normalizeReset(),subject=$('compose-subject').value.trim(),editing=tickets.find(t=>t.id===editingRequestId);
 if(requestType!=='reset'&&!subject){notice('compose-error','subjectRequired');$('compose-subject').focus();return;}
 if(!body){notice('compose-error',requestType==='reset'?'reasonRequired':'bodyRequired');$('compose-body').focus();return;}
 if(requestType==='reset'){
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(reset)){notice('compose-error','resetInvalid');return;}
  if(activeReset(customer.id,editingRequestId)){notice('compose-error','resetConflict');$('view-existing-reset').hidden=false;return;}
  if(reset===customer.reset){notice('compose-error',editing&&['pending','scheduled'].includes(editing.decisionState)?'withdrawToKeepCurrent':'sameReset');return;}
  if(editing?.decisionState==='scheduled'&&reset===editing.requestedReset){notice('compose-error','unchangedScheduled');return;}
 }
 let row;
 if(editing?.decisionState==='pending'){
  row=editing;const previous=row.requestedReset;row.requestedReset=reset;row.status='waiting_support';row.messages.push({from:'customer',time:Date.now(),text:body});systemMessage(row,'changedReset',{from:previous,to:reset});row.read.customer=row.messages.length;
 }else{
  row=makeTicket(requestType,subject,body,reset);
  if(editing?.decisionState==='scheduled'){
   clearScheduled(editing);editing.decisionState='superseded';editing.supersededBy=row.id;editing.status='resolved';systemMessage(editing,'replacedReset',{id:row.id});editing.read.customer=editing.messages.length;
  }
 }
 filter='all';$('ticket-search').value='';closeCompose();openTicket(row.id);toast(editing?'requestUpdated':'requestSubmitted');
};
$('reply-form').onsubmit=e=>{
 e.preventDefault();const t=current(),text=$('reply-text').value.trim();if(!t||t.status==='resolved')return;if(!text){notice('reply-error','replyRequired');$('reply-text').focus();return;}
 const now=Date.now();t.messages.push({from:view,time:now,text});t.updated=now;t.status=view==='admin'?'waiting_customer':'waiting_support';markRead(t);
 $('reply-text').value='';replyDrafts.delete(renderedReplyKey);notice('reply-error');render();toast(view==='admin'?'adminReplySaved':'customerReplySaved');
};
$('resolve-ticket').onclick=()=>{const t=current();if(t&&!(t.type==='reset'&&['pending','scheduled'].includes(t.decisionState))){t.status='resolved';render();toast('resolvedToast');}};
$('reopen-ticket').onclick=()=>{const t=current();if(t){t.status=view==='admin'?'waiting_customer':'waiting_support';render();}};
function openDecision(approve){
 const t=current();if(view!=='admin'||!t||t.type!=='reset'||t.decisionState!=='pending')return;
 decision={id:t.id,approve,edited:false};notice('decision-error');updateDecisionLabels();$('decision-dialog').showModal();
}
$('decision-note').oninput=()=>{if(decision)decision.edited=true;notice('decision-error');};
$('approve-reset').onclick=()=>openDecision(true);$('decline-reset').onclick=()=>openDecision(false);
$('cancel-decision').onclick=()=>{$('decision-dialog').close();decision=null;notice('decision-error');};
$('decision-dialog').oncancel=()=>{decision=null;notice('decision-error');};
$('decision-form').onsubmit=e=>{
 e.preventDefault();settleSchedules();const t=tickets.find(t=>t.id===decision?.id),text=$('decision-note').value.trim();
 if(view!=='admin'||!t||t.decisionState!=='pending'){notice('decision-error','decisionConflict');return;}if(!text){notice('decision-error','decisionRequired');return;}
 const p=profiles.get(t.owner);
 if(decision.approve&&p.pendingTicketId&&p.pendingTicketId!==t.id){notice('decision-error','decisionConflict');return;}
 t.decisionState=decision.approve?'scheduled':'declined';t.status='waiting_customer';t.messages.push({from:'admin',time:Date.now(),text});t.updated=Date.now();
 if(decision.approve){t.effectiveAt=nextReset(p.reset);p.pendingReset=t.requestedReset;p.pendingEffectiveAt=t.effectiveAt;p.pendingTicketId=t.id;}
 markRead(t);$('decision-dialog').close();decision=null;notice('decision-error');filter='all';render();toast('decisionSaved');
};
$('withdraw-reset').onclick=()=>{const t=current();if(t?.owner!==customer.id||!['pending','scheduled'].includes(t.decisionState))return;withdrawId=t.id;updateWithdrawLabels();$('withdraw-dialog').showModal();};
$('cancel-withdraw').onclick=()=>{$('withdraw-dialog').close();withdrawId=null;};
$('withdraw-dialog').oncancel=()=>{withdrawId=null;};
$('confirm-withdraw').onclick=()=>{settleSchedules();const t=tickets.find(t=>t.id===withdrawId);if(t?.owner===customer.id&&['pending','scheduled'].includes(t.decisionState)){clearScheduled(t);t.decisionState='withdrawn';t.status='resolved';systemMessage(t,'withdrewReset');markRead(t);toast('requestWithdrawn');}$('withdraw-dialog').close();withdrawId=null;render();};
matchMedia('(max-width:620px)').addEventListener('change',()=>{if(!mobile())render();});
setInterval(()=>{if(view!=='login'&&!document.hidden&&settleSchedules())render();},30000);
applyLanguage();switchView('customer');
