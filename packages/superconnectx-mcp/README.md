# @superx/mcp

SuperConnectX MCP **核心库**：工具契约、权限策略、STDIO/HTTP Transport、NativeFacade、模板与写租约。

桌面端直接复用内置工具和模板等源码。独立 Node CLI 通过 `@superx/mcp/cli.js` 加载编译后的 `dist/cli.js`。在仓库根目录运行 `bash scripts/install-mcp-cli.sh` 可构建两个包并安装启动器。包含 Skill 的安装和验收见 [MCP 说明](../../doc/MCP.md)。

## 库用法

```ts
import { McpLoopbackServer, startMcpStdio, runMcpCli } from '@superx/mcp'

// 以下入口任选其一，facade 由宿主提供
await startMcpStdio(facade)
const server = new McpLoopbackServer(facade, process.env.SCX_MCP_TOKEN)
await server.start(32180)

// 也可直接复用同一套 CLI 入口
await runMcpCli(['--stdio', '--mode', 'full'])
```

## 返回契约

所有工具返回：

```json
{
  "data": {},
  "meta": {
    "requestId": "...",
    "truncated": false,
    "source": "superconnectx"
  }
}
```

业务失败时 `data.error = { code, message, retryable }`。

## 写操作审计

`session_send` / `session_stop` 等写工具会记录审计事件（调用者、session、命令摘要、结果）。  
CLI 默认写入 `~/.superconnectx/mcp-audit.jsonl`；也可传入自定义 `audit` sink。

## 安全约束

- HTTP 只绑定 `127.0.0.1`，并使用 Bearer Token。
- 写命令必须先获取会话级短时写租约。
- 停止会话必须显式确认。桌面端完整权限可另行启用 FTP 上传，需有效租约并在桌面选择指定文件。默认 CLI 后端不支持文件上传。
- 模板是声明式 JSON，不能执行 Shell、JavaScript 或任意网络请求。

## 维护边界

- `src/server.ts`、`src/builtins.ts`：工具注册与输入校验
- `src/transports.ts`：STDIO/HTTP 生命周期与安全
- `src/native-facade.ts`：独立 CLI 默认串口后端
- 设备连接/GUI 会话由宿主实现 `McpFacade`

## 开发者扩展

模板、解析器、工具和自定义连接后端的配置见[开发者扩展说明](../../doc/MCP-DEVELOPER-PROFILE.md)。
