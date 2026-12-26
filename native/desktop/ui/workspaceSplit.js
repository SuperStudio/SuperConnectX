import { computed, ref } from 'vue'
import { mergePanes, paneId, rememberToolReturn, terminalBehindTool } from './workspaceTabs'
import {
  alignedSplitBottom,
  splitEndpoint,
  splitPartner,
  splitRatio
} from './workspaceState'

export function visibleBottomMetrics(terminals, visible, metrics) {
  return terminals
    .filter((tab) => visible(tab))
    .map((tab) => metrics[tab.key])
    .filter(Boolean)
}

// 分屏两侧的底栏共用最大需求高度；内容增加或缩小后随各面板重新量高而更新。
export function alignedSplitBottomHeight(metrics) {
  return metrics.length === 2 ? alignedSplitBottom(metrics) : null
}

// 拖动分屏底栏时取两侧可用空间较小者作为上限，最小保留 80 像素。
export function clampSplitBottomHeight(metrics, height) {
  const limit = Math.floor(Math.min(...metrics.map((item) => item.max || 0)))
  return Math.min(limit, Math.max(80, Math.round(height)))
}

export function pointerSplitRatio(direction, box, clientX, clientY) {
  return splitRatio(
    direction === 'row' ? (clientX - box.left) / box.width : (clientY - box.top) / box.height
  )
}

export function adjustedSplitRatio(direction, key, current) {
  const keys = direction === 'row' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  if (!keys.includes(key)) return null
  return splitRatio(current + (keys[0] === key ? -0.05 : 0.05))
}

// 沿用 1.x 右侧 35% 触发区。分屏后按实际命中的栏判断，滚动、上下分屏和最小宽度都不会算错侧。
export function paneDropTarget(bounds, clientX, split, side, source) {
  if (!source || !side) return null
  if (!split) return clientX >= bounds.left + bounds.width * 0.65 ? 'panel-1' : null
  return side === source ? null : side
}

// 分屏状态由组件持有；这里集中处理底栏指标、比例拖动和另一侧面板的占位恢复。
export function createSplitController({
  tabs,
  terminals,
  selected,
  pinned,
  direction,
  ratio,
  currentTool,
  panels,
  defaultHistory,
  visible,
  add,
  nextTick,
  setMessage
}) {
  const bottomMetrics = ref({})
  function updateBottomMetrics(key, metrics) {
    const previous = bottomMetrics.value[key]
    if (previous && previous.desired === metrics.desired && previous.max === metrics.max) return
    bottomMetrics.value = { ...bottomMetrics.value, [key]: metrics }
  }
  function metrics() {
    return visibleBottomMetrics(terminals.value, visible, bottomMetrics.value)
  }
  const alignedBottomHeight = computed(() => {
    if (pinned.value === null || currentTool.value) return null
    return alignedSplitBottomHeight(metrics())
  })
  function resizeSplitBottom(height) {
    if (pinned.value === null) return
    const items = metrics()
    if (items.length !== 2) return
    const value = clampSplitBottomHeight(items, height)
    for (const tab of terminals.value)
      if (visible(tab)) panels.get(tab.key)?.setBottomHeight(value)
  }
  function resetSplitBottom() {
    for (const tab of terminals.value)
      if (visible(tab)) panels.get(tab.key)?.setBottomHeight(0)
  }
  // 右键和拖放移动已有页，不创建占位、不重建连接。左栏保留其余页，右栏显示被移出的页。
  function splitToNewPanel(tab) {
    if (pinned.value !== null || !tabs.value.includes(tab) || tabs.value.length < 2) return
    const source = tabs.value.filter((t) => t !== tab)
    const other = source.find((t) => t.key === selected.value) ?? terminalBehindTool(tab, source) ?? source[0]
    direction.value = 'row'
    delete tab.returnTo
    tab.secondary = true
    selected.value = other.key
    pinned.value = tab.key
  }
  function moveToPane(tab, target) {
    if (!tabs.value.includes(tab) || paneId(tab) === target) return
    if (pinned.value === null) return splitToNewPanel(tab)
    const source = tabs.value.filter((t) => t !== tab && paneId(t) === paneId(tab))
    const isVisible = (t) => t.key === selected.value || t.key === pinned.value
    // 先用原返回位置补位，再记录目标栏被遮住的页。次序颠倒会丢失原栏的选择。
    const remaining = source.find(isVisible) ?? terminalBehindTool(tab, source) ?? source[0]
    rememberToolReturn(tab, tabs.value.find((t) => paneId(t) === target && isVisible(t)))
    tab.secondary = target === 'panel-1'
    if (!source.length) {
      mergePanes(tabs, pinned)
      selected.value = tab.key
      return
    }
    selected.value = tab.secondary ? remaining.key : tab.key
    pinned.value = tab.secondary ? tab.key : remaining.key
  }
  // 视图菜单和分屏快捷键仍能新建同协议占位，切换方向时不改变两侧归属。
  async function split(axis) {
    if (pinned.value !== null) {
      if (direction.value === axis) mergePanes(tabs, pinned)
      else direction.value = axis
      return
    }
    if (!terminals.value.length || currentTool.value) return
    direction.value = axis
    const first = selected.value
    const firstKind = tabs.value.find((t) => t.key === first)?.connectionType
    const other = splitPartner(terminals.value, first)
    if (other) {
      other.secondary = true
      selected.value = other.key
      pinned.value = first
      return
    }
    if (!add()) return
    pinned.value = first
    const fresh = tabs.value.at(-1)
    fresh.secondary = true
    await nextTick()
    // 新分屏不默认回环：按当前协议给出待选择的设备占位并聚焦该面板，不自动连接。
    // 串口只预置协议并留空端口，用户从底栏串口列表或侧栏选设备。
    const panel = panels.get(fresh.key)
    if (!panel) {
      setMessage('分屏面板未就绪')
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
  function resizeSplit(event) {
    const handle = event.currentTarget
    if (!handle.hasPointerCapture(event.pointerId)) return
    const box = handle.parentElement.getBoundingClientRect()
    ratio.value = pointerSplitRatio(direction.value, box, event.clientX, event.clientY)
  }
  function adjustSplit(event) {
    const next = adjustedSplitRatio(direction.value, event.key, ratio.value)
    if (next === null) return
    event.preventDefault()
    ratio.value = next
  }
  return {
    bottomMetrics,
    alignedBottomHeight,
    updateBottomMetrics,
    resizeSplitBottom,
    resetSplitBottom,
    split,
    splitToNewPanel,
    moveToPane,
    resizeSplit,
    adjustSplit
  }
}
