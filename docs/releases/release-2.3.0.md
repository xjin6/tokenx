# TokenX 2.3.0 发布记录

> 2026-11-28 保留说明：安装包已按原 SHA-256 归档到 OneDrive 外，并从腾讯活动下载目录移除。D1 中的签名版本记录及本文继续保留。

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

日期：2026-10-22（北京时间）。Admin、Support、credits 服务已上线，Mac App 已构建；完整更新包下载、校验及签名更新清单发布均已通过验收。

## 已上线能力

- Admin 的 AI credits 列与 Time / AI credits 用量标签；按日期查看历史，支持互斥的 No limit、每日 Time 和总量 AI credits 模式。
- Actions 调整为 Renew、Disable/Enable、Delete；激活码复制区域收紧。
- 新客户端显示套餐到期日、对应额度模式、消息入口和更新入口；所有状态保持相同卡片尺寸。
- Admin Support 可主动给指定客户发消息；普通回复也进入对应客户端，每台已绑定设备独立保存已读状态。

正式入口仍为 <https://auth.tokenx.dns.army/admin> 与 <https://auth.tokenx.dns.army/support>。没有新增服务、购买域名或升级付费计划。

## 后台与数据

- Worker 版本：`eacb2b78-a52b-4344-a7b1-8ebf8388e974`，部署时保留现有变量。
- 现有生产 D1 已应用 `0014_ai_credits.sql`、`0015_credit_quota.sql`、`0016_total_credit_allowance.sql`、`0017_client_communications.sql`。
- 18 条现有激活记录与发布前基线一致；原 TX 码、来源和设备关系继续保留。
- Worker authority 与正式腾讯入口均通过临时账号自检：访问边界、Credit 模式激活、定向消息及已读、credits 上报及历史、测试记录清理。
- 验收没有发起模型推理，没有向真实客户发送消息或邮件。

报告：`output/release-2.3.0-authority-verification.json`、`output/release-2.3.0-entry-verification.json`。

## Mac 客户端

`dist/TokenX.app` 为 2.3.0，约 95.72 MiB（100,374,675 字节），支持 Apple Silicon 与 Intel。App 签名、版本、内置 UI、公开配置和更新公钥均已核对；源代码与打包产物的品牌检查通过。

本次没有启动或安装新 App，没有停止当前正在运行的应用。需要先手动安装这一版，旧客户端没有内置更新器。后续支持的更新流程是：查看版本说明 → 下载 → 明确确认重启安装，并保留激活及设备信息。

Windows 2.3.0 已于 2026-10-22 补充构建：`dist/tokenx.exe` 及仅含一个 `TokenX.exe` 的 `dist/TokenX_Windows.zip`。525 项 Windows 本机回归全部通过，包含原生设备验证和 Codex 桌面后端隔离联测。没有替换正在运行的应用，也没有执行真实更新安装/重启；线上签名 feed 仍保持本页记录的 Mac 发布内容。原有激活码不需要重发；启用 Credit 模式前，应先给用户安装支持的新客户端。详情见 [Windows 构建记录](windows-release-2.3.0.md)。

构建记录：`output/last-macos-build.json`。

## 更新下载与签名 feed：已发布

复用现有腾讯 EdgeOne Makers 免费项目 `makers-2kccyarjztfk`（`tokenx-access-entry`），没有新增存储服务。更新 ZIP 仅作为线上更新载荷，静态分片和部署暂存目录放在 OneDrive 外；`dist` 中仍只保留 App。

- 下载地址：<https://auth.tokenx.dns.army/downloads/TokenX-2.3.0-mac.zip>
- 签名 feed：<https://auth.tokenx.dns.army/v1/releases/latest>
- 包长度：36,863,464 字节。
- SHA-256：`39dfe4f08addf063ce78e0fd1bb89a2c2a75f67714fc244f3079f4939ffe59fd`。
- 最终腾讯部署 ID：`dp2sj7mb8xvx`，腾讯控制台确认部署成功。
- 完整 GET／SHA-256：HTTP 200，36,863,464 字节，SHA-256 完全一致，ZIP 完整性检查通过。本机显式绕过代理的下载成功；不据此推断所有大陆网络均可用。
- 签名 feed 发布：2.3.0 的 `darwin-universal` 更新已发布，发布器重新完整下载并校验后提交，再读取公开 feed 确认签名清单一致。
- 验收记录：`output/release-2.3.0-download-verification.json`、`output/release-2.3.0-publication.json`；控制台截图：`output/release-2.3.0-tencent-deployed.jpg`。

发布脚本在上传不可变版本清单前，会完整下载并检查长度和 SHA-256。后续部署必须用 `node scripts/stage-edgeone-release.js` 准备完整源码及分片，不能只上传 `services/edgeone/` 源码目录，否则会丢失安装包静态文件。详见 [腾讯入口部署说明](../../services/edgeone/README.md) 和 [客户端消息与更新](../features/client-messages-and-updates.md)。

## 验证与空间清理

完整回归 508 项通过，9 项 Windows 专属检查在 macOS 跳过，0 失败。另有 12 项 credits 与 6 项 communications 隔离运行时联测通过。最终跨域读取分片的适配通过 28 项下载／转发针对性测试；原生安装与重启没有执行，不能视为实际安装验收。

仓库从约 226 MiB 缩至约 103 MiB，减少约 54%。已删除 94 个过期 ZIP、生成预览、临时部署产物与散落元数据；删除文件合计 69,139,418 字节。原素材、源码、测试、迁移、文档与当前预览依赖集保留。

旧 Windows 2.2.0 EXE（58,453,908 字节）移至 `~/Library/Caches/TokenX/previous-releases/windows-2.2.0/tokenx.exe`，保留备份但不占 OneDrive 同步空间。清理清单：`output/repository-cleanup-2.3.0.json`。依赖、更新载荷和构建中间文件继续放在本机临时或缓存目录。
