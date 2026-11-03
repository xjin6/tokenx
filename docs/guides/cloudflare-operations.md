# TokenX 管理指南

> 本文件是无口令参考模板。完整的本机管理员指南位于仓库 `docs/TokenX-Admin-Guide.md`，包含登录口令；该本机副本请勿分享或提交到 Git。

## 已部署的服务

- 管理页：https://auth.tokenx.dns.army/admin
- 客户支持：https://auth.tokenx.dns.army/support
- 健康检查：https://auth.tokenx.dns.army/health
- 访问入口：腾讯 EdgeOne Makers 免费项目 `tokenx-access-entry`，全球（不含中国大陆）区域；免费域名由 dynv6 提供。数据库和授权逻辑继续保留在原 Cloudflare Worker/D1。
- 原地址仍可用于旧客户端：https://tokenx-licenses.tokenx-access-5934.workers.dev
- Cloudflare Worker：`tokenx-licenses`
- D1 数据库：`tokenx-licenses`，主区域 APAC。
- 已在 Cloudflare 控制台确认当前 Workers 为 Free（$0），没有升级套餐或购买域名。
- 本机完整指南包含管理员口令、后台入口、操作步骤与排查说明；只需要保留这份指南作为日常入口。

## 打开后台并登录

1. 打开 [TokenX 管理后台](https://auth.tokenx.dns.army/admin)。
2. 在 **Administrator password** 中粘贴下面的口令，点击 **Sign in**。
3. 退出管理使用右上角 **Sign out**。刷新或关闭页面后需要重新登录。

管理员口令（仅管理员本人使用，不要发给普通用户）：

```text
{{ADMIN_PASSWORD}}
```

本机完整指南权限为 600，位于仓库 `docs/TokenX-Admin-Guide.md`。服务密钥的机器备份仍为 `~/.tokenx-admin/cloudflare-secrets.json`；日常登录无需打开它。

## 大陆访问入口（2026-10-01）

新入口已经部署并启用免费自动续签 HTTPS 证书。管理员口令、激活码、设备绑定、期限和数据库继续沿用原服务，无需重新发码。入口只是受限转发，不包含长期 GitHub Token、管理员口令或数据库副本。

当日大陆探针检查：广州电信、长沙联通、无锡移动均返回健康状态 200，耗时分别约 1.4、1.0、1.0 秒。这是本次抽测结果，不代表所有线路永久可用。完整临时自检已覆盖发码、激活、第二设备拒绝、续期、用量去重、停用和删除，临时记录已清理。

域名区 `tokenx.dns.army` 下保留两条解析：

- TXT：`edgeonereclaim.auth`，用于腾讯域名归属权验证。
- CNAME：`auth` → `auth.tokenx.dns.army.pages.dnsoe5.com.`，末尾的点表示完整域名。

不要把域名改成自己的电脑 IP，也不要删除腾讯归属权 TXT 或 CNAME。证书由 EdgeOne 自动申请、续签和部署。项目控制台：https://console.cloud.tencent.com/edgeone/makers/project/makers-2kccyarjztfk/index 。

macOS 2.1.9 和 Windows 2.1.10 已构建新入口，并允许原 Worker 地址下的安全会话在设备验证成功后迁移到新地址。最新应用分别位于 `dist/TokenX.app` 和 `dist/tokenx.exe`。请先自行退出旧 TokenX，再运行新版，继续使用原激活码。模型请求路径不变。macOS 只构建 App，Windows 只构建一个 EXE，不自动生成压缩包。

本次没有购买域名、套餐或服务器；使用免费平台与免费子域名，后续须保持在各自免费额度内。部署和验收细节见 `services/edgeone/README.md`。

## 上游 Token 配置与检查

### 多账号与用量（2026-10-03）

Admin Center 继续使用同一个腾讯访问入口、Cloudflare Worker 和 D1 数据库。现有客户端无需重新打包。

- 第一个账号继续使用 Secret `COPILOT_GITHUB_TOKEN`。添加账号时，在同一个 Worker 的 Settings → Variables and Secrets 新增 **Secret**，例如 `COPILOT_GITHUB_TOKEN_2`、`COPILOT_GITHUB_TOKEN_3`，各自填写对应的完整 GitHub Token，再保存部署。名称后缀只使用大写字母、数字或下划线；不要覆盖第一个 Secret，也不要将多个 Token 拼在一起。
- 回到 Admin Center 点 **Refresh usage**，新来源会自动登记到原数据库，并分配稳定的 A/B/C 编号。没有配置的模拟账号不会出现在正式后台。现有激活码继续绑定原来源。
- 账号名称旁的铅笔支持改名。Token 默认遮住，点眼睛查看、点复制图标复制完整原始 Token。只有登录的管理员能够按需读取；普通列表不返回原始 Token。退出后台会清空页面中的账号和 Token 内容。
- 发码时在 **Token source** 选择账号；用户列表前的编号与账号卡片对应。Replace 生成的新码仍继承原来源。本次没有自动轮换、负载分配或自动切换账号功能。
- 从 2026-10-28 起，已有激活码也可手动换来源：点用户的 **Total time** 或 **AI credits** 打开用量弹窗，在 Time / AI credits 标签左边的 A/B 下拉框中选择来源，选中后自动保存。原码、设备绑定、期限、限额和历史用量保留；已连接设备在下次授权刷新时使用新来源，断开后用原码重新连接可更快生效。不可用来源不能选，已 Replace 的旧码不能修改。详见[来源切换说明](../features/source-switching.md)。
- 账号卡片展示 GitHub `premium_interactions` 返回的 **AI credits 已用量、总额度和重置日期**。这是该 GitHub 账号的总消耗，包括其他途径的使用，不能当作单个激活码或 TokenX 独占的消耗。多个 Token 若属于同一账号，也不会因此产生独立额度。
- 页面打开且可见时每分钟刷新；服务端将成功或失败结果缓存至少一分钟。失败时保留上次成功数据及时间，显示读取失败状态；缺失数据不显示成 0，只有上游明确返回 unlimited 才显示 Unlimited。用量查询失败不影响授权服务。
- 下方 **Connected time** 仍为每个激活码的连接时长，和账号 AI credits 是不同指标。
- 用户名旁的铅笔支持编辑；只改显示名称，不改变激活码、所属账号、设备绑定或有效期。生成码后使用一行提示与 Copy code / Copy all，完整码继续保存在列表。Renew 固定纵向对齐，页面最大宽度维持 1280px。

管理命令复用现有受认证的 `/admin/api/upstream-check` 传输路径：`list-sources`、`source-usage`、`rename-source`、`reveal-source-token`；连接检查传 `sourceId`。用户名编辑使用 `/admin/api/licenses` 的 `rename-user` 操作。因此腾讯入口的固定回源、白名单和客户端协议保持兼容。

你已自行在 Cloudflare 控制台添加上游 Token。2026-09-28 线上检查已成功取得临时凭证，并读取到 29 个 OpenAI 模型。未读取当前 Kobashi 的 Token。以下步骤供以后更换 Token 时使用。

1. 打开 https://dash.cloudflare.com/ac5934faf7e2a183face03d7fdded39f/workers-and-pages
2. 选择 `tokenx-licenses`，进入 Settings → Variables and Secrets。
3. 添加一个 **Secret**，名称必须是 `COPILOT_GITHUB_TOKEN`，值填写你要给这些激活码使用的 GitHub Token。
4. 保存并部署这项设置。
5. 打开管理页，使用本机文件里的管理员口令登录，点击 **Check connection**。

没有设置该 Secret 时，验证服务和管理页可以运行，但激活不能得到模型凭证。健康接口的 `configured: false` 是预期状态。

检查连接成功只验证了临时凭证和模型目录，之后仍应在两台设备完成真实 TokenX 激活、拒绝共享、模型对话的验收。当前已做的线上设备证明/拒绝第二台设备测试使用部署自检码，已全部换码或停用，没有给真实用户发码。

## 日常发码

在管理页填写 **User note**（用户备注）和 **Quantity**（数量），点击 **Create codes**。可一次生成最多 100 个；网页会分成每批 10 个的小请求，避免免费 Worker 的单次 CPU 限制。

新生成的码会完整显示在 **Activation code** 列，点击旁边的复制图标即可复制；刷新和重新登录后仍可查看。刚生成的一批还可以使用 **Copy all** 一次复制。

旧版生成的码以前只有摘要，无法从摘要还原。如果列表显示 **Older code**：

- 你还保存着原码：点击 **Add code**，粘贴原码并选择 **Save code**。系统验证匹配后恢复完整显示，不修改有效期、状态或设备绑定。
- 原码已遗失：可手动 **Replace** 生成新码。此操作会作废旧码，需把新码重新发给用户；不会自动进行。

所有可回显的码在数据库中加密保存，只有管理员接口能够解密显示。用户只需在 TokenX 粘贴 `TX-` 开头的激活码并连接，不需要 GitHub 登录或发送设备码。

Windows 与 macOS 使用同一后台、同一种激活码，不需要另外创建 Windows 专用码。未激活的码会绑定首次成功激活的设备；已经在 Mac 上使用的码不能直接复制到 Windows，换机时使用 **Replace** 生成新码，再把新码交给用户。Windows 2.1.10 只需把 `tokenx.exe` 发给用户，双击后粘贴激活码即可；设备验证组件已内置，不需要另外发送或打开 key EXE。

**Disable**（停用）阻止后续验证和续期。**Replace**（换机换码）会永久将旧码标为已替换，并生成一个新码；旧码不能重新启用。正常退出、Disconnect、重启都不会释放原码的设备绑定。

列表可按 **Name · A–Z / Name · Z–A** 或 **Activated · newest / Activated · oldest** 排序。首次激活时间从本次上线开始记录；更早已绑定的记录没有可还原的首次激活时间，会排在无日期项中，提示也会明确说明。每条记录的 **Renew** 可以调整到期时间，使用 24 小时制；选 **No expiration** 则取消到期时间。垃圾桶图标会永久删除该条激活码记录，确认后该码立即失效且无法恢复；若只想暂时阻止验证，请用 **Disable**。

已经下发的临时 Copilot 凭证不能由 TokenX 单独撤销；上游有效期内仍存在被提取后使用的可能。此方案面向普通复制 code 的共享行为，不承诺抵抗客户端破解或远程转发。

## 使用时长（2026-10-01 上线）

### 每日限时与客户端 2.2.0（2026-10-07）

- 创建激活码时勾选 **Daily time limit**，设置小时、分钟及每天重置时间。所有周期使用北京时间 `Asia/Shanghai`，每个码可以不同。不勾选代表不限每日时长；原有激活码升级后保持不限时，不自动修改用户套餐。
- 点击列表 **Total time** 打开当日已用、剩余、累计，以及 7 天／30 天按日明细。**Edit limit** 修改现有码。上限修改不清空已用时长；重置时间修改在下次重置边界生效。过渡周期可能不足 24 小时，列表会保留各自起止时间。
- `Daily limit` 表示今日额度用尽，客户端保留激活连接并暂停 Codex，到设定时间恢复新额度。手动 Disable、已到期、已 Replace 都不会因此自动恢复。
- TokenX 2.2.0 显示当前激活码自己的当日用量。Codex 开关关闭、Disconnect 和正常退出都会停止计时。开关开启时包含空闲时间；重新连接、重启不能清空当天额度。
- 使用服务器时间和设备签名确认用量，本机时钟偏差不再用于拒绝新版用量报告。客户端用单调倒计时判断授权截止，并在额度耗尽时阻止新请求、停止进行中的转发。
- 限时授权每次最多约一分钟，正常结束会退回未使用部分。不限每日时长的新版客户端约五分钟报到一次，以减少免费资源消耗。强退、断电、失联来不及报告结束时，最多保留当次已授权的时间（限时约一分钟、不限时约五分钟），之后长时间离线不继续累计。给正在运行的不限时用户新增每日上限，最迟需等待其当前约五分钟的报告周期；限时用户的进一步修改会在短授权更新时生效。
- 新版按日明细从收到新版客户端报告开始记录。原有累计时长继续保留，过去没有分日记录的历史显示未知，不拆分或补造。旧版不限时客户端仍可使用和报累计时长；配置了每日上限的用户必须升级到 2.2.0 或兼容新版计时协议的客户端。
- 本次 macOS 发布为 `dist/TokenX.app`，不生成 ZIP。Windows 源码同步包含功能，但 Windows EXE 需要在 Windows 设备重新执行 `npm run build:win`；已有 2.1.12 EXE 不会因后台升级自动变为新版。

服务继续使用同一个腾讯入口、Cloudflare Worker 和 D1，未购买或升级套餐。限时功能增加了授权报告和数据库写入，应结合后台实际请求/写入量观察免费额度，不能把“100 名注册用户”直接等同于“100 人全天使用”容量。每次续报告约三次主表行变更，另有开始/结束、索引及授权写入：100 人每天各用 2 小时的限时模式约 43,200 次主表行变更；各用 8 小时约 172,800 次，不能保证落在 Free 每天 100,000 行写入额度内。未启用付费扩容。

安装 TokenX 2.1.6 后，每约 5 分钟上报一次“已连接且 Codex 开关开启”的状态。后台 **Connected time** 显示累计连接时长：不满一小时为 `45 min`，达到一小时后为 `01 hr 50 min`。紫点表示近期收到在线报告，灰点表示没有近期在线报告；**Last seen** 显示成功用量上报与授权验证中较新的时间，悬停可分别查看两者。Active 表示激活码已绑定设备，不等于当前在线；从未收到用量报告时保留 `—`，不根据验证时间估算累计时长。

Renew 弹窗的日期和时间框保持同高对齐。点击时间后直接输入 `18:45`，或输入 `1845` 后离开输入框，都会使用 24 小时格式。勾选 No expiration 时日期、时间一起禁用；取消勾选即可编辑。

暂停、Disconnect 或正常退出时会尽力补报结束；长时间断网、休眠或强制退出可能少记时间。此数值统计的是连接时长，不是模型 token 用量，开启后空闲也计时。旧版没有报到数据时显示 `—`，历史时长不能补算。管理员口令保持原值。

最新 macOS 应用位于 `dist/TokenX.app`，同时支持 Apple Silicon 和 Intel。请退出旧版后运行新版，继续使用原激活码；不要同时运行占用同一端口的两个客户端。旧压缩包和重复产物已从 dist 清理。

## 客户端模型验证与 Ultra（2.1.8）

TokenX 2.1.8 同步 Kobashi 2.1.6 的模型能力验证。首次没有缓存时，连接后先完成小型流式工具调用验证，再准备 Codex 模型列表，可能需要多等一会儿；检查是真实模型请求，会消耗少量上游用量。之后每次完整启动 Codex 重新检查，同一会话中的普通对话和列表读取复用结果，后台五分钟用量报到保持原有频率。

Ultra 只有在当前 Codex 原生版本明确支持该模型、且上游支持其对应 effort 时才显示。准备完成后请完整退出 Codex 再打开；只关窗口可能不会退出后台进程。新检查得到的选项在原生选择器下一次完整启动时读取。

模型能力按激活码身份隔离，缓存放在 `~/.tokenx/`，不读取管理员口令。此改动无需更新 Cloudflare。当前 macOS 2.1.9 App 与 Windows 2.1.10 EXE 均已包含这些功能。详细说明见 `docs/releases/codex-model-sync-2.1.8.md`。

## 英文界面速查

| 按钮或字段 | 用途 |
| --- | --- |
| Create codes | 生成激活码 |
| User note / Quantity | 用户备注 / 生成数量 |
| Expires on | 到期时间，留空为长期有效 |
| Copy icon / Copy all | 复制这一条 / 复制刚生成的整批 |
| Check connection | 检查上游连接和可用模型 |
| Refresh | 刷新列表 |
| Enable / Disable | 启用 / 停用 |
| Replace | 作废旧码，生成用于换机的新码 |
| Renew | 调整到期时间或设置为长期有效 |
| Delete icon | 永久删除该条激活码记录 |
| Add code | 补录旧版保存的完整原码 |
| Sort by | 按姓名或首次激活时间排序 |
| Connected time / Last seen | 累计连接时长 / 最近成功上报或验证时间 |
| Unused / Active | 尚未激活 / 已绑定设备 |
| Disabled / Expired / Replaced | 已停用 / 已到期 / 已换码 |

## 当前客户端状态

- macOS 和 Windows 源码均已接入该服务，原生设备凭据组件已编译和隔离测试。
- 设备凭据在 macOS 安全存储中，支持时优先使用 Secure Enclave；这台开发 Mac 的测试使用 Keychain 回退方案。
- 敏感会话在安全存储中；`~/.tokenx/session.json` 只保存桥接开关等非敏感偏好。
- 旧 `~/.kobashi/session.json` 不会被导入或自动上传。
- 当前 dist 保留最新 `TokenX.app`（2.1.9）和单文件 `tokenx.exe`（2.1.10），不含第二个 Windows EXE 或 ZIP。历史清理记录位于 `output/dist-cleanup-20261001.json`。
- macOS 发行包现为 2.1.9，包含 2.1.8 的模型验证、Ultra 和参数兼容，并加入新验证域名及旧会话迁移。该次 178 项测试通过，4 项 Windows 原生测试在 Mac 跳过；安装包双架构、签名、ZIP 和实际内置服务配置已核对。Windows 2.1.10 已重新构建并包含上述改动。构建记录见 `output/last-macos-build.json` 和 `output/last-windows-build.json`。
- Windows 2.1.7 使用 CNG 不可导出的 P-256 设备密钥，优先 TPM，没有兼容 TPM 时回退到系统软件密钥存储；TPM 临时不可用不会自动降级。敏感会话使用当前 Windows 用户的 DPAPI 加密，位于 `%LOCALAPPDATA%/TokenX/identity/v1/`，不写入普通偏好文件或安装包。2026-10-01 本机实测使用 TPM；原生设备证明已通过内存 Worker 联测。
- Windows 面向 Windows 10/11 x64。2.1.10 构建只输出 `dist/tokenx.exe`；原生设备组件内嵌在主程序中，由应用自动准备到本机用户缓存并校验，用户不需要管理另一个 EXE。移动或升级应用目录不改变同一 Windows 用户的设备身份。未做 Authenticode 签名。

## 开发和后续部署

仓库已于 2026-10-01 瘦身：约 923 MB → 108 MB，清理了开发依赖、旧 App/ZIP 备份和 Windows 临时构建的二进制产物；最新 `dist/TokenX.app`、源码快照、锁文件和本指南保留。已部署的腾讯/Cloudflare 服务和正在运行的桌面 App 不受影响。

构建依赖现由脚本自动安装到每台电脑的系统临时目录 `tokenx-tool-dependencies/`，不再放入 OneDrive 仓库。**不要再先执行 `npm ci`**；直接运行构建命令即可。相同锁定版本会复用本机缓存，系统清理临时目录后下次自动重装。首次安装需要联网，Mac 与 Windows 各自安装对应平台依赖，不互相同步。

仅准备依赖可执行 `npm run tools:prepare`；查看目录可执行 `npm run tools:path`。Cloudflare 对应命令为 `npm --prefix services/cloudflare run tools:prepare` 和 `npm --prefix services/cloudflare run tools:path`。依赖安装使用临时目录中的 npm 缓存与固定锁文件，不修改系统 npm 配置。需要自定义本机位置时使用 `TOKENX_DEPENDENCY_ROOT`，脚本会拒绝位于仓库或 OneDrive 的路径。

Windows 构建中间文件也位于系统临时目录，成功发布 EXE 后自动清理；`--no-publish` 试构建保留临时产物以便检查。最终 App/EXE 仍在 dist；源码、锁文件和少量构建记录仍保留在仓库。

macOS App 约 101 MB，Windows 单 EXE 约 58 MB，源码、文档和资料约 6 MB。若将来只同步源码，可以把发行文件存放到 OneDrive 之外；目前按约定仍在 dist 保留当前版本。

需要 Node.js 24 运行包含 SQLite 模拟器的开发测试。Windows 发行包内置 Node.js 22，终端用户不需要另行安装 Node.js。

```sh
npm test
npm run build:device
npm run test:device
npm --prefix services/cloudflare run tools:prepare
npm --prefix services/cloudflare run deploy
```

- `build:device` 按当前系统编译设备凭据辅助程序，不生成 .app 或 zip。
- `test:device` 使用独立临时钥匙串或 Windows CNG/DPAPI 项目并清理，只验证测试凭据。
- Windows 构建：直接 `npm run build:win`。脚本在本机临时目录自动准备工具，将原生 helper 编译并嵌入主 EXE，在只有一个 EXE 的独立目录完成 TPM 签名与 DPAPI 会话自检，通过后只发布 `tokenx.exe` 到 dist，不生成 ZIP。哈希与构建记录写入 `output/last-windows-build.json`。只包含白名单源码和公开资产，不包含本机管理员指南或服务密钥。
- macOS 构建：`npm run build:mac`，只生成 `dist/TokenX.app`。
- `services/cloudflare/wrangler.jsonc` 已绑定实际账户和数据库；`0003_first_activation_time.sql` 添加首次激活时间，用于列表排序。
- `0004_connected_usage.sql` 已应用，保存每个码的累计连接秒数和最近时长报到；5 分钟版增加报到请求和数据库写入，免费额度按账户共享，参见 `docs/features/connected-usage.md`。
- `assets/service-config.json` 保存公开的验证地址，不包含任何密钥。
- 初次服务密钥配置使用 `python3 scripts/provision-cloudflare-secrets.py`。它通过标准输入上传已有本机备份中的三个服务密钥，不读取 GitHub Token。已有部署不要随意删除本机备份后重新生成密钥，否则旧激活码摘要、会话和凭证缓存会失效。
- 在需要系统代理的网络下，Wrangler 可设置本机代理环境变量；不要把代理凭证写入仓库。

## 验证记录与限制

- Node.js 回归及服务端/客户端联测：覆盖发码、单设备绑定、并发激活、挑战重放、停用、过期、换码、临时断网、敏感会话保存和 Codex 配置还原。
- macOS 原生组件：测试身份在进程间保持一致、签名可验证、会话安全读写与删除。
- Windows 原生组件：TPM 密钥在进程间保持一致、私钥导出被拒绝、ECDSA/SHA-256 签名可验证、DPAPI 会话安全替换及篡改拒绝、Disconnect 保留设备身份。两个临时身份与内存 Worker 联测覆盖发码、激活、重启续期、用量、拒绝复制会话、停用及换码；不是两台实体 Windows 电脑的联网验收。
- 2026-10-01 审核另修复了后台 Replace 接口中 `expiresAt: null` 无法取消旧到期日的问题，已通过回归测试。此服务端修复已随 2026-10-08 Worker 版本部署；现有线上服务继续兼容 Windows 设备证明。
- 线上：健康接口、管理员鉴权、发码、设备证明和绑定、第二台设备拒绝、换码后旧码不可恢复。
- D1 实测挑战插入计 3 行写入、删除计 1 行写入；加两次 license 更新，常规验证预算约 6 行写入。上游缓存刷新、管理操作、过期挑战清理和重试额外计入。
- 100 人全天每 15 分钟验证的基础估计约 19,200 次 Worker 请求、57,600 行 D1 写入/日。并非无条件容量保证；尚未进行带真实上游的 100 人持续运行压测。
- 真实上游凭证交换和模型目录读取已通过。真实模型对话、跨两台物理设备验收，以及升级/重装后的钥匙串行为，仍需继续验证。

## Codex 的 Cloudflare 工具

官方 Cloudflare 技能已安装到 `~/.codex/skills/`。五个 MCP 条目已添加到 `~/.codex/config.toml`，原有设置已备份并核对保留。公共文档 MCP 不需要登录，其余 MCP 首次使用可能要求独立 OAuth 授权。

Wrangler 已登录并完成本次部署。MCP 的单独 OAuth 授权曾超时；这不会影响已经部署的验证服务。需要时可重新运行 `codex mcp login cloudflare`。新工具在后续会话加载，无需为本次部署重启当前会话。


## 客户支持中心（2026-10-08 已上线）

客户支持中心已发布到现有腾讯 EdgeOne 入口与 Cloudflare Worker，生产 D1 的 `0007_support.sql` 迁移已应用。EdgeOne 部署为 `dptbo3drw29a`，Worker 版本 `633c76e1-10df-410a-adf5-af6c7b466db0` 已接收 100% 正式流量；正式入口与 API 自检通过，临时测试记录已清理。本次无需更新 TokenX 客户端。发布记录：`output/support-release-20261008.json`。

客户入口为 https://auth.tokenx.dns.army/support，使用原激活码登录，无需重新发码。客户只看到自己的完整 Token Code，保持单行并可点击右侧图标复制；窄屏下仅激活码区域可横向滚动，客户备注名仅管理员可见。网页登录不绑定设备、不开始模型计时；停用或过期客户仍可求助，删除或 Replace 后旧码会话失效。

Admin Center 登录一次后点击顶部 Support，可回复问题和审批重置时间。批准不改额度、不解除 Disable、不清今日用量，在下一次原定重置边界生效。支持中英文；退出清除页面会话，已发送消息留在现有 D1。没有新增云服务或外部通知。
