import {
  canonical,
  serialName
} from '../../../apps/superconnectx/src/shared/SerialPortName'
import { portLabel } from './serialPorts'
import { stateText } from './connectionState'

export function createLoopTab(sequence, history) {
  return {
    key: sequence,
    id: String(sequence),
    title: '回环',
    connectionType: 'loop',
    locked: false,
    phase: 'disconnected',
    history
  }
}

// 标签归属与焦点分开：panel-0 在左/上，新标签默认归入这里；panel-1 在右/下。
// selected 是操作目标，pinned 沿用布局字段名，表示另一侧可见页。图钉由 fixed 独立管理。
export function paneId(tab) {
  return tab.secondary ? 'panel-1' : 'panel-0'
}

// 终端 → 工具 A → 工具 B 时两页都返回同一终端。单纯给另一栏已可见的工具焦点不能改写它。
export function rememberToolReturn(tab, displaced) {
  if (!tab.tool || !displaced || displaced.key === tab.key) return
  tab.returnTo = displaced.tool ? displaced.returnTo : displaced.key
}

export function terminalBehindTool(tab, peers, previous) {
  if (!tab.tool) return
  // 返回目标可能已关闭或移走，旧布局也可能只有全局 previous，只在本栏的终端中查找。
  const find = (key) => peers.find((t) => !t.tool && t.key === key)
  return find(tab.returnTo) ?? find(previous)
}

export function selectWorkspaceTab({ tabs, selected, pinned, previousTerminal }, key) {
  if (key === selected.value) return
  const next = tabs.value.find((tab) => tab.key === key)
  if (!next) return
  const current = tabs.value.find((tab) => tab.key === selected.value)
  if (current && !current.tool) previousTerminal.value = current.key
  // 同侧切换 → 只替换当前页。跨侧切换 → 原当前页留在原侧，不能交换两栏的位置。
  if (current && pinned.value !== null && paneId(current) !== paneId(next)) {
    rememberToolReturn(next, tabs.value.find((t) => t.key === pinned.value))
    pinned.value = current.key
  } else rememberToolReturn(next, current)
  selected.value = key
}

export function mergePanes(tabs, pinned) {
  pinned.value = null
  for (const tab of tabs.value) delete tab.secondary
}

// 只派生展示字段，不修改标签状态；别名和占用仍以完整路径为准。
export function displayTabs(tabs, ports = []) {
  return tabs.map((t) => ({
    ...t,
    name: t.tool ? t.title : t.nickname || (t.comName ? portLabel(t.comName) : t.label || t.title + ' ' + t.key),
    detail:
      t.comName &&
      t.label &&
      ![serialName(t.comName), portLabel(t.comName)].includes(t.label) &&
      canonical(t.label, ports) !== t.comName
        ? t.label
        : '',
    statusText: stateText[t.phase]
  }))
}

export function markVisitedTool(tabs, key) {
  const tab = tabs.find((t) => t.key === key)
  if (tab?.tool) tab.visited = true
}

// 固定标签按原相对顺序排在前面；Array.prototype.sort 稳定，不会打乱同组标签。
export function groupFixedFirst(tabs, fixed) {
  return tabs.sort((a, b) => Number(fixed.has(b.id)) - Number(fixed.has(a.id)))
}

export function renameTabs(tabs, original, label) {
  for (const tab of tabs) if (tab.label === original) tab.label = label
}

export function buildTabMenuKeys(tab, { hasLocked, isFixed, canSplit = !tab.tool }) {
  const all = hasLocked ? 'disconnectAll' : 'connectAll'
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
  if (canSplit) keys.push('splitToNewPanel', null)
  keys.push(isFixed ? 'unpin' : 'pin')
  if (tab.comName) keys.push(null, 'editRemark')
  return keys
}

export function buildTabMenuItems(keys, translate) {
  return keys.map((key) => (key ? [key, translate('tabs.' + key)] : null))
}

export function closeRangeTabs(tabs, fixed, tab, which) {
  const i = tabs.indexOf(tab)
  if (i < 0) return []
  return tabs.filter(
    (t, j) =>
      !fixed.has(t.id) &&
      (which === 'all' ||
        (which === 'other' && i !== j) ||
        (which === 'left' && j < i) ||
        (which === 'right' && j > i))
  )
}

// 移动单个标签时先取出再插到首尾，保留其余标签的相对顺序。
export function moveTabOrder(tabs, tab, first) {
  if (!tab) return tabs
  const rest = tabs.filter((x) => x !== tab)
  return first ? [tab, ...rest] : [...rest, tab]
}
