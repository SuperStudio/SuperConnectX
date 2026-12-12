# scx-capture 兼容说明

新脚本推荐使用随 2.x 安装的 [cx](cx命令行设计.md)。下文只适用于仍调用 `scx-capture` 的旧脚本。

桌面端照常使用。需要在关闭桌面后继续记录设备输出时，在独立终端启动 `scx-capture`。它直接读取一个串口并写入原始字节，不依赖 Electron、MCP 或网络服务。桌面端不会接管这个进程，也不会把已有连接自动转交给它。

macOS 和 Linux 上，`cx` 和桌面端可用本机 COM 编号。独立采集程序请传入悬停提示中的真实设备路径。Windows 仍使用系统 COM 号。

## 找到程序

| 场景 | 程序相对路径 |
| --- | --- |
| 开发仓库 | `native/capture/target/dist/scx-capture` |
| 当前 Tauri 安装包 | 采集程序独立构建，未内置到安装包 |

以下命令假定程序目录已加入 PATH。Windows PowerShell 在程序所在目录下可用 `.\scx-capture.exe`。源码开发者可在仓库根目录执行以下命令。

```bash
npm run build:native
export PATH="$PWD/native/capture/target/dist:$PATH"
scx-capture --help
```

## 记录一个串口

先断开桌面或 MCP 中使用同一串口的会话。在 macOS 上填写真实设备路径，不能使用侧栏中的 COM 显示别名。Linux 可用 `/dev/ttyUSB0`，Windows 可用 `COM3`。按实际设备修改端口和波特率。

```bash
scx-capture record --port /dev/cu.usbserial-01 --baud 115200 --output device.bin --seconds 300 --split-bytes 10485760
```

- 默认 115200、8N1、无流控。程序不发送命令，打开串口仍可能触发某些设备的控制线变化。没有自动重连。
- 等待“采集已就绪”后开始操作设备。默认持续记录，Ctrl+C 停止。可以用 `--seconds` 限定秒数或 `--max-bytes` 限定总字节数，两者同时设置时先到者生效。串口读超时为 100 毫秒。
- 输出目录需事先存在。文件名依次为 `device.bin`、`device.bin.1`、`device.bin.2`。创建文件时遇到重名会报错退出，保留之前的文件。按字节切分可能切开字符、行或二进制帧，完整解码时请按数字顺序拼接。
- 正常停止或切换分片时同步数据到磁盘。异常断电不能保证最后一批已持久化。未限制时请留意磁盘空间。关闭终端可能结束进程，需要长期运行时请交由系统进程管理器管理。
- 标准输出返回 JSON 统计，诊断信息写入标准错误。原始记录不补时间戳、不转 HEX、不掩码。日志可能含敏感信息，分享前请自行脱敏。Unix 新文件权限为 0600。

无需硬件也可以用标准输入回放，文件必须使用未占用的新名称。

```bash
printf '正常\r\nERROR timeout\r\n恢复\n' | scx-capture record --port - --output demo.log
scx-capture search demo.log ERROR
```

标准输入在 EOF 时退出，不支持 `--seconds`。

## 搜索与索引

适用于桌面导出的 UTF-8 文本日志或单个文本采集文件。直接搜索无需建索引。对同一份已停止写入的日志反复检索时，可先建一次索引。

```bash
scx-capture index demo.log --output demo.idx
scx-capture search demo.log ERROR --index demo.idx --from-line 2 --limit 10
```

示例结果：

```json
{"line":2,"offset":8,"text":"ERROR timeout"}
```

行号从 1 开始，字节偏移从 0 开始。每条命中记录输出一行 JSON，区分大小写，按字面量匹配。默认最多返回 100 条，无匹配时成功退出且不输出记录。支持 LF、CRLF 和末尾无换行，单行上限为 8 MiB（含换行）。无效 UTF-8 在显示时使用替代字符。搜索不会自动合并分片，不适用于任意二进制帧。

索引按完整行划块，每块约 128 KiB，保存行号、文件偏移和三字节指纹位图。位图排除不可能匹配的块，候选仍逐行核对。短于三个字节的关键词不能用指纹跳块。频繁出现的词、只查一次的小文件一般可直接扫描。

索引按路径、大小和修改时间判断是否过期，记录用 CRC-32 检测损坏。修改原文后应使用新文件名重建索引。若文件内容改变但元数据被恢复，检查可能无法识别。只使用自己生成的索引。索引不含完整行，但指纹可能暴露部分内容，应与日志同等保护。脚本应检查退出码，遇到非零退出码应丢弃已输出的部分结果。

## 桌面原生模块

桌面端的 `scx-codec` 是 Node-API 动态库，独立采集程序是另一个可执行文件。另有实验性的 [Rust GPU 终端](Rust终端.md)。三个工程使用各自的 Cargo.lock。桌面常规串口仍由主进程管理，SSH 和 Telnet 默认走 Worker。收发格式、日志顺序和端口设置沿用原有接口。

| 处理 | 使用 Rust 的条件 | 保留在 TypeScript 的部分 |
| --- | --- | --- |
| UTF-8 分行 | utf8 或 utf-8 且至少 512 字节 | 不完整尾部、其他编码、小包 |
| UTF-16 分行 | LE、BE 和 UCS-2 别名，至少 512 字节 | 保留末尾未完成的字节，按原编码决定是否去除行首 BOM |
| BCC、LRC、累加和 | 6 种算法，至少 1024 字节 | 差值、字节序及结果展示 |
| HEX 展示 | 收发日志的字节批次至少 32 字节 | 小包、发送控制 |
| CRC | 至少 64 字节，支持现有 105 种参数 | 按需建表、初末位反转、最终异或和字节序 |

未找到匹配平台和架构的模块，或原生调用抛出可捕获的异常时，桌面端使用 TypeScript。设置环境变量 `SCX_DISABLE_RUST=1` 后重启可强制回退。此开关不影响单独运行的采集程序。桌面日志与 MCP 仍使用原有权限与脱敏规则，独立采集文件不会自动暴露给 MCP。

## 构建与验证

使用 Node.js 24、仓库声明的 pnpm、稳定版 Rust、Cargo 和本机链接器。macOS 和 Linux 的串口测试还需要 Python 3 标准库。首次构建会下载锁定的依赖。请在目标平台及架构上构建，发布流程为每个平台单独编译。

```bash
pnpm install --frozen-lockfile
npm run test:native
npm run typecheck
npm run test:all
pnpm exec electron-vite build --config apps/superconnectx/electron.vite.config.ts
npm run test:e2e
npm run bench:native
```

- `test:native` 编译三个 Rust 工程，运行 [GPU 终端测试](Rust终端.md)，直接调用原生 CRC、异或、累加和、HEX 与 UTF-8/UTF-16 分行接口，验证分片、同名保护、索引一致性、过期及损坏处理。macOS 和 Linux 还使用系统伪终端验证串口读取、超时和信号退出。Windows 使用标准输入回放。
- `test:all` 包含 MCP、单元和集成回归。多路回放由 [SerialReplay.test.ts](../tests/integration/SerialReplay.test.ts) 覆盖。它校验规范化文本，原始字节由独立程序测试覆盖。
- [编解码基准](../benchmarks/splitter/README.md) 比较 Node-API 和 TypeScript。`node benchmarks/log-search.mjs` 生成约 31 MiB 临时日志，校验顺序和索引搜索的结果，分别报告建索引时间、索引大小和七轮查询中位数。测试不代表实际串口吞吐量。
- 发布前还需用实体串口检查拔插与驱动行为，用目标系统安装包验证可执行权限。伪终端不能覆盖 USB 驱动、物理波特率或设备复位。
