# cx 开发与测试

[命令行手册](cx命令行.md) · [目录架构](目录架构.md) · [自动测试与发版](自动测试与发版.md)

`native/cx` 是独立 Cargo 工作区。CLI 和桌面共用 [scx-core](../native/cx/core/src/lib.rs) 的设备、串口、预设、编码和存储逻辑，以及 [scx-log-engine](../native/log-engine/src/lib.rs) 的检索实现。桌面另用 [scx-terminal-core](../native/terminal-core/src/lib.rs) 管理 VT 状态。除复用桌面串口需打开桌面和 `cx ssh` 使用系统客户端外，常规操作无需启动桌面、Node 或常驻服务。

## 按行为定位代码

| 要改的行为 | 入口与约束 |
| --- | --- |
| 命令、简写、时长 | [main.rs](../native/cx/cli/src/main.rs) 的 `parse` 识别全局选项和合法简写，再交给 [args.rs](../native/cx/cli/src/args.rs)。新增选项要核对 [discover.rs](../native/cx/cli/src/discover.rs) 输出的单位、条件必填和互斥项 |
| 编号与串口配置 | [device.rs](../native/cx/cli/src/device.rs)（模块根，`device/` 下分 `paths`/`scan`/`target`/`commands`/`send`/`interactive`/`timing`）的 `Target::resolve` 按显式参数、已保存连接、端口偏好、默认值取值。[设备枚举](../native/cx/core/src/ports.rs) 和 [编号缓存](../native/cx/core/src/port_aliases.rs) 分开，预演不调用系统枚举 |
| 预设顺序和帧 | [commands.rs](../native/cx/core/src/commands.rs) 按组与序号取步骤。`preset_frames` 处理缺省值与显式关闭，[wire.rs](../native/cx/core/src/wire.rs) 生成最终字节。改变校验顺序时同时核对单发和桌面预设 |
| 交互与录制 | [editor.rs](../native/cx/cli/src/editor.rs) 负责终端编辑与历史过滤，`interactive` 处理本地命令。独立录制走 [capture.rs](../native/cx/core/src/capture.rs)，分卷不得覆盖旧文件 |
| JSON 与错误 | [events.rs](../native/cx/cli/src/events.rs) 封装 v2 事件。旧 `--json` 的列表和逐行输出要分别回归。错误不能泄漏发送正文，写入量未知时不可报告为零 |
| 交付与更新 | [版本筛选](../native/cx/core/src/releases.rs) 按版本和目标筛选附件，[update.rs](../native/cx/cli/src/update.rs) 检查托管状态和签名。[cx_release.py](../scripts/python/cx_release.py) 比较独立归档和桌面内置程序的字节 |

## 命令解析与 Windows 启动回归

在 Windows 调试构建中运行 `cx ps --json` 或 `cx guide agent --json`，旧实现会在进入命令处理前报主线程栈溢出。原因是 clap 构建父级和仪器命令时，两组大量的临时值同时占用栈空间。

[args.rs](../native/cx/cli/src/args.rs) 的 `Action` 将仪器、调试台和常规命令作为同级分组逐组展开，上一组构造完成后即可释放栈帧。[main.rs](../native/cx/cli/src/main.rs) 的 `run` 分别交给 `instruments::run`、`run_bench` 和常规命令分支。用户仍直接输入 `cx script`、`cx dashboard` 等，帮助、补全、简写和参数说明沿用原有格式。

给定 1 MiB 测试线程栈 → 构造全部命令并解析各组代表参数 → 有效调用成功，缺少必填模板的仪表盘命令返回参数错误。测试不执行命令，不访问设备。以下命令在仓库根目录运行，预期全部通过。

```sh
cargo test --locked --manifest-path native/cx/Cargo.toml -p scx-cli --bin cx top_level_commands_fit_one_mib_stack
cargo test --locked --manifest-path native/cx/Cargo.toml -p scx-cli --test sharing
```

[sharing.rs](../native/cx/cli/tests/sharing.rs) 的 `desktop_session_can_preview_and_send_exact_bytes_without_reopening` 和 `agent_examples_parse_and_offline_samples_run_without_a_profile` 另起真实调试版进程，检验会话发现、预演和离线指南。两套测试均由 [CI](../.github/workflows/ci.yml) 的 `cx_release.py verify` 通过 `cargo test --workspace` 收集，本地可运行 `npm run verify:cx`。

## 共享仪器

[仪器命令](../native/cx/cli/src/instruments.rs) 通过 `Action::Instruments` 展开到顶层。与桌面共用 Rust 解析、测量、任务和报告。默认启用 `scx-core/instruments`，只用录制模块的 [scx-capture](../native/capture/Cargo.toml) 关闭默认特性，以保持原锁文件和依赖边界。更改依赖后都要验证 `cargo check --locked --manifest-path native/capture/Cargo.toml` 和 `npm run verify:cx`。新套件包含 [test_cx.py](../scripts/python/test_cx.py) 的 `check_bench → check_instruments`，通过真实子进程和回环测试。见[调用链、场景和 CI 对照](示波与设备任务.md#实现与验收)。

## 新增功能的实现与回归

| 入口 | 调用顺序与失败行为 | 自动化验收 |
| --- | --- | --- |
| [CRC 参数](../apps/superconnectx/src/core/crc.json) | [桌面引擎](../apps/superconnectx/src/core/DataCheckEngine.ts) 与 [Rust 引擎](../native/cx/core/src/crc.rs) 共用十六进制参数，按位宽反转和掩码，保留 MODBUS 字节序兼容 | `reference_checks` 校验标准向量，`npm run test:parity` 逐项对照 111 种预设校验 |
| [网络请求](../native/cx/cli/src/network.rs) | 校验地址与编码 → 预演返回或建立连接 → 复用请求判定。UDP 先收完整数据报，Telnet 复用[协商状态机](../native/cx/core/src/telnet.rs) | `check_network` 检查离线 DNS、TCP 分片、长 UDP 回包、Telnet 协商及补全 |
| [脚本](../native/cx/cli/src/script.rs) | JSON 解析 → 显式变量展开 → 校验全部帧与正则 → 复用同一连接逐步执行。未知字段、非法 HEX 和无效正则均在写入前失败 | `pty_cases` 验证第二步正则错误时第一步无写入，第二步收到失败行时第三步无写入 |
| [配置](../native/cx/cli/src/config.rs) | 读完标准输入 → 取得 `library.lock` → 重读原文件 → 检查目标和权限 → 同目录原子替换。桌面更新、迁移和恢复使用同一文件锁 | `check_config_edits` 检查重名、拒绝覆盖、错误输入和无关字段保留 |

### 调试台与命令行共用的处理

[core/src/lab.rs](../native/cx/core/src/lab.rs) 提供 `prepare`、`frame`、`modbus` 和 `trace`。它只接收步骤和参数、HEX 文本或日志内容，校验后返回预编码步骤或 JSON。桌面 [lab.rs](../native/desktop/src/lab.rs) 通过 `lab_tool` 使用这些函数。命令行由 [main.rs](../native/cx/cli/src/main.rs) 解析参数和读取文件，[script.rs](../native/cx/cli/src/script.rs) 把脚本与原始文件分包转换为 `Plan`。写入、等待与停止复用 [request.rs](../native/cx/cli/src/request.rs)。新增选项均有默认值，现有脚本无需迁移，旧汇总字段和退出码不变。

```mermaid
flowchart LR
  A[读取脚本或文件] --> B[预检变量 编码 长度 校验与全部条件]
  B -->|不通过| C[不打开设备]
  B -->|通过| D{是否预演}
  D -->|是| E[输出一轮帧及全计划总量]
  D -->|否| F[打开目标并顺序执行]
  F -->|通过| G{还有步骤或轮次}
  G -->|有| F
  F -->|失败或超时| H[保留退出码 输出已尝试步骤的统计]
  G -->|无| H
```

- `registers_check_station_crc_count_and_exceptions`、`packet_checks_length_header_endian_and_checksum` 和 `trace_diff_resyncs_and_merge_is_stable` 覆盖寄存器、帧和日志。命令行用 `plan_metrics_measure_only_attempted_steps` 验证首错停止、平均耗时和百分比。运行 `cargo test --locked --manifest-path native/cx/Cargo.toml --workspace`。
- [test_cx.py](../scripts/python/test_cx.py) 的 `check_offline_contract` 按[离线示例](cx命令行.md#调试台对应的离线命令)检查 `cmd find`、报文、合并、对比和文件预演，不能创建配置或访问设备。`pty_cases` 接收 2、2、1 字节的三个包并核对原文，模拟两轮成功和第二步失败，验证 `--json-v2` 时长、比例与未写后续帧。仅有 PTY 的平台执行伪串口部分。
- 无需归档时运行 `cargo build --locked --release --manifest-path native/cx/Cargo.toml -p scx-cli`，随后运行下方独立进程用例。CI 仍使用完整 `cx_release.py verify`，没有新增可选检查。

## 发送和应答

[request.rs](../native/cx/cli/src/request.rs) 中的 `Plan` 只保存一轮帧。预演和实发共用这组字节。组内任何一步编码失败、条件无效或总量溢出都必须在打开串口前返回。

```mermaid
flowchart TD
  A[解析目标与偏好] --> B[编码整轮并校验等待条件与总量]
  B -->|无效| X[退出且零写入]
  B -->|离线预演| P[输出每步字节与总量]
  B -->|前台执行| C[独占打开并核对设备身份]
  C --> D[排除已排队的旧输入]
  E[已有会话取得写租约] --> D
  D --> F[按驱动实际写入量推进]
  F --> G{等待方式}
  G -->|仅写入| H[记录结果]
  G -->|子串或完整行| I[处理跨包回复]
  G -->|默认等待| J[收到数据后等待静默]
  I --> H
  J --> H
  H -->|成功且还有步骤| D
  H -->|结束或失败| K[释放本次句柄或写租约]
  F -->|写入异常| K
```

[session.rs](../native/cx/core/src/session.rs) 的 `transfer` 在短写后接收已经到达的数据。禁止写后清空输入，否则会丢掉即时回复。字节子串允许跨包。行断言要等到 CR 或 LF，合并 CRLF，UTF-16 按码元识别行尾。只对有效文本匹配，同一行先判失败。超时、取消、超限和断开均停止后续步骤，不自动补发。

## 配置和会话生命周期

用 `cx doctor --json` 核对配置目录。设备编号、偏好、连接和预设分别存放在 `serial-aliases.json`、`serial-preferences.json`、`profiles.json` 和 `commands.json`。更新偏好和编号时先锁定目录内的对应锁文件，重读后原子替换。交互参数仅在 `/save` 时持久化。旧版首次导入由[桌面迁移逻辑](../native/desktop/src/migration.rs)处理。

前台与后台打开设备都经过[串口驱动](../native/cx/core/src/serial/driver.rs)。同一配置目录按设备路径加锁，跨配置目录仍依赖系统独占。打开前再次核对路径、序列号和厂商信息。退出时由句柄释放锁。

[background.rs](../native/cx/cli/src/background.rs) 作为模块根，实现位于 `background/` 下的 `runtime`、`ipc`、`buffer`、`server`、`launch`、`control`、`remote`，并保持原 `background::*` 路径兼容。其 `launch` 按需启动所有者，`serve` 独占驱动。客户端通过本机套接字提交带版本和长度的消息。Unix 检查目录属主和 0700 权限，Windows 在 LocalAppData 下建目录并拒绝重解析点。同一用户与配置目录下，CLI 可管理后台串口，也能复用桌面串口。不再启动 HTTP 服务。

- `Owner::handle` 串行处理请求。写租约绑定客户端连接，另一写入者收到退出码 4。连接过期后必须重新申请，不能降级成直连。
- `Buffer` 保留最近 64 KiB 原始输入。读者通过 next 游标取数据，lost 报告遗漏字节。录制另写新文件，失败状态由 recordError 返回。
- `close` 先释放串口再确认。异常退出可能留下无效目录，`ps` 忽略无法连接的会话。禁止按缓存 PID 杀进程或重放上次请求。

### 内置指南和桌面串口复用

[discover.rs](../native/cx/cli/src/discover.rs) 的 `guide` 在编译时嵌入 [cx 使用指南](cx使用指南.md)，桌面 [Guide.vue](../native/desktop/ui/Guide.vue) 读取同一份内容。主题由二级标题的首个单词定位。`cx guide agent --json` 的 workflow 按任务列举 argv，writesDevice 标明是否实发，读取指南没有设备和配置副作用。

[local.rs](../native/cx/core/src/local.rs) 提供按配置目录隔离的套接字、长度校验、身份匹配和 `RxWindow`。桌面 [session_open](../native/desktop/src/sessions/open.rs) 在打开串口后调用 [sharing::publish](../native/desktop/src/sessions/sharing.rs)，[Share](../native/cx/core/src/local/share.rs) 持有参数快照与最近 64 KiB 原始接收数据。无需开关。同一账户的程序可直接读写，设备回显可能带敏感数据。发布失败保留桌面连接，在调试台显示原因。断开或 worker 退出即撤销，重连新建随机 ID，旧客户端不能转向同名设备。

```mermaid
flowchart TD
  A[桌面串口打开] --> B{发布本机会话}
  B -->|失败| C[保留桌面串口并显示错误]
  B -->|成功| D[cx ps 按目标取完整 ID]
  D --> E{请求}
  E -->|logs 或 attach| F[读取独立游标和丢失字节数]
  E -->|send 预演| G[仅取参数并输出编码结果]
  E -->|send 实发| H{会话有效且没有其他写入者}
  H -->|否| I[返回错误 不重开设备]
  H -->|是| J{参数仍一致}
  J -->|否| I
  J -->|是| K[原队列出队时复核连接并记录 RX 起点]
  K -->|排队失效| I
  K -->|整包成功| L[返回写入字节数 按需等待新应答]
  K -->|断线或回执丢失| M[保留未知状态 不重发]
  L --> N[结束本次占用]
  M --> N
```

[send.rs](../native/cx/cli/src/device/send.rs) 从会话取设置，预演直接返回，实发由 [Remote](../native/cx/cli/src/background/remote.rs) 取得短期写入占用。[transport.rs](../native/desktop/src/sessions/transport.rs) 的单个 worker 串行写入和配置。取当前 RX 位置加驱动未读量作为应答起点，保留写入中的快速回复。桌面回执表示是否脱敏，不能将 false 解释为写入失败。CLI 回执只在整包完成后返回该起点。发送正文不直接记录到接收窗口。清屏丢弃窗口内容，保留递增游标。

反向查看由 [LabCli.vue](../native/desktop/ui/LabCli.vue) 与 [labCli.js](../native/desktop/ui/labCli.js) 通过 [lab_tool](../native/desktop/src/lab.rs) 读取 owner 为 cx 的后台。切换目标或收起时丢弃旧结果，缺口处重置图表，不关闭后台。

| 给定条件 → 操作 → 可观察结果 | 验证入口 |
| --- | --- |
| 空目录仅有 cx → 查询指南并执行离线示例 → 输出结构化步骤且配置目录无变化 | [check_offline_contract](../scripts/python/test_cx.py)、[agent_examples_parse_and_offline_samples_run_without_a_profile](../native/cx/cli/tests/sharing.rs)，`npm run verify:cx` |
| 虚构桌面串口 → 不同目录发现、预演、文本及 HEX 发送 → 目录隔离、预演零写入、实发字节精确且不能从 CLI 关闭 | [desktop_session_can_preview_and_send_exact_bytes_without_reopening](../native/cx/cli/tests/sharing.rs)，`npm run verify:cx` |
| 两个读者 → 改参数、滚动、清屏、断开 → 旧参数拒绝写入、丢失量可见、旧 ID 失效 | [desktop_window_keeps_readers_independent_and_expires_with_owner](../native/cx/core/src/local/share.rs)，`npm run verify:cx` |
| 桌面已有 RX → 发送无需脱敏的二进制帧 → 返回 RX 起点和正确 TX 计数，竞争与断线后的写入均被拒绝 | [cli_writer_reports_rx_boundary_and_expires_with_desktop](../native/desktop/src/sessions/sharing.rs)，`npm run verify:packaged` |
| 旧请求尚未返回 → 切换或收起 → 不显示旧内容，后台仍在线 | [desktopLab.test.ts](../tests/unit/desktopLab.test.ts) 的「同一时刻只有一次拉取」，`npm run verify:desktop` |
| Unix 两路 PTY 分别由桌面和独立 cx 打开 → 从另一端读或发 → 桌面可看文本和 HEX，CLI 无令牌即可预演、收到一次回显，关闭后旧 ID 失效 | [desktop-ui-smoke.mjs](../scripts/desktop-ui-smoke.mjs)、[desktop-sessions.mjs](../scripts/desktop-sessions.mjs)，`npm run verify:packaged` |

## 本地验证和 CI

从仓库根目录执行，使用稳定版 Rust、rustfmt、Clippy 和 Python 3。帧对照还需 Node 和已安装的工作区依赖。

```sh
npm run test:cx
npm run verify:cx
npm run test:parity
```

Windows 使用 `python -B scripts/python/cx_release.py verify` 执行第二步。[CI](../.github/workflows/ci.yml) 在每个目标运行该脚本，它会构建 release 程序并调用 [test_cx.py](../scripts/python/test_cx.py) 的 `smoke`。只排查进程用例时，可执行 `python3 -B scripts/python/test_cx.py native/cx/target/release/cx`。Windows 将程序名改为 `cx.exe` 并使用 `python`。

| 场景 | 测试入口 | 判定依据 |
| --- | --- | --- |
| Windows 会话目录编译 | 在 Windows 执行 `cargo clippy --locked --manifest-path native/cx/Cargo.toml --workspace --all-targets -- -D warnings` | [local.rs](../native/cx/core/src/local.rs) 按平台使用系统套接字或 uds_windows。检查目录权限、套接字路径长度以及条件编译导入。CI 的 `cx_release.py verify` 同时检查程序和测试目标 |
| 参数和离线发现 | `duration_units_are_compatible`、`check_offline_contract` | 时长换算和上限正确，schema 与命令一致，离线操作不创建配置目录 |
| 配置与脱敏 | `check_local_config` | 排除非串口连接与测试密码，损坏库和未来版本偏好保持原字节 |
| 帧与计数 | `pty_cases`、[预设对照](../tests/parity/presetFrames.test.ts) | 两步三轮实发等于预演，第二步无效时第一步也不发送。预设与桌面逐字节一致 |
| 等待与部分写入 | `exact_lines_split_characters_and_failure_order`、`partial_write_and_reply_limits` | 跨字节字符和行尾正确，短写后不重放，超限保留有效前缀 |
| 后台与终端 | `local_protocol_round_trip`、`slow_reader_sees_lost_bytes`、`pty_cases` | 超长消息被拒，慢读者能发现丢失。附加退出不关所有者，旧数据不满足新等待，关闭后旧 ID 失效 |

PTY 进程用例在 macOS 和 Linux 运行。Windows 保留离线进程和 Rust 测试。真实串口、断电恢复、系统权限和 Windows 终端编辑需要实机验证。

## 本机模拟、录制与压测回归

[core/src/bench.rs](../native/cx/core/src/bench.rs) 负责规则校验、TCP 监听、录制及离线转换。[cli/src/bench.rs](../native/cx/cli/src/bench.rs) 的 `Tap` 包装 `Link`，仅登记底层实际读写的字节，不复制未写入的尾部。流程和参数见[命令示例](cx命令行.md#本机模拟抓包与定时压测)。桌面共享同一核心。

```mermaid
flowchart TD
  A[命令参数和文件] --> B{操作}
  B -->|mock| C[校验规则后只监听本机]
  C --> D[每个连接独立拼行与计次]
  D --> E[断开或停止后回收线程]
  B -->|replay| F[校验版本 长度 时序和 HEX]
  F -->|无效| G[报错退出]
  F -->|有效| H{转脚本吗}
  H -->|否| I[按时间差显示 不连接设备]
  H -->|是| J{发送完整且在上限内吗}
  J -->|否| G
  J -->|是| K[新建步骤数组文件]
  B -->|capture 或 stress| L[预检目标与所有步骤]
  L -->|错误| G
  L -->|压测预演| M[只输出一轮计划]
  L -->|抓包| N[Tap 记录读写 结束时保存]
  L -->|压测| O[检查单调时钟和停止标志]
  O -->|到期或停止| P[汇总退出]
  O -->|继续| Q[执行一步 累计毫秒频次]
  Q -->|成功或允许继续的超时和断言失败| O
  Q -->|其他失败| P
```

| 用例 | 验收结果 |
| --- | --- |
| `simulator_reassembles_lines_and_releases_listener` | 分段请求、CRLF、按次返回异常、二进制、主动断开、非法规则和端口释放 |
| `capture_preserves_bytes_timing_and_refuses_missing_commands` | 收发顺序与行尾、步后时间差、遮蔽、队列丢失和拒绝转换 |
| `recording_rejects_invalid_blocks_and_checks_gap_before_rounding` | 10 分钟整允许转换，超出 1 微秒拒绝。检查时间逆序、非法 HEX、大小不符、遮蔽字段、未知版本和无发送 |
| `cancelled_steps_are_not_failures` | 主动取消不降低成功率或抬高最大耗时 |
| [test_cx.py](../scripts/python/test_cx.py) 的 `check_bench` | 在临时目录启动实际模拟进程，脚本抓包与被动采集、拒绝覆盖、离线回放与转脚本、24 小时预演、短时持续运行、进度事件与失败码 7。服务退出后再预演生成的脚本。复现继续运行后汇总误报未写入的方法为每两次 AT 返回 FAIL，开启 `--continue-on-error`，检查汇总的轮次、步骤、写入状态与最后一个失败事件相同。普通 JSON 首次失败也需输出汇总 |

使用已安装的 Rust 工具链、Python 3 和本机回环，在仓库根目录执行以下命令。无需物理设备或发布包。预期 Rust 用例通过且最后输出 `check_bench passed` 和 `cx smoke passed`。Windows 使用 `python` 和 `cx.exe`。CI 仍由 [ci.yml](../.github/workflows/ci.yml) 调用 `cx_release.py verify` 收集 Rust 工作区和 Python 进程回归。

```sh
cargo test --manifest-path native/cx/Cargo.toml --workspace --locked
cargo clippy --manifest-path native/cx/Cargo.toml --workspace --all-targets --locked -- -D warnings
cargo build --release --manifest-path native/cx/Cargo.toml --locked -p scx-cli
python3 -B scripts/python/test_cx.py native/cx/target/release/cx
```
