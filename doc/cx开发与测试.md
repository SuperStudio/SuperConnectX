# cx 开发与测试

[命令行手册](cx命令行.md) · [目录架构](目录架构.md) · [自动测试与发版](自动测试与发版.md)

`native/cx` 是独立 Cargo 工作区。CLI 和桌面共用 [scx-core](../native/cx/core/src/lib.rs) 的设备、串口、预设、编码和存储逻辑，以及 [scx-log-engine](../native/log-engine/src/lib.rs) 的检索实现。桌面另用 [scx-terminal-core](../native/terminal-core/src/lib.rs) 管理 VT 状态。除 `cx gui` 需要桌面 MCP 和 `cx ssh` 使用系统客户端外，常规操作无需启动桌面、Node 或常驻服务。

## 按行为定位代码

| 要改的行为 | 入口与约束 |
| --- | --- |
| 命令、简写、时长 | [main.rs](../native/cx/cli/src/main.rs) 的 `parse` 识别全局选项和合法简写，再交给 [args.rs](../native/cx/cli/src/args.rs)。新增选项要核对 [discover.rs](../native/cx/cli/src/discover.rs) 输出的单位、条件必填和互斥项 |
| 编号与串口配置 | [device.rs](../native/cx/cli/src/device.rs)（模块根，`device/` 下分 `paths`/`scan`/`target`/`commands`/`send`/`interactive`/`timing`）的 `Target::resolve` 按显式参数、已保存连接、端口偏好、默认值取值。[设备枚举](../native/cx/core/src/ports.rs) 和 [编号缓存](../native/cx/core/src/port_aliases.rs) 分开，预演不调用系统枚举 |
| 预设顺序和帧 | [commands.rs](../native/cx/core/src/commands.rs) 按组与序号取步骤。`preset_frames` 处理缺省值与显式关闭，[wire.rs](../native/cx/core/src/wire.rs) 生成最终字节。改变校验顺序时同时核对单发和桌面预设 |
| 交互与录制 | [editor.rs](../native/cx/cli/src/editor.rs) 负责终端编辑与历史过滤，`interactive` 处理本地命令。独立录制走 [capture.rs](../native/cx/core/src/capture.rs)，分卷不得覆盖旧文件 |
| JSON 与错误 | [events.rs](../native/cx/cli/src/events.rs) 封装 v2 事件。旧 `--json` 的列表和逐行输出要分别回归。错误不能泄漏发送正文，写入量未知时不可报告为零 |
| 交付与更新 | [版本筛选](../native/cx/core/src/releases.rs) 按版本和目标筛选附件，[update.rs](../native/cx/cli/src/update.rs) 检查托管状态和签名。[cx_release.py](../scripts/python/cx_release.py) 比较独立归档和桌面内置程序的字节 |

## 新增功能的实现与回归

| 入口 | 调用顺序与失败行为 | 自动化验收 |
| --- | --- | --- |
| [CRC 参数](../apps/superconnectx/src/core/crc.json) | [桌面引擎](../apps/superconnectx/src/core/DataCheckEngine.ts) 与 [Rust 引擎](../native/cx/core/src/crc.rs) 共用十六进制参数，按位宽反转和掩码，保留 MODBUS 字节序兼容 | `reference_checks` 校验标准向量，`npm run test:parity` 逐项对照 111 种预设校验 |
| [网络请求](../native/cx/cli/src/network.rs) | 校验地址与编码 → 预演返回或建立连接 → 复用请求判定。UDP 先收完整数据报，Telnet 复用[协商状态机](../native/cx/core/src/telnet.rs) | `check_network` 检查离线 DNS、TCP 分片、长 UDP 回包、Telnet 协商及补全 |
| [脚本](../native/cx/cli/src/script.rs) | JSON 解析 → 显式变量展开 → 校验全部帧与正则 → 复用同一连接逐步执行。未知字段、非法 HEX 和无效正则均在写入前失败 | `pty_cases` 验证第二步正则错误时第一步无写入，第二步收到失败行时第三步无写入 |
| [配置](../native/cx/cli/src/config.rs) | 读完标准输入 → 取得 `library.lock` → 重读原文件 → 检查目标和权限 → 同目录原子替换。桌面更新、迁移和恢复使用同一文件锁 | `check_config_edits` 检查重名、拒绝覆盖、错误输入和无关字段保留 |
| [桌面桥接](../native/cx/cli/src/gui.rs) | 回环 HTTP 初始化 → 列表或读取，发送前取得独占写租约 → 释放租约 → 结束 MCP 客户端。禁止重定向及代理 | [打包回归](../scripts/desktop-mcp.mjs) 对真实 WebView 检查只读拒绝、授权发送和读取 |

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

[background.rs](../native/cx/cli/src/background.rs) 作为模块根，实现位于 `background/` 下的 `runtime`、`ipc`、`buffer`、`server`、`launch`、`control`、`remote`，并保持原 `background::*` 路径兼容。其 `launch` 按需启动所有者，`serve` 独占驱动。客户端通过本机套接字提交带版本和长度的消息。Unix 检查目录属主和 0700 权限，Windows 在 LocalAppData 下建目录并拒绝重解析点。同一用户的 CLI 进程可管理这些会话，GUI 和 MCP 会话仍独立。

- `Owner::handle` 串行处理请求。写租约绑定客户端连接，另一写入者收到退出码 4。连接过期后必须重新申请，不能降级成直连。
- `Buffer` 保留最近 64 KiB 原始输入。读者通过 next 游标取数据，lost 报告遗漏字节。录制另写新文件，失败状态由 recordError 返回。
- `close` 先释放串口再确认。异常退出可能留下无效目录，`ps` 忽略无法连接的会话。禁止按缓存 PID 杀进程或重放上次请求。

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
| Windows 会话目录编译 | 在 Windows 执行 `cargo clippy --locked --manifest-path native/cx/Cargo.toml --workspace --all-targets -- -D warnings` | [runtime.rs](../native/cx/cli/src/background/runtime.rs) 仅在 Unix 分支使用 `std::io::ErrorKind`。把 `io` 移到公共导入会触发 `unused import`。CI 的 `cx_release.py verify` 同时检查程序和测试目标 |
| 参数和离线发现 | `duration_units_are_compatible`、`check_offline_contract` | 时长换算和上限正确，schema 与命令一致，离线操作不创建配置目录 |
| 配置与脱敏 | `check_local_config` | 排除非串口连接与测试密码，损坏库和未来版本偏好保持原字节 |
| 帧与计数 | `pty_cases`、[预设对照](../tests/parity/presetFrames.test.ts) | 两步三轮实发等于预演，第二步无效时第一步也不发送。预设与桌面逐字节一致 |
| 等待与部分写入 | `exact_lines_split_characters_and_failure_order`、`partial_write_and_reply_limits` | 跨字节字符和行尾正确，短写后不重放，超限保留有效前缀 |
| 后台与终端 | `local_protocol_round_trip`、`slow_reader_sees_lost_bytes`、`pty_cases` | 超长消息被拒，慢读者能发现丢失。附加退出不关所有者，旧数据不满足新等待，关闭后旧 ID 失效 |

PTY 进程用例在 macOS 和 Linux 运行。Windows 保留离线进程和 Rust 测试。真实串口、断电恢复、系统权限和 Windows 终端编辑需要实机验证。MCP 的等待与工具发现单独运行 `npm run test:mcp`，详见 [MCP 手册](MCP.md)。
