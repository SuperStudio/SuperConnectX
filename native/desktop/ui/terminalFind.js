import { nextTick, ref } from 'vue'

// 查找先交给 Monaco。基础视图按显示文本查找，交互终端由 Rust 搜索回滚区。
// 请求串行执行并以后发 revision 优先，旧响应不能在新请求清除高亮后重新选中文本。
// 依赖调用方注入的会话、串口模式、日志视图、选区与焦点状态，不拥有连接生命周期。
export function createTerminalFind({
  session,
  serial,
  journal,
  viewport,
  root,
  keyboard,
  focusState,
  invoke,
  report
}) {
  const findOpen = ref(false)
  const findInput = ref(null)
  const keyword = ref('')
  const whole = ref(false)
  const pattern = ref(false)
  const sensitive = ref(false)
  const currentHit = ref(0)
  const hitCount = ref(0)
  let findTimer,
    findRevision = 0,
    searchQueue = Promise.resolve(),
    restoreFocus

  function showFind() {
    if (serial.logMode.value && journal.journalView.value?.showEditorFind?.()) return
    if (!findOpen.value) {
      const selection = window.getSelection()
      const selected = serial.logMode.value
        ? root.value?.querySelector('.journal')?.contains(selection?.anchorNode)
          ? selection.toString()
          : ''
        : viewport.selection.value
      if (selected?.trim() && selected.length <= 256 && !/[\r\n]/.test(selected))
        keyword.value = selected
      viewport.clearSelection()
      restoreFocus = document.activeElement
      findOpen.value = true
      if (keyword.value) runFind(0)
    }
    nextTick(() => {
      findInput.value?.focus()
      findInput.value?.select()
    })
  }
  function scheduleFind() {
    clearTimeout(findTimer)
    findRevision++
    hitCount.value = currentHit.value = 0
    findTimer = setTimeout(() => runFind(0), 100)
  }
  function runFind(index) {
    clearTimeout(findTimer)
    const revision = ++findRevision
    const sessionId = session.id.value
    const query = findOpen.value ? keyword.value : ''
    const exact = sensitive.value
    const log = journal.journalView.value
    // 后发请求优先，串行执行保证旧请求不能在清除高亮之后重新选中内容。
    searchQueue = searchQueue
      .then(async () => {
        if (!log) await viewport.ready
        if (revision !== findRevision || sessionId !== session.id.value) return
        const [current, count] = log
          ? log.find(query, exact, index)
          : sessionId
            ? await invoke('session_find', {
                id: sessionId,
                query,
                sensitive: exact,
                index,
                whole: whole.value,
                pattern: pattern.value
              })
            : [0, 0]
        if (revision !== findRevision) return
        currentHit.value = current
        hitCount.value = count
      })
      .catch((e) => {
        if (revision === findRevision && sessionId === session.id.value) report(e)
      })
    return searchQueue
  }
  function navigateFind(delta) {
    return runFind(hitCount.value ? currentHit.value + delta : 0)
  }
  function closeFind(focus = true) {
    clearTimeout(findTimer)
    findRevision++
    if (!findOpen.value) return
    findOpen.value = false
    hitCount.value = currentHit.value = 0
    runFind(0)
    if (focus) {
      const target = restoreFocus
      nextTick(() => {
        // 关闭搜索后要保留定位结果，不能触发普通焦点事件的自动滚到底部。
        focusState.restoringFromFind = true
        if (target?.matches('.journal')) journal.journalView.value?.restoreFocus()
        else if (target && target.isConnected && root.value?.contains(target))
          target.focus({ preventScroll: true })
        else keyboard.value?.focus({ preventScroll: true })
        focusState.restoringFromFind = false
      })
    }
    restoreFocus = null
  }
  function toggleSearch(word) {
    if (word) whole.value = !whole.value
    else pattern.value = !pattern.value
    scheduleFind()
  }
  function matchCase() {
    sensitive.value = !sensitive.value
    runFind(0)
    findInput.value?.focus()
  }
  function findKey(e) {
    if (e.isComposing) return
    if (e.key === 'Escape') closeFind()
    else if (e.key === 'Enter' || e.key === 'F3') navigateFind(e.shiftKey ? -1 : 1)
    else return
    e.preventDefault()
  }
  function dispose() {
    clearTimeout(findTimer)
    findRevision++
  }

  return {
    findOpen,
    findInput,
    keyword,
    whole,
    pattern,
    sensitive,
    currentHit,
    hitCount,
    showFind,
    scheduleFind,
    runFind,
    navigateFind,
    closeFind,
    toggleSearch,
    matchCase,
    findKey,
    dispose,
    get searchQueue() {
      return searchQueue
    }
  }
}
