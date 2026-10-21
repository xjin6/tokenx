# TokenX 客户提交邮件提醒

2026-10-08 已正式启用。生产 Worker 版本 `f14701eb-38be-438a-901d-b527146f8cd5` 已承载 100% 流量，远程 `0008_support_email.sql` 已应用；邮件域名已通过 Resend 验证，正式入口 6 项检查通过。现有腾讯 EdgeOne 入口保持不变，收件人固定为 `xjin6@outlook.com`。

一次真实人工测试已被 Resend 标记为 `Delivered`；用户已确认首封测试进入 Outlook 垃圾邮件。测试许可证、工单、会话和 outbox 已清理，服务商回执保存在 `output/support-email-setup.json`，其中不保存 API Key。

## 当前配置和免费限额

采用 Resend Free，通过现有 Worker 调用 HTTPS 发信接口，继续使用现有 D1 保存待发送提醒。免费额度为每天 100 封、每月 3,000 封；本功能另按 UTC 自然日／自然月限制为每天 90 次、每月 2,700 次发送尝试，以保留余量。失败尝试也占用本功能预算，超限留在队列中，不自动购买套餐。同一 Resend 账号的其他发信和独立发信测试仍会占用服务商额度。

- 现有免费域名下新增 `notify.tokenx.dns.army`，4 条 DNS 记录已公开解析，Resend 状态为 Verified，区域为 Tokyo。
- 只新增邮件验证记录；`auth.tokenx.dns.army` 的网页访问解析保持原值。
- API Key 使用 Sending access，并限定到该发信子域名；保存为现有 Worker 的加密 Secret `RESEND_API_KEY`，不放进网页或客户端。
- 发信地址配置为 `SUPPORT_EMAIL_FROM=notifications@notify.tokenx.dns.army`。
- 仓库与当前生产版本中的 `SUPPORT_EMAIL_ENABLED` 均为 `1`；线上行为由实际承载流量的版本决定。仅上传版本或更新版本 Secret 不会切换正式流量。

`scripts/test-support-email.mjs` 默认只显示使用说明，不发送。显式传入 `--send-test` 后才试发，收件人固定，测试内容不使用客户数据。这是启用前的发信身份测试，会直接使用 Resend，不经过工单、D1 outbox 或本功能预算。`onboarding@resend.dev` 仅可用于向 Resend 注册邮箱试发，不能用于正式自动提醒。

## 哪些操作提醒

客户的新问题、反馈、重置申请、追加回复、申请修改／重新提交／撤回、标记解决与重新打开会产生提醒。管理员回复、登录、浏览和用量报到不发送提醒。

邮件按“Type、Customer、Content、Ticket、Time”排列，每项之间空一行，末尾保留后台入口。“客户”使用后台备注；“内容”显示本次客户提交的原文并保留换行，追加回复只显示该次回复。没有新正文的撤回、解决或重开操作显示操作说明。系统不额外附带工单标题、激活码、登录会话或服务端密钥。客户自行写进消息的文字会作为原文发送。邮件链接 `https://auth.tokenx.dns.army/admin#support` 在管理员登录后直接打开 Support。

## 失败和重试

提醒记录与客户提交在同一 D1 事务提交，发信在响应后的后台任务执行。发信故障不会使已经保存的工单失败。生产触发器已配置：`*/5 * * * *` 每次最多处理 3 条到期提醒，原有 `17 * * * *` 每小时清理仍保持原频率。Version URL 本身不接收 cron 调度，但它与生产共用 D1；生产重试任务也会处理其留下的到期测试提醒。

每次发送最多等待 8 秒，不跟随重定向；成功回执必须在 8 KiB 以内并包含有效邮件 ID，仅保存该 ID。无效的成功回执按发送结果不确定处理。错误响应正文和密钥不会写入日志。

每条提醒使用固定的 Resend 幂等键和数据库领取锁。Resend 幂等窗口为 24 小时；对发送结果不确定且已超过 23 小时的记录，停止自动重发并保留待检查状态，避免跨窗口重复发送。邮件服务返回接受并不等于已经进入 Outlook 收件箱，应在测试时实际确认，包括垃圾邮件文件夹。

这不改变客户提交 API 原本的重试语义：如果客户重复提交而产生了两条独立记录，它们仍是两次事件。

部署开关为 `0` 的版本会停止新提醒入队和待发提醒发送；现存队列保留，重新启用后继续按重试规则处理。开关关闭期间的客户动作不会在之后补建提醒。

## 受控整链测试与清理

`scripts/check-support-email-flow.mjs` 默认不发送。已获测试授权后，向它传入 `--send-email` 和正式域名或最后一次更新 Secret 后的版本 URL，即可创建一条人工测试提交。脚本只创建临时许可证，先禁用它，再登录 Support 提交一次问题工单并退出会话；不会激活设备或调用模型。测试记录保存到系统临时目录中的 `tokenx-support-email-test.json`，不保存激活码、会话或密钥。

1. 使用最终测试版本的 8 位十六进制前缀 URL；脚本不接受 preview alias。不要并行或盲目重复执行，有未清理测试记录时先核对该记录。
2. `submitted:true` 表示工单已保存。按输出的工单 ID 查询 outbox 的 `state`、`last_error`、`attempts`、`provider_id`，并核对 Resend 回执与 Outlook 收件箱／垃圾邮件文件夹。
3. 即时发送失败时先检查记录和服务商状态。当前生产 cron 会按 `next_attempt_at` 补发共享队列中的到期提醒；达到预算上限或进入 `needs_review` 的记录不会立即重试。结果未知时不要为重发盲目创建新工单。
4. 检查完发送结果、记录所需回执 ID 后运行 `node scripts/check-support-email-flow.mjs --cleanup`。脚本依据本地记录核验工单归属与唯一测试备注，然后只删除该临时许可证。

删除临时许可证会级联清理测试工单、消息、会话和 outbox，包括邮件回执 ID；因此清理应放在结果检查之后。已发送的邮件不会被撤回，正在执行的网络请求也可能继续完成。本次测试已消耗的 D1 邮件预算和 Resend 额度不会因清理而退回。

若测试中途失败，本地记录仍用于后续核对与清理；没有工单 ID 的部分记录会先通过管理员许可证列表验证。验证失败时脚本保留记录并停止，不应手动删除记录文件后直接重跑，以免遗留测试许可证或重复发信。

## 官方依据

- [Resend 免费额度与限制](https://resend.com/docs/knowledge-base/account-quotas-and-limits)
- [验证发信域名](https://resend.com/docs/dashboard/domains/introduction)
- [resend.dev 仅用于注册邮箱测试](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)
- [24 小时幂等键](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Cloudflare 邮件服务条件](https://developers.cloudflare.com/email-service/get-started/send-emails/)

Cloudflare 原生免费发送到已验证收件人同样可行，但需要相应的 Cloudflare DNS／邮件域名条件。当前 TokenX 使用 dynv6 管理域名，因此本次采用 Resend，不调整现有网站的 DNS 托管。

## 2026-10-08 邮件排版与正文更新

迁移 `0009_support_email_content.sql` 为每条通知保存当次正文快照，避免延迟发送时误取后续回复。原有已入队通知保留原模板，以维持重试幂等性；新提交采用分段模板。首封邮件被 Outlook 归入垃圾邮件，用户已确认收到；可在 Outlook 将发件人标记为非垃圾邮件。

邮件主题统一为 `Customer Support · Question / Feedback / Reset Time Request`（按工单类型选一项）。邮件界面文字使用英文，字段标题通过 HTML 加粗，同时提供纯文本版本；客户备注和留言原文不翻译。每项之间保留空行。模板版本迁移 `0010_support_email_format.sql` 保留已入队邮件的原格式，避免重试时改变幂等载荷。
