# UTF-8、UTF-16 分行与 HEX 对照测试

在仓库根目录运行 `node benchmarks/splitter/run.mjs`。需要 Node.js 24、项目依赖、Rust 稳定版和本机链接器。脚本先编译用于兼容测试的 [Rust 模块](../../native/codec)，然后让同一个 BufferLineSplitter 分别使用 TypeScript 和 Rust。

输入包含中文、Emoji、混合换行和末尾 CR。脚本逐个检查分片边界，再比较 960 和 65,520 字节的合成 ASCII 输入以及三种大小的 HEX 批次。每种场景预热一轮，取七轮单批耗时的中位数。计时包括 Node-API 调用、字符串返回和剩余字节处理，不涵盖真实串口、磁盘写入或终端绘制。

[旧版兼容样本](../../tests/reference/README.md)对至少 512 字节的 UTF-8、UTF-16LE、UTF-16BE 和 UCS-2 文本批次和至少 32 字节的 HEX 批次启用 Rust。小包、其他文本编码、缺少当前架构的模块或模块调用抛错时由 TypeScript 处理。`SCX_DISABLE_RUST=1` 仅禁用兼容样本自动加载的 Node-API 模块，不影响 2.x 桌面或显式传入模块的分行基准。对比时可分别运行 `npm run test:integration` 和 `SCX_DISABLE_RUST=1 npm run test:integration`。

UTF-16 额外比较 1 KiB 和 64 KiB 的中英文混合输入，包含代理对和 CRLF。

## CRC 与其他校验

运行 `node benchmarks/crc.mjs`，在独立进程中对比启用 Rust 和强制使用 TypeScript 的 CRC-32、BCC、LRC 和 16 位累加和。后面三类在 1024 字节起使用 Rust，小包数据用作对照。计时包含 HEX 解析和结果格式化，不包含 Electron IPC。各算法首次使用时创建查找表。报文达到 64 字节时，Rust 使用同一张表更新 CRC，TypeScript 继续处理反射、最终异或和字节序。

## 终端彩色日志

运行 `npm run bench:ansi` 验证 350 行彩色日志的纯文本和 UTF-16 样式偏移，报告 7 轮解析耗时中位数。该脚本在 Node.js 中运行 TypeScript 解析器，不测量桌面终端的绘制性能。
