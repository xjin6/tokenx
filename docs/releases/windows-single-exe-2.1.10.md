# TokenX 2.1.10 Windows 单文件版

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

2026-10-01。Windows 10/11 x64；发行文件为 `dist/tokenx.exe`，58,427,476 字节。

## 使用方法

只需要保存并双击 **tokenx.exe**，在窗口内粘贴 Admin Center 发出的激活码，点击 Connect。

不需要另外下载、保存或打开 `tokenx-device-key.exe`。它原本就是主程序自动调用的设备验证组件，不是另一个需要用户登录的应用。现在已经内置在主 EXE 中，由 TokenX 自动准备和调用。对用户来说只有一个应用文件。

原来的 Admin Center 继续正常发码。每个未使用的码可以给 Mac 或 Windows，首次激活绑定该设备。更换设备仍需管理员 Replace；只是升级或移动同一 Windows 用户下的主程序，不需要换码。

本次 Windows 包也包含当前源码中的新验证入口、可信旧会话迁移、模型验证、Ultra 与参数兼容。

## 验证

- 把新 EXE 单独复制到空目录，实际运行内置自检。签名和加密会话往返验证通过，本机使用 TPM；运行目录始终只有主 EXE，没有产生用户需要管理的配套文件。
- 自动组件缓存的缺失恢复、同长度损坏恢复、升级保留、多个进程并发释放、Windows junction 拒绝，以及临时文件冲突保护均通过。
- 完整回归共 195 项：194 通过，0 失败，1 项可选的原生 Codex 选择器测试未配置而跳过。Windows 原生设备与内存 Worker 的发码、激活、续期及拒绝复制授权联测通过。
- 自检使用随机 `test-*` 身份和独立缓存，结束后清理。未运行正式主程序，没有监听实际桥接端口或读取正式设备会话。

## 实现与构建记录

内嵌的原生组件按需释放到 `%LOCALAPPDATA%/TokenX/runtime/<sha256>/`。每次调用前校验内容，缺失或损坏可由主 EXE 自动恢复。设备密钥与加密会话仍使用原来的系统安全存储和命名，运行缓存不保存设备身份，不改变激活绑定。

当前构建为未做 Authenticode 签名的 Windows x64 GUI 程序，内置 Node.js 22.23.2；终端用户不需要安装 Node.js。原生组件使用 Windows 的 .NET Framework。

运行 `npm run build:win` 可重建，脚本自动准备本机临时工具依赖，不需要在 OneDrive 仓库运行 `npm ci`。最终只输出一个 EXE，不生成 ZIP。源文件校验与自检结果保存在 `output/last-windows-build.json`。

SHA-256：

```text
133dc30687884fe7d0a68261d48299c800404ce3be421d2c61293b39a80cd85d
```
