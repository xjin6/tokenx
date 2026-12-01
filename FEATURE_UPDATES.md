# TokenX 功能更新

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
