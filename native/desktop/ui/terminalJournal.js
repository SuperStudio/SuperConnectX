import { computed, getCurrentInstance, onBeforeUnmount, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { nativeMenu, journalItems } from './nativeMenu'

// 日志模式视图与落盘操作。archived 保留已断开但仍可保存/查看的会话；
// 滚动提示、查找和日志菜单操作在发起时绑定当前会话，避免切换标签后发往新会话。
export function createTerminalJournal({ session, serial, preferences, invoke, view, report, root }) {
  const journalView = ref(null)
  const archived = ref(0)
  const logging = ref(false)
  const follow = ref(true)
  const filter = ref(false)
  const syntaxId = ref(null)
  const syntaxRules = computed(
    () =>
      preferences.value.syntaxRuleGroups?.find((group) => group.id === syntaxId.value)?.subRules
  )
  let scrollNotice

  function journalOptions() {
    const settings = preferences.value
    return {
      enabled: settings.enableLogStorage,
      interactive: serial.interactive.value,
      maxDisplayText: settings.maxDisplayText,
      logFileName: settings.logFileName,
      remark: session.portRemark.value,
      splitMb: settings.logSplit ? settings.logSplitSize : 0,
      flushMs: settings.logWriteInterval,
      packetMs: serial.packetTimeout.value,
      timestamp: serial.timestamp.value,
      txPrefix: settings.sendDisplayText,
      rxPrefix: settings.recvDisplayText
    }
  }
  function followEnd(value) {
    if (value !== follow.value && preferences.value.autoScrollToast) {
      scrollNotice?.close()
      const duration = preferences.value.notificationDuration
      scrollNotice = ElMessage({
        message: value ? '已恢复自动滚屏' : '已暂停自动滚屏',
        duration,
        showClose: !duration
      })
    }
    follow.value = value
    if (value) journalView.value?.bottom()
  }
  function forget() {
    const old = archived.value
    if (old) invoke('forget_session', { id: old }).catch(report)
    archived.value = 0
  }
  async function saveLog(snapshot = false) {
    const sessionId = session.id.value || archived.value
    if (!sessionId) {
      report('请先连接终端')
      return
    }
    try {
      await invoke('save_terminal', {
        id: sessionId,
        snapshot: snapshot === true,
        hours: preferences.value.exportTimeRange
      })
    } catch (e) {
      report(e)
    }
  }
  // 操作绑定打开菜单时的会话，用户切换或重连后不能把旧菜单的操作发给新会话。
  function showLogMenu(event) {
    const sessionId = session.id.value || archived.value
    nativeMenu(
      journalItems(!!session.id.value, serial.interactive.value),
      (action) => {
        if (root.value && sessionId === (session.id.value || archived.value)) logAction(action)
      },
      event.currentTarget.getBoundingClientRect()
    ).catch(report)
  }
  function logAction(action) {
    if (action === 'save' || action === 'snapshot') return saveLog(action === 'snapshot')
    if (action === 'rotate') return view('rotate').catch(report)
    invoke('open_journal', {
      id: session.id.value || archived.value,
      folder: action === 'folder'
    }).catch(report)
  }
  function resetProtocolState() {
    logging.value = false
    filter.value = false
    follow.value = true
  }
  function dispose() {
    scrollNotice?.close()
    forget()
  }
  // 在组件内注册卸载清理；测试/独立调用可显式调用 dispose。
  if (getCurrentInstance()) onBeforeUnmount(dispose)
  return {
    journalView,
    archived,
    logging,
    follow,
    filter,
    syntaxId,
    syntaxRules,
    journalOptions,
    followEnd,
    forget,
    saveLog,
    showLogMenu,
    logAction,
    resetProtocolState,
    dispose
  }
}
