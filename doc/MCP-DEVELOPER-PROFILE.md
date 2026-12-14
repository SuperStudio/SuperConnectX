# scx-mcp 开发者扩展

本文适用于[独立 Node CLI](MCP.md)。桌面端可在设置中导入模板，不会自动加载 CLI 的开发者目录或执行其中的脚本。

## 在新目录中试用

`--init` 和 `--new` 都会写入 `profile.json` 和目录说明，生成同名文件时会覆盖原内容。建议先使用空目录，确认生成结果后再合并到已有配置。只加载可信的工具、解析器和连接后端，它们可以执行本机代码。

```bash
demo="$(mktemp -d)"
scx-mcp --init "$demo"
scx-mcp --new template 我的设备, version, status --dir "$demo"
scx-mcp --new tool read_version --dir "$demo"
scx-mcp --new parser parse_log --dir "$demo"
scx-mcp --doctor --profile "$demo/profile.json" --templates "$demo/templates"
```

默认目录为 `~/.superconnectx/`。加载时优先使用显式指定的 `--profile`，再查找环境变量 `SCX_MCP_PROFILE` 指定的路径、项目目录下的 `.superconnectx/profile.json`，最后为用户目录中的配置。

| 目录 | 放什么 | 是否自动变成工具 |
| --- | --- | --- |
| `templates/` | 设备模板 JSON | 否，加载为模板 |
| `resources/` | 寄存器表、协议说明、标定数据 | 否，只登记目录 |
| `scripts/` | 辅助脚本 | 否，只登记目录 |
| `parsers/` | 解析器 `.mjs` | 是，按组件 ID 和文件名生成工具名 |
| `tools/` | 自定义工具 `.mjs` | 是，按组件 ID 和文件名生成工具名 |

## 写模板

最短只写名称和命令：

```json
{
  "name": "我的设备",
  "commands": ["version", "status"]
}
```

命令也可以写发送文本和风险：

```json
{
  "name": "我的设备",
  "commands": ["version version read", { "command": "reboot", "expect": "ok", "risk": "write" }]
}
```

字段会自动补齐：

- `id` 来自文件名。中文文件名会转成合法 id，显示名仍保留中文。
- `version` 默认 `1`。
- `connectionTypes` 默认 `["serial"]`。
- `permissions` 默认只读。
- 字符串命令格式是 `id 发送文本 风险`。省略时发送文本等于 id，风险是 `read`。
- `expect` 会变成等待字面量，超时默认 3000 毫秒。
- `logEvents` 可写成 `"error => 设备报错"`。

完整字段仍然可用：`connectionTypes` 支持 `serial`、`telnet`、`ftp`；`risk` 支持 `read`、`write`、`destructive`、`export`；`lineEnding` 支持 `none`、`LF`、`CR`、`CRLF`。

模板只声明命令、等待条件和日志事件，不执行 Shell、JavaScript 或网络请求。写命令仍受 MCP 写租约和权限模式约束。

## 写工具或解析器

生成的文件导出一个函数。调用时收到：

```js
export default async function ({ facade, input, component }) {
  const text = await facade.readSession?.(input.sessionId)
  return { text, input }
}
```

- `facade` 是连接后端，可读串口、会话和日志。
- `input` 是 AI 传入的参数。
- `component` 是当前组件信息。
- 返回普通对象即可。

默认配置下，`tools/read_version.mjs` 注册成 `component_tools_read_version`，`parsers/parse_log.mjs` 注册成 `component_parsers_parse_log`。建议文件名使用小写英文字母、数字和下划线，避免转换后重名。

## 什么时候改 profile

要替换连接后端，可在 `profile.json` 的 `components` 数组中加入以下对象。

```json
{ "id": "my-facade", "type": "facade", "path": "facade.mjs" }
```

模块必须导出 `default` 或 `facade`，并实现 `McpFacade`。

## 检查

`scx-mcp --doctor` 会显示：

- `profile`：实际加载的配置路径
- `components`：目录和自动发现的工具
- `templates`：加载成功的模板数量
- `skippedTemplates`：格式错误的文件和原因
