# @superx/mcp-cli

独立运行的 SuperConnectX MCP CLI。它留在仓库目录里，不发布到 npm，也不打进桌面安装包。

独立 Node 串口后端只订阅本次发送的新数据，先校验等待条件，冲突写入返回忙。默认不公布 `session_start_saved` 或 `session_upload_file`，自定义后端需实现对应方法且策略允许。它与 Rust `cx` 后台是不同的会话管理器。

## 安装

准备 Bash、Node.js 24 和仓库指定版本的 pnpm。在仓库根目录执行以下命令。

```bash
bash scripts/install-mcp-cli.sh
export PATH="$HOME/.local/bin:$PATH"
scx-mcp --doctor
scx-mcp --print-config
```

脚本会构建 `packages/superconnectx-mcp` 和 `packages/superconnectx-mcp-cli`，并在 `~/.local/bin/scx-mcp` 放一个启动器。核心的 `./cli.js` 导出指向编译产物。移动仓库或修改源码后重新执行脚本。完整安装与验收见 [MCP 说明](../../doc/MCP.md)。

## AI 客户端配置

把 `--print-config` 的输出合并到 Claude Desktop、Cursor 或 Codex 的 MCP 配置。默认形态是：

```json
{
  "mcpServers": {
    "superconnectx": {
      "command": "scx-mcp",
      "args": ["--stdio", "--mode", "full"]
    }
  }
}
```

默认是完整本地权限。收紧权限时使用：

```bash
scx-mcp --stdio --mode read-only
scx-mcp --stdio --mode read-write
scx-mcp --stdio --mode full --no-export
```

只在本机使用 HTTP：

```bash
scx-mcp --http --port 32180 --token CHANGE_ME
```

## 后续流程

1. 运行 `scx-mcp --doctor`，确认能看到串口。
2. 运行 `scx-mcp --print-config`，写入 AI 客户端配置。
3. 安装 Skill：按 [Skill 安装说明](../superconnectx-mcp-skill/INSTALL.md) 复制到 `~/.agents/skills/superconnectx-mcp`。
4. 在 AI 客户端里先调用 `serial_list_ports` 和 `session_list`。

CLI 只能管理自己建立的会话。要复用桌面端已经打开的会话，改用桌面端设置里的 MCP HTTP。

## 扩展设备能力

参见[开发者扩展说明](../../doc/MCP-DEVELOPER-PROFILE.md)。建议先在空目录中生成模板和工具，避免覆盖已有配置。
