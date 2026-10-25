# TokenX 2.3.0 Windows 构建记录

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

日期：2026-10-22。Windows 10/11 x64；基于当前 2.3.0 源码构建。

## 交付文件

| 文件 | 字节数 | 用法 |
| --- | ---: | --- |
| `dist/tokenx.exe` | 57,921,068 | 单文件程序，双击运行 |
| `dist/TokenX_Windows.zip` | 21,614,993 | 解压得到唯一的 `TokenX.exe` |

设备验证组件内置，不需要单独的 key EXE。原设备身份及激活会话保留。Windows 继续直接使用本地占位 bearer，避免 `OPENAI_API_KEY` 环境变量依赖；新配置使用 `tokenx` provider，旧的 TokenX 自有配置按原迁移规则处理。

包含当前的额度模式、消息入口、更新入口和 TokenX 品牌清理；签名更新公钥已内置。没有发布或修改线上 Windows 更新清单。

## 构建中处理的问题

- 品牌检查在本机 Node 24.19 下对未对齐 UTF-16 buffer 解码时触发原生堆损坏，导致构建进程直接退出。改为按字节匹配 ASCII/UTF-8 和 UTF-16LE 内容，保留大小写、任意偏移及跨块检查，并补充回归。
- Windows PowerShell 5.1 默认编码会误读包含中文目录的 UTF-8 更新计划。安装辅助脚本显式指定 UTF-8；实际 PowerShell 隔离测试验证中文路径，未执行应用替换或启动。
- 修正两项测试对 Windows POSIX 权限位的假设，保留生产环境中的 Mac 执行权限安全检查。未降低安装包校验要求。

## 验证

`npm test`（设置 `TOKENX_TEST_CODEX` 指向本机原生 Codex）结果：**525 通过，0 失败，0 跳过**。

`npm run build:win` 通过以下检查：

- 当前客户端源码、资源及最终 EXE 的品牌检查。
- 36 项源输入与构建记录完全一致。
- 单独目录只放一个 EXE 进行隔离自检：本机 TPM 设备签名、DPAPI 会话读写、全部 7 项内置资源哈希、消息模块、更新模块、Ed25519 公钥和 Windows 本地 bearer 配置。
- Windows PE 架构为 x64，GUI 子系统，产品/文件版本为 `2.3.0.0`，内置 Node.js `22.23.2`。
- ZIP 重新打开后只包含根目录 `TokenX.exe`，其哈希与主 EXE 一致。
- 现有 Mac App 的 7 个文件逐一哈希核对，全部未变化。

当前 EXE 未做 Authenticode 发行者签名。本轮没有启动正式应用、读取生产设备会话、调用真实模型推理、执行原生更新安装/重启或修改线上服务。

## SHA-256

```text
2c3d91d152f3d744d104851254bed9932a523dcc039424ac08e79991ebf74fc0  tokenx.exe
d04fcae1f37f3124e43b0d2853c512ee5ce371c2fc498ced8217e5bfb15f24bb  TokenX_Windows.zip
```

完整记录：`output/last-windows-build.json`、`output/windows-2.3.0-release-verification.json`、`output/windows-2.3.0-test-results.log`、`output/TokenX-Windows-2.3.0.sha256`。
