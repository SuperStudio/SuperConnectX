# scx-capture 兼容说明

新脚本推荐使用随 2.x 安装的 [cx](cx命令行.md)。下文只适用于仍调用 `scx-capture` 的旧脚本。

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

## 构建与验证

在仓库根目录使用 Node.js 24、仓库指定的 pnpm、稳定版 Rust 和本机链接器。macOS 和 Linux 的伪串口测试还需要 Python 3。

```bash
pnpm install --frozen-lockfile --ignore-scripts
npm run test:native
npm run test:integration
npm run bench:native
```

- `test:native` 构建采集程序，验证分片、同名保护、索引一致性和损坏处理，同时运行终端内核及编解码测试。macOS 和 Linux 还用伪串口检查读取、超时和信号退出。Windows 使用标准输入回放。
- `test:integration` 包含 [SerialReplay.test.ts](../tests/integration/SerialReplay.test.ts) 的多路回放，检查规范化文本。原始字节由采集程序测试覆盖。
- `bench:native` 包含[旧版编解码对照](../benchmarks/splitter/README.md)和[日志检索基准](../benchmarks/log-search.mjs)。后者比较顺序与索引检索的结果和耗时。实际串口吞吐量、USB 拔插和设备复位仍需用实体设备验证。

2.x 桌面由 [Rust 会话层](../native/desktop/src/sessions.rs) 管理连接，终端绘制见 [Rust 终端](Rust终端.md)。旧版 Node-API 模块及其 TypeScript 回退开关仅用于兼容测试。桌面打包与回归步骤见[自动测试与发版](自动测试与发版.md)。
