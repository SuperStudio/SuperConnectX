# SuperConnectX MCP

MCP 跟随主应用发布，不单独建发布仓库或发布流水线。

## 桌面端接入

从「工具 → 设置 → MCP」启用。服务使用本机 Streamable HTTP，地址默认为 `http://127.0.0.1:32180/mcp`，客户端发送 `Authorization: Bearer <token>`。配置复制结果含令牌，请勿提交到仓库或粘贴进日志。重启、变更权限、端口或轮换令牌后需要更新客户端。关闭服务时停止监听。

| 级别 | 可调用的内置工具 |
| --- | --- |
| 只读，11 个 | `serial_list_ports`、`session_list`、`session_read`、`template_list`、`template_get`、`log_tail`、`log_search`、`log_analyze`、`log_summarize`、`log_find_anomalies`、`log_compare` |
| 读写，再加 7 个 | `session_start_port`、`session_start_saved`、`session_acquire_write_lease`、`session_release_write_lease`、`session_send`、`session_send_and_wait`、`session_run_template_command` |
| 完整，再加 1 个 | `session_stop` 仅限 MCP 创建的连接，同时要求写租约和 `confirm: true` |

串口参数接受枚举到的真实路径和本机 COM 编号。已保存连接的数字 ID 可在编辑窗口查看，旧预览版未分配编号的配置需要先编辑保存。SSH 仍在前台认证。发送和等待应答仅匹配这次订阅开始后的输入，上限 64 KiB。日志只读当前保留区，每次最多 10,000 行或 1 MiB。脱敏不能替代检查敏感内容。调用审计仅记元数据。

桌面端不开放 `session_upload_file`、自定义可执行工具和任意本机文件读取。另行部署的 Node MCP 启动器使用自己的配置。Rust 命令行 [cx](cx命令行设计.md) 使用本机串口偏好，尚无 MCP 客户端或服务端功能。三者需避免占用同一端口。参见[桌面端说明](Tauri桌面端.md)。

## 组件

| 组件 | 位置 | 作用 |
| --- | --- | --- |
| MCP 核心 | `packages/superconnectx-mcp`（`@superx/mcp`） | 工具契约、权限、STDIO/HTTP、模板和写租约。源码直连，不预编译 |
| Node MCP 启动器 | `packages/superconnectx-mcp-cli`（`@superx/mcp-cli`） | 应用侧启动器，消费 `@superx/mcp` |
| Skill | `packages/superconnectx-mcp-skill`（`@superx/mcp-skill`） | AI 调用说明，不含运行时 |
| 桌面接入 | `native/desktop/src/mcp.rs`、`native/desktop/ui/mcpTools.js` | 复用 GUI 已有连接和日志 |

## 本地验证

```bash
pnpm run test:mcp
pnpm run typecheck:mcp
pnpm run test:e2e
pnpm run sync:mcp-skill
```

`pnpm run test:mcp` 可单独验证 MCP 包和 6 组桥接单测。`pnpm test`、CI 和 Release 先用 `test:mcp:packages` 构建命令行并运行包内测试，桥接单测随完整的 Vitest 套件执行一次。

## 交付

完整步骤见 `doc/MCP-DELIVERY.md`。仓库内执行 `bash scripts/install-mcp.sh`，再用 `bash scripts/verify-mcp.sh` 验收。

## 开发者扩展

设备模板和自定义工具不用手写完整配置。安装 CLI 后：

```bash
scx-mcp --init
scx-mcp --new template 我的设备, version, status
scx-mcp --new tool 读版本
scx-mcp --doctor
```

文件格式、自动补齐规则和 Facade 替换见 `doc/MCP-DEVELOPER-PROFILE.md`。

## 独立采集与日志文件

[scx-capture](Rust采集与日志检索.md) 独立占用串口。启动前请关闭同一端口的桌面或 MCP 会话。它不注册为 MCP 会话，原始采集内容没有经过 MCP 脱敏。需要查询本地文件时使用 `scx-capture search`。MCP 的 `log_search` 继续按原有会话权限和尾部读取限制运行。
