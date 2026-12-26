import { computed, nextTick, ref } from 'vue'
import { historyMatches, updateHistory } from './terminalActions'

// 命令输入历史与历史快捷键。只保存用户主动发送且未脱敏的命令，
// 测试模式下跳过本地读写，避免隐藏窗口 smoke 污染真实 localStorage。
export function createInputHistory({
  kind,
  input,
  preferences,
  isTesting = () => false,
  report = () => {},
  submit = () => {}
}) {
  const inputHistory = ref([]),
    historyOpen = ref(false),
    cursor = ref(-1),
    draft = ref(''),
    sending = ref(false)
  // 仅串口、回环和普通数据协议保留历史，避免把 SSH / Telnet 密码存入本地。
  const allowHistory = computed(
    () => !['ssh', 'telnet'].includes(kind.value) && preferences.value.showCommandHistory
  )
  // cursor 为 -1 时按当前输入过滤；进入历史后固定按首次按键前的草稿过滤，避免输入被替换后候选跳动。
  const matches = computed(() =>
    historyMatches(inputHistory.value, cursor.value < 0 ? input.value : draft.value)
  )
  function historyKey() {
    return 'scx.sent.' + kind.value
  }
  function readHistory() {
    // 测试模式不能读取真实历史；协议或开关禁止历史时也不覆盖当前内存列表。
    if (isTesting() || !allowHistory.value) return
    try {
      const rows = JSON.parse(localStorage.getItem(historyKey()) || '[]')
      // 损坏结构和旧版本非字符串项不能进入候选，超长列表按当前上限截断。
      inputHistory.value = Array.isArray(rows)
        ? rows
            .filter((s) => typeof s === 'string')
            .slice(0, preferences.value.commandHistoryMaxCount)
        : []
    } catch {
      // JSON 损坏时回退空列表，不能残留上一次读取的历史。
      inputHistory.value = []
    }
  }
  // 收藏只保存本协议历史中的位置。每次删除、置顶或超限淘汰后重新映射，避免额外保留命令原文。
  function readFavorites() {
    if (!allowHistory.value || isTesting()) return []
    try {
      const indexes = JSON.parse(localStorage.getItem('scx.stars.' + kind.value) || '[]')
      if (Array.isArray(indexes))
        return indexes.filter(Number.isInteger).map(i => inputHistory.value[i]).filter(Boolean)
    } catch {
      // 独立的收藏索引损坏时保留原命令历史。
    }
    return []
  }
  function storeHistory(rows, favorites = readFavorites()) {
    inputHistory.value = rows
    if (isTesting()) return
    try {
      localStorage.setItem(historyKey(), JSON.stringify(rows))
      const selected = new Set(favorites)
      const positions = rows.flatMap((text, i) => selected.has(text) ? [i] : [])
      localStorage.setItem('scx.stars.' + kind.value, JSON.stringify(positions))
    } catch {
      // 持久化失败不撤销本次发送和内存历史，只提示无法保存。
      report('发送成功，无法保存历史命令')
    }
  }
  // 敏感命令、预设命令和禁止记录历史的协议都不能写入内存或 localStorage。
  function rememberHistory(text, { masked = false, preset = false } = {}) {
    if (masked || preset || !allowHistory.value) return
    readHistory()
    storeHistory(updateHistory(inputHistory.value, text, preferences.value.commandHistoryMaxCount))
  }
  function showHistory(refresh) {
    if (refresh) readHistory()
    cursor.value = -1
    historyOpen.value = true
  }
  function deleteHistory(entry) {
    cursor.value = -1
    storeHistory(inputHistory.value.filter((item) => item !== entry))
  }
  function hideHistory() {
    historyOpen.value = false
    cursor.value = -1
  }
  function pickHistory(text) {
    input.value = text
    hideHistory()
  }
  function inputKey(e) {
    // 输入法组合中的按键属于候选选择，忽略以免误发命令或改写输入框。
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') {
      if (cursor.value >= 0) input.value = draft.value
      hideHistory()
    } else if (e.key === 'Enter') {
      if (e.shiftKey) return
      e.preventDefault()
      if (e.ctrlKey) {
        e.target.setRangeText('\n', e.target.selectionStart, e.target.selectionEnd, 'end')
        input.value = e.target.value
        hideHistory()
      } else if (cursor.value >= 0) hideHistory()
      else submit()
    } else if (
      allowHistory.value &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (cursor.value >= 0 ||
        (e.target.selectionStart === e.target.selectionEnd &&
          e.target.selectionEnd === e.target.value.length &&
          !input.value.includes('\n'))) &&
      ['ArrowUp', 'ArrowDown'].includes(e.key) &&
      matches.value.length
    ) {
      e.preventDefault()
      const count = matches.value.length
      // 首次按上下键保存草稿，之后循环选择时不再覆盖，Esc 才能回到原输入。
      if (cursor.value < 0) draft.value = input.value
      cursor.value =
        cursor.value < 0
          ? e.key === 'ArrowUp'
            ? count - 1
            : 0
          : (cursor.value + (e.key === 'ArrowUp' ? -1 : 1) + count) % count
      input.value = matches.value[cursor.value]
      historyOpen.value = true
      // 只在切换历史时定位一次。用户移动光标后，交回原生编辑和选区控制。
      const target = e.target
      nextTick(() => {
        // 异步回调期间用户可能继续编辑或输入框已被替换，目标值不再一致时不能抢占光标。
        if (cursor.value >= 0 && target.value === input.value)
          target.setSelectionRange(target.value.length, target.value.length)
      })
    } else if (cursor.value >= 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      hideHistory()
    }
  }
  return {
    inputHistory,
    historyOpen,
    cursor,
    draft,
    sending,
    allowHistory,
    matches,
    historyKey,
    readHistory,
    readFavorites,
    storeHistory,
    rememberHistory,
    showHistory,
    deleteHistory,
    hideHistory,
    pickHistory,
    inputKey
  }
}
