# TokenX

TokenX 是一款面向 Codex、Claude 和 Grok 的桌面客户端，让你在一个简洁的界面中连接、切换并打开常用 AI 工具。

<p align="center">
  <img src="assets/dark.png" alt="TokenX 客户端界面" width="420">
</p>

## 功能

- 在一个面板中管理 Codex、Claude 和 Grok
- 查看连接状态、到期时间和可用额度
- 点击服务图标快速打开对应应用
- 支持 Codex Fast 模式与图片生成、编辑

## 下载

- [macOS（Apple 芯片与 Intel）](https://github.com/xjin6/tokenx/releases/latest/download/TokenX_Mac.zip)
- [Windows x64](https://github.com/xjin6/tokenx/releases/latest/download/tokenx.exe)

下载后输入 TokenX 激活码，即可按界面提示连接所需服务。

## macOS 安装

解压后将 `TokenX.app` 拖入“应用程序”文件夹。如果 macOS 提示无法验证开发者或应用已损坏，可复制以下命令到终端执行，然后重新打开 TokenX：

```bash
sudo xattr -rd com.apple.quarantine /Applications/TokenX.app
```

该命令只移除 `TokenX.app` 的下载隔离属性，不会关闭系统的全局安全检查。

## License

MIT
