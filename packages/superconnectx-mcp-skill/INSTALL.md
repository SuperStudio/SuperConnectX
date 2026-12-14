# SuperConnectX MCP Skill 安装

Skill 提供工具调用流程和安全规则。要访问已有桌面会话，请在「工具 → 设置 → MCP」启用本机 HTTP 服务。要独立连接串口，可安装 Node CLI `scx-mcp`。两个服务各自管理会话。

## 从桌面安装

打开「工具 → 设置 → MCP」，选择安装 Skill。桌面端会检查以下两个目录。

- `~/.agents/skills/superconnectx-mcp`
- `~/.codex/skills/superconnectx-mcp`

目录不存在时会创建。内置文件完全相同时可以重复安装。如果已有版本内容不同或缺少文件，桌面端会报错并保留该目录。更新前请先备份自定义内容，并将旧目录移到其他位置。

## 从仓库单独复制 Skill

只需 Skill 时可稀疏检出。已有完整仓库时，从仓库根目录执行最后两行即可。若目标已存在，请先核对现有内容。

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/SuperStudio/SuperConnectX.git scx-tmp
cd scx-tmp
git sparse-checkout set packages/superconnectx-mcp-skill
mkdir -p ~/.agents/skills
test ! -e ~/.agents/skills/superconnectx-mcp && cp -R packages/superconnectx-mcp-skill ~/.agents/skills/superconnectx-mcp
```

如需安装到 Codex，可将最后两行中的 `.agents` 换成 `.codex`。

## 从完整仓库安装 CLI

需要 Bash、Node.js 24 和仓库指定的 pnpm。在完整仓库根目录运行以下命令，仅安装 CLI。

```bash
bash scripts/install-mcp-cli.sh
export PATH="$HOME/.local/bin:$PATH"
scx-mcp --doctor
scx-mcp --mode read-only --print-config
```

要同时安装 CLI 和两份 Skill，可将第一行换成 `bash scripts/install-mcp.sh`。**该脚本会替换上述两个 Skill 目录，请先备份本地修改。** CLI 默认权限为 `full`，上面的最后一行会单独生成只读配置。

## 验证

将所选服务的配置加入 AI 客户端。引用 `$superconnectx-mcp`，先调用 `serial_list_ports` 和 `session_list`，有会话后再用 `log_tail`。如果工具不可用，请检查对应服务的连接配置和权限。
