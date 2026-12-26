[中文](README.md) · [English](README_EN.md) · [日本語](README_JP.md)

# SuperConnectX

Tauri 2、Rust、Vue 3 を使ったデスクトップ端末と、単独で動作する Rust 製 CLI `cx` を提供します。シリアルドライバー、ポート番号、通信設定、ログ検索エンジンを共有します。

## インストール

[GitHub Releases](../../releases) でプレリリースを含む 2.x の一覧を確認してください。1.x のみの場合は、このリポジトリでは 2.x は未公開です。デスクトップ版には `cx` が含まれます。CLI だけを使う場合は右欄のファイルを展開してください。利用時に npm や Node.js は不要です。

| 環境 | デスクトップ | 単独 CLI |
| --- | --- | --- |
| macOS Apple Silicon | darwin-arm64.dmg または .zip | darwin-arm64-cli.tar.gz |
| macOS Intel | darwin-x64.dmg または .zip | darwin-x64-cli.tar.gz |
| Windows x64 | win32-x64.exe または win32-x64-portable.zip | win32-x64-cli.zip |
| Linux x64 | linux-x64.deb または linux-x64-portable.tar.gz / linux-x64.AppImage / linux-x64.snap | linux-x64-cli.tar.gz |

同じリリースの `SHA256SUMS` と照合してください。Windows で WebView2 がない場合、インストーラーがダウンロードします。macOS は WebKit、Linux は WebKitGTK を使います。

## 使い方

macOS は「アプリケーション」から初めて起動すると `cx` へのリンクを作成します。Windows はインストーラーがユーザーの PATH に追加し、Linux の deb は `/usr/bin/cx` を配置します。新しい端末で `cx -v` を確認してください。macOS で見つからない場合は「ツール」から cx コマンドを有効にできます。

ローカルループバックで端末の操作を確認できます。シリアル、TCP、UDP、Telnet、SSH、画面分割、ログ検索、アクティブモードにも切り替えられる FTP クライアントに対応します。デスクトップで接続中のシリアルポートは `cx ps --json` でセッション ID を確認し、そのまま利用できます。

展開した `./cx` または `.\cx.exe` を直接実行できます。PATH 設定後、以下のコマンドでポートを開かずに動作を確認できます。

```sh
cx -v
cx doctor --json
cx send 1 AT --dry-run
cx update --check
```

単独版は `cx update`、同梱版はアプリ内の更新機能を使います。1.x のデータを先にバックアップしてください。1.x から 2.x への移行には手動インストールが必要です。移行後はアプリと単独版 CLI ともに 2.x 内の更新のみを確認します。2.x の新規環境には対応する設定、接続、プリセットを移行します。ポータブル版は `superconnectx.portable` を含めて展開し、更新時はフォルダごと交換します。Windows では WebView2、Linux では WebKitGTK 4.1 が必要です。設定はユーザー領域に保存します。ログやコマンド履歴には平文が残る場合があります。ツールから FTP サーバーを起動できます。Windows の仮想ポート管理には com0com が必要です。自動バックアップの初期設定は 30 日ごとです。`cx capabilities --json` と `cx schema send --json` で機能を確認できます。`cx open 1 -d` で作成したローカルセッションは CLI 間で共有できます。`cx guide agent --json` で自動化の手順を確認し、`cx send --session ID AT --dry-run` で送信内容を確認できます。ネットワーク送信と自動テストは[CLI ガイド](doc/cx命令行.md)を参照してください。

## 開発

CLI は `cargo build --release --locked --manifest-path native/cx/Cargo.toml --bin cx` でビルドできます。デスクトップ版には Node.js 24、pnpm、[Tauri の開発環境](https://v2.tauri.app/start/prerequisites/) が必要です。`pnpm install --frozen-lockfile --ignore-scripts` の後に `npm run dev` を実行します。リリース前の検証は `npm run verify:project` です。

[ドキュメント](doc/README.md) · [ディレクトリ構成](doc/目录架构.md) · [CLI](doc/cx命令行.md) · [CI とリリース](doc/自动测试与发版.md)
