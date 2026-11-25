# 仓库存储与瘦身记录

## 2026-11-25：macOS 构建改为本机暂存

新的 `npm run build:mac` 先将明确列出的客户端源码复制到 OneDrive 外的临时目录，再执行版本标记、编译、签名和 ZIP 打包。源码目录中的 `index.js` 不再被临时写入后还原；构建期间若源码被修改，发布会停止，并保留用户的新编辑。

最终只将 `dist/TokenX_Mac.zip` 与 `dist/TokenX_Mac.zip.sha256` 写回仓库。解包后的 App、中间二进制和检查目录不进入 OneDrive；工具依赖继续复用本机 `tokenx-tool-dependencies` 缓存。可用 `TOKENX_BUILD_TMPDIR` 指定其他本机暂存位置，但不能指向仓库或云同步目录。

ZIP 发布前会按现有更新器的规则校验文件路径，再实际解压，核对主程序、两个架构的运行时及设备 helper 均保留 `755` 权限、CPU 架构正确、完整应用签名有效。不会启动 App、读取生产设备身份或操作线上服务。

旧的 `dist/TokenX.app` 不会在构建时被覆盖或自动删除，保留到确认替代包后再整理。本节替代下文旧记录中“macOS 只生成 App”和“最终 App 留在 dist”的约定。OneDrive 的历史版本仍需在云端单独清理；仅改用本机暂存不会自动删除以前的云端版本。

2026-10-01 按用户要求检查并清理 OneDrive 内的 TokenX 项目。

| 指标 | 结果 |
| --- | --- |
| 清理前文件逻辑大小 | 922,814,598 字节，约 923 MB |
| 清理后文件逻辑大小 | 约 107.5 MB |
| 减少 | 约 815 MB，88.35% |
| 最新 App | 约 101.3 MB，保留在 `dist/TokenX.app` |
| 其他源码、文档与资料 | 约 6.3 MB |

逻辑大小包含 OneDrive 云端占位文件的完整文件长度，不等同于本机已下载占用，也不等同于包含历史版本的完整云端账单。OneDrive 容量显示需等待同步刷新；本次没有清空任何云端回收站、历史版本或其他项目。

清理范围：

- 根目录及 `services/cloudflare/` 的 `node_modules`，保留所有 package 和 lock 文件，可重新安装。
- `output/build-backups/` 内旧 App、ZIP 和对应校验文件，保留旧源码快照。
- 三个 Windows 构建目录中的旧 EXE/ZIP，保留体积很小的源文件快照。

保持：当前发行 App、桌面正在运行的 App、源码、测试、资源、Windows 原生 helper 源码、管理员指南与密钥配置。未迁移或删除线上数据库。

检查：清理前后核对源码与管理员资料内容哈希；清理后 177 项测试通过，5 项需要平台或显式原生测试配置的检查跳过。

后续约定：

1. 直接执行 `npm run build:mac` 或 `npm run build:win`，脚本自动在系统临时目录安装并复用工具依赖；不再先执行 `npm ci`。应用运行不需要项目中的开发依赖。
2. Windows 构建中间文件放入系统临时目录，发布成功后自动删除；2.1.10 起只将一个 `tokenx.exe` 放入 dist。设备验证组件已内置，由程序自动管理本机运行缓存，用户无需另存 key EXE。
3. macOS 只生成 App，不生成 ZIP。保持 dist 只有当前发行产物。
4. OneDrive 不识别 `.gitignore`。项目的构建和 Cloudflare 命令已改为使用系统临时目录 `tokenx-tool-dependencies/`；`tools:path` 可查看位置，`tools:prepare` 可提前下载。系统清理后自动重装；源码和 lock 文件继续同步。
5. 素材、图标和 UI 文件继续保留在原来的 `assets/`，源码、文档也保持原位置。只将可重新生成的工具依赖和构建中间文件放到本机临时目录；当前发行 App 仍保留在 `dist/`。

后续可以迁移到 GitHub，建议先建立私有仓库。上传源码、素材、测试和依赖锁文件；排除 `dist/`、`output/`、`node_modules/`、管理员指南及本地密钥配置。现有 `.gitignore` 已覆盖这些目录和常见配置，但首次上传前仍需检查待提交文件中的敏感内容。GitHub 不会自动减少 OneDrive 中现有文件的大小；若要进一步减少同步占用，可以之后将整个开发目录移到 OneDrive 之外，再用 GitHub 同步源码。

详细清理记录：`output/repo-slimming-20261001.json`；体积统计：`output/repo-slimming-summary.json`。两者只记录路径、大小和哈希，不记录管理员口令内容。


## 2026-10-22 再次整理

首轮 2.3.0 发布清理后约 103.2 MiB；本轮继续缩小至约 100.6 MiB。最新 `dist/TokenX.app` 约 95.7 MiB，仍保留原位，同时支持 Apple Silicon 和 Intel；其余源码、素材、文档与验收记录合计约 4.9 MiB。

三个历史 `output/windows-build-*` 暂存目录已核对每个文件哈希，移至 OneDrive 外的 `~/Library/Caches/TokenX/repository-archives/2026-10-22-old-windows-stages/`，保留其中的旧源码快照。移出的目录共 2,499,625 字节。清除了可重新生成的 Worker dry-run bundle 和 Finder 元数据；原始 assets、源码、测试、说明书及本轮预览保持不变。开发检查脚本使用的 `output/native/` 很小，继续保留。

本轮只整理本地文件，没有变更线上服务或安装包内容。明细与文件哈希见 `output/repository-cleanup-extra-20261022.json`。构建脚本仍把最终发行产物放在 `dist/`；临时依赖和中间文件继续使用 OneDrive 外的目录。
