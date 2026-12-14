// 服务默认关闭。协议和模板模块只在用户启用 MCP 或导入模板时加载。
export function desktopMcp(workspace) {
  const { invoke, Channel } = window.__TAURI__.core
  let active
  const status = () => invoke('mcp_config', { settings: null, channel: new Channel() })
  let queue = Promise.resolve()
  function apply(settings, rotate = false) {
    const task = queue.then(async () => {
      const channel = new Channel()
      if (settings.enabled) {
        const { dispatcher } = await import('./mcpTools')
        const handle = dispatcher(workspace, settings.accessMode, settings.allowExport)
        channel.onmessage = async (message) => {
          const { request } = message
          const reply = (result) => invoke('mcp_reply', { request, result })
          try {
            if (!(await reply(null)) || active !== channel) return
            const result = await handle(
              message,
              () => active === channel,
              () => reply(null)
            )
            await reply(result)
          } catch {
            await reply({ isError: true, content: [{ type: 'text', text: 'MCP 请求失败' }] }).catch(
              () => {}
            )
          }
        }
      }
      const result = await invoke('mcp_config', { settings, channel, rotate })
      active = settings.enabled ? channel : undefined
      return result
    })
    queue = task.catch(() => {})
    return task
  }
  return {
    async restore() {
      const current = await status()
      if (current.settings.enabled && !active) await apply(current.settings)
    },
    status,
    async saveSettings(settings) {
      await apply(settings)
      return true
    },
    async rotateToken() {
      const current = await status()
      if (!current.enabled) return null
      return (await apply(current.settings, true)).token
    },
    async importTemplate() {
      const raw = await invoke('import_template')
      if (raw) return (await import('./mcpTools')).importTemplate(raw)
    },
    async getSkillInstallInfo() {
      const targets = await invoke('mcp_skill', { install: false })
      const gitClone = [
        'git clone --depth 1 --filter=blob:none --sparse ' +
          __APP_REPOSITORY_URL__ +
          '.git scx-tmp',
        'cd scx-tmp && git sparse-checkout set packages/superconnectx-mcp-skill',
        'mkdir -p ~/.agents/skills && test ! -e ~/.agents/skills/superconnectx-mcp && cp -R packages/superconnectx-mcp-skill ~/.agents/skills/superconnectx-mcp'
      ].join('\n')
      return {
        targets,
        commands: {
          gitClone,
          cliInstall: 'bash scripts/install-mcp-cli.sh\nscx-mcp --doctor\nscx-mcp --print-config',
          symlink: ''
        }
      }
    },
    async installSkill() {
      return { installed: await invoke('mcp_skill', { install: true }) }
    },
    async smoke() {
      let config = await apply({ enabled: true, port: 0, accessMode: 'read-only' })
      try {
        await invoke('mcp_lab', { phase: 'read' })
        config = await apply({ ...config.settings, accessMode: 'read-write' })
        await invoke('mcp_lab', { phase: 'write' })
        await this.rotateToken()
        await invoke('mcp_lab', { phase: 'rotate' })
        config = await apply({ ...config.settings, accessMode: 'full' })
        await invoke('mcp_lab', { phase: 'full' })
        const port = (await invoke('smoke_ports')).ftp
        await invoke('ftp_request', {
          request: { action: 'connect', host: '127.0.0.1', port, user: 'lab', password: 'fixture' }
        })
        try {
          config = await apply({ ...config.settings, allowExport: true })
          await invoke('mcp_lab', { phase: 'upload' })
        } finally {
          await invoke('ftp_request', { request: { action: 'disconnect' } })
        }
      } finally {
        await apply({ ...config.settings, enabled: false })
      }
    }
  }
}
