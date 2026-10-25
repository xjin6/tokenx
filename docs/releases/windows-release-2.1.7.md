# TokenX 2.1.7 Windows 审核与发布记录

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

> 本文是 2.1.7 的历史构建记录。当前构建入口为 `npm run build:win`，会自动将依赖安装在本机临时目录；无需先运行 `npm ci`，也不再生成 ZIP。最新操作见 README 和统一管理指南。

日期：2026-10-01。目标：Windows 10/11 x64。

本次补齐 Windows 原生设备验证，并审核了客户端授权、Cloudflare 发码与绑定、Windows 运行时、配置还原和打包链路。现有后台与 Windows 使用相同的激活码和 P-256 设备证明协议，无需为 Windows 单独部署验证服务。

## 审核发现与处理

| 优先级 | 原问题与影响 | 处理结果 |
| --- | --- | --- |
| P1 | 客户端只接受 macOS，Windows 无法激活；Windows 包也没有原生设备组件 | 新增 `native/windows/device-key.cs`，接入 `src/device-identity.js`，打包时包含相邻 helper |
| P1 | Windows `setx` 覆盖用户原有 API key、地址和代理例外，退出时又直接删除部分原值 | 新增 `src/windows-environment.js`：保留原有用户/系统设置，合并回环代理例外，仅还原本次写入且未被用户再次修改的值 |
| P2 | 系统代理查询重复使用 `/v`，命令无效，使用系统代理的用户可能无法连接 | 改为一次查询整个代理设置键，并优先读取 HTTPS 代理 |
| P2 | 聚焦窗口的 PowerShell here-string 被压为一行，语法失效 | 改为隐藏运行的独立 PowerShell 进程及正确的多行编码脚本 |
| P2 | 页面刷新也发送关闭通知，可能导致桥接退出 | 关闭增加五秒等待，重新加载、状态查询或心跳可取消关闭 |
| P2 | 未使用的 `/api/open-url` 接口把请求内容插入 Windows shell 命令 | 删除该历史接口，现返回 404 |
| P2 | 设备元数据丢失且 TPM 暂时不可用时，宽泛回退可能生成新的软件身份 | 仅在 TBS 明确确认没有兼容 TPM 时允许软件回退；已记录的 provider 不降级，权限、竞态和临时硬件故障保持失败状态 |
| P2 | 原图标脚本不适配 ESM 依赖；资源扩容可能移动 pkg 的绝对 payload 偏移 | 更新资源编辑器调用，严格保留 overlay 偏移，资源过大则停止构建；构建后执行真实 EXE 自检 |
| P2 | 后台 Replace 的 `expiresAt: null` 被误当作未提供，不能明确取消旧期限 | 源码已修复并通过回归。此额外服务端修复尚未部署，不影响现有服务对 Windows 的激活与发码 |

## Windows 设备与会话

- Windows CNG 创建 P-256 不可导出密钥。兼容的 TPM 优先；没有兼容 TPM 时使用系统软件密钥存储。TPM 暂时锁定不会被当成首次安装。
- 敏感会话使用当前 Windows 用户的 DPAPI 加密，保存在 `%LOCALAPPDATA%/TokenX/identity/v1/`。应用目录、普通偏好和发行包不保存私钥、激活码或长期 GitHub Token。
- 同一 Windows 用户升级或移动应用目录后复用原设备身份。Disconnect 删除会话，但保留设备密钥和云端绑定。
- macOS 保留既有 DER 签名适配；Windows 使用 CNG 的 IEEE P1363 签名。两者均签署服务器原始挑战消息的 UTF-8 字节。
- 后台照常 Create codes。已经在 Mac 或另一设备上绑定的码，需要管理员 Replace 后，才能用于新设备。

## 验证结果

`npm test`：**85 项通过，0 失败，0 跳过**。

`npm run build:device` 与 `npm run test:device` 均通过。本机实测使用 **TPM**，验证了身份跨进程保持、签名正确、私钥导出被拒绝、DPAPI 原子替换、篡改检测、删除会话后保留设备身份。测试仅使用随机 `test-*` 命名空间，结束后清理。

真实 Windows 原生 helper 与内存 Worker 联测通过：后台发码、设备 A 激活、重启续期、用量签名、设备 B 使用同一码及复制会话被拒绝、Disconnect 后原设备重新激活、停用、恢复及换码。上游凭证由测试夹具提供，没有调用真实模型接口。

Windows 运行时回归使用临时配置目录。PowerShell 脚本通过语法检查，并在内存注册表夹具上实际执行，覆盖空写入和单项写入的恢复记录；没有访问真实环境变量凭据。

打包自检通过独立 launcher 读取内嵌模块和资源、检查版本及相邻 helper，不启动主程序，不监听桥接端口，也不读取正式设备会话。ZIP 使用固定白名单，归档后重新读取每个文件并校验哈希。

## 交付与复现

正式 Windows 包：`dist/TokenX-Windows-x64-2.1.7.zip`。同名 `.sha256` 文件保存 ZIP 校验值。目录中的两个 EXE 也分别有包内 `SHA256SUMS.txt` 可核对。

ZIP 大小：22,105,933 字节。SHA-256：

```text
c8835b0a678edcf800f009fc4f06334a33a101c807eb4d794b6697fc3ccce0bc
```

包内仅包含 `tokenx.exe`、`tokenx-device-key.exe`、`README-Windows.txt`、`SHA256SUMS.txt`。请整体解压到本地目录后运行主程序，两个 EXE 保持相邻。已有 macOS 产物保留。

构建命令：

```powershell
npm ci
npm run build:device
npm run test:device
npm test
npm run build:win
```

精确源文件 SHA-256、Node 版本、构建目录和最终 ZIP 哈希记录在 `output/last-windows-build.json`。构建使用白名单源码副本，不在真实入口文件中临时改写版本。

## 尚未覆盖

- 两台实体 Windows 电脑之间的在线验收，以及真实模型对话。当前“第二设备”测试使用同一系统中的两个独立临时原生身份。
- 无 TPM 实机上的软件 CNG 路径；缺少 TPM、旧 TPM、临时故障和权限失败的回退判定通过独立策略测试。
- Windows Authenticode 发行者签名。当前交付为未签名便携包。
- 上述额外 Worker 有效期修复的线上部署。Windows 设备证明无需等待该部署。

设备绑定面向正常客户端下的激活码复制共享。软件密钥存储的硬件隔离强度低于 TPM；现有协议不提供客户端防修改或服务器验证的硬件证明。
