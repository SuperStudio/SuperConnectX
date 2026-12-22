import { canonical } from '../../../apps/superconnectx/src/shared/SerialPortName'
import { portLabel } from './serialPorts'
import { portTab } from './connectionState'
import { serialFor } from './serialPreferences'

// 公开摘要只描述已连接标签；所有权绑定到当前会话，用户手动重连后立即失效。
export function sessionSummary(tab, panels) {
  const endpoint = panels.get(tab.key).snapshot().endpoint
  const address = tab.comName || (endpoint.host ? endpoint.host + ':' + endpoint.port : 'loop')
  return {
    sessionId: String(tab.session),
    connectionType: tab.connectionType,
    name: tab.comName ? portLabel(tab.comName) : tab.label || tab.title,
    endpoint: address,
    owner: tab.aiSession === tab.session ? 'ai' : 'user',
    state: 'connected'
  }
}

// 把 MCP 生命周期适配到当前工作区：start/startSaved 负责临时会话清理，
// stop 只在会话由 AI 创建且关闭成功时移除标签，避免影响用户会话。
export function createWorkspaceMcpBridge({
  nextTick,
  tabs,
  terminals,
  selected,
  panels,
  profiles,
  portsMonitor,
  storageReady,
  add,
  remove
}) {
  return {
    list: () => terminals.value.filter((t) => t.connected).map((tab) => sessionSummary(tab, panels)),
    testing: () => !storageReady.value,
    async startSaved(id, valid) {
      // 使用存储层分配的稳定 ID。SSH 仍需用户在前台核实指纹并提供凭据。
      const found = profiles.value.filter((p) => p.id === id)
      if (found.length !== 1) throw Error('Saved connection not found')
      const profile = found[0]
      if (profile.endpoint.kind === 'ftp') throw Error('Open FTP from the desktop')
      if (profile.endpoint.kind === 'ssh') throw Error('SSH requires user authentication')
      let path = null
      if (profile.endpoint.kind === 'serial') {
        const devices = await portsMonitor.refresh()
        path = canonical(profile.endpoint.name, devices)
        if (!devices.some((d) => d.path === path)) throw Error('Port not found')
      }
      if (!valid() || !profiles.value.includes(profile)) throw Error('Saved connection changed')
      return this.start(path, null, valid, profile)
    },
    async start(path, baud, valid, profile) {
      if (
        path &&
        (portTab(tabs.value, path, portsMonitor.devices.value)?.locked ||
          tabs.value.some((t) => t.openingPath === path))
      )
        throw Error('Port already in use')
      if (!add(!selected.value)) throw Error('Session limit reached')
      const tab = tabs.value.at(-1)
      tab.openingPath = path
      try {
        await nextTick()
        if (!valid()) throw Error('MCP permission denied')
        const endpoint = profile ? { ...profile.endpoint } : serialFor(path)
        if (path) endpoint.name = path
        if (baud) endpoint.baud = baud
        tab.label = profile?.label
        await panels.get(tab.key).openProfile({ endpoint, history: profile?.history })
        await nextTick()
        if (!tab.connected) throw Error('Port connection failed')
        tab.aiSession = tab.session
        return sessionSummary(tab, panels)
      } finally {
        // 无论建连成功、拒绝授权还是失败都释放占用；仅未锁定的临时标签才自动清理，
        // 用户在建连期间固定标签后保留会话，避免误关正在使用的连接。
        tab.openingPath = null
        if (!tab.locked) await remove(tab)
      }
    },
    async stop(id) {
      const tab = terminals.value.find((t) => t.session === id)
      if (!tab) throw Error('Session not found')
      const created = tab.aiSession === id
      // 用户会话只负责断开，不移除标签；关闭后再次检查锁定状态，防止期间状态变化。
      const stopped = await panels.get(tab.key).closeSession(id)
      await nextTick()
      if (stopped && !tab.locked && created) await remove(tab)
      return stopped
    }
  }
}
