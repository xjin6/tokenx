# TokenX 2.1.12：Windows 桌面认证修复

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

日期：2026-10-02。Windows 10/11 x64，单 EXE。

## 变更

用户在 2.1.11 中仍遇到 `Missing environment variable: OPENAI_API_KEY`。改为 `setx` 没有消除 Codex 桌面启动链对进程环境继承的依赖。

2.1.12 只改变 Windows 的本地 provider 认证来源：

```toml
[model_providers.kobashi]
name = "TokenX"
base_url = "http://127.0.0.1:18921/v1"
experimental_bearer_token = "PROXY_MANAGED"
requires_openai_auth = false
wire_api = "responses"
```

`PROXY_MANAGED` 与 Kobashi 的占位值相同，不是真实 API Key。激活、设备绑定与临时上游凭证仍由 TokenX 自己校验。Windows 不再写入或删除全局 `OPENAI_API_KEY` / `OPENAI_BASE_URL`；代理例外保护仍保留。已有 Windows provider 的 `env_key` 在新版连接时自动迁移。

Mac 继续使用原来的 `env_key = "OPENAI_API_KEY"` 和 launchctl 流程，生成配置已与 Kobashi 源码对比。当前 Kobashi、正式设备凭据和正在使用的配置未被修改。

## 验证范围

完整回归 **208 项通过，0 失败，0 跳过**。使用本机 Codex CLI 0.159.2 的真实进程进行隔离测试：

- 旧 provider 在缺少环境变量时复现原错误，即使存在占位 auth.json。
- 新 Windows provider 在环境变量完全缺失、为空、含不同测试值时均完成本地流式请求，发送的始终是公开占位值。
- 有或没有 auth.json 均成功。
- 实际启动桌面版使用的 `app-server`，通过 initialize、thread/start、turn/start 完成对话，未提供任何 API-key 环境变量或 auth.json。
- 发行 EXE 校验 Windows 和 Mac 各自的 provider，并通过独立目录中的 TPM 签名、DPAPI 会话自检。

模型响应来自随机回环端口上的测试服务器，没有调用真实上游或读取真实用户会话。验证已经覆盖桌面后端使用的协议；尚未替用户启动新版 TokenX 进行在线对话，因为当前 Kobashi 正用于本次沟通。

## 文件与使用

正式产物：`dist/tokenx.exe`，58,430,417 字节。

桌面新增了 **TokenX-2.1.12.exe**，与正式产物哈希一致。原桌面 `tokenx.exe`（2.1.11）保留；替换旧文件的操作曾被自动审批以 `blocked by policy` 拦截，随后采用不覆盖原文件的独立副本。

准备切换时，自行退出 Kobashi 和 Codex，运行 **TokenX-2.1.12.exe** 并连接，再重新打开 Codex、新建聊天，让客户端读取新 provider。无需手工设置或输入 OpenAI API Key。

SHA-256：

```text
5a03e3174193a34cd25eaabbc7fce783d6d9d535964ab582e9515cbef23df8e5
```

构建记录：`output/last-windows-build.json`；桌面副本记录：`output/desktop-tokenx-2.1.12.json`。本地发行文件仍未做 Authenticode 签名。

配置字段依据：[官方 Codex 配置参考](https://developers.openai.com/codex/config-reference/)。直接值仅用于公开的本地占位标记；真实上游凭证不写入这个配置字段。
