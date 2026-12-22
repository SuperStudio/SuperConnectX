# SuperConnectX MCP

桌面 MCP 随应用安装，可复用图形界面里的会话。独立 Node CLI `scx-mcp` 从仓库安装，只管理自己建立的连接。Skill 提供调用说明，本身不会连接设备。

## 桌面端接入

从「工具 → 设置 → MCP」启用。服务使用本机 Streamable HTTP，地址默认为 `http://127.0.0.1:32180/mcp`，客户端发送 `Authorization: Bearer <token>`。配置复制结果含令牌，请勿提交到仓库或粘贴进日志。默认在服务重新启动时更换令牌。关闭「重启刷新令牌」后，固定值保存到系统凭据库，凭据库不可用时会报错。`SCX_MCP_TOKEN` 优先于这两种设置，使用环境变量时需通过环境变量轮换。令牌或端口变化后更新客户端，权限变更后重新取得租约。关闭服务时停止监听。

| 级别 | 可调用的内置工具 |
| --- | --- |
| 只读，11 个 | `serial_list_ports`、`session_list`、`session_read`、`template_list`、`template_get`、`log_tail`、`log_search`、`log_analyze`、`log_summarize`、`log_find_anomalies`、`log_compare` |
| 读写，再加 7 个 | `session_start_port`、`session_start_saved`、`session_acquire_write_lease`、`session_release_write_lease`、`session_send`、`session_send_and_wait`、`session_run_template_command` |
| 完整，再加 1 个 | `session_stop` 可断开用户或 MCP 创建的终端连接，要求当前 ID、写租约和 `confirm: true` |
| 完整且开启文件上传，再加 1 个 | `session_upload_file` 只用于已连接的 FTP 客户端，默认关闭 |

串口参数接受枚举到的真实路径和本机 COM 编号。已保存连接的数字 ID 可在编辑窗口查看，旧预览版未分配编号的配置需要先编辑保存。SSH 仍在前台认证。发送和等待应答仅匹配这次订阅开始后的输入，上限 64 KiB。日志只读当前保留区，每次最多 10,000 行或 1 MiB。脱敏不能替代检查敏感内容。调用审计仅记元数据。

同一会话的发送、发送并等待和模板命令按到达顺序执行，出队时复核请求和租约。普通字符串使用文本通道。`encoding` 为 `hex` 或 `base64` 时按原始字节发送，非法载荷返回 `INVALID_INPUT`。

上传前先调用 `session_list`，为返回的 `ftp-…` 会话取得写租约。传入 `sessionId`、`ownerId`、`localFilePath` 和单个文件名 `remoteFileName`，再在桌面选择同一个本机文件。取消选择、切换 FTP 连接、目标已存在或路径不匹配均拒绝上传。

桌面端不开放自定义可执行工具和任意本机文件读取。另行部署的 Node MCP 启动器使用自己的配置。Rust 命令行 [cx](cx命令行.md) 使用本机串口偏好，尚无 MCP 客户端或服务端功能。三者需避免占用同一端口。参见[桌面端说明](Tauri桌面端.md)。

## 发送二进制

`session_send` 和 `session_send_and_wait` 可选 `encoding`。缺省或 `utf8` 走原有文本路径。持有写租约时，传 `{"encoding":"hex","command":"00 FF"}` 或 `{"encoding":"base64","command":"AP8="}`，另带 sessionId、ownerId，等待工具还需 wait。设备均收到两个字节，无附加行尾或校验。使用标准带填充的 Base64。二进制不做文本脱敏，审计摘要只标识编码，传输日志仍可能含敏感内容。

```mermaid
flowchart LR
  A[工具参数] --> B{权限和租约有效}
  B -->|否| C[拒绝写入]
  B -->|是| D{payload.ts 校验并解码}
  D -->|格式错误| E[INVALID_INPUT]
  D -->|文本或字节| F[桌面 mcpTools 或 Node NativeMcpFacade]
  F --> G[写入当前会话]
```

## 组件

| 组件 | 位置 | 作用 |
| --- | --- | --- |
| MCP 核心 | `packages/superconnectx-mcp`（`@superx/mcp`） | 工具契约、权限、STDIO/HTTP、模板和写租约。桌面直接引用源码，Node CLI 使用编译后的入口 |
| Node MCP 启动器 | `packages/superconnectx-mcp-cli`（`@superx/mcp-cli`） | 应用侧启动器，消费 `@superx/mcp` |
| Skill | `packages/superconnectx-mcp-skill`（`@superx/mcp-skill`） | AI 调用说明，不含运行时 |
| 桌面接入 | `native/desktop/src/mcp.rs`（模块根）、`mcp/` 子模块、`native/desktop/ui/mcpTools.js` | 复用 GUI 已有连接和日志；配置/令牌、HTTP 服务与 pending 请求、分析、模板导入和技能安装分模块维护，公开路径与 Tauri 命令不变 |

## 本地验证

```bash
pnpm run test:mcp
pnpm run typecheck:mcp
pnpm run test:e2e
pnpm run sync:mcp-skill
```

`pnpm run test:mcp` 可单独验证 MCP 包和 6 组桥接单测。`pnpm test`、CI 和 Release 先用 `test:mcp:packages` 构建命令行并运行包内测试，桥接单测随完整的 Vitest 套件执行一次。

独立 Node 串口后端只订阅本次发送的新数据，先校验等待条件，冲突写入返回忙。默认不公布 `session_start_saved` 或 `session_upload_file`，自定义后端需实现对应方法且策略允许。它与 Rust `cx` 后台是不同的会话管理器。

## 安装与验收独立 CLI

在装有 Bash、Node.js 24 和仓库指定版本 pnpm 的环境中，进入仓库根目录。首次获取源码可运行 `git clone https://github.com/SuperStudio/SuperConnectX.git`，再进入 `SuperConnectX`。

**安装前请备份本地修改。** `install-mcp.sh` 会替换 `~/.agents/skills/superconnectx-mcp` 和 `~/.codex/skills/superconnectx-mcp`。只需要 CLI 时，改用 [CLI 安装脚本](../scripts/install-mcp-cli.sh)，跳过要求两个 Skill 目录都存在的整体验收。

```bash
bash scripts/install-mcp.sh
export PATH="$HOME/.local/bin:$PATH"
bash scripts/verify-mcp.sh
```

[安装脚本](../scripts/install-mcp.sh)构建核心与启动器，将 `scx-mcp` 写入 `~/.local/bin`，复制 Skill，再运行诊断并打印配置。启动器引用当前仓库，移动仓库或更新源码后请重新执行 CLI 安装脚本。[验收脚本](../scripts/verify-mcp.sh)检查启动器、两处 Skill、通用模板、诊断和配置输出，并运行 `test:mcp`。成功时输出 `MCP delivery verified`。

### 接入 AI 客户端

CLI 默认权限为 `full`。首次接入建议运行 `scx-mcp --mode read-only --print-config`，将结果按客户端格式配置为 STDIO 服务。若客户端找不到命令，把 `command` 改为启动器的绝对路径。

先调用 `serial_list_ports`、`session_list`。已有会话时再用 `log_tail` 或 `log_search` 检查日志。发送前需要写权限和会话租约，完成后释放租约。详见 [CLI 权限选项](../packages/superconnectx-mcp-cli/README.md)和 [Skill 安装说明](../packages/superconnectx-mcp-skill/INSTALL.md)。

## 开发者扩展

独立 CLI 可加载设备模板、自定义工具、解析器和连接后端。初始化及生成示例文件前请阅读[开发者扩展说明](MCP-DEVELOPER-PROFILE.md)，避免覆盖现有配置。

## 独立采集与日志文件

[scx-capture](Rust采集与日志检索.md) 独立占用串口。启动前请关闭同一端口的桌面或 MCP 会话。它不注册为 MCP 会话，原始采集内容没有经过 MCP 脱敏。需要查询本地文件时使用 `scx-capture search`。MCP 的 `log_search` 继续按原有会话权限和尾部读取限制运行。
