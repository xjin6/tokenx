# TokenX 2.1.11：Windows 环境变量接入与 Kobashi 对齐

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

> 历史方案。用户实测仍遇到缺少环境变量；当前 Windows 2.1.12 已取消本地 provider 对进程环境变量的依赖，Mac 保持原配置。请使用 `docs/releases/windows-auth-fix-2.1.12.md` 中的新版本说明。

日期：2026-10-02。发行文件：`dist/tokenx.exe`，仍为单 EXE。

## 源码对比与报错原因

Kobashi 与 TokenX 的 Codex provider 都使用 `env_key = "OPENAI_API_KEY"`。Kobashi 在 Windows 登录后使用 `setx` 写入 `PROXY_MANAGED` 占位值；此前 TokenX 改用了直接写注册表的设置保护模块。

实际用 Codex CLI 0.159.2 在隔离目录中复现：如果 Codex 进程没有继承 `OPENAI_API_KEY`，即使 `auth.json` 已写入 `PROXY_MANAGED`，仍会出现 `Missing environment variable: OPENAI_API_KEY`，请求尚未到达本地桥接。TokenX 激活成功与 Codex 进程拿到环境变量是两个独立步骤。

按照本次要求，最终保留 Kobashi 的 provider 配置，不更改 Mac 的认证配置或 launchctl 流程。两份源码生成的默认 provider 配置已对比，除产品显示名外完全一致。

## 本次修复

- Windows 的缺失占位变量改用与 Kobashi 一致的 `setx` 设置：`OPENAI_API_KEY=PROXY_MANAGED`、`OPENAI_BASE_URL=http://127.0.0.1:18921/v1`。
- 原有用户或系统 Key、定制地址继续保留，不把真实 Key 传入命令行。退出时只恢复 TokenX 自己修改且没有被用户再次改动的值。
- `NO_PROXY` 继续合并并安全保存，避免 `setx` 的长度限制截断用户已有的代理例外。
- 每次写入后校验结果。如果 Windows 设置失败，则还原 Codex 配置、暂停桥接并返回 `codex_environment_unavailable`，不静默报告已准备好。
- 没有修改或停止当前运行的 Kobashi，也没有改写其真实配置或凭据。

## 切换到新版

1. 准备切换时，自行退出 Kobashi、旧 TokenX 和 Codex。两套桥接不能同时占用相同端口。
2. 双击新版 `tokenx.exe`，完成连接并等待模型准备结束。
3. 从开始菜单重新打开 Codex；如使用终端，也重新打开终端后再运行。

`setx` 只影响之后启动并继承新环境的进程，不会修改已经运行的 Codex 环境。无需提供真实 OpenAI API Key，桥接默认使用与 Kobashi 相同的公开占位值。

## 验证

完整回归 **203 项通过，0 失败，0 跳过**，包含真实原生 Codex 的模型列表测试和以下认证联测：

- 缺少环境变量时稳定复现原报错，确认还没有向本地服务发出请求。
- 新进程继承 `PROXY_MANAGED` 后，有或没有占位 `auth.json` 都能完成一次本地模拟流式请求。
- Windows PowerShell 在内存注册表夹具中验证写入、校验及还原逻辑，未修改真实系统环境变量。
- 写入失败时客户端返回明确错误并恢复原配置。
- 发行 EXE 校验内嵌的 Kobashi 兼容 provider 及 Windows 设置计划，并通过独立目录中的 TPM 签名和 DPAPI 会话自检。

这里的模型响应由本地测试服务器提供，没有使用真实模型额度。构建哈希和源码清单位于 `output/last-windows-build.json`。

官方配置含义参考：[Codex 配置参考](https://developers.openai.com/codex/config-reference/)（`model_providers.<id>.env_key` 为提供该 provider API key 的环境变量名称）。
