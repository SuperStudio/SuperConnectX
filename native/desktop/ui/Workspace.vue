<script setup>
import {
  defineAsyncComponent,
  computed,
  ref,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount
} from 'vue'
import { serialName } from '../../../apps/superconnectx/src/shared/SerialPortName'
import { portTab, stateText } from './connectionState'
import { canonical, serialFor, hasSerialPreferences } from './serialPreferences'
import { portsMonitor, portLabel } from './serialPorts'
import { desktopMcp } from './mcp'
import { nativeMenu } from './nativeMenu'
import { i18n } from '@renderer/locales'
import {
  terminalFontSize,
  shortcutStore,
  restoreShortcuts,
  lookupShortcut,
  zoomStep
} from './shortcuts'
import { preferences, settingsStore } from './settings'
import logoImage from '@renderer/assets/icon.png'
import TabBar from '@renderer/components/app/TabBar.vue'
import ConnectionList from './ConnectionList.vue'
import { changeProfiles, profiles } from './profileStore'
import {
  workspaceState,
  splitRatio,
  splitPartner,
  splitEndpoint,
  alignedSplitBottom,
  maxSessions
} from './workspaceState'
import TerminalPanel from './TerminalPanel.vue'
const emit = defineEmits(['action', 'sent', 'ftpProfile'])
const props = defineProps({ active: Boolean, ftpLocked: Boolean })
const { invoke } = window.__TAURI__.core
const sidebar = ref(null),
  message = ref(''),
  defaultHistory = computed(() => preferences.value.terminalHistoryLines)
const SettingsPage = defineAsyncComponent(() => import('@renderer/components/SettingsPage.vue'))
import { enabled } from './settingsSupport'
const ShortcutsPage = defineAsyncComponent(() => import('@renderer/components/ShortcutsPage.vue'))
const tools = {
  doc: '使用说明',
  settings: '设置',
  shortcuts: '快捷键',
  ascii: 'ASCII 码表',
  commands: '预设命令',
  logs: '日志检索',
  ftp: 'FTP 客户端',
  ftpServer: 'FTP 服务端',
  ...(/^Win/.test(navigator.platform) ? { virtualPorts: '虚拟串口' } : {})
}
// 工具与连接使用同一条标签序列，工具不占串口或网络会话名额。
const commandKind = ref('com')
function toolTab(id) {
  return {
    id,
    key: id,
    tool: true,
    get title() {
      return i18n.global.t('desktop.' + id, tools[id])
    },
    connectionType: id === 'commands' ? 'commandEditor' : id
  }
}
function showTool(id) {
  if (id === 'commands') {
    const kind = tabs.value.find((t) => t.key === selected.value)?.connectionType
    if (['com', 'telnet', 'ssh', 'tcp', 'udp', 'loop'].includes(kind)) commandKind.value = kind
  }
  if (!Object.hasOwn(tools, id)) return
  if (!tabs.value.some((tab) => tab.id === id)) tabs.value.push(toolTab(id))
  select(id)
}
function switchTab(id) {
  const tab = tabs.value.find((t) => t.id === id)
  if (tab) select(tab.key)
}
const terminals = computed(() => tabs.value.filter((t) => !t.tool))
const currentTool = computed(() => (typeof selected.value === 'string' ? selected.value : ''))
const bottomVisible = computed(() => sidebar.value?.showBottomPanel ?? true)
async function restore() {
  const legacy = await invoke('legacy_preferences').catch(() => ({}))
  restoreShortcuts(legacy.shortcuts)
  await sidebar.value.restore(legacy)
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
    await restoreLayout(workspaceState(saved, tools))
  } catch {
    message.value = '无法读取工作区布局'
  }
  storageReady.value = true
  mcp.restore().catch((e) => {
    message.value = 'MCP 启动失败，' + String(e)
  })
}
let sequence = 0
const selected = ref(0),
  tabs = ref([]),
  panels = new Map()
const pinned = ref(null),
  direction = ref('row')
const bottomMetrics = ref({})
function updateBottomMetrics(key, metrics) {
  const previous = bottomMetrics.value[key]
  if (previous && previous.desired === metrics.desired && previous.max === metrics.max) return
  bottomMetrics.value = { ...bottomMetrics.value, [key]: metrics }
}
function visibleBottomMetrics() {
  return terminals.value
    .filter((tab) => visible(tab))
    .map((tab) => bottomMetrics.value[tab.key])
    .filter(Boolean)
}
// 分屏两侧的底栏共用最大需求高度；内容增加或缩小后随各面板重新量高而更新。
const alignedSplitBottomHeight = computed(() => {
  if (pinned.value === null || currentTool.value) return null
  const metrics = visibleBottomMetrics()
  return metrics.length === 2 ? alignedSplitBottom(metrics) : null
})
function resizeSplitBottom(height) {
  if (pinned.value === null) return
  const metrics = visibleBottomMetrics()
  if (metrics.length !== 2) return
  const limit = Math.floor(Math.min(...metrics.map((item) => item.max || 0)))
  const value = Math.min(limit, Math.max(80, Math.round(height)))
  for (const tab of terminals.value)
    if (visible(tab)) panels.get(tab.key)?.setBottomHeight(value)
}
function resetSplitBottom() {
  for (const tab of terminals.value)
    if (visible(tab)) panels.get(tab.key)?.setBottomHeight(0)
}
// 点击标题栏会转移焦点，记住上一次操作的分屏。切换标签或合并分屏后回到当前标签。
const lastPane = ref(null)
watch([selected, pinned], () => (lastPane.value = null), { flush: 'sync' })
function activePanel() {
  if (currentTool.value) return
  return panels.get(lastPane.value ?? selected.value)
}
// 固定一个面板，另一侧跟随标签切换。保持原来的组件实例，避免重连或丢失回滚。
async function split(axis) {
  if (!terminals.value.length || currentTool.value) return
  if (pinned.value !== null) {
    if (direction.value === axis) pinned.value = null
    else direction.value = axis
    return
  }
  direction.value = axis
  const first = selected.value
  const firstKind = tabs.value.find((t) => t.key === first)?.connectionType
  const other = splitPartner(terminals.value, first)
  if (other) {
    selected.value = other.key
    pinned.value = first
    return
  }
  if (!add()) return
  pinned.value = first
  const fresh = tabs.value.at(-1)
  await nextTick()
  // 新分屏不默认回环：按当前协议给出待选择的设备占位并聚焦该面板，不自动连接。
  // 串口只预置协议并留空端口，用户从底栏串口列表或侧栏选设备。
  const panel = panels.get(fresh.key)
  if (!panel) {
    message.value = '分屏面板未就绪'
    return
  }
  panel.restoreOffline({
    endpoint: splitEndpoint(firstKind),
    history: defaultHistory.value,
    fontSize: 14,
    interactive: false,
    numbered: true,
    wrap: true,
    bottomHeight: 0
  })
}
const previousTerminal = ref(null)
watch(selected, (key) => {
  const tab = tabs.value.find((t) => t.key === key)
  if (tab?.tool) tab.visited = true
})
const ratio = ref(0.5)
const storageKey = 'scx.workspace.v1'
const storageReady = ref(false)
function snapshot() {
  const index = (key) => tabs.value.findIndex((t) => t.key === key)
  return workspaceState(
    {
      tabs: tabs.value.map((t) => ({
        fixed: fixed.value.has(t.id),
        ...(t.tool ? { tool: t.id } : { label: t.label, ...panels.get(t.key)?.snapshot() })
      })),
      selected: index(selected.value),
      previous: index(previousTerminal.value),
      pinned: index(pinned.value),
      direction: direction.value,
      ratio: ratio.value
    },
    tools
  )
}
async function restoreLayout(layout) {
  // 恢复期间如果用户抢先打开了标签，保留当前工作区。
  if (!layout || tabs.value.length) return
  for (const item of layout.tabs) {
    if (item.tool) {
      // 非活动工具页延迟挂载，避免在首屏初始化编辑器。
      tabs.value.push(toolTab(item.tool))
    } else {
      add()
      tabs.value.at(-1).label = item.label
    }
    if (item.fixed) fixed.value.add(tabs.value.at(-1).id)
  }
  const key = (index) => tabs.value[index]?.key ?? null
  previousTerminal.value = key(layout.previous)
  pinned.value = key(layout.pinned)
  selected.value = key(layout.selected) ?? 0
  direction.value = layout.direction
  ratio.value = layout.ratio
  await nextTick()
  for (const [index, item] of layout.tabs.entries()) {
    if (!item.endpoint) continue
    const profile = profiles.value.find((p) => p.label === item.label)
    // 只从已经保存的同一主机配置取回 SSH 指纹，工作区永不存放认证信息。
    const known = profile?.endpoint
    const e = item.endpoint
    const pin =
      e.kind === 'ssh' && known?.kind === 'ssh' && e.host === known.host && e.port === known.port
        ? known.pin
        : ''
    panels.get(key(index))?.restoreOffline({ ...item, endpoint: { ...e, pin } })
  }
}
// 只依赖标签、配置和布局，不订阅帧、接收字节和用户输入。隐藏测试不读写真实存储。
watch(
  () => storageReady.value && snapshot(),
  (layout) => {
    if (!layout) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(layout))
    } catch {
      message.value = '无法保存工作区布局'
    }
  },
  { flush: 'post' }
)
function resizeSplit(event) {
  const handle = event.currentTarget
  if (!handle.hasPointerCapture(event.pointerId)) return
  const box = handle.parentElement.getBoundingClientRect()
  ratio.value = splitRatio(
    direction.value === 'row'
      ? (event.clientX - box.left) / box.width
      : (event.clientY - box.top) / box.height
  )
}
function adjustSplit(event) {
  const keys = direction.value === 'row' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  ratio.value = splitRatio(ratio.value + (keys[0] === event.key ? -0.05 : 0.05))
}

function select(key) {
  if (typeof selected.value === 'number' && terminals.value.some((t) => t.key === selected.value))
    previousTerminal.value = selected.value
  if (key === pinned.value)
    pinned.value = previousTerminal.value === key ? null : previousTerminal.value
  selected.value = key
}
function visible(tab) {
  return tab.key === selected.value || tab.key === pinned.value
}
function shortcut(e) {
  if (
    !props.active ||
    e.isComposing ||
    e.defaultPrevented ||
    e.target?.closest?.('.el-dialog') ||
    document.querySelector('.el-overlay:not([style*="display: none"]) .el-dialog')
  )
    return
  const command = lookupShortcut(e)
  if (!command) return
  const zoom = zoomStep(command)
  if ((zoom !== undefined || command === 'Terminal:find') && !currentTool.value) {
    // 分屏时按焦点找到目标，切换字号不会把按键发给设备或改变另一侧面板。
    const pane = e.target?.closest?.('[data-panel-key]')
    const panel = pane ? panels.get(Number(pane.dataset.panelKey)) : activePanel()
    if (!panel) return
    e.preventDefault()
    e.stopPropagation()
    if (command === 'Terminal:find') panel.showFind()
    else panel.zoom(zoom)
    return
  }
  if (
    command === 'Terminal:find' ||
    zoom !== undefined ||
    e.target?.closest?.(
      'input:not(.el-switch__input),textarea:not(.keyboard),select,[contenteditable=true]'
    )
  )
    return
  // 画布直接输入时，Ctrl+D、Ctrl+W 等仍传给远端，组合快捷键和 Command 交给宿主。
  if (
    e.target?.classList?.contains('keyboard') &&
    e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey &&
    e.key?.length === 1
  )
    return
  e.preventDefault()
  e.stopPropagation()
  if (e.repeat) return
  const tab = tabs.value.find((t) => t.key === selected.value)
  const terminal = panels.get(selected.value)
  switch (command) {
    case 'Tab:newConnection':
      return sidebar.value.edit()
    case 'Tab:loop':
      return add()
    case 'Tab:split':
      return split('row')
    case 'Tab:splitDown':
      return split('column')
    case 'View:toggleBottom':
      return sidebar.value.toggleBottom()
    case 'Terminal:toggleMode':
      return terminal?.toggleMode()
    case 'Tab:close':
      return remove(tab)
    case 'Tab:toggleConnection':
      return terminal?.toggle()
    case 'Tab:toggleAllConnections':
      return toggleAll(!terminals.value.some((t) => t.locked))
    case 'Window:toggleFullscreen':
      return invoke('fullscreen').catch((e) => (message.value = String(e)))
    case 'Terminal:toggleWordWrap':
      return terminal?.toggleWrap()
    case 'Terminal:saveLogAs':
      return terminal?.saveLog()
    case 'Terminal:clear':
      return terminal?.clear()
    case 'Tab:pinCurrent':
      if (tab) pin(tab)
      return
    case 'Tab:moveFirst':
    case 'Tab:moveLast':
      if (tab) {
        move(tab, command === 'Tab:moveFirst')
      }
      return
    case 'CommandEditor:open':
      return showTool('commands')
    case 'ConnectionList:toggle':
      return sidebar.value.toggle()
    case 'SerialPort:refresh':
      return sidebar.value.refresh()
    case 'Tab:prev':
    case 'Tab:next':
      if (tab) {
        const n = tabs.value.length
        select(
          tabs.value[(tabs.value.indexOf(tab) + n + (command === 'Tab:prev' ? -1 : 1)) % n].key
        )
      }
  }
}
onMounted(() => window.addEventListener('keydown', shortcut, true))
// 一次检查所有会话，后台仅查线程退出标记，不拉取画布或日志内容。
let checking = false,
  monitor
async function checkFailures() {
  if (checking || !terminals.value.some((t) => t.session)) return
  checking = true
  try {
    for (const [id, reason] of await invoke('session_failures')) {
      const tab = terminals.value.find((t) => t.session === id)
      if (tab) {
        message.value = String(reason)
        await panels.get(tab.key)?.handleFailure(id, reason)
      }
    }
  } catch (e) {
    message.value = String(e)
  } finally {
    checking = false
  }
}
// 没有连接时不安排定时器。窗口隐藏期间仍检查后台设备是否断开。
watch(
  () => terminals.value.some((t) => t.session),
  (connected) => {
    clearInterval(monitor)
    if (connected) monitor = setInterval(checkFailures, 500)
  }
)
onBeforeUnmount(() => {
  clearInterval(monitor)
  window.removeEventListener('keydown', shortcut, true)
})
function add(activate = true) {
  if (terminals.value.length >= maxSessions) {
    message.value = `最多同时打开 ${maxSessions} 个标签`
    return false
  }
  message.value = ''
  sequence++
  tabs.value.push({
    key: sequence,
    id: String(sequence),
    title: '回环',
    connectionType: 'loop',
    locked: false,
    phase: 'disconnected',
    history: defaultHistory.value
  })
  if (activate) selected.value = sequence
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
async function remove(tab) {
  if (!tab || fixed.value.has(tab.id)) return
  if (tab.id === 'ftp' && props.ftpLocked) {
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
      if (tab.locked || fixed.value.has(tab.id)) return
    } finally {
      tab.closing = false
    }
  }
  fixed.value.delete(tab.id)
  if (!tab.tool && visible(tab)) pinned.value = null
  if (previousTerminal.value === tab.key) previousTerminal.value = null
  const index = tabs.value.findIndex((t) => t.id === tab.id)
  if (index < 0) return
  tabs.value.splice(index, 1)
  if (!tabs.value.length) selected.value = 0
  else if (tab.key === selected.value) {
    const next = tab.tool && tabs.value.find((t) => t.key === previousTerminal.value)
    select((next || tabs.value[Math.max(0, index - 1)]).key)
  }
}

async function open(profile, edit = false) {
  if (profile.endpoint.kind === 'ftp') {
    if (edit) return sidebar.value.edit(profile)
    const server = profile.endpoint.ftpMode === 'server'
    showTool(server ? 'ftpServer' : 'ftp')
    emit('ftpProfile', { ...profile.endpoint })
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
    tab.openingPath = null
  }
}
// MCP 只发布已连接标签的公开摘要。所有权绑定到当前会话，用户手动重连后立即失效。
function sessionSummary(tab) {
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
const mcp = desktopMcp({
  list: () => terminals.value.filter((t) => t.connected).map(sessionSummary),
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
      return sessionSummary(tab)
    } finally {
      tab.openingPath = null
      if (!tab.locked) await remove(tab)
    }
  },
  async stop(id) {
    const tab = terminals.value.find((t) => t.session === id)
    if (!tab) throw Error('Session not found')
    const created = tab.aiSession === id
    const stopped = await panels.get(tab.key).closeSession(id)
    await nextTick()
    if (stopped && !tab.locked && created) await remove(tab)
    return stopped
  }
})
function rename(original, label) {
  for (const tab of tabs.value) if (tab.label === original) tab.label = label
}
function disconnect(path) {
  const tab = portTab(tabs.value, path, portsMonitor.devices.value)
  if (tab?.connected) return panels.get(tab.key)?.closeSession(tab.session)
}
// 标签固定状态和分屏锚点独立，调整顺序时保留所有会话实例。
const fixed = ref(new Set())
const displayTabs = computed(() =>
  tabs.value.map((t) => ({
    ...t,
    name: t.tool ? t.title : t.comName ? portLabel(t.comName) : t.label || t.title + ' ' + t.key,
    detail:
      t.comName &&
      t.label &&
      ![serialName(t.comName), portLabel(t.comName)].includes(t.label) &&
      canonical(t.label, portsMonitor.devices.value) !== t.comName
        ? t.label
        : '',
    statusText: stateText[t.phase]
  }))
)
function showMenu(event, clicked) {
  event.preventDefault()
  event.stopPropagation()
  const tab = tabs.value.find((t) => t.id === (clicked?.id || String(selected.value)))
  if (!tab) return
  const all = tabs.value.some((t) => t.locked) ? 'disconnectAll' : 'connectAll'
  const keys = [
    all,
    null,
    'close',
    'closeOther',
    'closeLeft',
    'closeRight',
    'closeAll',
    null,
    'moveToFirst',
    'moveToLast',
    null
  ]
  if (!tab.tool) keys.push('splitToNewPanel', null)
  keys.push(fixed.value.has(tab.id) ? 'unpin' : 'pin')
  if (tab.comName) keys.push(null, 'editRemark')
  const items = keys.map((k) => (k ? [k, i18n.global.t('tabs.' + k)] : null))
  // 绑定右键命中的标签。等待菜单选择期间，焦点变化不能让关闭、移动作用到其他设备。
  nativeMenu(
    items,
    (key) => {
      if (!tabs.value.includes(tab)) return
      if (key === all) return toggleAll(key === 'connectAll')
      if (key === 'pin' || key === 'unpin') return pin(tab)
      if (key === 'moveToFirst' || key === 'moveToLast') return move(tab, key === 'moveToFirst')
      if (key.startsWith('close') && key !== 'close')
        return closeRange(tab, key.slice(5).toLowerCase())
      menuAction(tab, key)
    },
    { left: event.clientX, bottom: event.clientY }
  ).catch((e) => (message.value = String(e)))
}
function groupTabs() {
  tabs.value.sort((a, b) => Number(fixed.value.has(b.id)) - Number(fixed.value.has(a.id)))
}
function pin(tab) {
  if (!tab) return
  if (fixed.value.has(tab.id)) fixed.value.delete(tab.id)
  else fixed.value.add(tab.id)
  groupTabs()
}
function action(id) {
  const tab = tabs.value.find((t) => t.id === id)
  if (fixed.value.has(id)) pin(tab)
  else remove(tab)
}
function closeRange(tab, which) {
  const i = tabs.value.indexOf(tab)
  if (i < 0) return
  const items = tabs.value.filter(
    (t, j) =>
      !fixed.value.has(t.id) &&
      (which === 'all' ||
        (which === 'other' && i !== j) ||
        (which === 'left' && j < i) ||
        (which === 'right' && j > i))
  )
  for (const t of items) remove(t)
}
function move(t, first) {
  if (!t) return
  const rest = tabs.value.filter((x) => x !== t)
  tabs.value = first ? [t, ...rest] : [...rest, t]
  groupTabs()
}
function menuAction(tab, key) {
  if (!tab) return
  if (key === 'close') remove(tab)
  else if (key === 'editRemark' && tab.comName)
    sidebar.value.editRemark({ port: { path: tab.comName } })
  else if (key === 'splitToNewPanel' && !tab.tool) {
    pinned.value = null
    select(tab.key)
    split('row')
  }
}
async function toggleAll(connect) {
  // 只处理明确处于目标状态的会话。串行执行，避免多个文件选择器同时弹出。
  for (const tab of [...terminals.value]) {
    if (!tab.busy && tab.locked !== connect) await panels.get(tab.key)?.toggle()
  }
}
function reorder(from, to, position, toPinned) {
  if (from === to) return
  const i = tabs.value.findIndex((t) => t.id === from)
  if (i < 0 || !tabs.value.some((t) => t.id === to)) return
  const [moved] = tabs.value.splice(i, 1)
  const j = tabs.value.findIndex((t) => t.id === to)
  tabs.value.splice(j + (position === 'after' ? 1 : 0), 0, moved)
  if (toPinned) fixed.value.add(from)
  else fixed.value.delete(from)
  groupTabs()
}
// 交错写入八个独立网格，验证断开一路不会清掉其他会话或复用旧句柄。
async function smoke() {
  const ids = []
  const openLoop = () =>
    invoke('session_open', { endpoint: { kind: 'loop' }, record: false, size: [64, 8] })
  try {
    for (let i = 0; i < maxSessions; i++) ids.push(await openLoop())
    if (
      await openLoop().then(
        () => true,
        () => false
      )
    )
      throw Error('连接上限失效')
    // 校验并发上限后保留八路进行高流量回放。
    while (ids.length > 8) await invoke('session_close', { id: ids.pop() })
    // 八路同时积累回滚，按会话核对末行和字节计数，后台不需要持续拉帧。
    const bytes = Array.from({ length: 8 }, (_, i) =>
      Array.from(new TextEncoder().encode((String.fromCharCode(65 + i) + '\r\n').repeat(2048)))
    )
    for (let round = 0; round < 8; round++) {
      await Promise.all(ids.map((id, i) => invoke('session_send', { id, data: bytes[i] })))
    }
    const first = ids.shift()
    await invoke('session_close', { id: first })
    if (
      await invoke('session_send', { id: first, data: [88] }).then(
        () => true,
        () => false
      )
    )
      throw Error('旧连接仍可写入')
    for (const [i, id] of ids.entries()) {
      let seen = 1
      const expected = bytes[i + 1].length * 8
      const deadline = performance.now() + 5000
      for (;;) {
        const f = await invoke('session_frame', { id, seen, wait: true })
        if (f?.error) throw Error(f.error)
        if (f?.rx === expected) {
          const lines = f.text.replace(/\s/g, '')
          if (f.tx !== expected || lines !== String.fromCharCode(66 + i).repeat(7))
            throw Error('终端内容串线')
          break
        }
        if (f) seen = f.revision
        if (performance.now() >= deadline) throw Error('多路回放计数超时')
      }
    }
  } finally {
    await Promise.all(ids.map((id) => invoke('session_close', { id })))
  }
  if (!document.querySelector('.empty-tabs-placeholder')) throw Error('启动没有显示原版空工作区')
  add()
  await nextTick()
  // 默认键按平台区分：macOS 应用操作使用 Command，Windows/Linux 使用 Ctrl。
  const shortcutEvent = async (action) => {
    const keys = (await shortcutStore.getDefaultShortcuts()).find((row) => row.action === action).keys
    const last = keys.at(-1)
    const code = /^[A-Z]$/.test(last) ? 'Key' + last : /^[0-9]$/.test(last) ? 'Digit' + last : last
    return new KeyboardEvent('keydown', {
      key: last,
      code,
      ctrlKey: keys.includes('Ctrl'),
      metaKey: keys.includes('Meta'),
      altKey: keys.includes('Alt'),
      shiftKey: keys.includes('Shift'),
      cancelable: true
    })
  }
  window.dispatchEvent(await shortcutEvent('Tab:loop'))
  await nextTick()
  if (tabs.value.length !== 2) throw Error('快捷键新建标签失败')
  const first = panels.get(tabs.value[0].key)
  const tab = document.querySelector('[data-tab-id]')
  const { clickMenu, chooseNativeItem } = await import('./replay')
  await clickMenu(tab, 'pin', ['close', 'moveToLast', 'splitToNewPanel'], 'contextmenu')
  await nextTick()
  if (!fixed.value.has(tabs.value[0].id)) throw Error('标签固定失败')
  select(tabs.value[0].key)
  window.dispatchEvent(await shortcutEvent('Tab:close'))
  if (tabs.value.length !== 2 || !fixed.value.has(tabs.value[0].id))
    throw Error('关闭标签快捷键误关固定标签')
  action(tabs.value[0].id)
  if (fixed.value.size || tabs.value.length !== 2) throw Error('取消固定误关标签')
  const toggle = document.querySelector('.layout-toggle:nth-child(2)')
  toggle.click()
  await nextTick()
  if (
    bottomVisible.value ||
    getComputedStyle(document.querySelector('.serial .bottom-controls')).display !== 'none'
  )
    throw Error('底栏未隐藏')
  toggle.click()
  await nextTick()
  showTool('ascii')
  showTool('ascii')
  await nextTick()
  if (document.querySelectorAll('[data-tab-id=ascii]').length !== 1) throw Error('工具标签重复')
  window.dispatchEvent(await shortcutEvent('Tab:close'))
  await nextTick()
  if (tabs.value.length !== 2 || first !== panels.get(tabs.value[0].key))
    throw Error('关闭工具标签重建了终端')
  // 分屏默认键按平台区分：macOS Command+D，Linux Ctrl+Alt+R，Windows Alt+Shift++。
  window.dispatchEvent(await shortcutEvent('Tab:split'))
  await nextTick()
  if (document.querySelectorAll('.panes .serial').length !== 2 || !tabs.value.every(visible))
    throw Error('双面板挂载失败')
  const divider = document.querySelector('.pane-divider')
  divider.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
  )
  await nextTick()
  if (divider.getAttribute('aria-valuenow') !== '55') throw Error('分屏比例按键无效')
  const firstPanel = document.querySelector('[data-panel-key="' + pinned.value + '"]')
  // 标题菜单移走焦点后仍应只修改固定面板。快捷键可恢复默认值。
  const otherPanel = panels.get(selected.value)
  const otherSize = otherPanel.snapshot().fontSize
  firstPanel.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  const editMenu = document.querySelector('[data-menu="编辑"]')
  editMenu.focus()
  await clickMenu(editMenu, 'fontSize')
  await chooseNativeItem('18', ['bigger', 'smaller', '14'])
  await nextTick()
  if (firstPanel.dataset.fontSize !== '18' || otherPanel.snapshot().fontSize !== otherSize)
    throw Error('分屏字号菜单修改了错误的终端')
  window.dispatchEvent(await shortcutEvent('Terminal:zoomReset'))
  await nextTick()
  if (firstPanel.dataset.fontSize !== '14' || otherPanel.snapshot().fontSize !== otherSize)
    throw Error('分屏字号重置失败')
  firstPanel.querySelector('.find-btn').click()
  await nextTick()
  if (
    !firstPanel.querySelector('.terminal-find') ||
    document.querySelectorAll('.terminal-find').length !== 1
  )
    throw Error('分屏搜索串到另一面板')
  firstPanel.querySelector('[aria-label="关闭搜索"]').click()
  // 分屏两侧连接状态不同时底栏仍共用同一高度；切换横竖分屏后按最矮面板的可用空间重新对齐。
  const assertSplitBottomAligned = async (label, expected = null) => {
    const deadline = performance.now() + 2000
    for (;;) {
      const panes = [...document.querySelectorAll('.panes.split .serial')].filter(
        (el) => el.getClientRects().length
      )
      if (panes.length === 2) {
        const rows = panes.map((el) => {
          const root = el.getBoundingClientRect()
          const bar = el.querySelector('.bottom-controls').getBoundingClientRect()
          const info = el.querySelector('.session-info')
          return {
            state: info.dataset.state,
            height: bar.height,
            top: bar.top,
            bottom: root.bottom - bar.bottom,
            infoBottom: root.bottom - info.getBoundingClientRect().bottom
          }
        })
        const equal = (key) => rows.every((row) => Math.abs(row[key] - rows[0][key]) < 1)
        const expectedHeight = expected === null || Math.abs(rows[0].height - expected) < 1
        if (
          equal('height') &&
          equal('bottom') &&
          equal('infoBottom') &&
          expectedHeight &&
          rows.some((row) => row.state === 'connected') &&
          rows.some((row) => row.state === 'disconnected')
        )
          return rows
        if (performance.now() > deadline)
          throw Error(label + '分屏底栏高度或底边不一致 ' + JSON.stringify(rows))
      } else if (performance.now() > deadline) {
        throw Error(label + '分屏面板数量异常 ' + panes.length)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const splitTabs = terminals.value.filter(visible)
  await panels.get(splitTabs[0].key).toggle()
  await nextTick()
  if (!splitTabs[0].connected || splitTabs[1].connected)
    throw Error('分屏对齐用例的连接状态准备失败')
  await assertSplitBottomAligned('左右')
  // 手动高度同样共享；双击分隔条后两侧一起回到自动高度。
  panels.get(pinned.value).setBottomHeight(320)
  await nextTick()
  await assertSplitBottomAligned('左右共享手动高度', 320)
  firstPanel
    .querySelector('.vertical-splitter')
    .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await nextTick()
  const resetBars = await assertSplitBottomAligned('左右双击重置')
  if (Math.abs(resetBars[0].height - 320) < 1) throw Error('分屏底栏双击未重置高度')
  split('column')
  await nextTick()
  if (getComputedStyle(document.querySelector('.panes')).flexDirection !== 'column')
    throw Error('上下分屏失败')
  await assertSplitBottomAligned('上下')
  split('column')
  await nextTick()
  if (pinned.value !== null || first !== panels.get(tabs.value[0].key))
    throw Error('分屏重建了终端')
  remove(tabs.value[0])
  await nextTick()
  if (!(await panels.get(selected.value).smoke())) return false
  // MCP 回归独占内存回环，不访问真实设备或开发者的服务。
  await open({ label: 'MCP 回环', endpoint: { kind: 'loop' } })
  const lab = tabs.value.find((t) => t.key === selected.value)
  const label = 'MCP 临时配置'
  await changeProfiles('add', { profile: { label, endpoint: { kind: 'loop' } } })
  try {
    await mcp.smoke()
  } finally {
    await changeProfiles('delete', { label })
    await remove(lab)
  }
  // 切走后由独立的后台检查释放会话，不能依赖活动画布的轮询。
  const { tcp } = await invoke('smoke_ports')
  await open({ label: '断线回归', endpoint: { kind: 'tcp', host: '127.0.0.1', port: tcp } })
  await nextTick()
  const remote = tabs.value.find((t) => t.key === selected.value)
  if (!remote.session || !remote.locked) throw Error('后台测试未建立连接')
  showTool('ascii')
  await nextTick()
  await invoke('session_send', { id: remote.session, data: [0] })
  const releasedBy = performance.now() + 4000
  while (remote.locked) {
    if (performance.now() > releasedBy) throw Error('后台设备断线未释放占用')
    await checkFailures()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (remote.session || remote.connected || !message.value || selected.value !== 'ascii')
    throw Error('后台断线未提示或抢占了活动标签')
  remove(tabs.value.find((t) => t.id === 'ascii'))
  message.value = ''
  await panels.get(remote.key).toggle()
  await nextTick()
  if (!remote.connected) throw Error('断线后重连失败')
  const lastId = remote.session
  await remove(remote)
  await nextTick()
  if (
    tabs.value.includes(remote) ||
    (await invoke('session_send', { id: lastId, data: [1] }).then(
      () => true,
      () => false
    ))
  )
    throw Error('关闭连接标签后会话仍可写入')
  // 同一个端口的双击事件可能在建连完成前到达。断开重开也只能保留一张标签。
  const device = portsMonitor.devices.value[0]?.path
  if (device) {
    const fixture = { label: '伪串口', endpoint: { kind: 'serial', name: device, baud: 9600 } }
    await Promise.all([open(fixture), open(fixture)])
    await nextTick()
    const ports = () => tabs.value.filter((t) => t.comName === device)
    const port = ports()[0]
    if (ports().length !== 1 || !port.connected) throw Error('重复打开串口未复用会话')
    const session = port.session
    const assertPort = (phase) => {
      const card = document.querySelector('.serial-port-card')
      const tab = document.querySelector('.tab-item.active')
      const state = document.querySelector('[data-panel-key="' + port.key + '"] .session-info')
      if (
        portLabel(device) !== 'COM1' ||
        card?.querySelector('.conn-name')?.textContent !== 'COM1' ||
        card.querySelector('.conn-name').title !== device ||
        card.dataset.state !== phase ||
        !tab?.querySelector('.connection-dot.' + phase) ||
        state?.dataset.state !== phase ||
        state.querySelector('.session-name').textContent !== portLabel(device) ||
        !tab?.querySelector('.tab-device-name')?.textContent.includes(portLabel(device)) ||
        document.querySelector('.serial-port-card .port-state')?.textContent !== stateText[phase] ||
        connectedCount.value !== Number(phase === 'connected')
      )
        throw Error('侧栏、标签和底栏的串口状态不一致 ' + phase)
    }
    assertPort('connected')
    // 模拟设备暂时漏扫，已经建立的会话仍由驱动决定何时结束。
    const devices = portsMonitor.devices.value
    portsMonitor.devices.value = []
    await nextTick()
    if (
      !port.connected ||
      portLabel(device) !== 'COM1' ||
      !document.querySelector('.session-info[data-state="connected"]')
    )
      throw Error('设备漏扫误断开串口')
    portsMonitor.devices.value = devices
    await nextTick()
    await open(fixture)
    if (port.session !== session) throw Error('打开已连接串口时重新拨号')
    await disconnect(device)
    await nextTick()
    assertPort('disconnected')
    await open({ ...fixture, endpoint: { ...fixture.endpoint, baud: 230400 } })
    await nextTick()
    assertPort('connected')
    if (
      ports().length !== 1 ||
      !port.connected ||
      port.session === session ||
      panels.get(port.key).snapshot().endpoint.baud !== 230400
    )
      throw Error('断开后重连未复用原标签或未应用新配置')
    // 隐藏串口类型时，已保存的同设备连接从侧栏消失；离线配置保留，已打开会话不断开。
    const savedSerial = { label: '串口配置', endpoint: { kind: 'serial', name: device, baud: 230400 } }
    await changeProfiles('add', { profile: savedSerial })
    await nextTick()
    const previousPreferences = preferences.value
    const connectionNames = () =>
      [...document.querySelectorAll('.connection-card:not(.serial-port-card) .conn-name')].map(
        (node) => node.textContent
      )
    try {
      if (
        !connectionNames().includes('串口配置') ||
        !connectionNames().includes('测试端口')
      )
        throw Error('串口配置未出现在侧栏')
      preferences.value = { ...previousPreferences, visiblePortTypes: [] }
      await nextTick()
      if (
        connectionNames().includes('串口配置') ||
        !connectionNames().includes('测试端口') ||
        document.querySelector('.serial-port-card') ||
        !port.connected
      )
        throw Error('隐藏串口类型后连接列表未同步或误断开')
      // 当前会话的串口仍保留为唯一选中项，其他隐藏设备不进入下拉；新建连接下拉全部按类型过滤。
      const picker = document.querySelector('[data-panel-key="' + port.key + '"] .port-picker')
      if (
        !picker ||
        picker.options.length !== 2 ||
        !picker.selectedOptions[0]?.textContent.includes('COM1')
      )
        throw Error('隐藏串口类型后终端串口选择器未保留当前设备或未过滤')
      await sidebar.value.edit()
      const dialogDeadline = performance.now() + 4000
      while (!document.querySelector('.connection-dialog select[aria-label="配置串口"]')) {
        if (performance.now() > dialogDeadline) throw Error('新建连接串口下拉未挂载')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const dialogOptions = [
        ...document.querySelector('.connection-dialog select[aria-label="配置串口"]').options
      ].map((option) => option.textContent.trim())
      if (
        dialogOptions.length !== 1 ||
        !dialogOptions[0].includes('没有可显示的串口')
      )
        throw Error('新建连接串口下拉未跟随类型筛选 ' + JSON.stringify(dialogOptions))
      const newHistory = document.querySelector('.connection-dialog select[aria-label="终端回滚"]')
      const newHistoryValues = [...(newHistory?.options ?? [])].map((option) => option.value)
      if (
        !newHistory ||
        newHistoryValues.join(',') !== '-1,0,1000,3000,10000' ||
        newHistory.value !== '3000'
      )
        throw Error(
          '新建连接终端回滚选项或默认 3,000 行异常 ' +
            newHistory?.value +
            ' ' +
            newHistoryValues.join(',')
        )
      document.querySelector('.connection-dialog .el-dialog__footer button:first-of-type').click()
      await nextTick()
      preferences.value = previousPreferences
      await nextTick()
      if (!connectionNames().includes('串口配置') || !document.querySelector('.serial-port-card'))
        throw Error('重新显示串口类型后连接未恢复')
    } finally {
      preferences.value = previousPreferences
      await changeProfiles('delete', { label: '串口配置' })
      await nextTick()
    }
    await remove(port)
  }
  // 验证共享侧栏真实 DOM 与 Rust 配置同步，搜索结果和编辑动作跨标签可见。
  const test = { label: '工作区回环', endpoint: { kind: 'loop' }, history: 1000 }
  await changeProfiles('add', { profile: test })
  await nextTick()
  const search = document.querySelector('.sidebar-search input')
  search.value = '工作区'
  search.dispatchEvent(new Event('input'))
  await nextTick()
  if (document.querySelectorAll('.connection-card').length !== 1) throw Error('连接搜索失败')
  const item = document.querySelector('.connection-card')
  item.dispatchEvent(new MouseEvent('dblclick'))
  await nextTick()
  const until = performance.now() + 3500
  while (!tabs.value.some((t) => t.connected)) {
    if (performance.now() > until) throw Error('侧栏回环启动失败')
    await invoke('profiles', { change: { action: 'list' } })
  }
  await panels.get(selected.value).toggle()
  // 走真实的编辑弹窗和提交事件，确认 Rust 落盘后才检查筛选结果。
  await sidebar.value.edit(test)
  const deadline = performance.now() + 3000
  while (!document.querySelector('.connection-dialog .profile-name input')) {
    if (performance.now() > deadline) throw Error('连接弹窗未挂载')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  const { checkActionStyles } = await import('./replay')
  checkActionStyles(
    '.connection-dialog .submit-btn',
    '.connection-dialog .el-dialog__footer button:first-of-type'
  )
  const field = document.querySelector('.connection-dialog .profile-name input')
  const historySelect = document.querySelector('.connection-dialog select[aria-label="终端回滚"]')
  if (!historySelect || historySelect.value !== '1000')
    throw Error('编辑连接未保留单连接回滚档位 ' + historySelect?.value)
  field.value = '新名称'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  historySelect.value = '10000'
  historySelect.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  document.querySelector('.connection-dialog .submit-btn').click()
  while (document.querySelectorAll('.connection-card').length) {
    if (performance.now() > deadline) throw Error('连接弹窗保存失败')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  await nextTick()
  if (document.querySelectorAll('.connection-card').length) throw Error('配置改名未同步')
  if (profiles.value.find((p) => p.label === '新名称')?.history !== 10000)
    throw Error('连接弹窗回滚档位未写入配置')
  await changeProfiles('delete', { label: '新名称' })
  // 从旧版导入的离线端口可以直接编辑。走实际表单，防止数字字段被浏览器转成字符串。
  await sidebar.value.edit(profiles.value.find((p) => p.label === '测试端口'))
  await nextTick()
  const { checkSerialDialog } = await import('./replay')
  await checkSerialDialog(
    nextTick,
    () => profiles.value.find((p) => p.label === '测试端口')?.endpoint
  )
  // 用与正式启动相同的序列化和重建过程，不接触用户的本地存储。
  for (const tab of [...tabs.value]) await remove(tab)
  if (tabs.value.length) throw Error('用例结束后有未清理连接')
  add()
  await nextTick()
  pin(tabs.value[0])
  panels.get(selected.value).zoom(1)
  split('row')
  showTool('doc')
  await nextTick()
  const saved = JSON.stringify(snapshot())
  fixed.value.clear()
  for (const tab of [...tabs.value]) await remove(tab)
  await nextTick()
  await restoreLayout(workspaceState(JSON.parse(saved), tools))
  await nextTick()
  if (
    selected.value !== 'doc' ||
    pinned.value !== tabs.value[0].key ||
    ratio.value !== 0.55 ||
    !fixed.value.has(tabs.value[0].id) ||
    panels.get(pinned.value).snapshot().fontSize !== 15 ||
    tabs.value.some((t) => t.session || t.locked)
  )
    throw Error('离线工作区恢复失败')
  await remove(tabs.value.at(-1))
  await nextTick()
  if (selected.value !== tabs.value[1].key) throw Error('工具关闭后未返回原活动标签')
  return true
}
const connectedCount = computed(() => tabs.value.filter((t) => t.connected).length)
const sidebarVisible = computed(() => sidebar.value?.showConnectionList ?? true)
defineExpose({
  smoke,
  restore,
  connectedCount,
  visiblePorts: computed(() => sidebar.value?.visiblePorts ?? 0),
  sidebarVisible,
  toggleSidebar: () => sidebar.value.toggle(),
  showTool,
  showFind: () => activePanel()?.showFind(),
  chooseFont: (anchor) => activePanel()?.chooseFont(anchor),
  chooseFontSize: (anchor) => activePanel()?.chooseFontSize(anchor),
  saveLog: () => panels.get(selected.value)?.saveLog(),
  toggleMode: () => panels.get(selected.value)?.toggleMode(),
  toggleNumbers: () => panels.get(selected.value)?.toggleNumbers(),
  toggleWrap: () => panels.get(selected.value)?.toggleWrap(),
  bottomVisible,
  toggleBottom: () => sidebar.value.toggleBottom(),
  create: () => sidebar.value.edit(),
  importSerialTabs,
  importConnections: () => sidebar.value.command('import'),
  split,
  hasTabs: computed(() => !!terminals.value.length && !currentTool.value),
  add
})
</script>
<template>
  <div class="desk">
    <ConnectionList
      ref="sidebar"
      :tabs="tabs"
      :default-history="defaultHistory"
      @rename="rename"
      @open="open"
      @disconnect="disconnect"
      @tool="emit('action', $event)"
      @error="message = $event"
    />
    <div class="workspace">
      <div v-if="tabs.length" class="tools">
        <TabBar
          :connection-tabs="displayTabs"
          :active-tab-id="String(selected)"
          panel-id="tauri"
          :pinned-tabs="fixed"
          :show-tab-menu="false"
          :tab-menu-position="{ x: 0, y: 0 }"
          :right-clicked-tab="null"
          :has-any-connected="tabs.some((t) => t.locked)"
          :serial-remarks="sidebar?.remarks || {}"
          :get-connection-status="(t) => t.phase"
          @switch-tab="switchTab"
          @tabs-nav-context-menu="showMenu"
          @tab-context-menu="showMenu"
          @toggle-pin-by-button="action"
          @reorder-tabs-with-pin="reorder"
        />
      </div>
      <div v-if="message" role="alert">
        {{ message }} <button class="scx-button" @click="message = ''">关闭</button>
      </div>
      <div
        v-for="tab in tabs.filter((t) => t.tool && t.visited)"
        v-show="selected === tab.key"
        :key="tab.id"
        class="tool-pane"
      >
        <SettingsPage
          v-if="tab.id === 'settings'"
          :store="settingsStore"
          :enabled="enabled"
          :mcp="mcp"
        />
        <ShortcutsPage v-else-if="tab.id === 'shortcuts'" :store="shortcutStore" />
        <slot v-else :name="tab.id" :protocol="commandKind" :active="selected === tab.key" />
      </div>
      <div v-if="!tabs.length" class="empty-tabs-placeholder">
        <div class="logo-container">
          <img :src="logoImage" alt="SuperStudio" class="logo-img" />
          <div class="logo-text">SuperStudio</div>
          <div class="copyright">&copy; 2025 SuperStudio</div>
        </div>
      </div>
      <div
        v-else
        v-show="!currentTool"
        class="panes"
        :class="{ split: pinned !== null }"
        :style="{ flexDirection: direction }"
      >
        <div
          v-if="pinned !== null"
          class="pane-divider"
          role="separator"
          tabindex="0"
          aria-label="调整分屏比例"
          :aria-orientation="direction === 'row' ? 'vertical' : 'horizontal'"
          aria-valuemin="20"
          aria-valuemax="80"
          :aria-valuenow="Math.round(ratio * 100)"
          title="拖动调整比例，双击平分"
          @keydown="adjustSplit"
          @pointerdown.prevent="$event.currentTarget.setPointerCapture($event.pointerId)"
          @pointermove="resizeSplit"
          @dblclick="ratio = 0.5"
        />
        <TerminalPanel
          v-for="tab in terminals"
          v-show="visible(tab)"
          :key="tab.key"
          :ref="(el) => (el ? panels.set(tab.key, el) : panels.delete(tab.key))"
          :data-panel-key="tab.key"
          :style="
            tab.key === pinned
              ? { order: -1, flex: '0 0 calc(' + ratio * 100 + '% - 3px)' }
              : { order: 1 }
          "
          :active="props.active && !currentTool && visible(tab)"
          :show-bottom="bottomVisible"
          :default-history="tab.history"
          :remarks="sidebar?.remarks"
          :occupied="!!portTab(tabs, tab.comName, portsMonitor.devices.value, tab.key)?.locked"
          :aligned-bottom-height="alignedSplitBottomHeight"
          @pointerdown.capture="lastPane = tab.key"
          @focusin="lastPane = tab.key"
          @label="tab.label = $event"
          @commands="showTool('commands')"
          @sent="emit('sent', $event)"
          @status="Object.assign(tab, $event)"
          @bottom-size="updateBottomMetrics(tab.key, $event)"
          @bottom-resize="resizeSplitBottom"
          @bottom-reset="resetSplitBottom"
        />
      </div>
    </div>
  </div>
</template>
<style scoped>
.tool-pane {
  display: flex;
  flex-direction: column;
  overflow: auto;
  min-height: 0;
  flex: 1;
}
.empty-tabs-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--empty-placeholder-bg);
}

.logo-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.logo-container .logo-img {
  width: 96px;
  height: 96px;
  object-fit: contain;
  filter: var(--logo-img-shadow);
}

.logo-container .logo-text {
  font-size: 24px;
  font-weight: 700;
  color: var(--empty-logo-text);
  letter-spacing: 2px;
  text-shadow: var(--logo-text-shadow);
}

.logo-container .copyright {
  font-size: 12px;
  color: var(--empty-copyright);
  margin-top: 8px;
}

.panes,
.desk,
.workspace {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex: 1;
}
.workspace {
  flex-direction: column;
}
.pane-divider {
  order: 0;
  flex: 0 0 6px;
  touch-action: none;
  background: var(--border-primary);
  cursor: col-resize;
}
.pane-divider[aria-orientation='horizontal'] {
  cursor: row-resize;
}
.pane-divider:hover,
.pane-divider:focus-visible {
  background: var(--action-focus);
}
.panes.split {
  background: var(--bg-primary);
  overflow: auto;
}
.panes.split :deep(.serial) {
  background: var(--bg-primary);
  min-width: 330px;
  min-height: 260px;
  overflow: auto;
}
.tools {
  display: flex;
  align-items: center;
  background: var(--bg-secondary);
  color: var(--text-primary);
}
.tools :deep(.workbench-tab-bar) {
  flex: 1;
  min-width: 0;
  width: auto;
}
.tools :deep(.tab-item) {
  flex-shrink: 0;
  max-width: min(320px, 46vw);
  padding-right: 26px;
}
.tools :deep(.tab-name) {
  font-size: 13px;
}
.tools button {
  white-space: nowrap;
  background: transparent;
  border: 0;
  color: inherit;
  padding: 4px 10px;
}
.tools button:hover {
  background: var(--bg-hover);
}
.dot {
  color: #55d881;
}
@media (max-width: 850px) {
  .desk :deep(.sidebar-layout) {
    width: 210px !important;
  }
}
</style>
