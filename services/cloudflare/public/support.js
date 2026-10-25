'use strict';
// Authentication and activation codes stay in memory for this page only.
const translations={
  "zh": {
    "documentTitle": "TokenX · 客户支持",
    "customerBrand": "客户中心",
    "adminBrand": "管理中心 · 客户支持",
    "signOut": "退出",
    "supportEyebrow": "TOKENX 客户支持",
    "loginTitle": "有问题，在这里聊。",
    "loginIntro": "使用自己的激活码，查看回复和提交申请。",
    "activationCode": "TokenX 激活码",
    "enterPortal": "进入客户中心",
    "loginNote": "登录客户中心不会占用设备名额，也不会开始计时。",
    "customerEyebrow": "客户支持",
    "adminEyebrow": "客户支持管理",
    "customerTitle": "你的问题，我们一起解决。",
    "adminTitle": "客户请求",
    "customerDescription": "查看处理进度、继续交流，或提交新的反馈。",
    "adminDescription": "回复客户，并处理重置时间调整申请。",
    "newRequest": "＋ 新建请求",
    "currentAccount": "Token Code",
    "dailyLimit": "每日额度",
    "assignedCredits": "分配的总额度",
    "timeResetOnly": "只有时间限额支持每日重置。如需调整额度，请提交问题咨询。",
    "dailyReset": "每日重置 · 北京时间 UTC+8",
    "requestReset": "申请调整重置时间 ↗",
    "needsAttention": "需要处理",
    "resetRequests": "重置时间申请",
    "adminStripHint": "回复也会同步到客户的 TokenX 收件箱。",
    "customerListTitle": "我的请求",
    "adminListTitle": "收件箱",
    "searchRequests": "搜索请求",
    "filterRequests": "筛选请求",
    "requests": "请求列表",
    "requestDetails": "请求详情",
    "customerSearch": "搜索标题或编号",
    "adminSearch": "搜索标题、客户或编号",
    "filterAll": "全部",
    "filterPending": "待处理",
    "filterReplied": "有回复",
    "questionType": "使用问题",
    "feedbackType": "产品反馈",
    "resetType": "重置时间",
    "resetTypeAction": "调整重置时间",
    "pending": "等待处理",
    "replied": "有新回复",
    "resolved": "已解决",
    "approved": "已批准",
    "declined": "未批准",
    "noRequests": "没有符合条件的请求。",
    "selectRequest": "选择一条请求查看对话。",
    "currentReset": "当前重置",
    "requestedReset": "申请改为",
    "timezone": "北京时间 · UTC+8",
    "timezone24h": "24 小时制 · 北京时间 UTC+8",
    "resetPendingTitle": "下次原定重置后改为 {time}（北京时间 UTC+8）",
    "resetApprovedHint": "已批准，将在下次原定重置时生效；今日已用时长保留。时间均为北京时间（UTC+8）。",
    "resetDeclinedHint": "申请未通过，重置时间保持不变。时间均为北京时间（UTC+8）。",
    "resetPendingHint": "等待管理员处理。批准前设置不变，时间均为北京时间（UTC+8）。",
    "supportName": "TokenX 支持",
    "you": "你",
    "resetApprovedSystem": "重置时间申请已批准",
    "resetDeclinedSystem": "重置时间申请未通过",
    "customerReplyLabel": "补充说明",
    "replyCustomer": "回复客户",
    "customerReplyPlaceholder": "继续描述你的问题…",
    "adminReplyPlaceholder": "为这位客户填写回复…",
    "customerReplyHint": "回复会保存在这条请求中。",
    "adminReplyHint": "只有这位客户可以看到你的回复。",
    "customerSend": "发送",
    "adminSend": "发送回复",
    "markResolved": "标记已解决",
    "requestClosed": "这条请求已结束。",
    "reopen": "重新打开",
    "newRequestEyebrow": "新建请求",
    "composeTitle": "告诉我们你需要什么帮助",
    "close": "关闭",
    "requestType": "请求类型",
    "currentPrefix": "当前：",
    "resetTimeQuestion": "希望每天几点重置？",
    "requestedResetInput": "申请的每日重置时间，24 小时制",
    "composeResetHint": "批准前保持当前设置；批准后在下次重置边界生效，今日已用时长不会清零。",
    "subject": "标题",
    "subjectPlaceholder": "用一句话说明问题",
    "details": "详细说明",
    "resetReason": "申请原因",
    "bodyPlaceholder": "发生了什么？你希望我们如何帮助你？",
    "resetReasonPlaceholder": "为什么希望调整到这个时间？",
    "composeHint": "请勿填写密码或 GitHub Token。这里无需重复粘贴激活码。",
    "cancel": "取消",
    "submitRequest": "提交请求",
    "resetRequestEyebrow": "重置时间申请",
    "approveTitle": "批准重置时间调整",
    "declineTitle": "不予批准重置时间调整",
    "approveChange": "批准调整",
    "decline": "不予批准",
    "declineRequest": "不予批准申请",
    "decisionTiming": "批准只会调整重置时间，今日已用时长、每日额度和设备绑定保持不变。",
    "approveNote": "你的申请已通过。重置时间将在下次原定重置时改为北京时间 {time}（UTC+8），今日已用时长和每日额度保持不变。",
    "declineNote": "暂时无法批准这个重置时间。请补充你的使用需求，我们会继续协助你。",
    "loginRequired": "请输入你的完整 TokenX 激活码。",
    "loginInvalid": "激活码无效，请检查完整激活码后重试。",
    "subjectRequired": "请填写标题。",
    "bodyRequired": "请填写详细说明。",
    "reasonRequired": "请填写申请原因。",
    "resetInvalid": "请输入有效的 24 小时时间，例如 04:00（北京时间 UTC+8）。",
    "duplicateReset": "你已有一条待处理的重置申请，可以在原请求中补充说明。",
    "sameReset": "这个时间与当前设置相同，无需申请。",
    "replyRequired": "请先填写回复内容。",
    "decisionRequired": "请填写给客户的回复。",
    "requestSubmitted": "请求已提交。你可以在这里查看后续回复。",
    "customerReplySaved": "补充说明已发送。",
    "adminReplySaved": "回复已发送。",
    "resolvedToast": "已标记为解决。",
    "decisionSaved": "处理结果已保存。",
    "resetTicketTitle": "申请将每日重置时间改为 {time}",
    "footer": "你可以在这里查看回复与处理结果；客服消息也会同步到新版 TokenX 客户端。",
    "backToList": "← 返回请求列表",
    "filterUnread": "未读",
    "unread": "有未读消息",
    "waitingSupport": "待客服回复",
    "waitingCustomer": "待你补充",
    "adminWaitingCustomer": "待客户补充",
    "resetAtRequest": "申请时重置",
    "reviewPending": "审核中",
    "scheduled": "已批准 · 待生效",
    "applied": "已生效",
    "withdrawn": "已撤回",
    "superseded": "已被替代",
    "resetDeclined": "未批准",
    "resetScheduledDetail": "将在 {effective} 生效；过渡周期到 {next}，之后每天 {time} 重置。今日已用时长保留。",
    "resetAppliedDetail": "已于 {effective} 生效，之后每天 {time} 重置。",
    "resetWithdrawnDetail": "申请已撤回，未改变重置时间。",
    "resetSupersededDetail": "已被 {id} 替代。请查看新申请的处理结果。",
    "scheduledAccount": "待生效 {time} · {effective}",
    "editReset": "修改申请",
    "editAndResubmit": "修改并重新申请",
    "withdrawReset": "撤回申请",
    "withdrawTitle": "撤回重置申请？",
    "confirmWithdraw": "确认撤回",
    "withdrawPending": "撤回后管理员将不再处理这条申请，对话记录会保留。",
    "withdrawScheduled": "已批准的 {time} 调整将取消，当前重置时间仍为 {current}。今日用量和额度保持不变。",
    "resetConflict": "你已有审核中或待生效的申请，请查看原记录进行修改或撤回。",
    "viewExisting": "查看已有申请",
    "viewReplacement": "查看替代申请",
    "editResetTitle": "修改重置时间申请",
    "editScheduledHint": "提交后会撤回原来的批准，并创建新的待审核申请。当前重置时间保持不变。",
    "editPendingHint": "修改会保留在同一条请求中，并重新通知管理员。",
    "changedReset": "客户将申请时间从 {from} 改为 {to}。",
    "withdrewReset": "客户撤回了重置申请。",
    "replacedReset": "原申请已被 {id} 替代，原定调整已取消。",
    "appliedReset": "重置时间于 {effective} 生效。",
    "conversationWaiting": "对话状态：{state}",
    "licenseStatus": "码状态",
    "licenseActive": "有效",
    "licenseDisabled": "已停用",
    "licenseExpired": "已到期",
    "expiresLabel": "到期",
    "pendingResetLabel": "待生效",
    "hoursValue": "{hours} 小时/日",
    "currentResetLabel": "当前重置",
    "requestUpdated": "申请已更新，等待管理员处理。",
    "requestWithdrawn": "申请已撤回，当前设置没有改变。",
    "unchangedScheduled": "这就是已批准的时间，无需重复申请。",
    "withdrawToKeepCurrent": "如果要保留当前重置时间，请关闭此窗口并选择“撤回申请”。",
    "decisionConflict": "这条申请的状态已变化，请关闭弹窗并重新查看。",
    "resetRejectedConversation": "申请未通过，但你仍可在此补充说明，或修改后重新申请。",
    "modifySubmit": "提交修改",
    "loading": "正在加载…",
    "refresh": "刷新",
    "loadMore": "加载更多",
    "noLimit": "无每日上限",
    "noExpiry": "无到期时间",
    "licenseReplaced": "已替换",
    "copyCode": "复制激活码",
    "copiedCode": "已复制激活码。",
    "copyFailed": "无法复制，请选中激活码手动复制。",
    "networkError": "暂时无法连接服务，请检查网络后重试。",
    "serviceError": "操作未完成，请稍后重试。",
    "sessionExpired": "登录已过期，请重新输入激活码。",
    "adminSessionExpired": "管理员会话已结束，请在管理中心重新登录。",
    "adminOnly": "请从已登录的管理中心进入 Support。",
    "retryLater": "操作太频繁，请稍后再试。",
    "notFound": "这条记录已不存在，请刷新列表。",
    "messageLimit": "这条请求的留言已达上限，请新建请求继续。",
    "ticketResolved": "这条请求已解决，请先重新打开后回复。",
    "resetActive": "请先处理或撤回仍在审核中／待生效的重置申请。",
    "resetScheduleExists": "已有待生效的重置设置，请刷新后查看。",
    "resetSettingsChanged": "管理员更新了每日设置，原定重置调整已取消。",
    "invalidRequest": "请检查输入内容和长度后重试。",
    "minutesValue": "{minutes} 分钟/日",
    "signedOut": "已退出。",
    "refreshFailed": "刷新失败，已保留当前内容；请重试。"
  },
  "en": {
    "documentTitle": "TokenX · Support",
    "customerBrand": "Customer portal",
    "adminBrand": "Admin console · Support",
    "signOut": "Sign out",
    "supportEyebrow": "TOKENX SUPPORT",
    "loginTitle": "Let’s work it out together.",
    "loginIntro": "Use your activation code to view replies and submit requests.",
    "activationCode": "TokenX activation code",
    "enterPortal": "Enter customer portal",
    "loginNote": "Signing in does not use a device slot or start your usage timer.",
    "customerEyebrow": "SUPPORT",
    "adminEyebrow": "CUSTOMER SUPPORT",
    "customerTitle": "Your questions, answered together.",
    "adminTitle": "Customer requests",
    "customerDescription": "Track progress, continue a conversation, or share new feedback.",
    "adminDescription": "Reply to customers and review reset-time requests.",
    "newRequest": "＋ New request",
    "currentAccount": "Token code",
    "dailyLimit": "Daily allowance",
    "assignedCredits": "Assigned credits",
    "timeResetOnly": "Daily resets apply only to time limits. Submit a question to request an allowance change.",
    "dailyReset": "Daily reset · Beijing time UTC+8",
    "requestReset": "Request a reset-time change ↗",
    "needsAttention": "Needs attention",
    "resetRequests": "Reset requests",
    "adminStripHint": "Replies also appear in the customer’s TokenX inbox.",
    "customerListTitle": "My requests",
    "adminListTitle": "Inbox",
    "searchRequests": "Search requests",
    "filterRequests": "Filter requests",
    "requests": "Requests",
    "requestDetails": "Request details",
    "customerSearch": "Search title or ID",
    "adminSearch": "Search title, customer or ID",
    "filterAll": "All",
    "filterPending": "Pending",
    "filterReplied": "Replied",
    "questionType": "Question",
    "feedbackType": "Feedback",
    "resetType": "Reset time",
    "resetTypeAction": "Change reset time",
    "pending": "Awaiting review",
    "replied": "New reply",
    "resolved": "Resolved",
    "approved": "Approved",
    "declined": "Declined",
    "noRequests": "No requests found.",
    "selectRequest": "Select a request to view the conversation.",
    "currentReset": "Current reset",
    "requestedReset": "Requested reset",
    "timezone": "Beijing time · UTC+8",
    "timezone24h": "24-hour time · Beijing UTC+8",
    "resetPendingTitle": "Changes to {time} at the next scheduled reset (Beijing time, UTC+8)",
    "resetApprovedHint": "Approved. Takes effect at the next scheduled reset; today’s usage is retained. All times are Beijing time (UTC+8).",
    "resetDeclinedHint": "Declined. The reset schedule is unchanged. All times are Beijing time (UTC+8).",
    "resetPendingHint": "Pending review. No settings have changed. All times are Beijing time (UTC+8).",
    "supportName": "TokenX support",
    "you": "You",
    "resetApprovedSystem": "Reset-time change approved",
    "resetDeclinedSystem": "Reset-time change declined",
    "customerReplyLabel": "Add a message",
    "replyCustomer": "Reply to customer",
    "customerReplyPlaceholder": "Tell us more about your question…",
    "adminReplyPlaceholder": "Write a reply for this customer…",
    "customerReplyHint": "Your reply stays in this request.",
    "adminReplyHint": "Only this customer can see your reply.",
    "customerSend": "Send",
    "adminSend": "Send reply",
    "markResolved": "Mark resolved",
    "requestClosed": "This request is closed.",
    "reopen": "Reopen",
    "newRequestEyebrow": "NEW REQUEST",
    "composeTitle": "Tell us how we can help",
    "close": "Close",
    "requestType": "Request type",
    "currentPrefix": "Current: ",
    "resetTimeQuestion": "When should your allowance reset each day?",
    "requestedResetInput": "Requested daily reset time, 24-hour format",
    "composeResetHint": "Your current settings stay in place until approval. The new schedule starts at the next reset boundary; today’s usage is retained.",
    "subject": "Title",
    "subjectPlaceholder": "Describe your question in one sentence",
    "details": "Details",
    "resetReason": "Reason for the change",
    "bodyPlaceholder": "What happened, and how can we help?",
    "resetReasonPlaceholder": "Why would this reset time work better for you?",
    "composeHint": "Do not include passwords or GitHub tokens. You do not need to paste your activation code again.",
    "cancel": "Cancel",
    "submitRequest": "Submit request",
    "resetRequestEyebrow": "RESET TIME REQUEST",
    "approveTitle": "Approve reset change",
    "declineTitle": "Decline reset change",
    "approveChange": "Approve change",
    "decline": "Decline",
    "declineRequest": "Decline request",
    "decisionTiming": "Approval changes the reset schedule only. Today’s usage, daily limit and device binding remain intact.",
    "approveNote": "Your request has been approved. Your reset time will change to {time} Beijing time (UTC+8) at the next scheduled reset. Today’s usage and your daily allowance stay the same.",
    "declineNote": "We cannot approve this reset time yet. Please tell us more about your needs so we can continue to help.",
    "loginRequired": "Enter your complete TokenX activation code.",
    "loginInvalid": "That activation code is invalid. Check the complete code and try again.",
    "subjectRequired": "Please enter a title.",
    "bodyRequired": "Please describe your request.",
    "reasonRequired": "Please explain why you want to change the reset time.",
    "resetInvalid": "Enter a valid 24-hour time, such as 04:00 (Beijing time, UTC+8).",
    "duplicateReset": "You already have a pending reset request. Add any details to that request.",
    "sameReset": "This is already your current reset time; no request is needed.",
    "replyRequired": "Please write a reply first.",
    "decisionRequired": "Please write a reply to the customer.",
    "requestSubmitted": "Request submitted. You can view future replies here.",
    "customerReplySaved": "Your message was sent.",
    "adminReplySaved": "Reply sent.",
    "resolvedToast": "Marked resolved.",
    "decisionSaved": "Decision saved.",
    "resetTicketTitle": "Request to change the daily reset time to {time}",
    "footer": "View replies and decisions here. Messages from Support also appear in your updated TokenX client.",
    "backToList": "← Back to requests",
    "filterUnread": "Unread",
    "unread": "Unread message",
    "waitingSupport": "Awaiting support",
    "waitingCustomer": "Awaiting your reply",
    "adminWaitingCustomer": "Awaiting customer",
    "resetAtRequest": "Reset when requested",
    "reviewPending": "Under review",
    "scheduled": "Approved · Scheduled",
    "applied": "Applied",
    "withdrawn": "Withdrawn",
    "superseded": "Superseded",
    "resetDeclined": "Declined",
    "resetScheduledDetail": "Effective {effective}. The transition period ends {next}, then resets daily at {time}. Today’s usage is retained.",
    "resetAppliedDetail": "Applied {effective}. Resets daily at {time}.",
    "resetWithdrawnDetail": "Withdrawn. The reset schedule was not changed.",
    "resetSupersededDetail": "Replaced by {id}. View the new request for its decision.",
    "scheduledAccount": "Scheduled {time} · {effective}",
    "editReset": "Edit request",
    "editAndResubmit": "Edit and resubmit",
    "withdrawReset": "Withdraw request",
    "withdrawTitle": "Withdraw reset request?",
    "confirmWithdraw": "Confirm withdrawal",
    "withdrawPending": "This request will no longer need review. The conversation is kept.",
    "withdrawScheduled": "The approved change to {time} will be cancelled. The current reset remains {current}; today’s usage and allowance stay the same.",
    "resetConflict": "You already have a request under review or scheduled. Open it to edit or withdraw.",
    "viewExisting": "View existing request",
    "viewReplacement": "View replacement",
    "editResetTitle": "Edit reset-time request",
    "editScheduledHint": "Submitting withdraws the previous approval and creates a new request for review. Your current reset time stays unchanged.",
    "editPendingHint": "The change stays in this request and notifies the administrator.",
    "changedReset": "The customer changed the requested time from {from} to {to}.",
    "withdrewReset": "The customer withdrew the reset request.",
    "replacedReset": "Replaced by {id}; the previously scheduled change was cancelled.",
    "appliedReset": "The reset-time change took effect {effective}.",
    "conversationWaiting": "Conversation: {state}",
    "licenseStatus": "Code status",
    "licenseActive": "Active",
    "licenseDisabled": "Disabled",
    "licenseExpired": "Expired",
    "expiresLabel": "Expires",
    "pendingResetLabel": "Scheduled",
    "hoursValue": "{hours} hr/day",
    "currentResetLabel": "Current reset",
    "requestUpdated": "Request updated and awaiting review.",
    "requestWithdrawn": "Request withdrawn. Current settings are unchanged.",
    "unchangedScheduled": "This is already the approved time; no new request is needed.",
    "withdrawToKeepCurrent": "To keep the current reset time, close this dialog and choose Withdraw request.",
    "decisionConflict": "This request has changed. Close this dialog and review its current state.",
    "resetRejectedConversation": "The request was declined. You can still add details here or edit and resubmit.",
    "modifySubmit": "Submit changes",
    "loading": "Loading…",
    "refresh": "Refresh",
    "loadMore": "Load more",
    "noLimit": "No daily limit",
    "noExpiry": "No expiration",
    "licenseReplaced": "Replaced",
    "copyCode": "Copy activation code",
    "copiedCode": "Activation code copied.",
    "copyFailed": "Could not copy. Select the code and copy it manually.",
    "networkError": "Cannot reach the service. Check your connection and try again.",
    "serviceError": "The operation could not be completed. Please try again.",
    "sessionExpired": "Your session expired. Enter your activation code again.",
    "adminSessionExpired": "Your administrator session has ended. Sign in to Admin again.",
    "adminOnly": "Open Support from the signed-in Admin console.",
    "retryLater": "Too many requests. Please try again shortly.",
    "notFound": "This record no longer exists. Refresh the list.",
    "messageLimit": "This request has reached its message limit. Create a new request to continue.",
    "ticketResolved": "This request is resolved. Reopen it before replying.",
    "resetActive": "Review or withdraw the active reset request first.",
    "resetScheduleExists": "A reset change is already scheduled. Refresh to review it.",
    "resetSettingsChanged": "The administrator updated the daily settings, cancelling the previously scheduled reset change.",
    "invalidRequest": "Check your input and its length, then try again.",
    "minutesValue": "{minutes} min/day",
    "signedOut": "Signed out.",
    "refreshFailed": "Refresh failed. Your current view is preserved; please try again."
  }
};
Object.assign(translations.en,{outboundNew:'New message',outboundEyebrow:'CLIENT MESSAGE',outboundTitle:'Send a message',outboundRecipient:'Recipient',outboundRecipients:'Recipients',outboundSearch:'Search your customer notes',outboundBody:'Message',outboundHint:'This message appears in the customer’s TokenX client and Support Center. Your private customer note is not included.',outboundSend:'Send message',outboundSelected:'To: {name}',outboundNoRecipients:'No matching customers.',outboundChooseRecipient:'Choose a recipient first.',outboundSent:'Message sent. It will appear when the customer’s client next syncs.'});
Object.assign(translations.zh,{outboundNew:'发送消息',outboundEyebrow:'客户端消息',outboundTitle:'给客户发消息',outboundRecipient:'接收人',outboundRecipients:'接收人列表',outboundSearch:'搜索客户备注',outboundBody:'消息内容',outboundHint:'消息会显示在客户的 TokenX 客户端和客户中心。不会包含你的客户备注。',outboundSend:'发送消息',outboundSelected:'发给：{name}',outboundNoRecipients:'没有找到匹配的客户。',outboundChooseRecipient:'请先选择接收人。',outboundSent:'消息已发送，将在客户的客户端下次同步时显示。'});
const $=id=>document.getElementById(id);
const supportChannel='tokenx-admin-support-v1';
const embedded=new URLSearchParams(location.search).get('admin')==='1'&&window.parent!==window;
const customer={};
const profiles=new Map(),ticketDetails=new Map(),replyDrafts=new Map(),notices=new Map(),brokerRequests=new Map();
let tickets=[],view='login',language=embedded?'en':'zh',filter='all',selectedId=null,requestType='question',decision=null,renderedReplyKey=null,editingRequestId=null,withdrawId=null;
let session='',sessionExpiresAt=0,sessionGeneration=0,hostSession='',requestBusy=false,listLoading=false,detailLoading=false,listGeneration=0,detailGeneration=0,listOffset=0,hasMore=false,searchTimer=0;
let counts={pending:0,reset:0,unread:0},hostVisible=true;
const tr=(key,values={})=>(translations[language][key]||translations.en[key]||translations[language].serviceError).replace(/\{(\w+)\}/g,(_,name)=>values[name]??'');
const el=(tag,className,text)=>{const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
const mobile=()=>matchMedia('(max-width:620px)').matches;
const current=()=>ticketDetails.get(selectedId);
const adminNoteFor=t=>t.note||profiles.get(t.owner)?.note||t.id;
const titleFor=t=>t.type==='reset'?tr('resetTicketTitle',{time:t.requestedReset}):t.title;
const isUnread=t=>typeof t.unread==='boolean'?t.unread:(t.messages||[]).slice(t.read?.[view]||0).some(m=>m.from!==view);
const activeReset=(owner,exclude)=>[...ticketDetails.values(),...tickets].find(t=>t.owner===owner&&t.id!==exclude&&t.type==='reset'&&['pending','scheduled'].includes(t.decisionState));
const statusName=t=>tr(t.status==='resolved'?'resolved':t.status==='waiting_support'?'waitingSupport':view==='admin'?'adminWaitingCustomer':'waitingCustomer');
const decisionName=t=>tr(({pending:'reviewPending',scheduled:'scheduled',applied:'applied',declined:'resetDeclined',withdrawn:'withdrawn',superseded:'superseded'})[t.decisionState]||'reviewPending');
const timeFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function timestamp(value,full=false){if(!Number.isFinite(value))return '—';const p=Object.fromEntries(timeFormatter.formatToParts(value).map(part=>[part.type,part.value]));return (full?p.year+'-':'')+p.month+'-'+p.day+' '+p.hour+':'+p.minute+(full?' · UTC+8':'');}
function nextReset(time,now=Date.now()){const [h,m]=String(time).split(':').map(Number),offset=8*3600000,minute=(h*60+m)*60000;return (Math.floor((now+offset-minute)/86400000)+1)*86400000-offset+minute;}
function allowance(p){
 const mode=p.quotaMode??p.quota_mode;
 if(mode==='credits'){
  const limit=p.creditLimit??p.credit_limit;
  return Number.isFinite(limit)&&limit>0?limit.toLocaleString('en-US',{maximumFractionDigits:2})+' AI credits':'—';
 }
 return p.limitHours==null?tr('noLimit'):p.limitHours<1?tr('minutesValue',{minutes:Math.round(p.limitHours*60)}):tr('hoursValue',{hours:Number(p.limitHours.toFixed(2))});
}
function supportsReset(p){const mode=p?.quotaMode??p?.quota_mode;return mode?mode==='time':true;}
function allowanceLabel(p){return tr((p?.quotaMode??p?.quota_mode)==='credits'?'assignedCredits':'dailyLimit');}
function notice(id,key,values={}){if(key)notices.set(id,{key,values});else notices.delete(id);$(id).textContent=key?tr(key,values):'';}
function toast(key){notice('toast',key);}
function saveReplyDraft(){if(renderedReplyKey)replyDrafts.set(renderedReplyKey,$('reply-text').value);}
function notifyHost(type,values={}){if(embedded)window.parent.postMessage({channel:supportChannel,type,session:hostSession,...values},location.origin);}
function serviceError(code='service_error',status=0,existingTicketId){return Object.assign(new Error(code),{code,status,existingTicketId});}
const errorKeys={reset_not_available:'timeResetOnly',reset_time_not_available:'timeResetOnly',invalid_code:'loginInvalid',invalid_session:'sessionExpired',unauthorized:'adminSessionExpired',invalid_request:'invalidRequest',invalid_reset_time:'resetInvalid',not_found:'notFound',retry_later:'retryLater',reset_conflict:'resetConflict',reset_schedule_exists:'resetScheduleExists',same_reset:'sameReset',unchanged_scheduled:'unchangedScheduled',ticket_changed:'decisionConflict',ticket_resolved:'ticketResolved',reset_active:'resetActive',message_limit:'messageLimit',already_replaced:'loginInvalid',support_busy:'retryLater',network_error:'networkError',invalid_origin:'serviceError',service_error:'serviceError'};
function showError(id,error){if(error.code==='stale_session')return;notice(id,errorKeys[error.code]||'serviceError');if(error.existingTicketId){$('view-existing-reset').dataset.ticket=error.existingTicketId;$('view-existing-reset').hidden=false;}}
function expireSession(){if(embedded){notifyHost('auth-expired');clearSession();notice('page-error','adminSessionExpired');}else{clearSession();notice('login-error','sessionExpired');}}
async function request(path,body,method=body===undefined?'GET':'POST'){
 const generation=sessionGeneration;
 if(embedded){
  if(!hostSession)throw serviceError('unauthorized',401);
  const requestId=crypto.randomUUID(),activeSession=hostSession;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{brokerRequests.delete(requestId);reject(serviceError('network_error'));},30000);
   brokerRequests.set(requestId,{resolve,reject,timer,generation,session:activeSession});
   notifyHost('request',{requestId,path,method,...(body===undefined?{}:{body})});
  });
 }
 const authorization=session;
 if(path!=='session'&&(!authorization||sessionExpiresAt*1000<=Date.now())){expireSession();throw serviceError('stale_session');}
 let response,data;
 try{response=await fetch('/support/api/'+path,{method,headers:{...(authorization?{Authorization:'Bearer '+authorization}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});data=await response.json();}
 catch{if(generation!==sessionGeneration)throw serviceError('stale_session');throw serviceError('network_error');}
 if(generation!==sessionGeneration)throw serviceError('stale_session');
 if(!response.ok||data.ok===false){if(response.status===401&&path!=='session'){expireSession();throw serviceError('stale_session');}throw serviceError(data.error,response.status,data.existingTicketId);}
 return data;
}
function acceptProfile(profile){
 if(!profile)return;
 const safe={id:profile.id,reset:profile.reset,pendingReset:profile.pendingReset,pendingEffectiveAt:profile.pendingEffectiveAt,pendingTicketId:profile.pendingTicketId,limitHours:profile.limitHours,quotaMode:profile.quotaMode??profile.quota_mode,creditLimit:profile.creditLimit??profile.credit_limit,licenseStatus:profile.licenseStatus,expiresAt:profile.expiresAt,expires:profile.expires};
 if(view==='admin'){safe.note=profile.note||'';profiles.set(safe.id,safe);}else{safe.code=profile.code||customer.code||'';Object.assign(customer,safe);profiles.set(safe.id,customer);}
}
function acceptTicket(data){
 acceptProfile(data.profile);const ticket=data.ticket;if(!ticket)return;
 ticketDetails.set(ticket.id,ticket);
 const index=tickets.findIndex(t=>t.id===ticket.id);if(index>=0)tickets[index]={...ticket,messages:[],unread:false};
}
function setBusy(value){requestBusy=value;for(const id of ['submit-request','send-reply','resolve-ticket','reopen-ticket','confirm-decision','confirm-withdraw'])$(id).disabled=value;$('login-form').querySelector('button').disabled=value;document.body.setAttribute('aria-busy',String(value));}
async function action(errorId,operation){if(requestBusy)return;const generation=sessionGeneration;setBusy(true);try{await operation();}catch(error){if(generation===sessionGeneration)showError(errorId,error);}finally{if(generation===sessionGeneration)setBusy(false);}}
function closeDialogs(){for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();decision=null;editingRequestId=null;withdrawId=null;}
function clearSession(){
 outboundGeneration++;clearTimeout(outboundTimer);outboundPending=false;outboundRecipients=[];outboundSelected=null;outboundRetry=null;
 sessionGeneration++;listGeneration++;detailGeneration++;session='';sessionExpiresAt=0;hostSession='';tickets=[];profiles.clear();ticketDetails.clear();replyDrafts.clear();notices.clear();Object.keys(customer).forEach(key=>delete customer[key]);selectedId=null;renderedReplyKey=null;counts={pending:0,reset:0,unread:0};view='login';filter='all';listLoading=false;detailLoading=false;closeDialogs();
 for(const pending of brokerRequests.values()){clearTimeout(pending.timer);pending.reject(serviceError('stale_session'));}brokerRequests.clear();
 for(const id of ['activation-code','reply-text','compose-subject','compose-body','decision-note','ticket-search','outbound-search','outbound-subject','outbound-body'])$(id).value='';
 for(const id of ['account-code','account-reset','account-limit','account-reset-note','customer-context','ticket-owner','ticket-title','ticket-id','ticket-type','ticket-status','decision-description','withdraw-description','toast','page-error','login-error','reply-error','compose-error','decision-error','withdraw-error'])$(id).textContent='';
 $('outbound-recipients').replaceChildren();$('outbound-selected').textContent='';$('outbound-error').textContent='';$('outbound-send').disabled=false;$('close-outbound').disabled=false;$('cancel-outbound').disabled=false;$('tickets').replaceChildren();$('messages').replaceChildren();$('workspace').hidden=true;$('login').hidden=embedded;$('signout').hidden=true;setBusy(false);applyLanguage();
}
function enterWorkspace(role){view=role;$('login').hidden=true;$('workspace').hidden=false;$('signout').hidden=embedded;$('new-ticket').hidden=role==='admin';$('new-outbound').hidden=role!=='admin';$('account-strip').hidden=role==='admin';$('admin-strip').hidden=role!=='admin';$('workspace').dataset.mobileView='list';updateViewLabels();render();}
function updateViewLabels(){const admin=view==='admin'||embedded;$('brand-label').textContent=tr(admin?'adminBrand':'customerBrand');$('signout').textContent=tr('signOut');$('page-eyebrow').textContent=tr(admin?'adminEyebrow':'customerEyebrow');$('page-title').textContent=tr(admin?'adminTitle':'customerTitle');$('page-description').textContent=tr(admin?'adminDescription':'customerDescription');$('list-title').textContent=tr(admin?'adminListTitle':'customerListTitle');$('ticket-search').placeholder=tr(admin?'adminSearch':'customerSearch');}
function updateComposeLabels(){const editing=ticketDetails.get(editingRequestId),conflict=requestType==='reset'&&activeReset(customer.id,editingRequestId);$('compose-title').textContent=tr(editing?'editResetTitle':'composeTitle');$('submit-request').textContent=tr(editing?'modifySubmit':'submitRequest');$('compose-body-label').textContent=tr(requestType==='reset'?'resetReason':'details');$('compose-body').placeholder=tr(requestType==='reset'?'resetReasonPlaceholder':'bodyPlaceholder');$('compose-current-reset').textContent=customer.reset||'—';$('reset-edit-note').hidden=!editing;$('reset-edit-note').textContent=editing?tr(editing.decisionState==='scheduled'?'editScheduledHint':'editPendingHint'):'';$('view-existing-reset').hidden=!conflict&&!$('view-existing-reset').dataset.ticket;}
function updateDecisionLabels(){if(!decision)return;const t=ticketDetails.get(decision.id),p=profiles.get(t?.owner);if(!t||!p)return;$('decision-title').textContent=tr(decision.approve?'approveTitle':'declineTitle');$('decision-description').textContent=adminNoteFor(t)+' · '+t.currentReset+' → '+t.requestedReset+' · '+tr('timezone')+(decision.approve?' · '+timestamp(nextReset(p.reset),true):'');$('decision-timing').hidden=!decision.approve;$('confirm-decision').textContent=tr(decision.approve?'approveChange':'declineRequest');if(!decision.edited)$('decision-note').value=tr(decision.approve?'approveNote':'declineNote',{time:t.requestedReset});}
function updateWithdrawLabels(){const t=ticketDetails.get(withdrawId);if(t)$('withdraw-description').textContent=tr(t.decisionState==='scheduled'?'withdrawScheduled':'withdrawPending',{time:t.requestedReset,current:customer.reset});}
function applyLanguage(){document.documentElement.lang=language==='zh'?'zh-CN':'en';document.title=tr('documentTitle');for(const n of document.querySelectorAll('[data-i18n]'))n.textContent=tr(n.dataset.i18n);for(const n of document.querySelectorAll('[data-i18n-aria-label]'))n.setAttribute('aria-label',tr(n.dataset.i18nAriaLabel));for(const n of document.querySelectorAll('[data-i18n-placeholder]'))n.placeholder=tr(n.dataset.i18nPlaceholder);for(const b of document.querySelectorAll('[data-language]')){b.textContent=language==='zh'?'English':'中文';b.lang=language==='zh'?'en':'zh-CN';b.setAttribute('aria-label',language==='zh'?'Switch interface to English':'切换界面为中文');b.title=b.getAttribute('aria-label');}for(const [id,{key,values}] of notices)$(id).textContent=tr(key,values);updateViewLabels();updateComposeLabels();updateDecisionLabels();updateWithdrawLabels();render();}
async function loadList({append=false,resetSelection=false,quiet=false}={}){
 if(view==='login')return;
 const generation=++listGeneration,offset=append?listOffset:0,role=view,sessionId=sessionGeneration;
 listLoading=true;if(!quiet)notice('page-error');
 if(resetSelection){saveReplyDraft();selectedId=null;$('workspace').dataset.mobileView='list';}
 render();
 const params=new URLSearchParams({offset:String(offset),filter,q:$('ticket-search').value.trim().slice(0,100)});
 try{
  const data=await request('tickets?'+params);
  if(generation!==listGeneration||sessionId!==sessionGeneration||role!==view)return;
  const rows=data.tickets||[];for(const row of rows){const detail=ticketDetails.get(row.id);if(detail)ticketDetails.set(row.id,{...detail,...row,messages:detail.messages});}tickets=append?[...tickets,...rows.filter(t=>!tickets.some(old=>old.id===t.id))]:rows;listOffset=offset+rows.length;hasMore=data.hasMore===true;counts=data.counts||counts;render();
  if(!selectedId&&!mobile()&&tickets.length)await openTicket(tickets[0].id,{focus:false});
 }catch(error){if(generation===listGeneration)showError('page-error',error);}
 finally{if(generation===listGeneration){listLoading=false;render();}}
}
async function openTicket(id,{focus=true}={}){
 if(view==='login')return;
 saveReplyDraft();selectedId=id;if(focus)$('workspace').dataset.mobileView='detail';notice('page-error');detailLoading=true;const generation=++detailGeneration;render();
 try{const data=await request('tickets/'+encodeURIComponent(id));if(generation!==detailGeneration||selectedId!==id)return;acceptTicket(data);render();if(focus&&mobile()){document.querySelector('.conversation').scrollIntoView({block:'start'});$('ticket-title').focus({preventScroll:true});}}
 catch(error){if(generation===detailGeneration)showError('page-error',error);}
 finally{if(generation===detailGeneration){detailLoading=false;render();}}
}
async function refreshData({quiet=false}={}){
 if(view==='login')return;
 const generation=sessionGeneration;
 try{if(view==='customer'){const data=await request('profile');if(generation!==sessionGeneration)return;acceptProfile(data.profile||data);}}
 catch(error){showError('page-error',error);return;}
 const id=selectedId;await loadList({quiet});
 if(generation===sessionGeneration&&id&&selectedId===id&&(!mobile()||$('workspace').dataset.mobileView==='detail'))await openTicket(id,{focus:false});
}
function render(){
 if(view==='login')return;
 $('pending-count').textContent=counts.pending||0;$('reset-count').textContent=counts.reset||0;notifyHost('attention',{count:Number(counts.pending)||0});
 $('account-code').textContent=customer.code||'';$('account-reset').textContent=customer.reset||'—';$('account-limit').textContent=allowance(customer);$('account-reset-note').hidden=!customer.pendingReset;$('account-reset-note').textContent=customer.pendingReset?tr('scheduledAccount',{time:customer.pendingReset,effective:timestamp(customer.pendingEffectiveAt,true)}):'';$('account-reset').title=tr('timezone');
 $('account-allowance-label').textContent=allowanceLabel(customer);$('account-reset-group').hidden=!supportsReset(customer);$('request-reset').hidden=!supportsReset(customer);
 const resetChoice=document.querySelector('[data-type="reset"]');if(resetChoice)resetChoice.hidden=!supportsReset(customer);
 $('filters').replaceChildren();const filters=view==='admin'?[['all','filterAll'],['waiting_support','needsAttention'],['unread','filterUnread'],['reset','resetType']]:[['all','filterAll'],['waiting_customer','waitingCustomer'],['unread','filterUnread']];
 for(const [key,name] of filters){const b=el('button','',tr(name));b.type='button';b.setAttribute('aria-pressed',String(filter===key));b.dataset.filter=key;b.onclick=()=>{filter=key;void loadList({resetSelection:true});};$('filters').append(b);}
 $('ticket-count').textContent=tickets.length+(hasMore?'+':'');$('tickets').replaceChildren();
 for(const t of tickets){const b=el('button','request-item');b.type='button';b.dataset.ticket=t.id;b.setAttribute('aria-current',String(selectedId===t.id));b.setAttribute('aria-label',t.id+' '+titleFor(t));b.onclick=()=>void openTicket(t.id);const top=el('div','item-top');top.append(el('span','',tr(t.type+'Type')),el('span','badge '+t.status,statusName(t)));const title=el('h3');if(isUnread(t)){const dot=el('span','unread-dot');dot.setAttribute('role','img');dot.setAttribute('aria-label',tr('unread'));title.append(dot);}title.append(document.createTextNode(titleFor(t)));b.append(top,title);if(t.type==='reset')b.append(el('p','request-summary-state',decisionName(t)));const meta=el('p','',(view==='admin'?adminNoteFor(t):t.id)+' · '+timestamp(t.updated));meta.title=timestamp(t.updated,true);b.append(meta);$('tickets').append(b);}
 if(!tickets.length)$('tickets').append(el('p','empty-list',tr(listLoading?'loading':'noRequests')));
 $('load-more').hidden=!hasMore;$('load-more').disabled=listLoading;$('refresh-tickets').disabled=listLoading;$('tickets').setAttribute('aria-busy',String(listLoading));renderDetail();
}
function renderContext(t){
 $('customer-context').hidden=view!=='admin';$('customer-context').replaceChildren();if(view!=='admin')return;
 const p=profiles.get(t.owner);if(!p)return;const expired=p.expiresAt&&Date.now()>p.expiresAt*1000;
 const fields=[[tr('licenseStatus'),tr(expired?'licenseExpired':p.licenseStatus==='active'?'licenseActive':p.licenseStatus==='replaced'?'licenseReplaced':'licenseDisabled')],[allowanceLabel(p),allowance(p)],[tr('expiresLabel'),p.expiresAt?timestamp(p.expiresAt*1000,true):tr('noExpiry')]];
 if(supportsReset(p)){fields.push([tr('currentResetLabel'),p.reset+' · UTC+8']);if(p.pendingReset)fields.push([tr('pendingResetLabel'),p.pendingReset+' · '+timestamp(p.pendingEffectiveAt,true)]);}
 for(const [label,value] of fields){const item=el('span');item.append(el('small','',label+' '),el('strong','',value));$('customer-context').append(item);}
}
function systemText(m){const values={...(m.values||{})};if(typeof values.effective==='number')values.effective=timestamp(values.effective,true);return m.key?tr(m.key,values):m.text||'';}
function renderDetail(){
 const t=current(),replyKey=t?view+':'+t.id:null;
 if(replyKey!==renderedReplyKey){saveReplyDraft();renderedReplyKey=replyKey;$('reply-text').value=replyDrafts.get(replyKey)||'';notice('reply-error');}
 $('ticket-detail').hidden=!t;$('ticket-empty').hidden=!!t;$('ticket-empty').textContent=tr(detailLoading?'loading':'selectRequest');if(!t)return;
 $('ticket-id').textContent=t.id;$('ticket-type').textContent=tr(t.type+'Type');$('ticket-owner').textContent=view==='admin'?'· '+adminNoteFor(t):'';$('ticket-title').textContent=titleFor(t);$('ticket-status').textContent=statusName(t);$('ticket-status').className='badge '+t.status;renderContext(t);
 $('approve-reset').hidden=!supportsReset(profiles.get(t.owner));$('reset-summary').hidden=t.type!=='reset';$('decision-actions').hidden=!(view==='admin'&&t.type==='reset'&&t.decisionState==='pending');$('reset-request-actions').hidden=t.type!=='reset'||view!=='customer';
 if(t.type==='reset'){$('reset-from').textContent=t.currentReset;$('reset-to').textContent=t.requestedReset;$('reset-decision-badge').textContent=decisionName(t);$('reset-decision-badge').className='badge '+t.decisionState;const key={pending:'resetPendingHint',scheduled:'resetScheduledDetail',applied:'resetAppliedDetail',declined:'resetRejectedConversation',withdrawn:'resetWithdrawnDetail',superseded:t.supersededBy?'resetSupersededDetail':'resetSettingsChanged'}[t.decisionState];$('reset-explanation').textContent=tr(key,{effective:t.effectiveAt?timestamp(t.effectiveAt,true):'',next:t.effectiveAt?timestamp(nextReset(t.requestedReset,t.effectiveAt),true):'',time:t.requestedReset,id:t.supersededBy||''});$('withdraw-reset').hidden=!['pending','scheduled'].includes(t.decisionState);$('edit-reset').hidden=t.decisionState==='superseded'||!supportsReset(customer);$('edit-reset').textContent=tr(['pending','scheduled'].includes(t.decisionState)?'editReset':'editAndResubmit');$('view-replacement').hidden=!t.supersededBy;}
 $('messages').replaceChildren();for(const m of t.messages||[]){if(m.from==='system'){$('messages').append(el('p','system-message',systemText(m)));continue;}const item=el('article','message '+m.from),meta=el('div','message-meta'),time=el('time','',timestamp(m.time));time.dateTime=new Date(m.time).toISOString();time.title=timestamp(m.time,true);time.setAttribute('aria-label',time.title);meta.append(el('strong','',m.from==='admin'?tr('supportName'):(view==='admin'?adminNoteFor(t):tr('you'))),time);item.append(meta,el('div','message-body',m.text));$('messages').append(item);}
 const closed=t.status==='resolved';$('reply-form').hidden=closed;$('closed-ticket').hidden=!closed;$('reply-label').textContent=tr(view==='admin'?'replyCustomer':'customerReplyLabel');$('reply-text').placeholder=tr(view==='admin'?'adminReplyPlaceholder':'customerReplyPlaceholder');$('reply-hint').textContent=tr(view==='admin'?'adminReplyHint':'customerReplyHint');$('send-reply').textContent=tr(view==='admin'?'adminSend':'customerSend');$('resolve-ticket').hidden=t.type==='reset'&&['pending','scheduled'].includes(t.decisionState);$('reopen-ticket').hidden=false;
}
for(const b of document.querySelectorAll('[data-language]'))b.onclick=()=>{language=language==='zh'?'en':'zh';applyLanguage();};
$('ticket-search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>void loadList({resetSelection:true}),250);};
$('reply-text').oninput=()=>notice('reply-error');$('refresh-tickets').onclick=()=>void refreshData();$('load-more').onclick=()=>void loadList({append:true});
$('back-to-list').onclick=()=>{saveReplyDraft();$('workspace').dataset.mobileView='list';render();document.querySelector('.request-list').scrollIntoView({block:'start'});};
$('signout').onclick=async()=>{const token=session;if(embedded){notifyHost('signout');return;}clearSession();toast('signedOut');if(token)try{await fetch('/support/api/session',{method:'DELETE',headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)});}catch{}};
$('login-form').onsubmit=e=>{e.preventDefault();void action('login-error',async()=>{const code=$('activation-code').value.trim();if(!code){notice('login-error','loginRequired');return;}const data=await request('session',{code});session=data.session;sessionExpiresAt=data.expiresAt;view='customer';acceptProfile(data.profile);$('activation-code').value='';notice('login-error');enterWorkspace('customer');await loadList();});};
$('copy-account-code').onclick=async()=>{if(!customer.code)return;try{await navigator.clipboard.writeText(customer.code);toast('copiedCode');}catch{toast('copyFailed');}};
function setType(type){if(type==='reset'&&!supportsReset(customer)){toast('timeResetOnly');return;}requestType=type;for(const b of document.querySelectorAll('[data-type]'))b.setAttribute('aria-pressed',String(type===b.dataset.type));document.querySelector('.type-picker').hidden=!!editingRequestId;$('compose-reset').hidden=type!=='reset';$('compose-subject-wrap').hidden=type==='reset';$('compose-subject').required=type!=='reset';$('requested-reset').required=type==='reset';$('requested-reset').disabled=type!=='reset';updateComposeLabels();notice('compose-error');}
function compose(type,ticket=null){if(view!=='customer')return;if(type==='reset'&&!supportsReset(customer)){toast('timeResetOnly');return;}if(type==='reset'&&!ticket){const id=activeReset(customer.id)?.id||customer.pendingTicketId;if(id){void openTicket(id);toast('resetConflict');return;}}$('compose-form').reset();editingRequestId=ticket?.id||null;delete $('view-existing-reset').dataset.ticket;setType(type);if(ticket)$('requested-reset').value=ticket.requestedReset;$('compose-dialog').showModal();(type==='reset'?$('requested-reset'):$('compose-subject')).focus();}
$('new-ticket').onclick=()=>compose('question');$('request-reset').onclick=()=>compose('reset');document.querySelector('.type-picker').onclick=e=>{const b=e.target.closest('[data-type]');if(b)setType(b.dataset.type);};
function closeCompose(){$('compose-dialog').close();$('compose-form').reset();editingRequestId=null;delete $('view-existing-reset').dataset.ticket;notice('compose-error');}
$('close-compose').onclick=closeCompose;$('cancel-compose').onclick=closeCompose;$('compose-dialog').oncancel=()=>{editingRequestId=null;notice('compose-error');};
$('view-existing-reset').onclick=()=>{const id=$('view-existing-reset').dataset.ticket||activeReset(customer.id)?.id||customer.pendingTicketId;if(id){closeCompose();void openTicket(id);}};
$('edit-reset').onclick=()=>{const t=current();if(t?.owner===customer.id)compose('reset',t);};$('view-replacement').onclick=()=>{const t=current();if(t?.supersededBy)void openTicket(t.supersededBy);};
$('requested-reset').onfocus=()=>{$('requested-reset').select();};
function normalizeReset(){const v=$('requested-reset').value.trim();$('requested-reset').value=/^\d{4}$/.test(v)?v.slice(0,2)+':'+v.slice(2):v;return $('requested-reset').value;}
$('requested-reset').onblur=normalizeReset;
async function afterMutation(data,{select=false,clearFilter=false}={}){acceptTicket(data);if(select){saveReplyDraft();selectedId=data.ticket.id;$('workspace').dataset.mobileView='detail';}if(clearFilter){filter='all';$('ticket-search').value='';}render();await loadList({quiet:true});}
$('compose-form').onsubmit=e=>{e.preventDefault();void action('compose-error',async()=>{const body=$('compose-body').value.trim(),resetTime=normalizeReset(),title=$('compose-subject').value.trim(),editing=ticketDetails.get(editingRequestId);if(requestType!=='reset'&&!title){notice('compose-error','subjectRequired');$('compose-subject').focus();return;}if(!body){notice('compose-error',requestType==='reset'?'reasonRequired':'bodyRequired');$('compose-body').focus();return;}if(requestType==='reset'&&!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(resetTime)){notice('compose-error','resetInvalid');return;}const data=await request(editing?'tickets/'+encodeURIComponent(editing.id)+'/reset':'tickets',editing?{resetTime,body,version:editing.version}:{type:requestType,title,body,...(requestType==='reset'?{resetTime}:{})});closeCompose();await afterMutation(data,{select:true,clearFilter:true});toast(editing?'requestUpdated':'requestSubmitted');});};
$('reply-form').onsubmit=e=>{e.preventDefault();void action('reply-error',async()=>{const t=current(),draft=$('reply-text').value,body=draft.trim();if(!t||t.status==='resolved')return;if(!body){notice('reply-error','replyRequired');$('reply-text').focus();return;}const data=await request('tickets/'+encodeURIComponent(t.id)+'/messages',{body});const key=view+':'+t.id;if(renderedReplyKey===key&&$('reply-text').value===draft)$('reply-text').value='';if(replyDrafts.get(key)===draft)replyDrafts.delete(key);notice('reply-error');await afterMutation(data);toast(view==='admin'?'adminReplySaved':'customerReplySaved');});};
$('resolve-ticket').onclick=()=>void action('reply-error',async()=>{const t=current();if(!t)return;const data=await request('tickets/'+encodeURIComponent(t.id)+'/resolve',{});await afterMutation(data);toast('resolvedToast');});
$('reopen-ticket').onclick=()=>void action('page-error',async()=>{const t=current();if(t)await afterMutation(await request('tickets/'+encodeURIComponent(t.id)+'/reopen',{}));});
function openDecision(approve){const t=current();if(approve&&t&&!supportsReset(profiles.get(t.owner))){toast('timeResetOnly');return;}if(view!=='admin'||!t||t.type!=='reset'||t.decisionState!=='pending')return;decision={id:t.id,version:t.version,approve,edited:false};notice('decision-error');updateDecisionLabels();$('decision-dialog').showModal();}
$('decision-note').oninput=()=>{if(decision)decision.edited=true;notice('decision-error');};$('approve-reset').onclick=()=>openDecision(true);$('decline-reset').onclick=()=>openDecision(false);
$('cancel-decision').onclick=()=>{$('decision-dialog').close();decision=null;notice('decision-error');};$('decision-dialog').oncancel=()=>{decision=null;notice('decision-error');};
$('decision-form').onsubmit=e=>{e.preventDefault();void action('decision-error',async()=>{if(view!=='admin'||!decision)return;const body=$('decision-note').value.trim();if(!body){notice('decision-error','decisionRequired');return;}const data=await request('tickets/'+encodeURIComponent(decision.id)+'/'+(decision.approve?'approve':'decline'),{body,version:decision.version});$('decision-dialog').close();decision=null;notice('decision-error');await afterMutation(data,{clearFilter:true});toast('decisionSaved');});};
$('withdraw-reset').onclick=()=>{const t=current();if(t?.owner!==customer.id||!['pending','scheduled'].includes(t.decisionState))return;withdrawId=t.id;notice('withdraw-error');updateWithdrawLabels();$('withdraw-dialog').showModal();};$('cancel-withdraw').onclick=()=>{$('withdraw-dialog').close();withdrawId=null;};$('withdraw-dialog').oncancel=()=>{withdrawId=null;};
$('confirm-withdraw').onclick=()=>void action('withdraw-error',async()=>{const t=ticketDetails.get(withdrawId);if(!t)return;const data=await request('tickets/'+encodeURIComponent(t.id)+'/withdraw',{version:t.version});$('withdraw-dialog').close();withdrawId=null;await afterMutation(data);toast('requestWithdrawn');});
matchMedia('(max-width:620px)').addEventListener('change',()=>{render();if(!mobile()&&view!=='login'&&!selectedId&&tickets.length)void openTicket(tickets[0].id,{focus:false});});
setInterval(()=>{if(view!=='login'&&!document.hidden&&(!embedded||hostVisible)&&!requestBusy&&!listLoading&&!document.querySelector('dialog[open]'))void refreshData({quiet:true});},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&view!=='login'&&(!embedded||hostVisible)&&!requestBusy&&!document.querySelector('dialog[open]'))void refreshData({quiet:true});});
window.addEventListener('pagehide',()=>clearSession());
// Proactive messages use the same scoped administrator broker as ticket replies.
let outboundGeneration=0,outboundTimer=0,outboundRecipients=[],outboundSelected=null,outboundNext=null,outboundPending=false,outboundRetry=null;
function closeOutbound(){if(outboundPending)return;outboundGeneration++;clearTimeout(outboundTimer);$('outbound-dialog').close();$('outbound-form').reset();outboundRecipients=[];outboundSelected=null;outboundNext=null;outboundRetry=null;$('outbound-more').hidden=true;$('outbound-recipients').replaceChildren();$('outbound-selected').textContent='';$('outbound-selected').hidden=true;notice('outbound-error');}
function renderRecipients(){
 $('outbound-recipients').replaceChildren();for(const person of outboundRecipients){const button=el('button','recipient-option');button.type='button';button.setAttribute('role','option');button.setAttribute('aria-selected',String(outboundSelected?.id===person.id));button.append(el('strong','',person.note||person.prefix),el('span','',person.prefix+' · '+person.status));button.onclick=()=>{outboundSelected=person;outboundRetry=null;renderRecipients();$('outbound-subject').focus();};$('outbound-recipients').append(button);}
 $('outbound-selected').hidden=!outboundSelected;$('outbound-selected').textContent=outboundSelected?tr('outboundSelected',{name:outboundSelected.note||outboundSelected.prefix}):'';$('outbound-more').hidden=outboundNext===null;
}
async function loadRecipients(append=false){
 const generation=++outboundGeneration,sessionId=sessionGeneration;if(view!=='admin'||!$('outbound-dialog').open)return;
 notice('outbound-recipient-state','loading');notice('outbound-error');const q=$('outbound-search').value.trim(),offset=append?outboundNext:0;
 try{const data=await request('recipients?'+new URLSearchParams({q,offset:String(offset||0)}));if(generation!==outboundGeneration||sessionId!==sessionGeneration||view!=='admin'||!$('outbound-dialog').open)return;outboundRecipients=append?[...outboundRecipients,...data.recipients.filter(p=>!outboundRecipients.some(old=>old.id===p.id))]:data.recipients||[];outboundNext=Number.isSafeInteger(data.nextOffset)?data.nextOffset:null;notice('outbound-recipient-state',outboundRecipients.length?null:'outboundNoRecipients');renderRecipients();}
 catch(error){if(generation===outboundGeneration&&sessionId===sessionGeneration){notice('outbound-recipient-state');showError('outbound-error',error);}}
}
function openOutbound(){if(view!=='admin')return;closeOutbound();$('outbound-dialog').showModal();$('outbound-search').focus();void loadRecipients();}
$('new-outbound').onclick=openOutbound;$('close-outbound').onclick=closeOutbound;$('cancel-outbound').onclick=closeOutbound;$('outbound-dialog').oncancel=e=>{if(outboundPending)e.preventDefault();else closeOutbound();};
$('outbound-search').oninput=()=>{clearTimeout(outboundTimer);outboundTimer=setTimeout(()=>void loadRecipients(),250);};$('outbound-more').onclick=()=>void loadRecipients(true);
$('outbound-form').onsubmit=async event=>{
 event.preventDefault();if(view!=='admin'||outboundPending||requestBusy)return;const title=$('outbound-subject').value.trim(),body=$('outbound-body').value.trim();
 if(!outboundSelected){notice('outbound-error','outboundChooseRecipient');$('outbound-search').focus();return;}if(!title){notice('outbound-error','subjectRequired');$('outbound-subject').focus();return;}if(!body){notice('outbound-error','bodyRequired');$('outbound-body').focus();return;}
 const identity=JSON.stringify([outboundSelected.id,title,body]);if(outboundRetry?.identity!==identity)outboundRetry={identity,requestId:crypto.randomUUID()};const values={licenseId:outboundSelected.id,title,body,requestId:outboundRetry.requestId},generation=sessionGeneration;
 outboundPending=true;$('outbound-send').disabled=true;$('close-outbound').disabled=true;$('cancel-outbound').disabled=true;notice('outbound-error');
 try{const data=await request('outbound',values);if(generation!==sessionGeneration)return;outboundPending=false;closeOutbound();if(data.ticket)await afterMutation(data,{select:true,clearFilter:true});else {filter='all';$('ticket-search').value='';await loadList({quiet:true});if(data.ticketId)await openTicket(data.ticketId);}toast('outboundSent');}
 catch(error){if(generation===sessionGeneration)showError('outbound-error',error);}
 finally{if(generation===sessionGeneration){outboundPending=false;$('outbound-send').disabled=false;$('close-outbound').disabled=false;$('cancel-outbound').disabled=false;}}
};

// The parent owns administrator authentication. This frame never receives its password.
let supportSizeFrame=0,lastSupportHeight=0;
function reportSupportSize(){supportSizeFrame=0;const height=Math.ceil(document.body.getBoundingClientRect().height)+2;if(height<1||height>100000||height===lastSupportHeight)return;lastSupportHeight=height;notifyHost('content-size',{height});}
function scheduleSupportSize(force=false){if(!embedded)return;if(force)lastSupportHeight=0;if(!supportSizeFrame)supportSizeFrame=requestAnimationFrame(reportSupportSize);}
if(embedded){
 document.body.classList.add('support-embedded');$('login').hidden=true;notice('page-error','loading');
 window.addEventListener('message',event=>{
  if(event.origin!==location.origin||event.source!==window.parent||event.data?.channel!==supportChannel)return;
  const data=event.data;
  if(data.type==='session-start'&&typeof data.session==='string'&&data.session.length<=100){
   if(data.session===hostSession)return;
   clearSession();hostSession=data.session;notice('page-error');enterWorkspace('admin');void loadList();scheduleSupportSize(true);notifyHost('viewport-request');return;
  }
  if(!hostSession||data.session!==hostSession)return;
  if(data.type==='session-end'){clearSession();notice('page-error','adminSessionExpired');return;}
  if(data.type==='response'){
   const pending=brokerRequests.get(data.requestId);if(!pending||pending.session!==hostSession)return;clearTimeout(pending.timer);brokerRequests.delete(data.requestId);
   if(pending.generation!==sessionGeneration){pending.reject(serviceError('stale_session'));return;}
   if(data.status>=200&&data.status<300&&data.result?.ok!==false)pending.resolve(data.result);
   else if(data.status===401){pending.reject(serviceError('stale_session'));expireSession();}
   else pending.reject(serviceError(data.result?.error||'service_error',data.status,data.result?.existingTicketId));
  }
  if(data.type==='host-visible'){hostVisible=data.visible===true;if(hostVisible){scheduleSupportSize(true);notifyHost('viewport-request');if(!requestBusy&&!listLoading&&!document.querySelector('dialog[open]'))void refreshData({quiet:true});}}
  if(data.type==='host-viewport'){
   const {top,height}=data;if(!Number.isFinite(top)||!Number.isFinite(height)||top<0||top>100000||height<1||height>20000)return;
   document.documentElement.style.setProperty('--host-visible-top',top+'px');document.documentElement.style.setProperty('--host-visible-height',height+'px');scheduleSupportSize();
  }
 });
 const sizeObserver=new ResizeObserver(()=>scheduleSupportSize());sizeObserver.observe(document.body);
 const dialogObserver=new MutationObserver(()=>notifyHost('viewport-request'));document.querySelectorAll('dialog').forEach(dialog=>dialogObserver.observe(dialog,{attributes:true,attributeFilter:['open']}));
 window.addEventListener('load',()=>scheduleSupportSize());document.fonts?.ready.then(()=>scheduleSupportSize());
 notifyHost('ready');scheduleSupportSize();
}
applyLanguage();
if(!embedded){$('workspace').hidden=true;$('login').hidden=false;$('signout').hidden=true;}
