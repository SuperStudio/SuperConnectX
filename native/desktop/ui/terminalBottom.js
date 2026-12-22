import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// 底栏高度测量与拖动。root/bottomEl 归本模块所有，供查找和 smoke 读取 DOM。
// ResizeObserver 跟踪根和底栏，MutationObserver 跟踪底栏子项增删；只触发节流量高，
// 不订阅收发帧或画布尺寸。分屏高度由 alignedBottomHeight 下发，未分屏时使用自身高度。
export function createTerminalBottom({ props, emit }) {
  const root = ref(null)
  const bottomEl = ref(null)
  const panelHeight = ref(0)
  const naturalHeight = ref(0)
  const bottomMax = ref(0)
  const bottomControlsStyle = computed(() => {
    const height = props.alignedBottomHeight ?? panelHeight.value
    return height > 0 ? { height: Math.round(height) + 'px' } : {}
  })

  let bottomTimer = 0,
    bottomObserver,
    bottomMutation
  const observedBottomChildren = new Set()

  function naturalBottomHeight() {
    const el = bottomEl.value
    if (!el || !el.getClientRects().length) return 0
    // 对齐后的高度会被固定，量自然高度时临时移除高度限制，读取后立即还原，不产生中间绘制。
    const height = el.style.height
    const maxHeight = el.style.maxHeight
    el.style.height = ''
    el.style.maxHeight = 'none'
    const measured = Math.ceil(el.getBoundingClientRect().height)
    el.style.height = height
    el.style.maxHeight = maxHeight
    return measured
  }
  function bottomAvailable() {
    const el = root.value
    if (!el || !el.getClientRects().length || el.clientHeight <= 0) return 0
    // 与 .bottom-controls 的 max-height: calc(100% - 104px) 保持一致，避免各面板分别截断。
    return Math.max(0, el.clientHeight - 104)
  }
  function setBottomHeight(height) {
    panelHeight.value =
      Number.isFinite(height) && height > 0 ? Math.min(3000, Math.round(height)) : 0
  }
  function measureBottom() {
    const desiredNatural = props.showBottom ? naturalBottomHeight() : 0
    const max = props.showBottom ? bottomAvailable() : 0
    if (desiredNatural !== naturalHeight.value) naturalHeight.value = desiredNatural
    if (max !== bottomMax.value) bottomMax.value = max
  }
  // 分屏拖动时所有可见面板共用同一高度；未分屏仍只调整当前面板。
  function resizeBottom(e) {
    const rect = root.value.getBoundingClientRect()
    const height = Math.min(bottomAvailable(), Math.max(80, rect.bottom - e.clientY))
    if (props.alignedBottomHeight !== null) emit('bottom-resize', height)
    else setBottomHeight(height)
  }
  function resetBottom() {
    if (props.alignedBottomHeight !== null) emit('bottom-reset')
    else setBottomHeight(0)
  }
  watch(
    [() => (panelHeight.value > 0 ? panelHeight.value : naturalHeight.value), bottomMax],
    ([desired, max]) => emit('bottom-size', { desired, max }),
    { immediate: true }
  )
  watch(
    [() => props.showBottom, panelHeight],
    () => nextTick(measureBottom)
  )

  // 回调中同步改高度会触发 ResizeObserver loop 错误，合并到任务末尾再量高。
  function scheduleBottomMeasure() {
    if (bottomTimer) return
    bottomTimer = setTimeout(() => {
      bottomTimer = 0
      measureBottom()
    }, 0)
  }
  // 底栏内容随连接状态、窄分屏换行和工具栏显隐变化。直接子项尺寸变化用 ResizeObserver，
  // 子项增删用 MutationObserver，二者都只触发重新量高，不订阅收发帧。
  function observeBottomChildren() {
    const el = bottomEl.value
    if (!bottomObserver || !el) return
    for (const child of el.children) {
      if (observedBottomChildren.has(child)) continue
      observedBottomChildren.add(child)
      bottomObserver.observe(child)
    }
  }
  const mount = () => {
    bottomObserver = new ResizeObserver(() => scheduleBottomMeasure())
    bottomMutation = new MutationObserver(() => {
      observeBottomChildren()
      scheduleBottomMeasure()
    })
    if (root.value) bottomObserver.observe(root.value)
    if (bottomEl.value) {
      bottomObserver.observe(bottomEl.value)
      observeBottomChildren()
      bottomMutation.observe(bottomEl.value, {
        childList: true,
        subtree: true,
        characterData: true
      })
    }
    measureBottom()
  }
  function dispose() {
    bottomObserver?.disconnect()
    bottomMutation?.disconnect()
    observedBottomChildren.clear()
    clearTimeout(bottomTimer)
  }
  if (getCurrentInstance()) {
    onMounted(mount)
    onBeforeUnmount(dispose)
  }

  return {
    root,
    bottomEl,
    panelHeight,
    naturalHeight,
    bottomMax,
    bottomControlsStyle,
    setBottomHeight,
    measureBottom,
    resizeBottom,
    resetBottom,
    mount,
    dispose
  }
}
