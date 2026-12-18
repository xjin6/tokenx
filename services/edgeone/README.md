# TokenX 免费访问入口

2026-12-18：Edge Function 免费周期额度耗尽后，生产部署 `dpl1d6xiolvv` 把授权和客户端 API 转发切换到 Cloud Function。正式域名、D1 与客户端协议不变，真实临时激活、续期和用量心跳通过并完成清理。当前为保底通道，Cloud Function 免费额度为每周期 100 万次调用。

同日停用未实际使用的 Inbox 与 Support 入口。EdgeOne 在 Cloud Function 前将 `/v1/inbox`、`/support*` 和 `/admin/api/support*` 重定向到静态退役响应，保留客户端现有界面，但这些轮询不再产生 Cloud Function 调用。历史 D1 数据暂不删除。

2026-12-17 已发布 [3.2.6](https://github.com/xjin6/tokenx/releases/tag/v3.2.6)，腾讯部署 `dpzk1wm3s6jp`。官网与更新器使用 Mac 通用 ZIP 和 Windows x64 EXE。两份成品已完成公网回下载与 SHA-256 校验，旧版 2.4.4、2.5.0、3.1.1 和 3.2.5 的八个下载地址保留。授权转发逻辑未改动。

2026-12-17 已发布 [3.2.5](https://github.com/xjin6/tokenx/releases/tag/v3.2.5)，腾讯部署 `dpsp7m1vg4if`。本次只新增 Mac 通用包、Windows x64 EXE 及其下载清单。两个公网文件均与 GitHub 发布文件完全一致，签名更新清单已生效。保留 2.4.4、2.5.0 和 3.1.1 的下载地址。授权转发与管理后台代码未改动。

2026-12-09：3.1.1 已发布，CLI 部署 `dpg8usbqa5jq`。新增原生 Mac Universal 与 Windows x64 下载；两者实际下载哈希及签名更新清单均已验证。2.4.4、2.5.0 文件继续保留。WorkBuddy 权限与 Admin 由现有 Worker 提供，腾讯仍使用原有受限转发逻辑。详见 [3.1.1 发布记录](../../docs/releases/native-3.1.1.md)。


状态：2026-11-28 已发布 2.5.0 双平台更新并保留 2.4.4，正式域名自检通过。项目 `makers-2kccyarjztfk`，名称 `tokenx-access-entry`，中国区账号，全球（不含中国大陆）区域。正式入口 `https://auth.tokenx.dns.army`，后台 `/admin`，客户支持 `/support`。当前下载部署为 `dpwe6y8oxklx`；完整下载、签名 feed 和归档验收见 [2.5.0 发布记录](../../docs/releases/client-packages-2.5.0.md)。数据库仍为原 Cloudflare D1，本轮未新增云服务。

现有 Worker `tokenx-licenses` 和 D1 数据库保持为唯一授权来源，无数据库迁移或副本，无需复制长期 GitHub Token 或管理员口令到腾讯。腾讯入口负责受限 API 转发，并复用同一项目的静态文件服务提供已签名版本的安装包。

2026-10-18 修复：显式设置腾讯原生 fetch 超时，总时限覆盖响应正文；只对查询和可去重的用量报告进行最多两次额外重试，激活、续期证明和管理写操作不盲目重发。网关 HTML 错误转换为结构化 JSON。兼容标头仍为 `X-TokenX-Entry: edgeone-v1`，新增 `X-TokenX-Relay-Version: 2` 和实际尝试次数。预览与正式域名各 31 次验收请求通过，原有 17 条激活记录保持一致；大陆电信、联通、移动三个探针均为 200。详细发布和限制见 `../../docs/releases/edgeone-recovery-20261018.md`。

## 零费用条件

- dynv6 免费子域名，能够设置 EdgeOne 要求的 TXT/CNAME，具体名称需注册并通过域名验证。
- EdgeOne Makers 免费方案；区域选择全球（不含中国大陆），不启用付费服务、加购套餐或自动升级。
- 当前免费额度内运行；域名能否接入和大陆连通性仍须正式验收。无法满足时停止，不自动购买替代资源。

## 部署文件

部署目录包含 `index.html`、`edgeone.json`、`package.json`、`src/`、`cloud-functions/`，以及当前 `src/releases.json` 声明的所有 `/releases/…` 安装包分片。`cloud-functions/[[path]].js` 负责授权转发。Cloud Function 不支持原 Edge Function 的后台分片流，因此 `/downloads/*` 使用固定 GitHub Release 跳转，客户端继续校验签名、大小和 SHA-256。`package.json` 声明 ES 模块，无第三方运行依赖。

安装包分片保存在已部署的静态站点和仓库外的临时发布目录，仓库只保存小型清单。**后续每次 EdgeOne 部署都使用完整暂存目录**，确保更新入口引用的分片一同保留。

在仓库根目录运行：

```bash
node scripts/stage-edgeone-release.js
```

命令从当前 `services/edgeone/` 复制批准的源文件，并从 `assets/service-config.json` 的既有 HTTPS 入口下载缺失分片。已有本机发布缓存时可复用：

```bash
node scripts/stage-edgeone-release.js --from /absolute/path/to/previous-stage
```

`--from` 只提供分片缓存，部署源码仍取自当前仓库。每个分片必须符合路径、长度和 20 MiB 上限；全部分片按清单重组后的 SHA-256 必须匹配，校验完成后才打印可用于部署的临时目录。命令拒绝符号链接和重定向，不发送管理员口令或 Cookie。失败只清理本次新建的暂存目录，原缓存保持不变。暂存目录始终位于本机临时目录、OneDrive 与仓库之外，不会增加同步空间。

### CLI 部署

EdgeOne CLI 已完成腾讯云中国区授权；本机凭证有效时可直接复用，无需每次打开控制台扫码：

```bash
node scripts/stage-edgeone-release.js
edgeone makers deploy /absolute/stage-directory \
  --name tokenx-access-entry --env production --area global \
  --skip-ai-gateway-sync
```

首次在新电脑上运行 `edgeone login` 完成浏览器授权；之后 CLI 会复用本机凭证，凭证失效时需要重新登录。CI 或无人值守环境可使用 `EDGEONE_PAGES_API_TOKEN` 环境变量，不要把令牌写入仓库、OneDrive 或命令记录。CLI 会复用项目 `makers-2kccyarjztfk`，不会创建新项目或更换域名。

将打印出的目录部署到现有项目 `tokenx-access-entry`（`makers-2kccyarjztfk`）。该辅助命令仅准备文件，不执行上传。管理指南、Secrets、Cloudflare 配置、数据库和完整仓库均不进入部署目录；CLI 登录凭据也不写入命令参数或日志。

## 传输约束

- 固定回源 `https://tokenx-licenses.tokenx-access-5934.workers.dev`，限定方法与路径；不能转发任意网址或模型请求。
- 白名单支持 `/support` 页面及其必要静态资源、客户会话与工单接口，以及 `/admin/api/support` 下明确允许的工单操作；其余未列出的路径仍拒绝转发。
- 同一白名单已加入客户端 `/v1/credits`、`/v1/inbox`、`/v1/releases/latest` 和明确允许的 Admin 主动消息／版本发布接口，鉴权仍由 Worker 负责。
- Credits JSON POST 最大 64 KiB，Support API 最大 16 KiB；其他 JSON POST 为 8 KiB，与对应 Worker 输入限制一致。设备签名消息原字节转发。
- API/页面响应禁止缓存；客户会话与管理员 Bearer 仅传给固定回源，不传 Cookie。
- Support 页面允许同源 iframe，保留 `X-Frame-Options: SAMEORIGIN` 和 CSP `frame-ancestors 'self'`，用于 Admin 登录后的 Support 入口。
- 浏览器 Origin 必须先与新入口同源，再转换为旧 Worker 的源；拒绝跨站管理请求。
- 不跟随回源重定向，不将上游异常详情和凭证写入日志；原 Worker 保留全部鉴权逻辑。

## 安装包下载

`src/releases.json` 只声明公开文件名、整包长度与 SHA-256、以及静态分片路径和长度。`GET /downloads/<filename>` 顺序流式读取这些固定分片，不经过有正文大小限制的 JSON API 转发。它不接收自定义回源 URL，不转发管理员凭证或 Cookie。客户端仍按签名清单校验整包长度和 SHA-256。

大文件通过平台原生 `ReadableStream.pipeTo` 顺序转发，不在 JavaScript 中逐块复制和计数，以适配 Edge Functions 每次执行 200 ms 的 CPU 限额。每个静态分片必须返回与清单一致的 `Content-Length` 且不压缩；短流、超长流和内容变更由客户端的完整长度／签名 SHA-256 校验拒绝。不要重新改回逐块 JS pump。参考 [Makers 限制](https://edgeone.ai/document/187317955530207232) 和 [原生流 API](https://edgeone.ai/document/52695)。

当前适配使用项目的两个固定域名之一读取静态分片，以避开 EdgeOne 原生同域回源捷径；只能选与请求入口不同的现有项目域名。部署成功或 HEAD 返回 200 并不代表安装包可用，必须完成真实 GET 下载并校验整包后，再发布不可变的签名版本。2.3.0 最终验收结果见发布记录。

## 验收

正式域名：`auth.tokenx.dns.army`。dynv6 邮箱确认、腾讯 TXT 归属权校验、CNAME 和免费自动续签 HTTPS 均已完成。CNAME 指向 `auth.tokenx.dns.army.pages.dnsoe5.com.`。此前账号设置页的“confirmed just now”未能反映实际验证状态，以明确成功提示和 DNS 查询结果为准。

运行时适配：调用腾讯原生 `fetch` 时保留全局接收者、无请求体时省略 `body` 字段，Headers 初始化使用对象；POST 使用文档支持的 `Request.arrayBuffer()` 保留原始字节，并按路径检查正文限制（Support API 为 16 KiB，其余为 8 KiB）。2026-10-01 修复版部署 `dpo9dqb9w8lo` 已通过预览健康检查、管理页面和完整设备验证链路。临时诊断函数不包含在最终修复部署中。10 项入口测试通过，另有客户端旧地址迁移及运行时回归。

预览入口实测通过：管理员鉴权、跨站请求拒绝、临时发码、设备激活、第二设备拒绝、续期、用量重复去重、停用后续期拒绝、删除临时记录与关联用量。未向模型发起推理请求。`scripts/check-entry.mjs` 可用同样流程验收最终域名；测试只使用新建自检码，不修改真实用户记录。

`node --test test/edgeone-relay.test.js test/edgeone-downloads.test.js test/edgeone-release-staging.test.js`（仓库根目录）验证 API 传输、安装包流式下载与完整部署暂存。

2026-10-22 API 验收：Worker authority 与正式腾讯入口均通过临时 Credit 模式激活、Support 定向消息与设备已读回执、credit 上报与 Admin 历史、访问边界和测试记录清理。现有 18 条激活记录与发布前基线一致；没有模型推理或真实客户消息。报告为 `output/release-2.3.0-authority-verification.json` 和 `output/release-2.3.0-entry-verification.json`。本次没有重新进行大陆三网探针，以下历史探针结果不能替代持续可用性保证。

2026-10-08 正式发布：EdgeOne 部署 `dptbo3drw29a` 已启用，Worker `633c76e1-10df-410a-adf5-af6c7b466db0` 接收 100% 正式流量。`/support` 返回 200 并保留同源 iframe 响应头；`scripts/check-support-entry.mjs` 在正式域名的 17 次 API 自检全部通过，覆盖会话、隐私与归属、管理员回复、重置批准／撤回及停用用户求助，并确认未绑定设备或开始模型计时。临时测试记录已清理，发布记录见 `output/support-release-20261008.json`。

部署后先检查 `/health`：应返回原服务状态，并带 `X-TokenX-Entry: edgeone-v1`。再用大陆三网探针测真实新域名；官方演示站测试不能替代本项目验收。

后台未登录 API 必须为 401，登录后确认记录一致。使用一次性自检码完成激活、续期、报到、停用拒绝和清理；不修改真实用户激活码。最后确认无缓存命中或 Cookie/凭证日志。

正式入口已通过相同的完整自检，并已清理临时记录。大陆三网测量 `2au1kNu1isZ5Ku2Yb00021Ehk`：广州电信 200 / 1407ms，长沙联通 200 / 1002ms，无锡移动 200 / 963ms，均返回原 Worker 的 `configured: true`。证据在 `output/edgeone-entry/final-mainland-probe-result.json`。单次抽测不等同于持续 SLA。

客户端 `service-config.json` 已切换并显式信任原服务 URL。旧会话通过原设备签名在新入口续期成功后才更新安全存储中的 URL；断网不会提前覆盖旧会话，未知 URL 不迁移。用户未要求时不打包，也不停止当前运行中的 TokenX/Kobashi。

官方文档：

- https://edgeone.ai/document/173731777508691968
- https://edgeone.ai/document/187317955530207232
- https://edgeone.ai/document/162228053922476032
- https://edgeone.ai/document/175201436224495616
