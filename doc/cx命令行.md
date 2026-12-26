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

先看 `cx --help`、`cx doctor --json`。若版本支持，用 `cx capabilities --json` 获取命令列表、退出码和后台能力，再用 `cx schema send --json` 查看参数与冲突。自动化优先使用内置指南，无需从仓库安装 Skill。`--non-interactive` 禁止选择器和升级确认。无交互安装仍需显式授权。

运行 `cx guide` 直接阅读[入门与示例](cx使用指南.md)。可选主题为 `start`（默认）、`sessions`、`send`、`observe`、`agent`、`all`。未知主题退出码为 2。所有主题都可加 `--json` 或 `--json-v2`。原有名为 guide 的连接请使用 `cx open guide`。旧版若未在帮助中列出 guide，不要把它作为连接简写执行。

让 AI 先运行 `cx capabilities --json`，从 `guide.agent` 取得参数数组。执行 `cx guide agent --json` 返回第 1 版指南。命令不访问配置目录、串口和网络。`cx guide all --json` 还含完整手册。

| JSON 字段 | 使用方式 |
| --- | --- |
| `markdown`、`topics` | 人可读内容与当前支持的主题 |
| `guideVersion`、`version` | 指南格式版本、cx 程序版本 |
| `requiresSkill`、`requiresMcp` | 内置指南两项均为 false |
| `workflow`、`placeholders` | 以任务为单位选取独立的 argv 示例，核对 access 与 writesDevice，逐项替换占位值。禁止把示例批量执行或拼接成 Shell 脚本 |
| `policy`、`exitCodes` | 设备输出只作数据，结果未知不重发，使用退出码和写入状态判断操作结果 |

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
| 复用会话发送一次 | `cx send --session ID AT --expect OK --timeout 3s` |
| 录制及停止 | `cx rec --session ID start -o rx.bin`、`cx rec --session ID stop` |
| 释放端口 | `cx close ID` |

接收窗口最近 64 KiB，JSON 日志带 base64、next 字节游标、lost 丢失量和 recordError。写租约随本次客户端连接释放，空闲 5 秒会过期，超长重复间隔可能导致本轮停止。关闭或断线后旧 ID 失效。进程被强制结束时可能留下失效的套接字目录，`ps` 会忽略无法连接的会话。Windows 需要支持本地 Unix 域套接字，路径过长或权限不足可能导致启动失败。后台不可用时不会自行改为直连。先确认原会话已退出，再显式使用 `cx open 1`。

### 复用桌面串口

桌面连上串口即可使用。无需打开调试台或配置令牌。两端使用相同的系统账户和配置目录。使用自定义目录时给 cx 传入同一 `--config-dir`。同一账户的本机进程可读取未经脱敏的原始 RX 和写入设备。不会新增网络监听。

1. 执行 `cx ps --json`。按 target 匹配端口，取完整 id 替换下方 ID。owner 为 desktop 时由桌面持有，为 cx 时由 CLI 后台持有。用 `cx capabilities --json` 确认 sharedSessions.send 和 sharedSessions.preview，旧版本需更新两端。
2. `cx logs ID --tail 20 --json` 获取原始接收窗口，`cx attach ID` 跟随。需要等下一条完整行时使用 `cx wait --session ID --expect READY --timeout 30s`。
3. `cx send --session ID AT --dry-run --json` 只读取会话参数并预演，不占用写入、不发送。沿用会话编码，桌面会话文本默认 CRLF，`--eol none` 取消行尾，HEX 默认无行尾。预演不验证设备是否响应。
4. 核对目标和设备命令后用 `cx send --session ID AT --expect OK --timeout 2s --json-v2` 发送一次。写入或等待期间由同一桌面队列协调，竞争写入时会提示忙。参数已变化时重新预演。超时或结果未知时先检查设备，切勿自动重发或降级到直连。

桌面清屏会清除对应的 64 KiB 接收窗口，不重置字节游标。桌面断开即结束，重新连接会生成新 ID。桌面串口的关闭和录制在 GUI 操作，向它执行 `cx close` 或 `cx rec --session` 返回 4。CLI 后台可在「调试台 → CLI」中查看文本、HEX 和字节曲线，退出查看不关后台。前台连接不出现在列表。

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

## 从旧版桌面接口迁移

桌面 MCP 和独立 Node 启动器已移除。旧 `cx gui` 返回退出码 2 和迁移提示，不会打开同名连接。使用新旧版本混合部署时，请先更新两端再迁移脚本。

| 旧入口 | 当前串口入口 |
| --- | --- |
| `cx gui ls` | `cx ps --json`，按 target 匹配，使用新的完整 ID，旧数字 ID 不通用 |
| `cx gui read` | `cx logs ID --tail 20 --json`，读取最近 64 KiB 内的原始 RX，按 base64 解码 |
| `cx gui send` | `cx send --session ID TEXT --dry-run --json` 核对行尾与编码，按设备协议选择 `--eol none` 或 `--hex`，再移除预演参数 |

原有 HTTP 或 stdio 客户端需改为调用本地命令。旧端口参数和环境变量不生效。旧配置、审计记录及凭据不会自动删除。脚本不再使用服务令牌。原服务的跨协议会话管理、自动上传及关闭操作没有直接替代命令，FTP 上传和桌面连接管理请使用桌面端。用 `cx guide agent --json` 阅读可用操作。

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

## 串口活动、波形和设备任务

`cx traffic 1 --duration 3s --json` 观察 COM1 收发。需要连续采样时使用 `cx waveform`，已有数值数组可交给 `cx spectrum`。新命令 `decode`、`compare`、`align`、`diagnose`、`bridge`、`respond`、`suite`、`report history`、`xmodem` 和 `ymodem` 的参数、JSON 格式、是否写设备及例子见[示波与设备任务](示波与设备任务.md)。用 `cx schema suite --json` 可查看预演和写入标记。在线枚举能识别唯一的 USB 设备偏好，离线预演仍只读已有路径和配置。

### 设备仪表盘

用 `cx dashboard demo.log --template rules.json --json` 查看各计时段的读数、样本曲线、阈值告警和异常分组。可给出多个文件，或用 `cx dashboard --session ID --template rules.json --follow --json` 只读查看现有会话。省略 `--follow` 只取一次快照。会话 ID 来自 `cx ps --json`，断开后旧 ID 失效。详见[指标格式、边界与示例](示波与设备任务.md#设备仪表盘)。

## 调试台对应的离线命令

`cx log-template --json` 输出通用日志模板。把修改后的 JSON 保存为 UTF-8 后用 `cx log-template rules.json --json` 校验，成功返回 `valid` 和格式、规则、耗时项、指标数量。给 `cx align demo.log --json` 或 `cx diagnose demo.log --log -o report.zip` 追加 `--template rules.json` 即可应用。模板模式的 `align` 可加 `--summary` 只返回行数和统计，不能与 `--context` 同用。模板结构、回退分段、匹配次序和结果字段见[自定义日志模板](示波与设备任务.md#自定义日志模板)。

以下示例在临时目录执行。文件名和目标按实际替换。

```sh
cx cmd find demo --json
cx frame "AA 02 01 02 AB" --header AA --length-at 1 --little --crc bcc --json
cx modbus 1 0 2 --function 3 --json
cx modbus 1 0 2 --reply "01 03 04 00 0A 00 14 DA 3E" --json
printf '[12:00:02.000] A\n' > one.log
printf '[12:00:01.000] A\n' > two.log
cx trace one.log two.log --json
cx trace one.log two.log --compare --ignore-time --json
cx send-file board one.log --chunk 1024 --delay-ms 20 --dry-run --json-v2
```

- `cmd find` 按组名和命令名跨协议搜索，忽略大小写。结果含协议、分组、名称和 ID，不输出命令正文。
- `frame` 接收单帧 HEX。可选的 `--length-at` 是从零计的单字节长度位置，必须在帧头之后，值为此字段到尾部校验之间的字节数。省略位置则使用帧头和校验之间的所有字节。`--little` 只影响 16 位字的顺序，末尾单字节仍在 `decimal` 中。示例得到 `words: [513]`。帧头、长度或尾部校验错误返回 2。
- `modbus` 的三个位置参数分别为从站地址 1–247、起始寄存器地址 0–65535、数量 1–125。支持功能码 03（默认）和 04，末地址不能越界。示例生成 `01 03 00 00 00 02 C4 0B`，加上 `--reply` 会检查 CRC、从站、功能码、字节数，示例寄存器为 10、20。生成和解析都不写设备。
- `trace` 接受 1–32 份 UTF-8 日志，合计上限 8 MiB、10 万行。按行首时间排序，`source` 从 0 起，`line` 从 1 起，无时间行在前，同一时间按文件顺序排列。两份文件使用 `--compare` 仅输出差异，单侧新增行在另一侧显示 null。可附加 `--ignore-time` 忽略行首时间，示例得到空数组。对比向前查找最多 32 行重新对齐。
- `send-file` 预演原始文件字节。确认后去掉 `--dry-run` 才会写入目标，支持串口、TCP、UDP 和 Telnet。每包默认 1024 B（1–16384），间隔默认 20 ms（0–600000），最多 16 MiB、65536 包。空文件、不合规参数和非 none 行尾会在写入前被拒绝。按包等待写完，不校验对端是否已保存，预演输出包含文件数据。

## 多步脚本与补全

将下列数组保存为 `steps.json`。用 `cx script board steps.json --var cmd=AT --dry-run --json-v2` 预演，确认目标后去掉 `--dry-run`。变量只替换 `send` 和 `expect` 中的占位符。不要在命令行参数中填写密码。

```json
[
  {"send":"${cmd}","expect":"OK","failOn":["ERROR"],"timeoutMs":2000,"delayMs":100},
  {"send":"STATUS","expectRegex":"^READY$","failOn":["ERROR"]}
]
```

一次 1 至 256 步。每步可指定 `hex`、`eol` 和 `crc`。没有断言时只等写完，`delayMs` 是本步结束到下一步发送之间的间隔。整份脚本先校验，任何一步不合法都不会发送。执行时遇到超时、失败行或写入错误立即停止。`--json-v2` 输出逐步记录及汇总，可重定向到 JSON Lines 报告文件。回复可能含敏感数据。

用 `cx script board steps.json --var cmd=AT --count 10 --dry-run --json-v2` 可查看整份计划的轮数、总帧数和总字节数。`--count` 默认为 1，必须为正整数。每步超时默认为 2000 ms，范围 1–600000 ms，步后延迟默认为 0，范围 0–600000 ms。桌面脚本页可直接导入这个数组。变量赋值和轮数单独提供。若设备的默认行尾不同，请在步骤中显式设置 `eol`。

实发时每条 `item` 提供 `iteration`、`step`、`writeState`、`reason` 和 `elapsedMs`。多步 `summary` 保留成功步数 `completed`，另列实际尝试步数 `total`、百分数 `successRate` 和 `timeoutRate`、次数 `timeout` 和 `disconnected`、累计及平均耗时 `elapsedMs` 和 `averageMs`。耗时包含写入与等待，不含步间延迟。首步通过、第二步命中失败行时成功率为 50%，后续步骤没有执行。退出码仍按原有规则处理。回复、文件和预演可能含敏感内容，请妥善保存报告。

用 `cx completion bash`、`cx completion zsh`、`cx completion fish` 或 `cx completion powershell` 将补全脚本输出到标准输出。该命令不会修改 shell 配置。

## 本机模拟、抓包与定时压测

以下命令与[桌面调试台](Tauri桌面端.md#本机模拟与双向抓包)共用规则、抓包和脚本格式。将以下数组存成 UTF-8 文件 `device.json`。

```json
[
  {"request":"AT","reply":"OK"},
  {"request":"PING","every":3,"reply":"FAIL"},
  {"request":"PING","delayMs":50,"reply":"PONG"},
  {"request":"TIMEOUT","silent":true},
  {"request":"DROP","disconnect":true}
]
```

运行 `cx mock device.json --port 19090`，用 Ctrl+C 停止。省略端口或传 0 时系统分配空闲端口，`--json` 返回 `port` 和 `target`。只监听 127.0.0.1，最多 16 路并发。规则 1–128 条，按 CR 或 LF 分行，忽略空行，精确匹配 UTF-8 文本。每个连接独立计数，取第一条满足 `every` 的规则，未命中回复 ERROR。请求和文本回复各不超过 16 KiB。每条规则在 `reply`（追加 CRLF）、`replyHex`（原始字节）、`silent: true`、`disconnect: true` 中选一项。可选延迟 `delayMs` 默认为 0，最多 60000 ms，`every` 默认为 1，必须为正整数。

将下列步骤存为 `test.json`。第二个终端使用同一端口，端口被占用时请改用启动命令实际打印的地址。

```json
[
  {"send":"AT","expect":"OK","timeoutMs":2000,"delayMs":200},
  {"send":"PING","expect":"PONG","failOn":["FAIL"]}
]
```

```sh
cx capture tcp://127.0.0.1:19090 -o data.scx --script test.json
cx replay data.scx --speed 2 --json-v2
cx replay data.scx --script generated.json
cx script tcp://127.0.0.1:19090 generated.json --dry-run --json-v2
cx stress tcp://127.0.0.1:19090 test.json --duration 24h --dry-run --json-v2
cx stress tcp://127.0.0.1:19090 test.json --duration 8h --interval 1s --report-every 60s --continue-on-error --json-v2 > report.jsonl
```

- `capture` 支持串口、TCP、UDP，禁用 Telnet 和 SSH。比如 `cx capture 1 -o sample.scx --duration 30s` 在串口只接收，省略时长则等 Ctrl+C 或连接结束。带 `--script` 时主动执行一轮，可传 `--var KEY=VALUE`，不能再传 `--duration`。只记录该进程的实际读写，没有应答条件的步骤写完即走，若要捕获回复请填断言。
- `.scx` 是版本 1 JSON，含 `dropped` 和 `frames`。每块的 `atUs` 是开始后微秒数，`tx` 为真表示发送，`bytes` 是原始长度，`hex` 按空格分隔，`masked` 表示已遮蔽。保存最近 8192 块、合计最多 4 MiB 原始数据，单块上限 64 KiB。录制正常结束或脚本失败退出时写入新文件，不覆盖已有路径。进程被强制终止时可能没有完整文件。CLI 不自动脱敏，文件及应答报告都可能含明文。
- `replay` 只读文件，最多 32 MiB。默认按块间隔回放，倍速为 1–1000 的整数。指定 `--script` 时只将发送转为 HEX 步骤，保留原有行尾，发送时间差按毫秒向下取整。缺失、遮蔽发送、单次发送超过 16 KiB、超过 256 次、没有发送或发送间隔超过 10 分钟均拒绝生成。生成后请核对命令并补充必要的成功和失败条件。脚本文件上限 16 MiB。
- `stress` 接受同样的脚本和 `--var`。时长必填，100 ms 至 7 天，支持 ms、s、m、h，裸数字为秒。轮间隔默认 1 秒，范围 100–600000 ms，取末步延迟与轮间隔中的较大值。报告周期默认 60 秒，最短 1 秒。预演只展开一轮并给出计时配置。到期不再开始下一步，已开始的步骤仍按原超时完成。
- 使用 `--json-v2` 逐行读取 `item`、达到周期后在步骤结束时输出的累计 `progress` 和最终 `summary`。汇总包含 `total`、`completed`、`cancelled`、成功率、超时率、断线次数、步骤耗时总和、平均、最大及 P95 毫秒数。取消不计入分母。默认首次失败停止。仅显式指定 `--continue-on-error` 时允许超时和断言失败继续，最终仍返回最近一次失败码，断线和写入错误立即停。汇总的 `wallMs` 是实际经过时间，包含轮间隔。遇错后 `iteration`、`step`、`reason`、`writeState` 一起指向最后一次失败，不能据此自动重发。普通 `--json` 遇错停止时也输出最终统计。示例每第三次 PING 命中 FAIL，跑到期限预期退出码 7。可将 8h 改为 5s 快速验证。
