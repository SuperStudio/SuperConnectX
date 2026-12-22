import { computed, ref } from 'vue'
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
    resizeSplit,
    adjustSplit
  }
}
