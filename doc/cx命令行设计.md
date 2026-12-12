# cx 命令行使用手册

`cx` 是可独立运行的 Rust 控制台程序。桌面应用无需启动。安装和升级直接使用 [GitHub Releases](../../../releases)，无需 npm、Node.js 或 WebView。构建实现见[共享核心](Rust共享核心与CLI实施方案.md)。

## 安装与检查

在发行页选择 `SuperConnectX-v<版本>-<平台>-cli.tar.gz` 或 Windows 的 `-cli.zip`，核对同页 `SHA256SUMS` 后解压。归档只有一个 `cx` 或 `cx.exe`。先执行 `./cx -v` 或 `.\cx.exe -v`，再视需要把所在目录加入 PATH。

完整包会按系统注册命令。安装后新开终端，再运行 `cx -v` 和 `cx doctor --json`。随桌面安装的程序应显示 `"managed": true`。

| 完整包 | 何时可以使用 `cx` | 如果找不到命令 |
| --- | --- | --- |
| macOS Apple Silicon / Intel | 拖入 `/Applications` 或 `~/Applications` 后首次打开，自动创建 `~/.local/bin/cx` 链接。若启动环境只有 `~/bin` 在 PATH 中则优先用它 | 选择「工具 → 启用终端命令 cx…」。确认后仅在 zsh 或 bash 的用户配置末尾追加路径。已存在的命令、链接和经重定向的目录会保留 |
| Windows x64 | NSIS 安装结束后将安装目录追加到当前用户 PATH，卸载时仅移除安装器新增的那一项 | 完全退出终端并重新启动，运行 `where.exe cx` 检查优先级。也可直接运行安装目录下的 `cx.exe` |
| Linux x64 | 安装 deb 后由系统包管理器提供 `/usr/bin/cx` | 运行 `command -v cx` 并核对 `/usr/bin` 是否在 PATH 中 |

Mac 上不会修改挂载镜像、下载目录或测试环境里的命令入口。可运行 `/Applications/SuperConnectX.app/Contents/MacOS/cx -v` 检查包内程序。若应用已移走，请用 `ls -l ~/.local/bin/cx` 核对旧链接，避免误删同名程序。启用菜单不会自动修改自定义 shell 配置路径。卸载时也可以删除当时确认添加的 `# SuperConnectX cx` 及其下一行。

`-v`、`-V`、`--version` 和 `version` 输出版本、编译目标、UTC 编译时间、提交摘要与 Rust 编译器。`--json` 另列平台、架构和更新仓库。`doctor` 显示实际路径、配置目录、签名能力和安装类型。`managed=true` 表示由桌面包管理。独立版运行 `cx update` 确认安装，无人值守使用 `cx update --yes`。未内置公钥时只允许查询，详见[升级配置](应用内升级.md)。

## 不访问设备的例子

```sh
cx send 1 AT --dry-run
cx send 1 "01 03 00 00 00 02" --hex --crc modbus --dry-run
cx crc modbus "01 03 00 00 00 02"
printf 'ready\r\nERROR timeout\r\n' | cx rec - -o demo.log
cx index demo.log -o demo.idx
cx search ERROR -f demo.log --index demo.idx --json
```

默认文本帧是 `41 54 0D 0A`，第二条末尾应有 `C4 0B`。最后一条只命中第 2 行。示例使用全新目录，`rec` 拒绝覆盖现有文件。`--dry-run` 不枚举或打开设备，可读取本地已有配置。数字目标在 Unix 上优先使用已保存的别名表。无映射时按同名 COM 的偏好或默认值预演。预演不会验证驱动和在线状态。

## 连接与交互

以下示例会枚举或访问设备。连接前请改用你确认过的目标，先断开同一端口的桌面或其他会话。

| 命令 | 行为 |
| --- | --- |
| `cx` | 交互终端显示设备并等待选择，非交互输入输出显示帮助 |
| `cx ls -l --json` | 列出全部类型和别名。`list` 等同 `ls`，`-a` 兼容显式列出全部的脚本 |
| `cx info 1` | 显示解析后的在线设备和参数，不打开端口 |
| `cx 1 115200` | 等同 `cx open 1 --baud 115200`。数字代表 COM 编号，非列表下标 |
| `cx open my-board` | 使用已保存的串口连接名称，也可传真实路径 |
| `cx cmd ls` | 列出串口命令组及预设名称，不打印命令正文 |

交互按行发送。`/help` 查看本地命令，`/hex 01 03` 发送原始 HEX，`/view hex` 和 `/view text` 改接收显示，`/set eol lf` 改行尾，`/save` 保存当前端口参数。`//abc` 发出 `/abc`。`/quit`、`/exit` 或输入结束退出。

命令行显式参数优先于指定连接，之后依次使用端口偏好和默认 9600 8N1、UTF-8、CRLF。`--config-dir DIR` 可指定独立配置目录。参数包括 `--baud`、`--encoding`、`--data-bits`、`--parity`、`--stop-bits`、`--flow`、`--dtr`、`--rts`、`--open-timeout` 和 `--write-timeout`。最后两个使用毫秒。平台限制见[桌面说明](Tauri桌面端.md)。

## 发送和等待

```sh
cx send 1 AT --until OK --timeout 3s --json
cx send 1 "1A" --hex --no-wait
cx send 1 AT --count 3 --every 500ms
cx run 1 "初始化" --dry-run
cx run 1 "初始化" --until OK --timeout 3s
```

文本按目标编码发送。`--hex` 默认无行尾，`--eol crlf|lf|cr|none` 可指定。`--crc modbus|bcc|lrc|sum8` 按正文和行尾计算。`--raw` 读取标准输入原始字节并原样输出回复。单包最大 16 KiB。

默认超时 2 秒。`--until` 在收到的字节流中匹配按端口编码转换的文本，可以跨读取批次。未指定结束标志时收到数据后等待 200 毫秒静默。`--no-wait` 只等写完。超时不自动重发，失败停止后续重复。命令组按保存顺序执行，默认只等写完。加 `--until` 后每条分别等待。使用 `--json` 时每次应答一行，`base64` 保存原始回复，`reason` 说明停止原因。最多保留 64 KiB 回复。

## 录制与检索

`cx rec 1 -o rx.bin -t 5m --split 10MiB --max-bytes 100MiB` 前台记录接收字节。分卷依次为 `rx.bin`、`rx.bin.1` 等。时间单位支持 ms、s、m、h，容量支持 B、KiB、MiB、GiB。标准输入 `-` 可用大小限制，不能配合 `-t`。原始录制文件不自动解码或脱敏。

`cx search ERROR -f demo.log --from-line 1 --limit 100 --json` 搜索静态文件，输出行号、字节偏移和文本。索引由 `cx index demo.log -o demo.idx` 创建，输入变更后应重建。脚本读取标准输出，诊断在标准错误。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功，包括未发现更新 |
| 1 | I/O、更新、配置或其他运行错误 |
| 2 | 参数、帧或编码不合法 |
| 3 | 目标、连接名或命令组不存在 |
| 4 | 端口占用或权限不足 |
| 5 | 等待应答超时 |
| 6 | 回复超限 |
| 130 | 发送等待被取消 |

当前仅支持前台直连。不提供 `rec -d`、`ps`、`logs -f`、`stop`、GUI 双向附加或网络协议 CLI。SSH、Telnet、TCP、UDP、FTP 和桌面 MCP 操作从完整桌面端进入。
