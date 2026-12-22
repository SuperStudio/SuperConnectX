import { isTerminalHistoryTier } from '../../../apps/superconnectx/src/shared/TerminalHistory'
import { terminalFontSize } from './shortcuts'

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
// 读写使用同一套白名单。恢复时重新生成本次运行的标签 ID，靠位置还原分屏和当前页。
export function workspaceState(input, tools) {
  if (!Array.isArray(input?.tabs) || input.tabs.length > maxSessions + Object.keys(tools).length)
    return null
  const tabs = []
  let count = 0
  const opened = new Set()
  for (const item of input.tabs) {
    const fixed = !!item?.fixed
    if (typeof item?.tool === 'string') {
      if (opened.has(item.tool) || !Object.hasOwn(tools, item.tool)) return null
      opened.add(item.tool)
      tabs.push({ tool: item.tool, fixed })
    } else {
      const endpoint = offline(item?.endpoint)
      if (!endpoint || ++count > maxSessions) return null
      tabs.push({
        endpoint,
        fixed,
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
  return {
    tabs,
    selected,
    previous: tabs[previous]?.tool ? -1 : previous,
    pinned: count > 1 && pinned !== selected && !tabs[pinned]?.tool ? pinned : -1,
    direction: input.direction === 'column' ? 'column' : 'row',
    ratio: splitRatio(input.ratio)
  }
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
