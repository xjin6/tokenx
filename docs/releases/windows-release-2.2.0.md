# TokenX 2.2.0 Windows 审核与发布

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

日期：2026-10-07。基于当前 Mac 端更新后的 2.2.0 源码，生成 Windows 10/11 x64 发行版。

## 交付

- `dist/tokenx.exe`：58,453,908 字节，单 EXE，原生设备组件已内嵌。
- `dist/TokenX_Windows.zip`：22,126,313 字节；根目录仅一个 `TokenX.exe`，内容与上述 EXE 完全一致。
- 继续使用现有 Admin Center 和激活码。更新同一 Windows 用户下的应用不改变设备身份。
- 保留 Windows 2.1.12 的直接占位 bearer 配置，不重新依赖 `OPENAI_API_KEY` 环境变量。

此次更新包含每日用量、每日限额、额度耗尽暂停和按配置重置后恢复。计时仍按连接开启时长，不是模型 token 数量；重置时区仍按服务设置使用北京时间。

## Review 结果

| 级别 | 发现 | 修复与验证 |
| --- | --- | --- |
| P2 | 恢复 Codex 时配置写入失败，异常可能逸出本地异步 HTTP handler，使 UI 请求一直等待 | 捕获异常并返回 503 及明确原因，暂停桥接、收回本地用量授权、补报停止并还原配置；前端展示可重试错误，成功后清除。覆盖 Windows 环境设置失败、部分配置写入失败、恢复和重试 |
| P2 | 限额报告已经在服务端处理，但响应丢失且对应授权已经到期时，重复确认成功仍会让客户端再等待约 50 秒 | 确认仍有额度后，最早下一秒请求新序号授权；不重复收费，不跳过网络失败退避。实际 Worker、Relay 与 SQLite 内存联测复现并验证 |
| 发布检查 | 原 `TokenX_Windows.zip` 仍含 2.1.12；旧构建仅更新 EXE | EXE 与只含一个程序的 ZIP 同时构建和核验，防止新 EXE 配旧 ZIP；保留 Mac 产物 |
| 测试维护 | 旧 Windows 原生用量用例只推进 `Date.now()`，新客户端改用单调时钟后该测试不再模拟真实时间流逝 | 让测试客户端和服务端的两个时钟同步推进；新增真实 TPM 每日限额、暂停、重启、系统时间偏差、跨日恢复和管理员停用联测 |

没有发现另一个需要阻断本次 Windows 发布的已确认问题。上述通用客户端修复也已保留在源码中；本次没有重打 Mac 应用或部署云端服务。

Support 客户中心仍是 `output/preview/` 下的本地设计预览，没有作为未完成的线上入口加入本次 Windows 程序。

## 验证

完整测试命令：

```powershell
$env:TOKENX_TEST_CODEX = (Get-Command codex).Source
npm test
```

**264 项通过，0 失败，0 跳过。** 测试覆盖：

- Windows CNG/TPM 身份、ECDSA 签名、DPAPI 会话、复制会话拒绝、停用与换码。
- 一分钟每日额度在暂停、恢复、重启和系统时钟偏差下的保留，耗尽后保持激活、按服务端重置恢复，以及停用后的终止。
- 丢失响应的幂等重试、过期响应恢复、失败退避、并发和迟到授权不能恢复已暂停状态。
- 真实 Codex CLI 与桌面 app-server 在没有 `OPENAI_API_KEY` 时完成本地模拟请求，原生模型选择器的启动读取。
- 本地配置注入/恢复、失败回滚、界面错误提示，以及单 EXE 缓存与 ZIP 白名单。

发行包自检从只有一个 EXE 的独立目录运行，验证本机 **TPM** 签名、加密会话读写、Windows 直接 bearer 配置、每日用量模块加载，以及全部 **15 项内置资产**的 SHA-256。没有启动正式桥接或读取真实激活会话。

发布前后比对 **36 项源输入**，包括构建辅助脚本，且检查新增和删除的输入。最终 ZIP 重新打开后核对唯一条目名称与程序内容哈希。Mac ZIP 和 App 的基线校验值未变化。

用量服务联测使用内存 Worker、SQLite 与模拟上游，原生 Codex 对话使用随机回环端口的模拟响应；本次没有执行真实模型推理，也没有替用户启动或停止 TokenX/Kobashi。Windows EXE 仍未做 Authenticode 签名。

## 校验与构建记录

```text
b8f79feb8bebfdf48fd0a3a7e8e1050a9e3ec0c5cf73a5ab398f30198a45616c  tokenx.exe
0077b37efcbe0a184cb48eec8d2e473fa43fa6d71876f147301bff4ed5111ca6  TokenX_Windows.zip
```

构建：`npm run build:win`。工具依赖和中间文件继续放在本机临时目录，无需向 OneDrive 仓库安装 node_modules。

记录：`output/last-windows-build.json`、`output/windows-2.2.0-release-verification.json`、`output/windows-2.2.0-test-results.log`、`output/TokenX-Windows-2.2.0.sha256`。
