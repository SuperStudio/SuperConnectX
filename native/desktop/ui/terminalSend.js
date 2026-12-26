import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'
import { buildHex, sendOptions, createLoop, presetSteps } from './terminalActions'
import { createInputHistory } from './inputHistory'
import { terminalKey } from '../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalInput'
import { optionsFor } from './commands'
import { checkData } from '../../../apps/superconnectx/src/core/DataCheckEngine'

// 输入历史、直接按键、发送队列与预设命令循环。
// 直接输入与底栏发送选项彼此独立；所有异步回执先核对会话 ID，断开或切换连接后不再操作新会话。
export function createTerminalSend({
  session,
  serial,
  journal,
  viewport,
  preferences,
  runtime,
  emit,
  invoke,
  report,
  sendFailed = report,
  input
}) {
  const selectedGroup = ref(null)
  const repeating = ref('')
  const loop = createLoop(() => (repeating.value = ''))
  const presets = computed(() =>
    optionsFor(session.kind.value === 'serial' ? 'com' : session.kind.value)
  )
  const groupNames = computed(() => [...new Set(presets.value.map((c) => c.groupName))])
  const group = computed(() =>
    groupNames.value.includes(selectedGroup.value) ? selectedGroup.value : groupNames.value[0]
  )
  const groupCommands = computed(() => presets.value.filter((c) => c.groupName === group.value))
  let outgoing = Promise.resolve(),
    queued = 0

  async function send(text, binary = serial.hex.value) {
    let data
    if (binary) {
      const compact = text.replace(/\s/g, '')
      if (!/^(?:[a-fA-F0-9]{2})+$/.test(compact)) throw Error('HEX 需要完整的两位十六进制字节')
      data = compact.match(/../g).map((pair) => parseInt(pair, 16))
    }
    return invoke('session_send', {
      id: session.id.value,
      ...(binary ? { data } : { text })
    })
  }
  // 直接输入与底栏的 HEX/行尾设置相互独立。限制排队量，断开后不把旧按键发给新会话。
  function direct(text) {
    viewport.clearSelection()
    if (!session.id.value || session.failed.value || session.busy.value || !text) return
    if (queued >= 32 || text.length > 16384) {
      sendFailed('输入过长或发送队列已满')
      return
    }
    const sessionId = session.id.value
    queued++
    outgoing = outgoing
      .then(async () => {
        if (sessionId !== session.id.value) return
        if (viewport.offset.value) await viewport.view('scroll')
        await invoke('session_send', {
          id: sessionId,
          direct: true,
          text
        })
      })
      .catch((e) => {
        if (sessionId === session.id.value) sendFailed(e)
      })
      .finally(() => queued--)
  }
  function keydown(e) {
    if (viewport.selection.active && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      // 有选区时复制，不能把 Ctrl+C 当成终端中断发往设备。
      e.preventDefault()
      if (viewport.selection.value && !runtime.testing)
        navigator.clipboard.writeText(viewport.selection.value).catch(report)
      return
    }
    if (viewport.selection.active && e.key === 'Escape') {
      viewport.clearSelection()
      e.preventDefault()
      return
    }
    const data = terminalKey(e, viewport.mode.appCursor)
    if (data) {
      e.preventDefault()
      direct(data)
    }
  }
  function commit(e) {
    if (e.isComposing) return
    const value = e.target.value
    e.target.value = ''
    direct(value)
  }
  const {
    inputHistory,
    readHistory,
    readFavorites,
    storeHistory,
    historyOpen,
    cursor,
    sending,
    allowHistory,
    matches,
    rememberHistory,
    showHistory,
    deleteHistory,
    hideHistory,
    pickHistory,
    inputKey
  } = createInputHistory({
    kind: session.kind,
    input,
    preferences,
    isTesting: () => runtime.testing,
    report,
    submit: () => submit()
  })
  async function submit(preset) {
    const text = preset?.command ?? input.value
    if (
      !text.trim() ||
      !session.id.value ||
      session.busy.value ||
      session.failed.value ||
      sending.value
    )
      return false
    if (preset === undefined && serial.preview?.value.error) {
      sendFailed(serial.preview.value.error)
      return false
    }
    session.error.value = ''
    const sessionId = session.id.value
    sending.value = true
    hideHistory()
    try {
      const options = sendOptions(
        preset,
        serial.hex.value,
        serial.newline.value,
        serial.crcEnabled.value
      )
      const eol = options.newline ? serial.ending.value : ''
      const packet = options.hex
        ? buildHex(text, eol, options.crc ? serial.crcMethod.value : '', checkData)
        : null
      if (options.hex && !packet) throw Error('请输入完整的两位十六进制字节，最多 16 KiB')
      // 使用写入回执中的脱敏判定，避免把敏感命令另存到最近发送和输入历史。
      const masked = await send(
        options.hex ? packet.bytes : text + (serial.endings[eol] ?? ''),
        options.hex
      )
      if (sessionId !== session.id.value) return false
      if (!masked && !['ssh', 'telnet'].includes(session.kind.value))
        emit('sent', text.slice(0, 128))
      serial.persistSerial()
      if (preset === undefined) {
        if (!masked && allowHistory.value) rememberHistory(text)
        if (preferences.value.clearInputAfterSend && input.value === text) input.value = ''
      }
      if (preferences.value.autoScrollAfterSend) journal.follow.value = false
      return true
    } catch (e) {
      if (sessionId === session.id.value) sendFailed(e)
      return false
    } finally {
      sending.value = false
    }
  }
  function fillPreset(c) {
      const options = sendOptions(
        c,
        serial.hex.value,
        serial.newline.value,
        serial.crcEnabled.value
      )
      serial.hex.value = options.hex
      serial.newline.value = options.newline
      serial.crcEnabled.value = options.crc
      pickHistory(c.command)
  }
  function presetClick(c) {
    if (!session.id.value) return fillPreset(c)
    if (repeating.value) loop.stop()
    else submit(c)
  }
  function repeat(c) {
    if (repeating.value) {
      loop.stop()
      return
    }
    if (!session.id.value || session.busy.value || sending.value) return
    const items = c ? [c] : groupCommands.value
    if (!items.length) return
    repeating.value = c ? String(c.id) : 'all'
    loop.start(items, submit)
  }
  // 存储层每次返回整本命令库。比较本协议、本组的实际发送参数，忽略新对象和显示名称。
  const loopPlan = computed(() =>
    JSON.stringify(
      groupCommands.value.map(
        ({ id, groupId, command, delay, hexMode, appendNewline, appendCrc }) => [
          id,
          groupId,
          command,
          delay,
          hexMode,
          appendNewline,
          appendCrc
        ]
      )
    )
  )
  const stopLoopWatch = watch(
    [
      group,
      serial.hex,
      serial.ending,
      serial.newline,
      serial.crcEnabled,
      serial.crcMethod,
      loopPlan
    ],
    loop.stop
  )
  function stopLoop() {
    loop.stop()
  }
  // 协议选择框先更新 kind，再触发 change。只在本面板临时缓存，不写历史、布局和连接配置。
  const drafts = new Map()
  const format = ['hex', 'newline', 'ending', 'crcEnabled', 'crcMethod']
  let previousKind = session.kind.value
  function restoreDraft() {
    const draft = drafts.get(session.kind.value)
    if (!draft) return
    input.value = draft.text
    for (const key of format) serial[key].value = draft[key]
  }
  function resetProtocolState(keepDraft = false) {
    if (!keepDraft) drafts.clear()
    else if (!input.value) drafts.delete(previousKind)
    else {
      const draft = { text: input.value }
      for (const key of format) draft[key] = serial[key].value
      drafts.set(previousKind, draft)
    }
    previousKind = session.kind.value
    input.value = ''
    inputHistory.value = []
    hideHistory()
    selectedGroup.value = null
  }
  function dispose() {
    drafts.clear()
    stopLoopWatch()
    loop.stop()
  }
  if (getCurrentInstance()) onBeforeUnmount(dispose)
  return {
    selectedGroup,
    repeating,
    presets,
    groupNames,
    group,
    groupCommands,
    inputHistory,
    readHistory,
    readFavorites,
    storeHistory,
    historyOpen,
    cursor,
    sending,
    allowHistory,
    matches,
    rememberHistory,
    showHistory,
    deleteHistory,
    hideHistory,
    pickHistory,
    inputKey,
    send,
    direct,
    keydown,
    commit,
    submit,
    presetClick,
    fillPreset,
    scriptFromPresets(rows) {
      return presetSteps(rows,{
        hex:serial.hex.value,
        newline:serial.newline.value,
        ending:serial.ending.value,
        crcMethod:serial.crcMethod.value
      },checkData)
    },
    repeat,
    stopLoop,
    resetProtocolState,
    restoreDraft,
    dispose,
    get outgoing() {
      return outgoing
    }
  }
}
