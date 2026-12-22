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

// 只派生展示字段，不修改标签状态；别名和占用仍以完整路径为准。
export function displayTabs(tabs, ports = []) {
  return tabs.map((t) => ({
    ...t,
    name: t.tool ? t.title : t.comName ? portLabel(t.comName) : t.label || t.title + ' ' + t.key,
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

export function buildTabMenuKeys(tab, { hasLocked, isFixed }) {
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
  if (!tab.tool) keys.push('splitToNewPanel', null)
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
