

[中文](README.md) [English](README_EN.md) [日本語](README_JP.md)


<h1 align="center">SuperConnectX</h1>

[![LICENSE](https://img.shields.io/badge/license-GPL%203.0-blue)](#)
[![Star](https://img.shields.io/github/stars/SuperStudio/SuperConnectX?label=Star%20this%20repo)](https://github.com/SuperStudio/SuperConnectX)
[![Fork](https://img.shields.io/github/forks/SuperStudio/SuperConnectX?label=Fork%20this%20repo)](https://github.com/SuperStudio/SuperConnectX/fork)


SuperConnectX 是**超级终端工具**，支持 com、telnet 等终端连接，完全**使用 vibe coding 开发**

下载地址：[点此下载](https://github.com/SuperStudio/SuperConnectX/releases)

![image-20260531221403478](Image/image-20260531221403478.png)


![star-history](https://api.star-history.com/svg?repos=SuperStudio/SuperConnectX&type=Date)

# 功能创新

1、串口等功能完全继承自 [SuperCom](https://github.com/SuperStudio/SuperCom)

2、支持 telnet 功能

# 软件特性

## 语法高亮

<img src="Image/image-20260712223054054.png" alt="image-20260712223054054" style="zoom:80%;" />

<img src="Image/image-20260712223112569.png" alt="image-20260712223112569" style="zoom:80%;" />

## 分屏

<img src="Image/image-20260712223133963.png" alt="image-20260712223133963" style="zoom:80%;" />

支持选项卡拖拽

<img src="Image/image-20260712223431638.png" alt="image-20260712223431638" style="zoom:80%;" />

## 命令编辑

<img src="Image/image-20260712223209692.png" alt="image-20260712223209692" style="zoom:80%;" />

命令循环批量运行

<img src="Image/2.gif" alt="2" style="zoom:80%;" />



## 串口CRC校验

<img src="Image/image-20260712223233500.png" alt="image-20260712223233500" style="zoom:80%;" />

## 主题-深浅模式

<img src="Image/image-20260712212608912.png" alt="image-20260712212608912" style="zoom:80%;" />

<img src="Image/image-20260712212627051.png" alt="image-20260712212627051" style="zoom:80%;" />

## 支持多种连接

com/telnet/ftp

<img src="Image/image-20260712212729695.png" alt="image-20260712212729695" style="zoom:80%;" />

<img src="Image/image-20260712222905898.png" alt="image-20260712222905898" style="zoom:80%;" />

<img src="Image/image-20260712222929409.png" alt="image-20260712222929409" style="zoom:80%;" />

## 支持虚拟串口模拟

<img src="Image/image-20260809175628990.png" alt="image-20260809175628990" style="zoom:80%;" />

## 快捷键

<img src="Image/image-20260712222946297.png" alt="image-20260712222946297" style="zoom:80%;" />

## 导入导出数据

<img src="Image/image-20260712223001191.png" alt="image-20260712223001191" style="zoom:80%;" />

## 字体、换行等

<img src="Image/image-20260712223024396.png" alt="image-20260712223024396" style="zoom:80%;" />



## 自动更新

<img src="Image/image-20260712223343355.png" alt="image-20260712223343355" style="zoom:80%;" />

# 如何开发？

## 环境配置

安装依赖

```bash
npm install
```

运行

```bash
npm run dev
```

## 参与开发

vscode 中下载插件 codebuddy，或者使用其他 agent 进行 vibe coding 即可

<img src="Image/image-20260531221642675.png" alt="image-20260531221642675" style="zoom: 80%;" />

# 版本发布

## 自动生成 releaseNotes

将 skills\version-generate.md 中的文本粘贴到 vibe coding 对话框里即可

## codecheck检查

运行 `npm run typecheck`

## 本地构建

运行 `build.bat` 即可

## 流水线构建

将 `master` 的 Electron 版本和 `latest.md` 准备好，再推送匹配版本的 `v1.*` 标签。标签触发 Electron 预发布。Actions 页面手动运行 [发布工作流](.github/workflows/release.yml) 只构建。预发布保留此前的 GitHub Latest。

### 同一 Release 附带 Rust 预览版

#### 生成 Rust 签名配置

由上游仓库管理员在自己的可信机器上运行。需要 Node.js 24、pnpm 和已登录管理员账号的 GitHub CLI。初始化脚本要求 `origin` 指向上游，所以有个人 fork 的维护者可以另建一个专用检出目录。

```sh
git clone --single-branch --branch master-rust https://github.com/SuperStudio/SuperConnectX.git SuperConnectX-release-setup
cd SuperConnectX-release-setup
gh auth status
gh api repos/SuperStudio/SuperConnectX --jq '.permissions.admin'
pnpm install --frozen-lockfile --ignore-scripts
npm run updater:setup -- SuperStudio/SuperConnectX
```

管理员查询须返回 `true`。脚本生成加密私钥、解密口令和公钥，并完成下面的 GitHub 配置。生成文件保存到本机 `~/.config/superconnectx-release/superstudio/superconnectx/`。请分开加密备份 `updater.key` 和 `updater.key.password`。已有配置时按 [Rust 应用内升级](https://github.com/SuperStudio/SuperConnectX/blob/master-rust/doc/%E5%BA%94%E7%94%A8%E5%86%85%E5%8D%87%E7%BA%A7.md) 恢复原密钥。

| GitHub 配置位置 | 变量或密钥 | 本地来源 |
| --- | --- | --- |
| Actions 仓库变量 | `SCX_UPDATER_PUBLIC_KEY` | `updater.key.pub` 内容 |
| `scx-release` 环境 Secrets | `TAURI_SIGNING_PRIVATE_KEY` | `updater.key` 内容 |
| `scx-release` 环境 Secrets | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `updater.key.password` 内容 |

脚本将 `scx-release` 限制为匹配 `v*` 的标签。完成后可以仅查看配置名称。

```sh
gh variable list -R SuperStudio/SuperConnectX --json name
gh secret list -R SuperStudio/SuperConnectX --env scx-release --json name
```

#### 选择 Rust 版本并发布

1. 完成签名配置后，重新运行所选 Rust 提交的 CI，确保四平台构建都内置新配置的公钥。
2. 首次迁移先在 **master-rust** 对支持索引的版本创建独立 `v2.*` 标签。标签必须和这一提交的 Rust 版本一致，例如源码是 `2.0.0-12` 就打 `v2.0.0-12`。先配置公钥，再让该提交的四平台 CI 通过，最后推送标签发布签名过渡版。内置正确公钥的旧 Rust 客户端可以通过这个独立 Release 升级。
3. 联合预发布前，把下面的 `release-rust.json` 提交到 **master**，换成已通过四平台 CI 且支持联合发布的 **master-rust** 完整提交 SHA。Rust 包的版本取自该提交的 `package.json`。如果 Rust 没更新，可以继续选同一提交。历史 CI 附件过期或签名公钥变更时，先重新运行 Rust 分支的 CI。

   ```json
   { "commit": "0123456789012345678901234567890123456789" }
   ```

   可从成功的 Rust CI 记录生成该文件。在 Electron 仓库根目录执行，先将 `RUST_CI_RUN` 设为此次 CI 的数字运行 ID。第一条结果必须显示 `headBranch` 为 `master-rust` 且 `conclusion` 为 `success`，再执行第二条命令。

   ```sh
   gh run view "$RUST_CI_RUN" -R SuperStudio/SuperConnectX --json headBranch,headSha,conclusion
   gh run view "$RUST_CI_RUN" -R SuperStudio/SuperConnectX --json headSha --jq '{commit: .headSha}' > release-rust.json
   ```

4. 对含有这份配置的 Electron 提交，只推送 Electron 的 `v1.*` 标签，例如 `v1.2.17`。同一个 Release 会列出 Electron 和 Rust 两套安装包，Rust 包保留自己的 2.x 预览版本号。省略配置文件时仍发布 Electron 单独预览版。以后单发 Rust 时仍在 `master-rust` 打对应的 `v2.*` 标签。

发布前校验 Rust CI 来源、提交、四平台附件和公钥指纹。Electron 更新清单在合并附件前生成。发布成功后，最后一个作业确认 Rust 签名附件已经公开，再推进 `updates` 分支的 `rust.json` 预览通道。同一 Rust 版本保留原索引地址。索引步骤失败可单独重跑失败作业，已经发布的附件会保留。

```mermaid
flowchart TD
  A[推送 master 的 v1.x 标签] --> B[四平台 Electron 和 Ubuntu 24 兼容包]
  A --> C{是否固定 Rust 提交}
  C -->|有| D[复用 master-rust 的四平台成功 CI 并签名]
  B --> F[生成 Electron 更新清单]
  C -->|无，Electron 清单完成| H[发布 Electron 预览版]
  D --> G[合并两套附件与发布说明]
  F -->|已选择 Rust| G
  G --> I[发布联合预览版]
  I -->|签名附件已公开| J[推进 Rust 预览索引]
  D -->|缺少 CI 产物或签名失败| K[停止发布]
  I -->|发布失败| K
```

本地运行 `node --test scripts/joint-release.test.mjs`，验证来源校验、版本排序、名冲突以及索引在附件公开后才写入。Electron 分支的 Linux CI 和标签发布计划都会运行这组离线用例。真实签名、四平台构建和公开下载由发布工作流验证。

<img src="Image/image-20260531222201852.png" alt="image-20260531222201852" style="zoom:80%;" />

## macOS 安装与更新

- Apple Silicon（M1/M2/M3/M4 等）请选择文件名包含 `macos-arm64.dmg` 的安装包；Intel Mac 请选择 `macos-x64.dmg`。
- 项目当前未使用 Apple Developer ID 签名和公证。首次从浏览器下载并安装后，macOS 可能提示“无法验证开发者”或“应用已损坏”。请先在“系统设置 → 隐私与安全性”中找到被拦截记录，然后点击“仍要打开”。
- 如果系统设置中没有“仍要打开”，仅在确认应用来自本项目 Releases 且已核对 `SHA256SUMS` 后，打开“终端”执行：

```bash
xattr -r -d com.apple.quarantine "/Applications/superconnectx.app"
```

- 如果安装到了其他目录，请将命令中的路径替换为实际 `.app` 路径。命令必须指向具体应用，避免对 `/Applications` 整体移除隔离属性。
- 应用内可以检查 GitHub Release 元数据并识别对应 CPU 架构的更新包，但 macOS 自动安装更新依赖有效的代码签名，未签名版本不保证能够自动完成安装。建议点击更新窗口中的“官网下载”，前往 Releases 手动下载并覆盖安装；安装后若再次被 Gatekeeper 拦截，可重复以上步骤。
