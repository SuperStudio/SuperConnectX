# cx 命令行使用手册

`cx` 是可独立运行的 Rust 控制台程序。桌面应用无需启动。安装和升级直接使用 [GitHub Releases](../../../releases)，无需 npm、Node.js 或 WebView。构建实现见[共享核心](cx开发与测试.md)。

## 安装与检查

在发行页选择 `SuperConnectX-v<版本>-<平台>-cli.tar.gz` 或 Windows 的 `-cli.zip`，核对同页 `SHA256SUMS` 后解压。归档只有一个 `cx` 或 `cx.exe`。先执行 `./cx -v` 或 `.\cx.exe -v`，再视需要把所在目录加入 PATH。

完整包会按系统注册命令。安装后新开终端，再运行 `cx -v` 和 `cx doctor --json`。随桌面安装的程序应显示 `"managed": true`。

| 完整包 | 何时可以使用 `cx` | 如果找不到命令 |
| --- | --- | --- |
| macOS Apple Silicon / Intel | 拖入 `/Applications` 或 `~/Applications` 后首次打开，自动创建 `~/.local/bin/cx` 链接。若启动环境只有 `~/bin` 在 PATH 中则优先用它 | 选择「工具 → 启用终端命令 cx…」。确认后仅在 zsh 或 bash 的用户配置末尾追加路径。已存在的命令、链接和经重定向的目录会保留 |
| Windows x64 | NSIS 安装结束后将安装目录追加到当前用户 PATH，卸载时仅移除安装器新增的那一项 | 完全退出终端并重新启动，运行 `where.exe cx` 检查优先级。也可直接运行安装目录下的 `cx.exe` |
| Linux x64 | 安装 deb 后由系统包管理器提供 `/usr/bin/cx` | 运行 `command -v cx` 并核对 `/usr/bin` 是否在 PATH 中 |

Mac 上不会修改挂载镜像、下载目录或测试环境里的命令入口。可运行 `/Applications/SuperConnectX.app/Contents/MacOS/cx -v` 检查包内程序。若应用已移走，请用 `ls -l ~/.local/bin/cx` 核对旧链接，避免误删同名程序。启用菜单不会自动修改自定义 shell 配置路径。卸载时也可以删除当时确认添加的 `# SuperConnectX cx` 及其下一行。

`-v`、`-V`、`--version` 和 `version` 输出版本、编译目标、UTC 编译时间、提交摘要与 Rust 编译器。`--json` 另列平台、架构和更新仓库。`doctor` 显示实际路径、配置目录、签名能力和安装类型。`managed=true` 表示由桌面包管理。Windows 和 Linux 免安装版请连同 `superconnectx.portable` 整包替换。独立版运行 `cx update` 确认安装，无人值守使用 `cx update --yes`。未内置公钥时只允许查询，详见[升级配置](应用内升级.md)。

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

## 离线发现

先看 `cx --help`、`cx doctor --json`。若版本支持，用 `cx capabilities --json` 获取命令列表、退出码和后台能力，再用 `cx schema send --json` 查看参数与冲突。自动化可使用[独立 CLI Skill](../skills/superconnectx-cli/SKILL.md)。`--non-interactive` 禁止选择器和升级确认。无交互安装仍需显式授权。

| 本地查询 | 行为 |
| --- | --- |
| `cx profile ls`、`cx profile show board` | 查看已保存的串口参数，重名时用路径核对。不会枚举设备 |
| `cx cmd show demo` | 查看顺序、延时和逐条封包选项，空值表示沿用预设默认规则 |
| `cx cmd ls` | 列出串口命令组及预设名称，不打印命令正文 |

## 连接与交互

以下示例会枚举或访问设备。连接前请改用你确认过的目标，先断开同一端口的桌面或其他会话。

| 命令 | 行为 |
| --- | --- |
| `cx` | 交互终端显示设备并等待选择，非交互输入输出显示帮助 |
| `cx ls -l --json` | 列出全部类型和别名。`list` 等同 `ls`，`-a` 兼容显式列出全部的脚本 |
| `cx info 1` | 显示解析后的在线设备和参数，不打开端口 |
| `cx 1 115200` | 等同 `cx open 1 --baud 115200`。数字代表 COM 编号，非列表下标 |
| `cx open my-board` | 使用已保存的串口连接名称，也可传真实路径 |

交互终端按行发送，管道也按行处理。macOS 和 Linux 支持方向键和 Tab 补全，Windows 使用系统行输入。

| 会话内命令 | 行为 |
| --- | --- |
| `/help`、`/status`、`/stats` | 查看帮助，或查看当前端口、波特率和收发计数 |
| `/hex 01 03`、`//abc` | 发送原始 HEX，或发送以斜杠开头的文本 `/abc` |
| `/view hex`、`/view text` | 切换接收显示方式 |
| `/set baud 115200`、`/set eol lf`、`/save` | 调整速率、行尾，或保存当前端口参数 |
| `/cmd`、`/run demo` | 列出预设，或在当前连接执行命令组，仅等写完 |
| `/rec start rx.bin`、`/rec stop` | 开始或停止录制接收字节，拒绝覆盖文件 |
| `/history`、`/clear` | 查看或清空本地操作历史，历史不记录发送正文 |
| `/reconnect` | 重新核对端口并尝试重连，失败可能结束会话，旧命令不会重放 |
| `/quit`、`/exit` | 退出会话，输入结束也会退出 |

无效 HEX 和行尾只会提示错误。

### 连接参数

命令行显式参数优先于指定连接，之后依次使用端口偏好和默认 9600 8N1、UTF-8、CRLF。`--config-dir DIR` 可指定独立配置目录。参数包括 `--baud`、`--encoding`、`--data-bits`、`--parity`、`--stop-bits`、`--flow`、`--dtr`、`--rts`、`--open-timeout` 和 `--write-timeout`。最后两个裸数字为毫秒，0 至 60000 ms。等待、间隔和录制时长的裸数字为正整数秒。均支持显式 ms、s、m、h。平台限制见[桌面说明](Tauri桌面端.md)。

## 发送和等待

```sh
cx send 1 "1A" --hex --no-wait
cx send 1 AT --count 3 --every 500ms
cx run 1 "初始化" --dry-run
cx run 1 "初始化" --expect OK --fail-on ERROR --timeout 3s
```

文本按目标编码发送。`--hex` 默认无行尾，`--eol crlf|lf|cr|none` 可指定。`--crc` 按正文和行尾计算，例如 `--crc CRC-32`。`--raw` 读取标准输入原始字节并原样输出回复。单包最大 16 KiB。

`cx run` 按每条预设的 hexMode、appendNewline 和 appendCrc 封包。CLI 没有底栏，旧记录默认文本并沿用端口换行偏好。HEX 默认裸发，显式要求校验时读取端口 crcMethod，缺省用 CRC-16/MODBUS。命令组的校验字节顺序与桌面一致，独立 `cx send --crc modbus` 保持低字节在前。桌面与 CLI 共用 105 种 CRC 参数，预设另支持 6 种非 CRC 校验。独立命令可用 `bcc`、`lrc`、`sum8`、`sum16`、`sum16-neg`。完整列表见 `cx capabilities --json` 的 `checksums`。发送前可以用 `cx run 1 demo --dry-run` 逐帧核对。

默认超时 2 秒。`--until` 在收到的字节流中匹配按端口编码转换的文本，可以跨读取批次。未指定结束标志时收到数据后等待 200 毫秒静默。`--no-wait` 只等写完。超时不自动重发，失败停止后续重复。命令组按保存顺序执行，默认只等写完。加 `--until` 后每条分别等待。使用 `--json` 时每次应答一行，`base64` 保存原始回复，`reason` 说明停止原因。最多保留 64 KiB 回复。

### 判定设备回复

先离线检查 `cx send 1 AT --eol crlf --dry-run --json-v2`，应看到 `41 54 0D 0A`。预演不会确认在线状态。未知别名的 `resolvedTarget` 为 null，可加 `--strict-target` 使其退出 3。`cx run 1 demo --count 3 --dry-run --json-v2` 只列一轮，汇总给出 `totalFrames` 和 `totalBytes`。MODBUS 可用 `--crc-order low-first` 或 `high-first` 指定顺序。

通过 `cx info 1` 核对在线设备，确认支持 AT 并允许写入后再执行以下示例。

```sh
cx send 1 AT --eol crlf --expect OK --fail-on ERROR --timeout 3s --json-v2
```

`--expect` 精确匹配完整行，保留空格和大小写。CR、LF、CRLF 都结束一行。`--expect-regex '^OK$'` 使用 Rust 正则。两者与 `--until`、`--no-wait` 互斥。可重复指定 `--fail-on`，同一行失败优先。上例完整 OK 行退出 0，ERROR 行退出 7。只有 NOT OK 或缺少行尾的 OK 时退出 5。旧 `--until OK` 仍匹配 NOT OK 中的子串。

`--json-v2` 和 `--json` 互斥。新模式使用 UTF-8 JSON Lines。单次请求读 result，重复执行、命令组和搜索读 item 与 summary。按 `iteration`、`step` 定位失败。`sent`、`writeState` 和 `reason` 记录写入及停止状态，无法确定写入量时为 null。文本无法解码时查看 base64。`expectationMet=null` 表示没有设置行断言。写完或命中子串都不足以证明设备执行成功，超时、部分写入或状态未知时不要自动重发。

## 本机后台会话

用 `cx open 1 -d --json` 启动一个独占设备的 CLI 进程。后续命令使用相同用户和配置目录，把下列 ID 替换为返回的随机会话号。会话由同一系统账户管理，拥有该账户访问权限的本地进程可以发起写入和关闭。需多人隔离时使用不同系统账户。

| 操作 | 命令 |
| --- | --- |
| 查看或只读附加 | `cx ps --json`、`cx attach ID`，Ctrl+C 退出查看 |
| 查看最近接收行或跟随 | `cx logs ID --tail 100`、`cx logs ID -f` |
| 只等新行 | `cx wait --session ID --expect READY --timeout 30s` |
| 在授权会话内发送一次 | `cx send --session ID AT --expect OK --timeout 3s` |
| 录制及停止 | `cx rec --session ID start -o rx.bin`、`cx rec --session ID stop` |
| 释放端口 | `cx close ID` |

接收窗口最近 64 KiB，JSON 日志带 base64、next 字节游标、lost 丢失量和 recordError。写租约随本次客户端连接释放，空闲 5 秒会过期，超长重复间隔可能导致本轮停止。关闭或断线后旧 ID 失效。进程被强制结束时可能留下失效的套接字目录，`ps` 会忽略无法连接的会话。Windows 需要支持本地 Unix 域套接字，路径过长或权限不足可能导致启动失败。后台不可用时不会自行改为直连。先确认原会话已退出，再显式使用 `cx open 1`。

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
| 7 | 命中显式失败行 |
| 130 | 发送等待被取消 |

## 网络与桌面会话

`cx send` 和 `cx script` 的目标可写成 `tcp://主机:端口`、`udp://主机:端口` 或 `telnet://主机:端口`。TCP 和 Telnet 按字节流处理，UDP 每帧发一个数据报。文本默认追加 CRLF，使用 `--eol none` 取消。串口速率、流控等参数不适用于网络目标。

```sh
cx send tcp://127.0.0.1:9000 PING --expect PONG --dry-run
cx send udp://127.0.0.1:9001 "00 FF" --hex --dry-run
cx send telnet://127.0.0.1:2323 STATUS --dry-run
```

预演不解析 DNS，也不连接服务器。实际发送前请核对目标和协议。明文协议不适合传输凭据。`cx ssh user@host -p 22` 调用系统 OpenSSH，沿用系统配置与 known_hosts，需安装 ssh 客户端。`--non-interactive` 使用 BatchMode，交互 SSH 不输出 JSON，退出码来自系统 ssh。

如需操作已有桌面连接，请先在桌面启用 [MCP](MCP.md)，将令牌通过当前进程环境变量 `SCX_MCP_TOKEN` 提供。不要把令牌写入脚本。下面的 ID 替换为列表中的会话号。

| 命令 | 行为 |
| --- | --- |
| `cx gui ls --json` | 列出桌面会话，默认连接本机 32180 端口，可用 `--port` 指定 |
| `cx gui read ID --json` | 读取近期输出，只读权限即可 |
| `cx gui send ID "STATUS" --json` | 申请写租约，按桌面 MCP 规则发送一次，再释放租约。需要读写权限 |

`cx gui` 不接管端口，也不关闭桌面连接。反向从桌面附加到 `cx open -d` 的后台串口暂不支持。FTP 文件传输从桌面端操作。

## 管理连接和预设

创建和替换从标准输入读取 JSON。下列 POSIX shell 示例只写临时目录。替换会整体更新目标的串口参数或整组预设，未指定的参数采用默认值。删除组会同时删除其命令。

```sh
dir=$(mktemp -d)
printf '%s' '{"name":"COM7","baud":115200}' | cx --config-dir "$dir" config profile create board
printf '%s' '[{"name":"查询","command":"AT","appendNewline":true}]' | cx --config-dir "$dir" config group create demo
cx --config-dir "$dir" run board demo --dry-run
printf '%s' '{"name":"COM7","baud":9600}' | cx --config-dir "$dir" config profile replace board --yes
cx --config-dir "$dir" config group delete demo --yes
cx --config-dir "$dir" config profile delete board --yes
```

创建遇到同名记录会失败。替换和删除必须指定 `--yes`，不会改动同名网络连接。桌面已打开的连接不会自动切换参数。

## 多步脚本与补全

将下列数组保存为 `steps.json`。用 `cx script board steps.json --var cmd=AT --dry-run --json-v2` 预演，确认目标后去掉 `--dry-run`。变量只替换 `send` 和 `expect` 中的占位符。不要在命令行参数中填写密码。

```json
[
  {"send":"${cmd}","expect":"OK","failOn":["ERROR"],"timeoutMs":2000,"delayMs":100},
  {"send":"STATUS","expectRegex":"^READY$","failOn":["ERROR"]}
]
```

一次 1 至 256 步。每步可指定 `hex`、`eol` 和 `crc`。没有断言时只等写完，`delayMs` 是本步结束到下一步发送之间的间隔。整份脚本先校验，任何一步不合法都不会发送。执行时遇到超时、失败行或写入错误立即停止。`--json-v2` 输出逐步记录及汇总，可重定向到 JSON Lines 报告文件。回复可能含敏感数据。

用 `cx completion bash`、`cx completion zsh`、`cx completion fish` 或 `cx completion powershell` 将补全脚本输出到标准输出。该命令不会修改 shell 配置。
