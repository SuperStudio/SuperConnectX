> 原始提案，保留未实现阶段的详细约束。实际功能以[当前说明](../Rust共享核心与CLI实施方案.md)为准。代码路径按设计时的目录记录。

# SuperConnectX 共享核心与独立 CLI 实施方案

**状态**　设计稿。下文的 `cx`、共享核心和新增发布产物均待实现。当前可用的独立工具仍是 `scx-capture`。命令交互详见 [cx 命令行设计](cx命令行设计.md)，现有桌面行为见 [Tauri 桌面端](../Tauri桌面端.md)。

## 1. 交付目标

用户只装一次完整包，双击打开 SuperConnectX，打开终端就能用 `cx`。服务器、测试机和自动化脚本只需同平台、同架构的 CLI 文件。**把完整包中的 `cx` 单独拿到干净机器上，删除对原安装目录的访问，仍能枚举设备、收发、采集、检索和启动后台会话。** 这是发布验收条件。

| 用户场景 | 用户拿到什么 | 执行方式 |
|---|---|---|
| Windows 便携使用 | 单独的控制台程序 `cx.exe` | PowerShell 执行 `.\cx.exe ls`，无需管理员安装 GUI |
| Linux 无桌面服务器、macOS 终端 | 对应架构的 `cx`，保留执行权限 | `./cx ls` 或放入 PATH 后执行 `cx ls` |
| 完整安装 | 原 SuperConnectX 安装包内附带同一次构建的 CLI | 双击进入 GUI，终端执行 `cx`，两者互不要求对方先启动 |
| GUI 与 CLI 同时调试同一串口 | 两个入口附加到一个端口会话 | `cx ps` 查看归属，`cx send 1 AT` 通过会话发送 |

依赖只朝一个方向流动。GUI 不通过解析命令行输出来调协议，CLI 不加载 Tauri、不打开隐形窗口、不请求 WebView 执行逻辑，也不要求 Node、桌面 MCP、安装目录或常驻服务。正常运行仍需要目标系统兼容的运行库、设备驱动和端口权限。

### 名称保持不变

- 产品名 `SuperConnectX`、根包和桌面 Cargo 包 `superconnectx`、应用标识 `superconnectx.superstudio`、现有安装文件名、更新 URL 规则及配置目录全部保留。旧 `scx-capture` 包名、命令、参数、退出行为和 JSON 输出继续兼容。
- `cx` 只是新增的可执行入口。完整包在原路径附加它，用户无需再安装第二个包。内部新增的 Rust 库名不进入产品名。
- 若发布独立下载，沿用相同产品和版本前缀。下表最后一列仅为新增附件的建议名称，`-cli` 用来避免与已有 macOS ZIP 重名。压缩包里没有版本号目录，解压即可执行。

| 现有构建目标 | 保持原名的完整包示例 | 可选的独立附件 |
|---|---|---|
| Windows x64 | `SuperConnectX-v{V}-win32-x64.exe` | `SuperConnectX-v{V}-win32-x64-cli.zip` |
| macOS Apple Silicon | `SuperConnectX-v{V}-darwin-arm64.dmg` | `SuperConnectX-v{V}-darwin-arm64-cli.tar.gz` |
| macOS Intel | `SuperConnectX-v{V}-darwin-x64.dmg` | `SuperConnectX-v{V}-darwin-x64-cli.tar.gz` |
| Linux x64 | `SuperConnectX-v{V}-linux-x64.deb` | `SuperConnectX-v{V}-linux-x64-cli.tar.gz` |

`{V}` 取根 package.json 的 version。macOS 已有 ZIP 和更新用的 `.app.tar.gz` 也保留。Linux arm64、Windows arm64 可单独扩展 CLI 构建矩阵，先在对应机器通过收发测试再发布，不能通过改文件名跨架构分发。

## 2. 运行边界

```text
完整包                                     独立下载
┌──────────────────────────────────┐       ┌────────────┐
│ SuperConnectX GUI   cx / cx.exe  │       │ cx / cx.exe│
└─────────┬───────────────┬────────┘       └─────┬──────┘
          │               │                      │
          └───────┬───────┴──────────────────────┘
                  │ 编译期复用同一份 Rust 代码
             scx-core
        ┌─────────┼───────────┐
     设备与配置   会话与收发    录制与日志
```

完整包包含两个可执行文件。Windows 保留桌面入口的 GUI 子系统，`cx.exe` 使用控制台子系统，能正确处理标准流、管道和退出码。Linux 上 CLI 不链接 WebKitGTK。macOS 上从终端启动 CLI 不激活应用。单文件 CLI 可以用内部子命令启动自身作为后台宿主，无需另发 daemon。

**代码共享和运行中连接共享分别验收。** 两个程序各自链接同一个库，内存中的会话表仍属于各自进程。第一版可以独立直连，同端口被占用时明确报错。跨进程复用通过第 6 节的本机通信实现。不同端口始终可以各自直连。

## 3. 从现有代码抽取

先建小范围 Cargo 工作区，保留现有桌面和工具的独立锁文件。这样纯 CLI 构建不需要解析桌面成员，现有脚本依赖的 `native/desktop/target` 和 `native/capture/target/dist` 也不会变。以后确有需要再统一整个 native 目录。

```text
native/
  cx/
    Cargo.toml             workspace，members = ["core", "cli"]，resolver = "2"
    Cargo.lock             独立提交，发布构建使用 --locked
    core/src/              scx-core，纯 Rust 库
      ports.rs             枚举、路径规范化、编号与身份
      serial/              参数、驱动、流式编解码
      session/             注册表、工作线程、写入、等待、订阅、关闭
      storage/             编号表、配置、命令组、原始录制
    cli/src/               命令解析、终端交互、输出格式、本机宿主入口
  desktop/                 现有 Tauri 宿主，通过 ../cx/core 引用库
  capture/                 兼容入口，逐步调用同一录制实现
  terminal-core/           现有 VT 网格库，GUI 继续使用
  log-engine/              现有离线索引与检索库，CLI 直接引用
```

CLI 的 Cargo 清单显式声明 `[[bin]] name = "cx"`，独立构建时不运行 npm 脚本。版本写入 Cargo 清单，CI 与根版本做一致性检查。首版只引入串口、编码、命令解析和日志所需的依赖。SSH、FTP 后续按功能引入，禁止 core 反向引用 desktop。附加功能关闭时也要能读取并保留已有的其他协议配置。

| 现有实现 | 迁入核心 | 留在入口或需改造 |
|---|---|---|
| [serial.rs](../../native/desktop/src/serial.rs)、[driver.rs](../../native/desktop/src/serial/driver.rs) | Params、Update、Codec、打开超时、平台参数、分段写入及回滚 | 将 `crate::err` 和 `transport::WAIT` 换成库内错误和轮询参数。保留 Windows、Linux 条件依赖 |
| [sessions.rs](../../native/desktop/src/sessions.rs)、[port_aliases.rs](../../native/desktop/src/port_aliases.rs) | 设备发现、配对路径、别名分配、Registry、Work、run、写回执、关闭 | Tauri command、State、弹窗、升级互斥及冒烟测试环境留在桌面。枚举来源和数据目录由入口注入 |
| [transport.rs](../../native/desktop/src/transport.rs)、[ssh.rs](../../native/desktop/src/ssh.rs) | 先把串口打开逻辑改为接收已解析的设备，再迁移 TCP、UDP、Telnet 和 SSH | 去掉对 sessions::list 的反向调用。密钥文件选择、密码输入由入口完成，保留主机指纹校验 |
| [journal.rs](../../native/desktop/src/journal.rs)、[capture](../../native/capture/src/main.rs) | 新文件保护、原始 RX、按字节分片、计时、停止与同步 | Journal 的解码文本和采集原始字节分开。保留标准输入回放、数字分片顺序和 sync_data |
| [profiles.rs](../../native/desktop/src/profiles.rs)、[commands.rs](../../native/desktop/src/commands.rs) | 模型、校验、受限读取、原子保存、排序 | 系统文件选择器、旧版导入交互留在 GUI。CLI 首先只读复用 |
| [terminalActions.js](../../native/desktop/ui/terminalActions.js)、[TerminalPanel.vue](../../native/desktop/ui/TerminalPanel.vue) | 用例固定 HEX、行尾、CRC 和循环时序，再逐项迁移 | 输入草稿、显示样式、快捷键留在 UI。现有 codec 是 Node-API 动态库，CLI 不加载它 |
| [mcp.rs](../../native/desktop/src/mcp.rs)、[mcpTools.js](../../native/desktop/ui/mcpTools.js) | 复用会话读写、等待及互斥 | 保留 MCP 权限、审计、脱敏与工具契约。现有部分工具经 WebView 分发，CLI 不能依赖这条路径 |
| [ftp.rs](../../native/desktop/src/ftp.rs) | 后续按需拆被动 FTP 客户端 | 文件传输独立建模，不套用串口收发循环 |

### 首个可合并改动

1. 从 desktop 提出端口模型、规范化、编号分配和串口驱动。保持桌面 `serial_ports` 返回的 `{ devices, aliases }` 结构，保留已有测试，新增纯库测试。将 `is_smoke()` 的测试端口白名单保留在注入层。
2. 加一条 `cx ls --json`，与桌面用同一份虚拟设备样本验证编号。此阶段禁止打开端口。用 `cargo tree` 确认没有桌面依赖。
3. 接入 desktop 的 path 依赖时同步更新其 Cargo.lock。修改 [desktop.mjs](../../scripts/desktop.mjs) 中 `SCX_ISOLATED_BUNDLE` 的临时目录复制清单，包含新工作区清单和所需成员，保持相对路径有效。先验证打包，再继续拆会话。

## 4. 独立配置和设备解析

[serialPreferences.js](../../native/desktop/ui/serialPreferences.js) 目前把逐端口偏好写到 WebView 的 `localStorage['scx.serial']`。单独读取 profiles.json 无法取得这些偏好。CLI 不直接读浏览器数据库。

1. 核心接收 `ConfigPaths`，GUI 传入现有 app_config_dir，CLI 按相同应用标识推导目录。支持 `--config-dir` 隔离便携配置和测试。三平台用同一用户对照真实目录。空目录直接运行，`--help`、`--version`、离线搜索无需写配置。
2. 复用 `serial-aliases.json`、`serial-aliases.lock`、`profiles.json`、`commands.json`。新增版本化 `serial-preferences.json`，仅存连接参数与行尾。GUI 首次升级只补缺失字段，成功落盘后再切换读取来源，保留原数据以便回退。GUI 独有的字体、布局留在本地。配置写入使用进程间文件锁、锁内重读和原子替换，进程内 Mutex 无法协调两个程序。
3. 参数优先级为显式命令行、指定连接配置、已保存端口偏好、内置默认。建议新 `cx` 与当前桌面统一为 **9600、8N1、UTF-8、CRLF**，旧 `scx-capture` 保持 115200。已连接时沿用会话参数，冲突时提示显式调参，附加操作不隐式改速率。
4. Windows 的 `1` 对应系统 COM1。Unix 对完整设备集合分配编号后再筛选显示，`1` 反查 COM1 对应原始路径。macOS 优先配对的 cu 端，Linux 优先 by-id。列表行号不参与解析。实际打开前重查设备身份，离线、重名或匹配不唯一时拒绝发送。编号表损坏时保留原文件，仍允许明确路径。没有稳定标识时说明只能按路径识别。
5. 端口名、连接名、会话 ID 分开处理。`cx 1` 始终指 COM1，`cx stop --session <id>` 精确停止某次会话。用户名、密码和密钥内容不进入别名表、日志或命令历史。

## 5. 发送、等待和采集共用一条读写链路

以下是拟议的库接口。桌面保留当前 invoke 名和参数，由薄封装转换成库调用。CLI 通过同一接口直连，后续增加 IPC 实现。调用方无需维护第二份收发循环。

```rust
// 接口草图，省略类型定义和异步运行时适配
trait Sessions {
    async fn open(&self, spec: OpenSpec) -> Result<SessionId>;
    async fn send(&self, id: SessionId, request: SendSpec) -> Result<Reply>;
    async fn subscribe(&self, id: SessionId, from: Cursor) -> Result<Subscription>;
    async fn record(&self, id: SessionId, action: RecordAction) -> Result<RecordState>;
    async fn configure(&self, id: SessionId, update: Update) -> Result<()>;
    async fn close(&self, id: SessionId) -> Result<()>;
}
```

| 命令 | 实际动作 | 完成条件 |
|---|---|---|
| `cx 1 115200` | 打开或附加，订阅 RX，回车发送文本 | 前台自建会话退出时关闭，附加会话只分离 |
| `cx send 1 AT --until OK --timeout 3s` | 取得写权限，先准备接收再写，跨分包匹配 | 命中、超时、队列溢出或断线，均释放等待状态 |
| `cx send 1 '01 03 00 00 00 02' --hex --crc modbus --dry-run` | 离线生成最终帧 | 输出 `01 03 00 00 00 02 C4 0B`，不打开串口 |
| `cx rec 1 -t 5m --split 10MiB` | 原始字节进入分片写入器 | 到时或中断后完成同步，失败返回非零 |
| `cx run 主板 自检 --count 3` | 命令组按序执行，每条等写回执或指定回复，再计延迟 | 取消、切换会话、超时或断线立即停止后续操作 |
| `cx search ERROR -f demo.log` | 直接调用 scx-log-engine | 离线完成，既不枚举串口也不连接宿主 |

**保留现有可靠性约束**

- 每路一个 I/O 工作线程持有句柄，保留容量 16 的工作队列和单次 1 至 16384 字节限制。大包按实际写入量推进并交替读取，参数修改不能插入半包。过长的单帧在写入前拒绝，文件流模式显式分块。队列满要有明确错误。
- 当前 `session_send` 的锁只保护编码与入队，`mcp_wait` 只阻止第二个等待者。新增“发送并等待”事务，由工作线程在第一次写入前记录 RX 游标并启用匹配，同一会话的其他写入和调参收到忙提示。保留单次应答 64 KiB 上限，超时、取消和客户端退出都清理订阅。禁止失败后自动重发。主动上报或设备回显仍可能命中，协议有请求 ID 时优先匹配 ID。
- 原始 RX 分别送入录制、应答匹配和显示。当前 `Screen::receive` 把显示解码后的内容给 MCP，拆分时新增原始字节通道，文本按连接编码增量解码。切换 HEX 显示不能改变录制内容或匹配结果。慢订阅者使用有界队列并标记缺口，录制失败必须可见。纯采集无需创建 VT 网格。
- HEX 默认无行尾，显式指定时先追加行尾再计算校验。当前 GUI 的 buildHex 接收独立的行尾设置，迁移时保留已保存选择。纯文本默认行尾来自配置，原始输入不转换。CRC 用现有 JS 输出与 Rust 测试向量逐字节对照。
- 脚本模式 stdout 只输出回复或 JSON，诊断走 stderr。建议退出码 0 成功、1 I/O 失败、2 参数错误、3 目标缺失或歧义、4 占用或无权写入、5 应答超时、6 响应超限。超时保留已读内容，`--no-wait` 仍须等写回执。无 TTY 时不弹菜单。

## 6. 后台运行与 GUI 共用端口

采用按需宿主。CLI 独立模式先交付，后台和 GUI 共享随后接入。**GUI 退出不应结束独立后台录制。**

```text
cx rec 1 -d   →  启动同一个 cx 的内部宿主  →  打开 COM1 一次
cx send 1 AT  →  本机 IPC                  →  同一写队列
cx logs 1 -f  ←  订阅 RX                   ←  同一读循环
GUI 打开 COM1  →  附加已有会话              →  关闭标签仅分离
cx stop 1     →  停止后台任务、同步日志、关闭句柄
```

1. **直连**。一次性 `send`、前台调试、前台录制均可由当前进程持有设备。独立模式不需要守护进程。首版未实现共享时明确返回占用，不能为了发送中断原会话。
2. **发现与互斥**。按当前用户和规范化设备身份匹配宿主。直连与后台进程遵守同一把跨进程设备锁，拿锁后重新枚举和检查宿主，只有持锁者能打开设备。已占用但握手失败时返回忙或版本不兼容，不能退回再次打开。旧采集器或其他软件占用时尊重驱动结果。
3. **后台**。使用当前可执行文件的绝对路径启动子进程，脱离父终端，重定向标准流。等待宿主完成端口打开、文件创建、监听就绪再返回成功。父终端关闭后仍可采集。启动失败清理本轮资源。最后一个后台任务停止且无附加客户端时退出。
4. **桌面**。GUI 先开时由桌面进程暴露同一会话接口，CLI 可附加。CLI 后台先开时 GUI 订阅宿主。GUI 自建的前台会话关闭仍按现有流程确认，提前提示附加方将断开。首版不做运行中句柄迁移，若要求关 GUI 后继续采集，应先启动后台任务。GUI 更新和卸载前检测由安装目录启动的宿主，不静默中断写盘。
5. **本机协议**。Unix 使用用户私有目录的 Unix socket，Windows 使用限当前用户的命名管道。握手返回协议版本、宿主实例 ID 和能力集。请求带 requestId、实例 ID、会话 ID，响应与订阅事件分开，事件带序号。限制帧大小、连接数和超时。仅允许预定义会话动作，不接受任意 shell 指令。失联后重查实例，不凭旧 ID 操作新连接。
6. **权限**。附加默认允许查看授权范围内的状态，写入和停止单独检查。GUI、CLI、MCP 的互斥最终都在设备所有者处执行，MCP 原有租约、脱敏和访问模式继续生效。未授权的客户端不能借道本机接口提升权限。

## 7. 构建、安装、升级

### CLI 独立构建

以下是工作区落地后的目标命令，在仓库根目录运行。构建只依赖 Rust 工具链、目标平台编译工具和锁定依赖。发布流水线自行校验版本，用户运行时无需仓库文件。

```sh
cargo test --locked --manifest-path native/cx/Cargo.toml --workspace
cargo build --release --locked --manifest-path native/cx/Cargo.toml --bin cx
cargo tree --locked --manifest-path native/cx/Cargo.toml --workspace --edges normal,build
```

默认输出为 `native/cx/target/release/cx`，Windows 带 .exe。CI 检查依赖树中没有 tauri、wry、webkit2gtk、napi 等宿主依赖，再在全新运行环境中仅复制二进制做实测。Linux 额外记录最低运行库要求。

### 完整包复用同一份 CLI

| 平台 | 建议落点与入口 | 安装和卸载验收 |
|---|---|---|
| Windows | NSIS 安装目录的 `bin\cx.exe`，安装器提供加入用户 PATH 选项 | 新开 PowerShell 用 `Get-Command cx -All` 核对来源。卸载只撤销本安装器新增的项 |
| macOS | `SuperConnectX.app/Contents/MacOS/cx`，提供“安装命令行工具”操作，将用户目录中的 cx 链接到实际应用 | 拖放安装本身不会自动修改 Shell。检测 PATH、应用移动和失效链接，不覆盖已有同名程序 |
| Linux | deb 将 CLI 安装到 `/usr/bin/cx`，独立下载可放入用户 bin | 无图形环境用独立附件。卸载完整版不删手动安装的文件 |

所有平台均允许用绝对路径直接调用。完整包附带的 CLI 随桌面更新，手动下载的 CLI 单独管理。`cx doctor` 显示实际可执行路径、版本、配置目录和宿主协议版本，便于排查 PATH 冲突。

### 仓库改动清单

- [ci.yml](../../.github/workflows/ci.yml) 新增纯 CLI 构建与运行验证，独立于前端构建。每个目标只构建一次 CLI，按平台、架构和提交传递产物。桌面作业下载同一份已验收二进制，检查架构和版本，Unix 恢复执行位。
- [desktop.mjs](../../scripts/desktop.mjs) 和 [tauri.conf.json](../../native/desktop/tauri.conf.json) 在打包前准备对应平台的附带程序，包含隔离打包目录。签名完成后不再向应用内补文件。[distribution.mjs](../../scripts/distribution.mjs) 保留原文件名并核实最终安装内容，不能只测构建目录。
- [release.yml](../../.github/workflows/release.yml) 现在只下载 desktop-*，另将 CLI 附件下载到独立暂存目录。[sign-updates.mjs](../../scripts/sign-updates.mjs) 会精确比较桌面产物清单，先按原流程签名桌面产物。CLI 单独校验预期平台、版本、文件名、非空和散列，再合并进发布目录并重新生成完整 SHA256SUMS。确保清单不包含自身，不改变 latest.json 的平台映射。
- 给 [updates.test.mjs](../../scripts/updates.test.mjs) 增加同版本 GUI 与 CLI 共存、漏包、混入旧版本和架构错误的测试。桌面升级器只能选择原安装包。完整包安装后实际执行 `cx --version` 和无硬件回放，不能只验证文件存在。

## 8. 分批交付与验收

| 顺序 | 能独立交付的结果 | 合并前验证 |
|---|---|---|
| 1 | 纯 Rust 核心、`cx ls`，桌面复用同一枚举 | 全新目录、损坏编号表、cu/tty 配对、Linux by-id、Windows COM10、两个进程同时枚举 |
| 2 | `cx 1`、`cx send`、文本和 HEX、超时 | 假驱动与 Unix PTY 对照发送字节，分包、立即回包、迟到回复、断线、取消、16 KiB 边界和在线调参 |
| 3 | `cx rec`、`cx search`、独立下载与完整包携带 CLI | 单文件脱离 GUI 运行、原始字节一致、分片重组、重名保护、磁盘失败、旧 scx-capture 用例和桌面更新回归 |
| 4 | `cx rec -d`、`ps`、`logs -f`、`stop`、GUI 双向附加 | 两个进程并发打开只产生一次驱动 open，关闭父终端和 GUI 后后台继续，慢订阅者、宿主崩溃、写入冲突及版本不匹配 |
| 5 | 预设命令组、网络协议和 MCP 接入 | 同一输入在 GUI、CLI、MCP 得到相同字节，验证循环取消、权限、主机指纹和日志脱敏 |

**独立性发布测试**　在没有 GUI、WebView、Node 和桌面配置的 Linux 运行环境中，仅放入 `cx`，清空 DISPLAY 和 WAYLAND_DISPLAY。脚本创建临时 HOME、临时工作目录和 PTY，不访问用户设备。Windows 无硬件作业使用标准输入回放和模拟驱动，另用实体串口验收驱动。macOS 在应用未安装的环境验证便携文件。

```sh
# 目标用例，使用全新工作目录。录制文件不能预先存在。
./cx --version
./cx ls --json
printf 'ready\r\nERROR timeout\r\n' | ./cx rec - -o demo.log
./cx search ERROR -f demo.log --json
```

断言录制文件与输入逐字节一致，搜索只命中第 2 行。再用 PTY 设备模拟器执行 `cx send`，校验写出的 `AT\r\n` 和分两次返回的 `OK`。在后台测试中关闭启动进程后再次发送，并核对录制中没有缺字节或重复。所有步骤都不应拉起桌面进程。

桌面合并前继续运行现有 `npm run test:desktop:suite`、`npm run test:native`、`npm run test:mcp` 和 `npm run test:updates`。发布前执行现有 `npm run verify:release` 并加入上述独立验收。若跨进程功能未通过，保留直连与占用提示，暂不宣布支持共享会话。
