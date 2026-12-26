import { computed, shallowRef } from 'vue'
import { canonical } from '../../../apps/superconnectx/src/shared/SerialPortName'
import { portTab } from './connectionState'
import { hasSerialPreferences, serialFor } from './serialPreferences'
import { terminalFontSize } from './shortcuts'
import { resolveSshPin } from './workspaceLayout'
import { maxSessions, workspaceState } from './workspaceState'
import { createLoopTab, mergePanes, paneId, terminalBehindTool } from './workspaceTabs'

// 标签、重连和旧版导入共用同一份标签生命周期。所有会话操作都在工作区主线程串行触发；
// openingPath/closing 标记用于挡住重复打开和关闭期间的并发操作。
export function createWorkspaceSessions({
  invoke,
  nextTick,
  portsMonitor,
  tabs,
  terminals,
  selected,
  pinned,
  previousTerminal,
  fixed,
  panels,
  message,
  sidebar,
  defaultHistory,
  isFtpLocked,
  select,
  visible,
  showTool,
  tools = {},
  profiles,
  openCommands,
  emitFtpProfile,
  groupTabs
}) {
  let sequence = 0

  const closed = shallowRef([])
  const canReopen = computed(() => closed.value.length > 0)

  function add(activate = true, secondary = false) {
    if (terminals.value.length >= maxSessions) {
      message.value = `最多同时打开 ${maxSessions} 个标签`
      return false
    }
    message.value = ''
    sequence++
    const tab = createLoopTab(sequence, defaultHistory.value)
    if (secondary && pinned.value !== null) tab.secondary = true
    tabs.value.push(tab)
    if (activate) select(sequence)
    return true
  }

  // 只用离线恢复入口追加标签，不调用 open 或 toggle。已有活动页、分屏和会话保持原样。
  async function importSerialTabs() {
    const rows = await invoke('legacy_serial_tabs')
    if (!portsMonitor.scanned.value) await portsMonitor.refresh()
    const added = []
    const ports = portsMonitor.devices.value
    for (const row of rows) {
      const path = canonical(row.name, ports)
      if (terminals.value.length >= maxSessions || portTab(tabs.value, path, ports)) continue
      add(false)
      const tab = tabs.value.at(-1)
      tab.openingPath = path
      if (row.fixed) fixed.value.add(tab.id)
      added.push({ row, tab })
    }
    if (!added.length) return { added: 0, skipped: rows.length }
    if (!selected.value) selected.value = (added.find(({ row }) => row.selected) ?? added[0]).tab.key
    groupTabs()
    await nextTick()
    for (const { row, tab } of added) {
      const endpoint = serialFor(tab.openingPath)
      // 旧工作区的波特率只补没有设备偏好的端口，新版已经调整过的值优先。
      if (row.baud && !hasSerialPreferences(tab.openingPath)) endpoint.baud = row.baud
      panels.get(tab.key)?.restoreOffline({
        endpoint,
        fontSize: terminalFontSize(endpoint.fontSize),
        interactive: !!endpoint.interactive,
        wrap: endpoint.wrap,
        numbered: endpoint.numbered
      })
      tab.openingPath = null
    }
    await nextTick()
    return { added: added.length, skipped: rows.length - added.length }
  }

  // 只在真正移除后记住脱敏的离线参数。历史不落盘，恢复也不能调用 open 或 toggle。
  function rememberClosed(tab) {
    const source = tab.tool
      ? { tool: tab.protocol ? 'commands' : tab.id, protocol: tab.protocol }
      : { ...panels.get(tab.key)?.snapshot?.(), label: tab.label, nickname: tab.nickname, color: tab.color }
    const item = workspaceState({ tabs: [source] }, tools)?.tabs[0]
    if (item) closed.value = [{ item, secondary: !!tab.secondary }, ...closed.value.slice(0, maxSessions - 1)]
  }
  async function reopen() {
    if (!canReopen.value) return
    const { item, secondary } = closed.value[0]
    const pane = { secondary: secondary && pinned.value !== null }
    const path = item.endpoint?.kind === 'serial' && item.endpoint.name
    const existing = path && portTab(tabs.value, path, portsMonitor.devices.value)
    if (item.protocol) openCommands(item.protocol, pane)
    else if (item.tool) showTool(item.tool, pane)
    else if (existing) select(existing.key)
    else {
      if (!add(true, pane.secondary)) return
      const tab = tabs.value.at(-1)
      tab.label = item.label
      if (item.nickname) tab.nickname = item.nickname
      if (item.color) tab.color = item.color
      tab.openingPath = path || null
      closed.value = closed.value.slice(1)
      await nextTick()
      try {
        // SSH 指纹和重启恢复一样，仅从同名、同主机和端口的已保存配置取回。
        const pin = resolveSshPin(item.endpoint, item.label, profiles?.value ?? [])
        const endpoint = pin ? { ...item.endpoint, pin } : item.endpoint
        panels.get(tab.key)?.restoreOffline({ ...item, endpoint })
      } finally {
        tab.openingPath = null
      }
      return
    }
    closed.value = closed.value.slice(1)
  }

  async function remove(tab, remember = true) {
    if (!tab || fixed.value.has(tab.id)) return
    if (tab.id === 'ftp' && isFtpLocked()) {
      message.value = '请先断开 FTP 连接'
      return
    }
    if (tab.busy || tab.openingPath || tab.closing) return
    if (tab.locked) {
      tab.closing = true
      try {
        if (!(await panels.get(tab.key)?.closeSession(tab.session))) {
          message.value = '断开或写入日志失败，已保留标签'
          return
        }
        await nextTick()
        // 断开是异步操作：等待期间用户可能重新连接或固定标签，迟到结果不能强行移除。
        if (tab.locked || fixed.value.has(tab.id)) return
      } finally {
        tab.closing = false
      }
    }
    const index = tabs.value.findIndex((t) => t.id === tab.id)
    if (index < 0) return
    if (remember) rememberClosed(tab)
    fixed.value.delete(tab.id)
    if (previousTerminal.value === tab.key) previousTerminal.value = null
    // 等待断开期间可能换栏或切页，按此刻的归属补位。关闭后台页不抢走焦点。
    tabs.value.splice(index, 1)
    if (!visible(tab)) return
    const peers = tabs.value.filter((t) => paneId(t) === paneId(tab))
    // 沿用 1.x 关闭后选中末页的顺序。工具页优先回到同栏上一个终端。
    const next = terminalBehindTool(tab, peers, previousTerminal.value) ?? peers.at(-1)
    if (next) {
      if (tab.key === selected.value) select(next.key)
      else pinned.value = next.key
      return
    }
    if (tab.key === selected.value) selected.value = pinned.value ?? 0
    mergePanes(tabs, pinned)
  }

  async function open(profile, edit = false) {
    if (profile.endpoint.kind === 'ftp') {
      if (edit) return sidebar.value.edit(profile)
      const server = profile.endpoint.ftpMode === 'server'
      showTool(server ? 'ftpServer' : 'ftp')
      emitFtpProfile({ ...profile.endpoint })
      return
    }
    const path =
      profile.endpoint.kind === 'serial'
        ? canonical(profile.endpoint.name, portsMonitor.devices.value)
        : null
    // 从侧栏重复打开设备时复用同一标签，别名、正在建连和离线重连共用这个入口。
    if (path) {
      const existing = portTab(tabs.value, path, portsMonitor.devices.value)
      if (existing) {
        select(existing.key)
        if (!existing.locked && !existing.openingPath && !existing.closing) {
          // 双击物理端口沿用页内参数，选择已保存的配置则应用该配置的波特率和编码。
          if (edit || profile.label) {
            existing.label = profile.label
            await panels.get(existing.key)?.openProfile(profile, edit)
          } else await panels.get(existing.key)?.toggle()
        }
        return
      }
    }
    const current = tabs.value.find((t) => t.key === selected.value)
    if (
      (!current ||
        current.tool ||
        current.connectionType !== 'loop' ||
        current.locked ||
        current.label ||
        current.comName ||
        current.openingPath) &&
      !add()
    )
      return
    const target = selected.value
    const tab = tabs.value.find((t) => t.key === target)
    tab.label = profile.label
    tab.openingPath = path
    try {
      await nextTick()
      await panels.get(target)?.openProfile(profile, edit)
    } finally {
      // 打开失败也必须释放占用标记，否则同一端口会永久挡住后续打开。
      tab.openingPath = null
    }
  }

  function rename(original, label) {
    // 连接改名后同步所有同源标签的标签名，与侧栏共享同一配置。
    for (const tab of tabs.value) if (tab.label === original) tab.label = label
  }

  function disconnect(path) {
    const tab = portTab(tabs.value, path, portsMonitor.devices.value)
    if (tab?.connected) return panels.get(tab.key)?.closeSession(tab.session)
  }

  return { add, remove, reopen, canReopen, open, importSerialTabs, rename, disconnect }
}
