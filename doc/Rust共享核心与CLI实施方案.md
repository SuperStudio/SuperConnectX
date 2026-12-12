# SuperConnectX 共享核心与独立 CLI 实施方案

[操作手册](cx命令行设计.md) · [目录架构](目录架构.md) · [发布验收](自动测试与发版.md) · [原始提案](历史设计/Rust共享核心与CLI实施方案.md)

## 设计审查与当前落点

保留桌面与 CLI 两个宿主。两者直接依赖 [scx-core](../native/cx/core/src/lib.rs) 和 [scx-log-engine](../native/log-engine/src/lib.rs)。桌面另用 [scx-terminal-core](../native/terminal-core/src/lib.rs) 管理 VT 状态。CLI 不依赖 Tauri、WebView、Node、桌面配置初始化或常驻服务。完整包携带同次构建的独立程序，应用不解析 CLI 的终端输出。

| 原计划 | 当前实现 | 验收与剩余工作 |
| --- | --- | --- |
| 1 共享核心 | [枚举](../native/cx/core/src/ports.rs)、[编号](../native/cx/core/src/port_aliases.rs)、配置、驱动与编码 | 默认列出全部类型。Windows 系统 COM，macOS 配对去重，Linux by-id。损坏的映射表不覆盖 |
| 2 前台直连 | [驱动](../native/cx/core/src/serial/driver.rs)、[帧编码](../native/cx/core/src/wire.rs)、[请求应答](../native/cx/core/src/session.rs) | 实际写入量、跨读取匹配、超时、取消、独占锁。桌面异步会话和 CLI 同步收发仍各有调度逻辑 |
| 3 采集与交付 | [分卷录制](../native/cx/core/src/capture.rs)、检索、单文件、GitHub 更新、完整包附带 cx | 单文件脱离桌面执行，归档和完整包逐字节比对。三端托管结果依赖工作流运行 |
| 4 后台会话 | 未实现 | 需要后台端口所有者、进程间授权、写入互斥、慢读者处理、崩溃恢复和版本协商 |
| 5 协议和 MCP | 已复用串口命令组模型和排序 | 网络协议和 MCP 留在桌面。`cx` 尚不提供 SSH、Telnet、网络或 MCP 子命令 |

## 数据边界

应用标识 `superconnectx.superstudio` 保持不变。默认配置目录由系统决定，可用 `cx doctor` 查询。`serial-aliases.json` 保存本机编号，`serial-preferences.json` 按版本记录端口参数，`profiles.json` 保存连接，`commands.json` 保存命令组。UI 外观、输入框和认证材料不进入共享串口偏好。`cx cmd ls` 不打印命令内容。

桌面首次迁移仅填补缺失的连接参数。两个入口在修改偏好与别名表前取得目录锁，锁内重新读取，再原子替换文件。命令行仅在显式 `/save` 时保存交互参数。不同进程不会实时推送修改。损坏文件或未知版本需要先备份再处理。

桌面与 CLI 打开串口前用真实路径取得同一配置目录内的独占锁，重新核对路径和设备标识。进程关闭句柄时释放。不同配置目录以及其他程序的保护仍取决于系统驱动。直接共享正在运行的会话需要第四阶段能力。

## 维护与验证

纯 Rust 工作区在 `native/cx`。运行 `cargo test --locked --manifest-path native/cx/Cargo.toml --workspace` 和 `python3 -B scripts/python/cx_release.py verify`。[单文件场景](../scripts/python/test_cx.py) 使用临时 HOME、隔离 PATH、假端口列表和动态 PTY。[签名回归](../native/cx/cli/src/update.rs) 包含临时密钥签出的测试归档，只有测试公钥、签名和不可执行内容入库。

`scx-capture` 继续接受旧脚本参数并复用录制和日志库。桌面和独立客户端使用 [统一版本筛选](../native/cx/core/src/releases.rs)，桌面与 CLI 的文件后缀及签名分别核验。
