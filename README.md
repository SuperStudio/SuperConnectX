[中文](README.md) · [English](README_EN.md) · [日本語](README_JP.md)

# SuperConnectX

跨平台串口与网络调试工具。桌面版使用 Tauri 2、Rust 和 Vue 3。命令行 `cx` 是可单独运行的 Rust 程序。两个入口共用串口驱动、设备编号、通信参数和日志检索能力。

[GitHub Releases](../../releases) · [桌面使用说明](doc/Tauri桌面端.md) · [命令行](doc/cx命令行.md) · [目录架构](doc/目录架构.md) · [维护与排障](doc/桌面维护与排障.md) · [完整文档](doc/README.md)

## 下载

从当前仓库的 Releases 选择带有 **2.x** 附件的版本。预发布版需在版本列表中查找。如果只有 1.x，说明这个仓库还没有发布新版。完整安装包已包含 `cx`，只用命令行可单独下载右列附件。安装、运行和升级均无需 npm。

| 系统 | 桌面版后缀 | 独立命令行后缀 |
| --- | --- | --- |
| macOS Apple Silicon | `darwin-arm64.dmg` 或 `.zip` | `darwin-arm64-cli.tar.gz` |
| macOS Intel | `darwin-x64.dmg` 或 `.zip` | `darwin-x64-cli.tar.gz` |
| Windows x64 | `win32-x64.exe` 或 `win32-x64-portable.zip` | `win32-x64-cli.zip` |
| Linux x64 | `linux-x64.deb` 或 `linux-x64-portable.tar.gz`、`linux-x64.AppImage`、`linux-x64.snap` | `linux-x64-cli.tar.gz` |

Windows 和 Linux 的 `portable` 包解压到单独目录，保留 `superconnectx.portable`，直接运行 `superconnectx.exe` 或 `./superconnectx`。需已有 WebView2 或 WebKitGTK 4.1。配置仍保存在系统用户目录。升级时退出应用并整包替换。

附件统一以 `SuperConnectX-v<版本>-` 开头。下载后可用同一发行页的 `SHA256SUMS` 核对文件。`.app.tar.gz`、`latest.json` 和 `.sig` 供更新器使用。桌面端内置前端资源，使用系统 WebView。Windows 缺少 WebView2 时安装器会[联网补装](https://v2.tauri.app/distribute/windows-installer/#downloaded-bootstrapper)。

## 快速使用

安装桌面版后，Mac 首次打开应用会创建 `cx` 命令链接，Windows 安装器会追加当前用户的 PATH，Linux deb 提供 `/usr/bin/cx`。新开终端运行 `cx -v`。Mac 若仍找不到命令，请选「工具 → 启用终端命令 cx…」。详见[命令行安装说明](doc/cx命令行.md)。

- **桌面**　首次打开可先用「文件 → 临时终端」测试本机回环。串口默认显示全部类型，选择设备、波特率和校验位后连接。支持串口、TCP、UDP、Telnet、SSH、FTP 客户端与服务端、32 路终端、分屏和快捷键。
- **查日志**　Ctrl+F 搜索当前终端。「日志过滤」支持正则筛选与多行复制。「工具 → 日志检索」可打开本地日志文件。终端背景跟随主题，可切换固定黑底。
- **自动化**　独立版解压后直接运行 `./cx`，Windows 使用 `.\cx.exe`。加入 PATH 后可使用下面的命令。前五条均不打开串口，最后一条联网检查版本。

```sh
cx -v
cx guide
cx guide agent --json
cx doctor --json
cx send 1 "01 03 00 00 00 02" --hex --crc modbus --dry-run
cx update --check
```

[离线使用指南](doc/cx使用指南.md)随 cx 提供，不用另装 Skill。AI 可以从 `cx capabilities --json` 发现指南，用 `cx guide agent --json` 获取参数示例和操作边界，用 `cx schema send --json` 核对当前版本的参数。

桌面连上串口后，使用 `cx ps --json` 查会话 ID，`cx logs ID` 查看接收数据，`cx send --session ID AT --dry-run --json` 预演。核对命令后去掉 `--dry-run` 即可实发。同一系统账户、同一配置目录下的程序可直接收发，无需手动共享。若由 `cx open 1 -d` 持有串口，在「调试台 → CLI」即可查看。网络收发、多步脚本、配置管理和 Shell 补全见[命令行手册](doc/cx命令行.md)。从旧版自动化接口迁移见[串口命令迁移](doc/cx命令行.md#从旧版桌面接口迁移)。

## 从 1.x 迁移

先备份旧数据。1.x 不会通过「检查更新」升级到 2.x。请从 Releases 手动下载安装，之后桌面端和独立 cx 只检查更高的 2.x 版本。详见[平台限制与回退](doc/应用内升级.md)。新配置目录首次启动会自动迁移兼容设置、连接和预设。已有配置或需要补导时，同机使用「文件 → 从本机旧版迁移」，跨机器用旧版 ZIP 分别导入连接和预设。导入不会自动连接、发送或搬运登录密码和私钥路径。命令、串口日志和普通协议的历史可能包含明文。自动备份默认每 30 天执行。Windows 虚拟串口需安装 com0com。详见[桌面端说明](doc/Tauri桌面端.md)和[维护与排障](doc/桌面维护与排障.md)。

## 从源码开发

仅构建 `cx` 需要稳定版 Rust。桌面开发另需 Node.js 24、仓库指定版本的 pnpm 及 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
cargo build --release --locked --manifest-path native/cx/Cargo.toml --bin cx
python3 -B scripts/python/cx_release.py verify
pnpm install --frozen-lockfile --ignore-scripts
npm run dev
```

`npm run dev` 打开可见窗口。`npm run verify:project` 在后台验证 CLI、桌面、协议、兼容性与本机安装包。macOS 已有运行中的版本时使用 `SCX_ISOLATED_BUNDLE=1 npm run verify:project`。桌面包在 `native/desktop/target/distribution/`，CLI 归档在 `native/cx/target/distribution/`。

[测试与发版](doc/自动测试与发版.md) · [升级密钥与仓库切换](doc/应用内升级.md) · [版本历史](version.md) · [上游项目](https://github.com/SuperStudio/SuperConnectX)
