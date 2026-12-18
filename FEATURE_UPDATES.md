# TokenX 功能更新

## 2026-12-18 · EdgeOne 免费额度耗尽后的 Cloud Function 保底入口

- EdgeOne Makers 免费版的 300 万次 Edge Function 调用或 300 万毫秒 CPU 月度额度耗尽，`auth.tokenx.dns.army` 和默认域名统一返回 429。底层 Cloudflare Worker、D1、用户和额度数据始终正常。
- 同一腾讯项目改用独立的 Cloud Function 免费额度，域名、客户端配置、激活码和协议均未改变。最终生产部署 `dpl1d6xiolvv` 已通过 health、更新清单、未认证边界、真实临时激活、续期和时长心跳检查；临时用户及相关数据已删除。
- Cloud Function 不执行原 Edge Function 的安装包分片流，固定的 `/downloads/*` 地址改为 307 跳转到对应 GitHub Release。客户端继续验证签名、文件长度和 SHA-256。
- 客户端 UI 暂不修改。EdgeOne 在 Cloud Function 前把 `/v1/inbox`、`/support*` 和 `/admin/api/support*` 直接重定向到静态退役响应。旧客户端仍会发起 Inbox 请求，但这些请求不再执行 Cloud Function，也不再访问 D1。历史工单和消息表保留以便回滚。
- 这是临时保底方案。免费 Cloud Function 每周期只有 100 万次调用，仍需继续降低客户端高频验证或升级套餐。浏览器 Admin/Support 在 Cloud Function 内部 Origin 处理上仍有兼容问题，管理员暂用 Cloudflare Worker 直连入口。

## 2026-12-17 · Inbox 轮询 D1 写入优化（生产）

- 生产分析显示，客户端每分钟一次的签名 Inbox `list` 轮询在过去 24 小时产生 25,972 rows written，约占 D1 总写入的 41.5%。轮询本身只读取消息，却为持久限流更新数据行和索引行。
- `list` 现在继续校验 session、设备签名、绑定版本和消息归属，但不写 `support_rate_limits`。真正修改已读状态的 `read` 继续使用跨 Worker 的持久限流。消息检查频率和客户端协议均未改变，用户无需更新应用。
- 连续 125 次列表轮询保持 Inbox 限流记录为零；连续 120 次已读确认通过，第 121 次仍返回 429。通用 Worker 211 项通过、2 项跳过；生产超集 272 项通过、2 项跳过；完整生产 bundle 175 项通过、2 项跳过。
- 生产版本 `6c4494c6-0996-4641-bd00-663f272b18f0` 接收 100% 流量，回滚点为 `999e170f-b8d1-4b84-a0be-5ed692f7fd02`。保留 21 个用户 ID、12 个绑定、Record、full-admin、limited-admin、Admin 资源和全部数据库数据。无 migration，无回滚。

## 2026-12-17 · 3.2.6 授权恢复、Codex 上传与 Windows 10 显示

- **正式版**。[GitHub v3.2.6](https://github.com/xjin6/tokenx/releases/tag/v3.2.6) 来自 `8cc4560`，四份成品位于 `dist/3.2.6/`，使用相同的 289 个构建输入。[双平台原生构建和一致性检查](https://github.com/xjin6/tokenx/actions/runs/50010787848) 均通过。Windows x64 正式包使用 Windows 原生构建，ZIP 内的 EXE 与独立 EXE 相同。两个 Mac 包在本地 Apple Silicon 上通过运行、解压及签名检查。Intel 只核验架构。已安装 3.2.6 试用版的设备不会收到同版本提示，可手动下载正式包。
- **授权与计时**。旧版会在请求开始前用过期的计时授权取消正在恢复的心跳。隔离测试中，计时到期后把验证延迟 500 毫秒即可重现 `502 operation_cancelled`，没有请求发往模型。现在运行中的计时通过签名心跳恢复，后台的账户续期、活动上报、用量同步各自计时。请求仍须通过服务、模型与额度校验，撤权和超过有效时间仍会中止请求。单次取消不再使其他请求进入退避。没有变化的空 Credit 队列不再反复写盘，未确认批次和上次未写成功的状态仍会重试。
- **Codex 上传**。和 Kobashi 一样使用内存请求体，避免提前单独发出请求头。明确的请求正文读取超时只允许一次新连接重试。只有相同服务会话、相同接口已经成功接收压缩请求，才会在接下来五分钟内对至少 256 KiB 的正文优先尝试压缩。重试重新核对权限，不改本地对话。详见[上传恢复与本地诊断](docs/features/payload-size-recovery.md)。
- **Win10 闪动**。Windows 10 使用静态状态点和即时悬停、开关反馈。停止每 50 毫秒触发的动画刷新，更新用量文字时保持控件可见，只重画进度条自身。Windows 11 保留动画。Win10 实机效果待确认。

## 2026-12-17 · 3.2.5 客户端对齐与 Windows 修复

对照 Kobashi 3.1.3 `51af0bf` 至 3.2.5 `bcb7bf8`，采用 3.2.3 回退后保留的 Codex 配置写入和恢复方式。TokenX 延续激活码、设备身份、协议 4、五项服务权限、共享时长和 Credit、消息与签名更新。

[GitHub 正式版](https://github.com/xjin6/tokenx/releases/tag/v3.2.5) 来自 `1ba83e8`。Mac 的 Apple Silicon 包、通用包和 Windows x64 安装包使用同一份 287 文件源码快照。Windows ZIP 只包含与独立版完全一致的 EXE。已回下载全部四个文件并核对 SHA-256。

腾讯部署 `dpsp7m1vg4if` 保留旧下载和授权转发。已从正式域名完整下载 [Mac 通用包](https://auth.tokenx.dns.army/downloads/TokenX-3.2.5-mac.zip) 和 [Windows EXE](https://auth.tokenx.dns.army/downloads/TokenX-3.2.5-windows.exe)，核实与本地成品一致后发布签名更新清单。用线上清单检查，2.5.0、3.1.1、3.1.3 可发现更新，3.2.5 显示已是最新版本。后台页面与脚本哈希保持不变。

- **五项服务与模型目录**。各服务可独立准备、取消、重试和恢复。同一账号合并并发的模型目录刷新，逐项核验权限。短暂续期故障保留已有目录，同一来源续期不会重新启动正常服务。新模型只使用匹配自身标识的原生模板，避免继承旧模型的指令和能力。更新 Windows Store 与独立 Codex CLI 的版本识别。
- **应用兼容性**。WorkBuddy 国内版和国际版可分别升级，按安装身份、实际运行版本与模型文件结构判断兼容性，保护用户修改和中断恢复。同步 Claude Code/Desktop、Grok Build、Antigravity 与 Gemini CLI 的配置、搜索和协议更新，处理分段工具名、流末尾用量及请求内重复 PDF。Claude CLI 写入前复核外部修改。
- **图 1，HTTP 502**。本地 TokenX 已响应，转发时连接 `127.0.0.1:7897` 被拒绝。仅当用户指定的无认证本机代理明确拒绝 TCP 建连，且尚未发送应用数据时，允许尝试一次直接 TLS 连接。保留系统代理策略、PAC、认证和证书校验，不改系统设置。
- **图 2 和图 3，设备验证暂停**。区分设备存储忙、锁定、拒绝访问、会话无法解密和辅助程序不可用。Windows 辅助程序改用无控制台的 UTF-8 管道，丢失的缓存可从校验过的内嵌副本恢复。暂时失败按原设备身份和原上报批次重试，读取失败不会重建设备。截图无法确定具体的系统错误。
- **图 4，HTTP 408**。上游明确报告读取请求体超时时，Codex Responses 可在重新校验权限后尝试一次更小的无损 gzip 请求，与 413 共用压缩重试次数。普通超时、中断流、暂停和撤权不触发重发。隔离测试验证恢复成功只计一次，失败不计费。详见[请求体恢复说明](docs/features/payload-size-recovery.md)。
- **Windows 10 界面**。两秒轮询只比较可见状态。时间戳变化不触发整窗刷新，用量、进度条和状态点按区域更新。修正 Codex 与 Claude 开关的动画索引，减少背景擦除和弹窗控件重建。
- **构建与验证**。默认成品目录为 `dist/<version>/`。本机 Go 竞态检测 1,225 个测试及子测试通过、4 项跳过。Node 兼容测试 929 项通过、17 项跳过，双平台构建校验测试 2 项通过，Cocoa 81 项检查通过。[Windows 原生构建](https://github.com/xjin6/tokenx/actions/runs/49845024831/job/153588544089) 已重新编译 C# 组件，通过核心测试、WinRT PDF 处理和 EXE 自检。Mac 通用包在 Apple Silicon 上运行过，Intel 只检查架构。仍需在反馈闪动的 Win10 电脑上观察实际显示及设备验证。详见[原生客户端说明](docs/features/native-client.md)。

## 2026-12-14 · 3.1.3 源码对齐，未发布

基线是 Kobashi 3.1.1 `a623c79` 到 3.1.3 `51af0bf`，包含 3.1.2 的双版本 WorkBuddy 与 Grok Build 更新。TokenX 的客户端版本号更新为 3.1.3，沿用五项服务、协议 4、设备身份、时长与 Credit、消息和签名更新。服务端和在线更新清单未改动。

- **附件和工具调用（KB-005/006/007/014/015）**。Claude、Grok、Antigravity、Gemini CLI 与 WorkBuddy 在可接收原文件的接口保留内联文档。视觉 Chat 路径用系统解码器按页渲染 PDF，扫描件和图表一起传入。支持工具返回附件、并行调用、函数名往返、推理签名及大整数精度。Claude Desktop 切换到外部配置后，重启、刷新与恢复都会保留用户的选择。
- **WorkBuddy（KB-015）**。国内版和国际版共用原服务开关与授权。自动配置限定已核实的 5.12.3，Windows 支持自定义安装盘。两套个人配置独立上锁，v3 日志保留加密密钥、既有模型和外部修改，跨文件失败时回滚。自动标题请求指定不支持的 `none` 时按该模型最低推理档处理，其他不支持的档位仍报错。
- **Grok 和 Gemini（KB-007/008/014）**。Windows 和 Mac 的 Grok Build 都使用独立配置，Mac 优先原生 Grok.app。独立 Gemini CLI 0.73.0 复用 Antigravity 的 GenAI 网关，文件读取和带引用搜索沿用同一授权，搜索只发查询词。Grok 流式 Chat 保留现有选项并请求实际用量。
- **连接与权限（KB-001/002）**。目录刷新对 408、5xx 和中断响应最多尝试三次，同账号故障短暂合并。队列可取消，权限拒绝和过期目录不会授权推理。Windows 激活、续期和推理按目标地址识别 PAC、WPAD、静态代理和系统排除项。保持 TokenX 激活码流程，不增加 GitHub 登录入口。
- **原生界面（KB-008/009/010/013）**。Mac 和 Windows 采用不透明紧凑五行，去掉副标题与像素页脚。TokenX 保留用量、到期、Disconnect、消息与更新，内容区由 400×668 调整至 400×550。启动仅对已授权且实际运行的服务可用，失败在原行反馈。About 显示 TokenX 项目信息。构建器使用三段稳定版本号，并将 PDF 解码器纳入架构、签名与解压权限检查。
- **验证范围**。本机完整 Go 竞态检查 1,001 个测试及子测试通过，4 项跳过。Node 兼容测试 929 项通过、17 项跳过。Mac 端 68 项 Cocoa 检查和六种界面状态的渲染比对通过。Mac 与 Windows x64 的 vet、Windows x64 交叉编译、Intel Mac 界面及 PDF 解码器类型检查均通过。隔离 Codex、已安装 Grok Build 的配置解析器和另行运行的官方 Gemini CLI 合同验证通过。使用本地模拟模型与内存 Worker，未消费真实用户额度。Windows GUI、WinRT、注册表与 PAC 实机行为，Antigravity 官方 CLI 和真实桌面对话仍未验收。详见[原生客户端说明](docs/features/native-client.md)。

## 2026-12-09 · 3.1.1 WorkBuddy 与长图片会话恢复

- **基准**：对照 Kobashi 3.1.1（发布代码 `f4e328f`，文档 `a623c79`），完整移植 WorkBuddy 核心、配置所有权、Responses/Neon façade、友好模型别名与 Mac/Windows 启动行为。TokenX 的激活设备身份、共享时长/Credit、消息和签名更新机制保留。
- **WorkBuddy（KB-015）**：新增独立 18926 网关和第五项原生服务开关、图标启动、Mac 状态菜单/Windows 托盘控制。只在个人 models.json 中增删自有模型，不读取或替换个人登录、对话、插件、MCP、Remote Host 或工作区。配置只含随机 loopback key，不含上游 GitHub 凭证。
- **服务权限**：协议 4 和迁移 0028 新增独立 WorkBuddy grant，旧账号默认关闭；旧协议 1/2/3 形状与旧 Admin 编辑保持兼容。已有协议 4 会话不降级。请求与 Gemini/Neon 转换共用现有账号额度，以实际模型计量；撤权/来源变化会取消在途请求。
- **413（KB-003）**：完整临时出站 Responses JSON 超过 28 MiB 或 64 个图片槽位时，按最旧优先替换图片为说明，优先保留新图片。工具输出图片和图片生成结果一同处理；文字、调用 ID、推理密文、未知字段与精确数字保留。不改 Codex 本地会话，可在原 chat 继续。全部图片处理后仍超限则返回标准 413，不无限重试。现有 128 MiB 入站保护、gzip/历史图片恢复、逐次授权及成功单次计费保留。
- **UI**：保持 TokenX 的紧凑共用卡片、用量、到期、消息/更新入口和底部像素动画，第五行使窗口变为 400×668；WorkBuddy 彩色图标与一像素边框、hover glow 和模板菜单图标同步适配 Cocoa/Win32。
- **验证与交付**：隔离真实 Worker 联测验证四种 WorkBuddy wire、390 credits 精确记账、失败请求不计费、部分已输出但无 usage 的中断流保留 unpriced 收据。完整生产回归包括 Record/limited-admin 与来源计费单调保护。构建及在线发布的最终结果见 `docs/releases/native-3.1.1.md`。
- **已发布**：3.1.1 Mac Apple Silicon、Mac Universal 更新包与 Windows x64 同为 `6fd7fe7` 的 218 项源文件快照。Windows 原生 CI/自检和 Mac 本机签名、自检、旧/新更新器解包通过；腾讯下载实际哈希与签名 feed 已确认。生产 Worker `463fc86d-39be-4295-9f51-482211436764` 保留 20 个现有账号、11 个绑定与 15 个生产扩展模块；89 项上线检查通过，无回滚。用户可从客户端更新入口安装，现有码不必重发。

## 2026-12-08 · GitHub Usage 故障保护与 AI credits 分摊恢复（生产）

- GitHub Usage 页面短暂显示 `Usage information is temporarily unavailable`，内部接口却在同一 `2027-01-01` 账期把来源 A 从 674,600 返回为 `0 / Unlimited`。旧生产对账把这个假快照当作真实回退，于 19:10 将逐用户、逐日实际分摊全部减为 0；原始模型/token 计价、请求数和 `license_credit_totals/days` 未丢失。
- 上游恢复后，旧算法只剩两条 pending 权重，把约 67.8 万 credits 错分给标哥和 Ziqi Yi。修复版在 `unlimited=true` 时拒绝对账，并禁止同一 `reset_date` 内累计来源计数下降，保留最后可信来源快照和全部分摊。
- 从修复前完整生产 D1 导出验证恢复 SQL，再按整个当前账期的原始计价、已计价请求和未计价请求权重重建来源 A。恢复时上游与逐用户合计均为 678,926 credits：19 个用户全部非负且有独立分摊，120 条逐日记录合计完全一致，pending 权重清零后只接收新增量。
- Admin 的 **Refresh usage** 完成来源刷新和对账后会自动重新加载 Activation codes，避免列表继续显示刷新前的 0。相关 Admin 回归 38 项、对账故障隔离测试 3 项通过。
- 生产 Worker `ca892efb-c490-4344-806a-6e22af609b41` 已接收 100% 流量，保留 ASSETS、D1、7 个 Secrets、2 个公开变量、Record、limited-admin、来源分摊、Support、Antigravity 和现有 Admin 图标。健康、Admin、Admin JS、图标及 Support 均返回 200。一次缺失 ASSETS 的候选在探针发现后立即回滚，未执行数据库恢复。

## 2026-12-07 · 图标亮度、图片超限恢复与设备存储忙碌（已打包）

- **Antigravity 图标**：TokenX 与 Kobashi 的原始 PNG 字节相同。Windows 启动图标映射漏掉 Antigravity，导致即使已授权也按不可用服务叠加 49% 透明度。补全映射；明暗主题、已启用/暂停状态使用原图透明度，真正无权限仍变暗并禁用。原生像素回归能重现修复前的错误并验证修复；Cocoa 现有通用映射正确。
- **图片超限恢复**：明确区分请求字节过大与图片张数超限，识别 400/403/413/422 中的明确错误，不改写普通权限、策略或单张图片无效错误。字节超限先做一次无损 gzip；必要时对当前发送副本做一次历史图片缩减，已知上限仅省略最早的超额图片，未知上限/持续字节超限省略可安全识别的旧图。当前用户轮次及后续工具图片、全部文字、工具调用/文字结果和调用 ID 保留；原聊天与图片不写回、不删除。旧图位置有明确遗漏说明，这不是模型语义摘要，仍需旧图细节时要重新提供。恢复后的下一轮仍能添加新图。
- **图片恢复边界**：不硬编码 50 张、不使用模型目录中不适用于当前 Responses 的 `max_prompt_images: 1`。若本轮新图自身超限、历史在服务器端或轮次边界无法可靠判断，则不擅自删图。128 MiB 本地内存保护保留；已开始的响应流、网络失败与 5xx 不自动重放。检查了 Codex `0.174.0-alpha.17` 的公开源码，简单改成 `context_length_exceeded` 不会自动重放当前失败轮次，因此没有冒充原生 compact。
- **重试与计量**：gzip 与旧图缩减各最多一次，预算跨鉴权/参数兼容重试共享；每次重发重新检查服务权限与来源身份。旧 `/responses/compact` 也支持恢复并明确经过推理授权和用量观察。隔离 Worker 联测验证拒绝响应零计费、成功响应仅计一次、撤权/来源变化阻止重发。诊断只增加省略图片数量，不记录图片、文字、工具内容或任意错误正文。
- **`device_store_locked`**：原生 helper 调用在进程内排队，Windows 将短暂 TPM/CNG/mutex 忙碌与真实锁定分开，macOS 保留并分类 securityd/签名错误。仅明确 `device_store_busy` 以 100/300/900ms 间隔最多重试三次，含首次最多四次，共用 20 秒截止时间并尊重取消。真正锁定、丢失、权限拒绝或未知失败继续阻断；不重建设备身份、不清激活会话。界面分别提示忙碌稍后重试与解锁系统安全存储，避免误导重新绑定。
- **验证**：完整 `go test -race ./... -count=1`、`go vet ./...` 与 `git diff --check` 通过；设备适配器/C# 错误分类 6 项 Node 回归通过。新增测试覆盖明暗主题像素、并发签名、忙碌/真正锁定、取消、图片恢复及后续新图、gzip 不支持、错误正文过大、权限优先、共享重试预算和 7 项授权/计量集成场景。均使用合成状态、临时 helper 和模拟模型/隔离 Worker。真实用户那次失败尚未现场复现，macOS helper 未在 Mac 执行，未验证真实 TPM/Keychain 的暂时故障。
- **交付状态**：Apple Silicon 与 Windows x64 已在各自原生平台从同一提交构建，201 个构建源文件逐项与 Git 对齐；两个成品自检、Mac 签名/架构/权限/解压、Windows PE/资源及现有更新器 ZIP 策略均通过。`dist/3.1.0` 已覆盖为本轮成品，不保留上一版安装包。运行中的旧 Windows 映像未被停止，锁定的旧映像已移到系统临时目录，进程正常退出后即可删除，不作为发行包保留。未部署服务器或更新公开 feed。详见 [图片恢复](docs/features/payload-size-recovery.md) 与 [原生客户端](docs/features/native-client.md)。

## 2026-12-07 · 后台四服务图标与间距校准

- Admin 的 Antigravity 服务标记改为内嵌仓库原始多色 PNG，保留黄、红、绿、蓝、紫的品牌渐变；禁用态继续使用原有灰度和透明度。
- Codex PNG 的有效图形仅占画布约 75%，因此用 1.3 倍居中视觉缩放补偿透明留白，不改变 checkbox 或文字布局宽度。
- 创建激活码和用户详情共用的四服务列间距在宽屏由 12px 调至 18px；平板与手机两列布局分别使用 16px、12px，并增加手机行距。1280、930、420px 离线预览均无横向溢出。
- 只修改 Admin HTML/CSS，不改变服务授权、计量、数据库或客户端。相关 Admin 回归 44 项通过。生产以完整版本为基线选择性发布 `def7513d-cf88-49df-b369-a4dc1c585662`，100% 流量；业务 Worker 和 `admin.js` 字节不变，Record、limited-admin、来源额度分摊、全部运维设置及 19 个账号均保留。

## 2026-12-07 · 3.1.0 四服务原生对齐

- **基准**：逐项对齐 Kobashi 3.1.0，源码 `be08fc1`（发布代码 `308bba1`），以上一同步点 `500c27e` 为三方合并基线。Codex、Claude、Grok 的既有模型目录、窗口/effort、启动顺序、流式协议、配置恢复和 TokenX 专属升级修复继续保留。
- **Antigravity（KB-014）**：移植完整独立托管 profile、动态 Gemini 目录、默认 GenAI 与显式 Chat 兼容、工具名双向别名、根对象 schema 修复、工具图片/thought signature 往返、带引用的 hosted Web Search、两个平台的 Desktop 启动与窗口复用。默认个人 Google profile 不被接管，模型档位来自上游。
- **退出与诊断（KB-004/012）**：图片 MCP 绑定当前 bridge PID，主进程退出后自行取消等待和在途请求；语义 ownership 标记兼容被 TOML formatter 移除注释的精确旧配置。Windows GUI 的无效 stderr 不再阻止私有日志落盘。
- **原生 UI（KB-009/013）**：保留 TokenX 非原生参考的紧凑共用卡片、字体/色彩/间距和激活/额度/消息/更新入口，增加第四行 Antigravity，内容区由 400×576 扩为 400×622。同步 Cocoa 与 Win32；移植 Windows 文字重绘、主题缓存、DPI 图标和四项托盘控制，状态菜单使用空心 Codex 专用图标与 Grok 光学尺寸。TokenX 品牌素材继续独立。
- **授权与账单**：新增 service protocol 3、独立 Antigravity grant 和迁移 0027（生产的 0026 已用于来源额度分摊）。旧码默认关闭，旧 Admin 省略字段保留权限；旧客户端仍使用 v1/v2 原有形状。原生主请求与搜索 helper 统一经过 TokenX 授权、限额及实际模型计量。Google Gemini 费率来自当前 GitHub 官方价目表，保留 vendor 隔离和未知价格保护。
- **构建**：默认交付 Apple Silicon 与 Windows x64；Intel/Universal 的显式构建入口仅保留现有更新器兼容用途。本次两个新包使用相同源码提交，由平台原生工具链构建；不把旧 Universal 包发布为这次 ARM 包。
- **生产发布**：授权完成后，已从当前线上版本选择性合并并发布 `c1ff094a-939e-4865-921a-4644f0231221`，100% 流量，迁移 0027 已应用。保留 Record、limited-admin、来源实际额度分摊及全部 11 个绑定；169 项隔离生产回归和 63 项线上验证通过，临时测试码已清理，原 19 个账号的码、绑定、权限及配置保持不变。现有码 Antigravity 默认关闭，管理员可单独开启。客户端更新清单未变。当前通用源码仍须与生产扩展增量合并后部署，不能整体覆盖。详细成品及验证状态见 `docs/releases/native-3.1.0.md`。

## 2026-12-07 · Claude / Grok 原生升级复核（源码修复，尚未重打包）

- **已包含的上游修复**：Claude 两处 effort 字段兼容、`behavesAs/maxEffort`、`xhigh/max`、首次启动前完整模型目录、1M 与实际输入预算；Grok 逐模型窗口/effort 更新、已确认窗口刷新、SSE 首包等，与 Kobashi 3.0.0 后续修复保持一致。
- **Claude Desktop 身份**：修正机械迁移遗留的 profile UUID，继续使用旧 TokenX 的稳定 UUID。旧 JS 创建的动态端口配置能在原 profile 下升级，首次启用就获得完整 effort 元数据；不会接管 Kobashi 的独立 profile。
- **Claude 配置所有权**：CLI 延续 `claude-code-state.json`、原随机 gateway key 与 `CLAUDE_CONFIG_DIR`，先恢复仍由旧 TokenX 管理的动态端口，再建立原生配置，避免退出时恢复失效端口。Desktop 按 `expected/previousExpected` 仅恢复仍归自身管理的字段，保留用户运行期间的模型、地址和凭证修改。原生 CLI 与 Desktop 均验证同一个本地 gateway key。
- **Grok 升级**：识别旧 TokenX 使用的精确 `127.0.0.1` 动态端口路由，同时保留完整 profile 身份校验。旧偏好文件没有 `grokRevision` 时从原文件产生稳定 revision，避免独立网关轮询时反复取消未变化的请求。
- **验证**：完整 `go test -race ./...`、`go vet ./...` 通过，102 项 Claude/Grok JS 回归全部通过，Windows bridge 测试交叉编译通过。新增测试使用实际旧 JS 创建 CLI/Desktop 配置，并覆盖升级、effort、手动切换、异常中断恢复和拒绝外部 profile；未操作真实安装的客户端或设置。
- **交付状态**：以上是上一轮原生构建后的源码增量。桌面 `TokenX-native-review` 中此前四个包尚未包含本轮修复；正式测试/分发前需要重新构建。本轮没有改服务器、发码、数据库或线上更新清单，也没有自动重打包。

## 2026-12-07 · 3.0.0 原生客户端迁移（本地源码）

- **基准**：Kobashi `500c27e` / `d323696` 的 3.0.0 Go 核心、Cocoa 和 Win32 实现，逐项保留 Codex 动态模型验证、Fast、图片 MCP、Claude Code/Desktop、WebSearch、Grok profile 和配置恢复行为。已有 JavaScript 保留为 TokenX 2.5.0 行为参考；原生安装包不携带 Node/V8、HTML 或浏览器引擎。
- **TokenX 专属授权**：新增 `internal/license`，仍使用当前服务地址、P-256 设备签名、平台 secure session、`tokenx-usage-v2` / `tokenx-ai-credits-v1`。保留现有激活码、设备身份、每日时长和总 Credit 限制、服务权限、来源范围、迟到报告及持久重试队列。客户端不保存或接受上游 GitHub 原始 token；服务器、发码、数据库及线上部署未改动。
- **原生界面**：保持 `assets/ui.html` 的深色布局与 400×576 尺寸、三服务共用卡片、用量和到期日期、Connect/Disconnect 对齐、底部像素动画、消息/更新入口。macOS 使用原生 Cocoa，Windows 使用 Win32/GDI 并保持 DPI/小屏适配。Mac 状态菜单有 TokenX template 图标、三个服务开关、Show/Quit、About；关闭窗口继续后台运行，正常 Quit 恢复受管理配置。
- **升级连续性**：平台 helper 的密钥/会话命名空间保持不变；会话偏好和 `~/.tokenx/ai-usage` 队列可沿用。Claude 桥接别名保持 `claude-sonnet-tx-*`，Codex 兼容 provider 来自既有服务器授权。消息与更新移植到 `internal/communications`，仍校验原签名清单、下载哈希和安装目标，支持失败回滚。
- **TokenX 大请求修复保留**：原有 128 MiB 本地限制、incoming gzip、仅在明确 HTTP 413 后进行一次无损 gzip 重试，以及不含正文的本地诊断日志均移植到 `internal/bridge/payload*.go`。重试重新检查授权；失败的 413 不计入 AI 用量，不删除图片、工具或对话内容。
- **验证**：Go race 全包检查通过；原 TokenX JavaScript/Worker 回归 923 项中 906 通过、17 项按平台/环境跳过、0 失败。隔离测试实际运行未改动 Worker 与内存 SQLite，验证 Go 激活、续期、时长报告、150 Credit 记账/850 Remaining、原设备恢复和后台禁用后的请求拒绝。Cocoa 与原 HTML 使用同一合成状态对照 connected/idle/paused/credit/unavailable/error 截图。
- **交付状态**：已生成 3.0.0 本地 Apple Silicon、Intel、Windows x64 验证包，分别约 4.05 MB、4.44 MB、9.55 MB；另生成 8.22 MB 通用 Mac 包并通过新旧更新器的真实 archive/bundle 校验，以保持现有更新清单兼容。Mac 原生菜单/生命周期 36 项断言通过；Windows 和 Intel 为交叉构建、静态验证，未冒充目标机执行。没有发布服务器或客户端更新清单，没有安装或重启用户正在使用的应用。完整记录见 `docs/features/native-client.md`。

## 2026-12-01 · 在线统计基线重置

- 线上 19 个账号的累计连接时长、每日时长、AI credits、请求计数、定价重算记录和历史估算已清零；激活码、账号状态、到期时间、设备绑定、服务权限和限额保持不变。
- 新增每账号 `usage_reset_at` 边界。客户端迟到上传的旧 AI 用量会保留幂等收据，但不会重新进入清零后的总计；新的推理和连接时长从重置时刻重新累计。
- Admin 的零基线明确显示 0 credits 和 0 requests。时长运行状态及旧 run ID 被清理，下一次客户端报告会开启新的统计段。
- 清零前的完整数据库和用量表已保存到私有本机备份。生产扩展版完整测试 213 项通过、2 项 Windows 平台跳过；清零后逐表及 Admin API 均验证为 0。

## 2026-11-28 · Codex Fast、图片生成与编辑（源码）

本次按 Kobashi 的 KB-002、003、004、011、012 核对。参考实现为 `eca84a8` 的 Fast 路由和 `a8798b9` 的图片工具，核对时上游 HEAD 为 `ab4a1d4`。

- **Fast**。基础模型及其同名 `-fast` 端点须在当前来源下分别通过验证，且推理力度、输入输出上限及关键能力兼容。满足条件时 Codex 在基础模型上显示闪电和 Fast 选项。Fast 端点只保存在路由目录内。标准档、直接指定 Fast ID、权限失效和流式响应别名沿用上游行为。TokenX 按实际调用的模型检查额度、记录用量。[路由](src/codex-service-tier.js) · [模型目录](src/codex-model-catalog.js)
- **图片生成和编辑**。Codex 继续使用当前聊天模型。图片请求经独立 Images API 路由，从账号可用的图片模型中解析 `gpt-image-2`。可用时优先使用原生图片工具，缺少原生工具时新会话可调用 TokenX 自动注册的 `mcp__tokenx_image__imagegen`。结果以原始字节保存在 `~/.tokenx/generated_images/`。编辑支持该目录下最多五张 PNG、JPEG 或 WebP 参考图。退出或关闭 Codex 桥接时按所有权清理 MCP 配置。[图片路由](src/codex-image-gateway.js) · [本地工具](src/codex-image-mcp.js)
- **授权和计量**。图片请求使用同一激活码的 Codex 权限和共享额度，来源变化会使旧请求和模型目录失效。客户端只上报计量字段。服务端从 GitHub 的图片价目表读取 Flare 的文字输入、图片输入、两类缓存输入及图片输出价格。缺失的拆分会标记为不完整。新客户端能识别服务端是否支持图片计数，旧格式的账单可继续读取。[费率实现](services/cloudflare/src/credit-rates.js) · [GitHub 官方计价说明](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing)

**验证与发布**。本机原生 Codex 在临时配置下读到了 Fast 档位，并在新线程发现图片 MCP。生成与编辑、返回原图、鉴权、计量和取消通过本地模拟上游联测。最终完整测试共 927 项，917 项通过，10 项跳过，另有 12 项 macOS 生命周期和布局检查通过。生产 Worker 已先行部署并用一次性激活码验证图片费率、未知型号拒绝、来源范围及两类管理员权限。Mac arm64/x86_64 包内 MCP 均完成 2.5.0 协议握手，Windows x64 包完成源码、资源和 PE 静态校验；Windows 成品为 macOS 交叉构建，未在 Windows 本机执行成品 self-test。腾讯公开安装包与签名 feed 已发布，2.4.4 客户端能发现 2.5.0。实际账号的模型开放情况和真实图片质量仍取决于上游。安装后完整重开 Codex 并新建会话即可加载工具。
