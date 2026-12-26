import { isTerminalHistoryTier } from '../../../apps/superconnectx/src/shared/TerminalHistory'
import { terminalFontSize } from './shortcuts'
import { commandProtocols, commandTabId } from './workspaceTools'

export const tabColors = ['#3884dc', '#17977a', '#c28519', '#a773da', '#df5462']
export const maxSessions = 32
export function splitRatio(value) {
  return Number.isFinite(value) ? Math.min(0.8, Math.max(0.2, value)) : 0.5
}

// 只保存离线布局和公开的连接参数。禁止透传整个表单、会话 ID、密码、私钥和输入草稿。
const fields = {
  loop: [],
  serial: [
    'name',
    'baud',
    'dataBits',
    'stopBits',
    'parity',
    'flowControl',
    'dtr',
    'rts',
    'readTimeout',
    'writeTimeout',
    'packetTimeout',
    'encoding',
    'hexDisplayMode'
  ],
  tcp: ['host', 'port'],
  udp: ['host', 'port'],
  telnet: ['host', 'port', 'encoding'],
  ssh: ['host', 'port', 'user', 'useKey']
}
function offline(endpoint) {
  const kind = endpoint?.kind
  if (typeof kind !== 'string' || !Object.hasOwn(fields, kind)) return null
  const saved = { kind }
  for (const name of fields[kind]) {
    const value = endpoint[name]
    if (typeof value === 'string') saved[name] = value.slice(0, 256)
    else if (
      (name === 'stopBits' && value === 1.5) ||
      Number.isInteger(value) ||
      typeof value === 'boolean'
    )
      saved[name] = value
  }
  return saved
}
// 旧版 v1 布局只固定左边一页，其他标签在右边切换。新版按位置记录右/下栏，
// 必须恰有一侧包含 selected；分组损坏只取消分屏，不丢弃端点或隐藏标签。
function secondaryIndexes(input, tabs, selected, pinned, count) {
  if (pinned < 0 || pinned === selected) return []
  const indices = input.secondary
  if (indices === undefined) {
    if (count < 2 || tabs[pinned].tool) return []
    return tabs.map((_, i) => i).filter((i) => i !== pinned)
  }
  if (!Array.isArray(indices) || indices.length >= tabs.length) return []
  const unique = new Set(indices)
  if (
    unique.size !== indices.length ||
    unique.has(selected) === unique.has(pinned) ||
    indices.some((i) => !Number.isInteger(i) || i < 0 || i >= tabs.length)
  )
    return []
  return indices
}

// 读写使用同一套白名单。恢复时重新生成本次运行的标签 ID，靠位置还原分屏和当前页。
export function workspaceState(input, tools) {
  const extraEditors = Object.hasOwn(tools, 'commands') ? Object.keys(commandProtocols).length - 1 : 0
  const maxTabs = maxSessions + Object.keys(tools).length + extraEditors
  if (!Array.isArray(input?.tabs) || input.tabs.length > maxTabs) return null
  const tabs = []
  let count = 0
  const opened = new Set()
  for (const item of input.tabs) {
    const fixed = !!item?.fixed
    if (typeof item?.tool === 'string') {
      const tool = item.tool
      if (!Object.hasOwn(tools, tool)) return null
      const protocol = item.protocol === undefined ? 'com' : item.protocol
      const id = tool === 'commands' ? commandTabId(protocol) : tool
      if (!id || opened.has(id)) return null
      opened.add(id)
      tabs.push({ tool, fixed, ...(tool === 'commands' ? { protocol } : {}) })
    } else {
      const endpoint = offline(item?.endpoint)
      if (!endpoint || ++count > maxSessions) return null
      tabs.push({
        endpoint,
        fixed,
        ...(typeof item.nickname === 'string' && item.nickname.trim() ? { nickname: item.nickname.trim().slice(0, 48) } : {}),
        ...(tabColors.includes(item.color) ? { color: item.color } : {}),
        ...(typeof item.commandGroup === 'string' ? { commandGroup: item.commandGroup.slice(0, 256) } : {}),
        label: typeof item.label === 'string' ? item.label.slice(0, 256) : '',
        history: isTerminalHistoryTier(item.history) ? item.history : undefined,
        fontSize: terminalFontSize(item.fontSize),
        ...(typeof item.fontFamily === 'string' && /^[\w ,"'.-]{1,160}$/.test(item.fontFamily)
          ? { fontFamily: item.fontFamily }
          : {}),
        interactive: endpoint.kind === 'serial' && !!item.interactive,
        ...(endpoint.kind === 'serial' && typeof item.numbered === 'boolean'
          ? { numbered: item.numbered }
          : {}),
        // 底栏拖动后的高度属于布局状态；只接受整数像素，异常值回退为自动高度。
        ...(Number.isFinite(item.bottomHeight) && item.bottomHeight > 0
          ? { bottomHeight: Math.min(3000, Math.round(item.bottomHeight)) }
          : {}),
        wrap: item.wrap !== false
      })
    }
  }
  const index = (n) => (Number.isInteger(n) && n >= 0 && n < tabs.length ? n : -1)
  const selected = Math.max(0, index(input.selected))
  const pinned = index(input.pinned)
  const previous = index(input.previous)
  const secondary = secondaryIndexes(input, tabs, selected, pinned, count)
  // 先校验完整分组，再解析可向前或向后引用的返回位置。坏引用单独丢弃，保留有效的离线页。
  for (const [i, tab] of tabs.entries()) {
    if (!tab.tool) continue
    const target = index(input.tabs[i].returnTo)
    if (tabs[target]?.endpoint && secondary.includes(i) === secondary.includes(target))
      tab.returnTo = target
  }
  return {
    tabs,
    selected,
    previous: tabs[previous]?.tool ? -1 : previous,
    pinned: secondary.length ? pinned : -1,
    secondary,
    direction: input.direction === 'column' ? 'column' : 'row',
    ratio: splitRatio(input.ratio)
  }
}

// 读取时允许跳过已移除的工具和坏端点。先用严格白名单逐个核对，再统一重映射引用。
// 不把修复逻辑用于新布局写入，避免悄悄持久化不完整的运行中状态。
export function recoverWorkspace(input, tools) {
  if (!Array.isArray(input?.tabs)) return null
  const indices = new Map()
  const tabs = []
  const opened = new Set()
  let count = 0
  for (const [i, item] of input.tabs.entries()) {
    const row = workspaceState({ tabs: [item] }, tools)?.tabs[0]
    if (!row) continue
    if (row.tool) {
      const id = row.protocol ? commandTabId(row.protocol) : row.tool
      if (opened.has(id)) continue
      opened.add(id)
    } else if (++count > maxSessions) continue
    indices.set(i, tabs.length)
    tabs.push({ ...row, returnTo: item.returnTo })
  }
  if (!tabs.length) return null
  const remap = (i) => indices.get(i) ?? -1
  for (const row of tabs) row.returnTo = remap(row.returnTo)
  const other = Array.isArray(input.secondary)
    ? input.secondary.map(remap).filter(i => i >= 0)
    : input.secondary
  return workspaceState({
    ...input, tabs, secondary: other, previous: remap(input.previous),
    selected: remap(input.selected), pinned: remap(input.pinned)
  }, tools)
}

// 分屏的另一半优先复用已经连接的标签，其次才是离线标签；没有其他标签时由工作区新建占位。
export function splitPartner(tabs, first) {
  const others = tabs.filter((tab) => tab.key !== first)
  return others.find((tab) => tab.connected) ?? others.find((tab) => tab.locked) ?? others[0] ?? null
}

// 新建分屏不默认回环：按当前标签协议生成待选择占位，不自动连接。
// 串口和回环只预置串口协议并留空端口；SSH 占位由终端面板按协议补 22 端口。
export function splitEndpoint(firstKind) {
  return !firstKind || firstKind === 'com' || firstKind === 'loop'
    ? { kind: 'serial', name: '' }
    : { kind: firstKind }
}

// 分屏时所有可见面板共用同一底栏高度：取最大需求高度，再受最矮面板的可用高度限制。
// 任一可见面板没有底栏内容或可用空间时返回 null，维持隐藏/自动布局，避免把底栏压成 0 高。
export function alignedSplitBottom(items) {
  if (!Array.isArray(items) || !items.length) return null
  if (items.some((item) => !item || !(item.desired > 0) || !(item.max > 0))) return null
  const desired = Math.ceil(Math.max(...items.map((item) => item.desired)))
  const max = Math.floor(Math.min(...items.map((item) => item.max)))
  return Math.max(1, Math.min(desired, max))
}
