[中文](README.md) · [English](README_EN.md) · [日本語](README_JP.md)

# SuperConnectX

SuperConnectX is a Tauri 2, Rust and Vue 3 desktop terminal with a standalone Rust command-line tool, `cx`. Both use the same serial driver, device numbering, connection preferences and log search engine.

## Install

Choose a 2.x build on [GitHub Releases](../../releases), including prereleases. If only 1.x is listed, this repository has yet to publish 2.x. Each desktop package includes `cx`. Standalone archives contain one binary. End users need no npm or Node.js installation.

| Platform | Desktop | Standalone CLI |
| --- | --- | --- |
| macOS Apple Silicon | darwin-arm64.dmg or .zip | darwin-arm64-cli.tar.gz |
| macOS Intel | darwin-x64.dmg or .zip | darwin-x64-cli.tar.gz |
| Windows x64 | win32-x64.exe or win32-x64-portable.zip | win32-x64-cli.zip |
| Linux x64 | linux-x64.deb or linux-x64-portable.tar.gz / linux-x64.AppImage / linux-x64.snap | linux-x64-cli.tar.gz |

Check the filename and `SHA256SUMS` on the same release page. Windows setup may download WebView2 if missing. macOS uses WebKit and Linux uses WebKitGTK.

## Use

The macOS app links `cx` on first launch from Applications. Windows setup adds its folder to your user PATH. The Linux deb installs `/usr/bin/cx`. Open a new terminal and run `cx -v`. On macOS, use the Tools menu to enable the command if the link directory is missing from PATH.

Open a loopback tab to try the desktop without connecting a device. Serial, TCP, UDP, Telnet and SSH sessions support split views, search and scrollback. An FTP client with active fallback and a local MCP service are available. MCP is disabled by default. For serial access, disconnect the active owner before switching between the GUI and CLI.

Run `./cx` or `.\cx.exe` after extraction. With `cx` on PATH, try these commands without opening a port.

```sh
cx -v
cx doctor --json
cx send 1 AT --dry-run
cx update --check
```

Use `cx update` for standalone installations. Upgrade a bundled CLI through the desktop app. Back up 1.x data first. Install 2.x manually when moving from 1.x. The desktop app and standalone CLI then check only for newer 2.x releases. A fresh 2.x profile imports supported settings, connections and presets. For portable builds, extract the entire archive, keep `superconnectx.portable` and replace the whole folder on upgrade. Windows requires WebView2 and Linux requires WebKitGTK 4.1. Settings stay in the user profile. Imported presets, serial logs and command history may contain plain text. Open Tools to start an FTP server or manage virtual port pairs on Windows with com0com. Automatic backups default to a 30-day interval. Use `cx capabilities --json` and `cx schema send --json` to discover commands. CLI clients can share a local session started with `cx open 1 -d`. Use `cx gui ls` to access desktop sessions via local MCP. See the [CLI guide](doc/cx命令行.md) for network requests, test scripts and shell completion.

## Develop

Build the CLI with `cargo build --release --locked --manifest-path native/cx/Cargo.toml --bin cx`. For desktop builds install Node.js 24, pnpm and [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), then run `pnpm install --frozen-lockfile --ignore-scripts` and `npm run dev`. Use `npm run verify:project` for the release checks.

[Documentation](doc/README.md) · [Source tree](doc/目录架构.md) · [CLI](doc/cx命令行.md) · [CI and releases](doc/自动测试与发版.md)
