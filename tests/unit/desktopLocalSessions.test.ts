import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { searchSettings } from '../../apps/superconnectx/src/renderer/src/features/settings/settingsIndex'

it('设置搜索和桌面启动不再提供旧服务，独立窗口通过普通会话读取日志', () => {
  const read = (path: string) => readFileSync(path, 'utf8')
  const main = read('native/desktop/src/main.rs')
  expect(searchSettings('MCP', (key) => key).hits).toEqual([])
  expect(main).not.toMatch(/mcp::|ftp::ftp_(authorize|export)/)
  expect(main).toContain('sessions::session_tail')
  expect(read('native/desktop/ui/DetachedTerminal.vue')).toContain("invoke('session_tail'")
  expect(read('native/desktop/ui/Workspace.vue')).not.toMatch(/desktopMcp|workspaceMcp/)
  expect(read('apps/superconnectx/src/renderer/src/components/SettingsPage.vue')).not.toMatch(
    /useMcpSettings|mcpSettings/
  )
})

it('桌面和独立 CLI 的依赖及交付脚本不再包含旧服务、启动器和安装资源', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(JSON.stringify(manifest)).not.toMatch(/@superx\/mcp|test:mcp|sync:mcp/)
  expect(readFileSync('pnpm-lock.yaml', 'utf8')).not.toContain('@modelcontextprotocol/sdk')
  for (const path of [
    'packages/superconnectx-mcp',
    'packages/superconnectx-mcp-cli',
    'packages/superconnectx-mcp-skill',
    'native/desktop/src/mcp.rs',
    'native/cx/cli/src/gui.rs',
    'scripts/install-mcp.sh',
    'resources/mcp/skill'
  ]) {
    expect(existsSync(path), path).toBe(false)
  }
})
