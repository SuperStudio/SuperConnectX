import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { computed, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { i18n } from '@renderer/locales'
import { createReconnect, decodeHistory, defaultPort } from './terminalActions'
import { canonical, serialFor } from './serialPreferences'
import { portsMonitor, portLabel } from './serialPorts'
import { DEFAULT_TERMINAL_HISTORY } from '../../../apps/superconnectx/src/shared/TerminalHistory'

// 连接生命周期与工作区表单协议。这里协调各子模块完成建连、断开、协议切换、
// 重连和离线布局恢复；状态仍归各模块所有，Tauri 命令只在本模块发出。
// 异步操作均以发起时的会话/目标为界，旧回执不能改写新连接或其他标签。
export function createTerminalConnection({
  props,
  emit,
  invoke,
  report,
  runtime,
  preferences,
  profiles,
  input,
  session,
  serial,
  font,
  journal,
  viewport,
  send,
  bottom,
  find
}) {
  const recentOpen = ref(false)
  const recentBytes = ref(new Uint8Array())
  const recentEncoding = ref('hex')
  const recentText = computed(() => decodeHistory(recentBytes.value, recentEncoding.value))
  const reconnectEnabled = ref(false)
  const reconnectSeconds = ref(0)
  const address = () => session.address?.value ?? session.kind.value
  let boundSerial
  let reconnect

  function endpoint() {
    if (session.kind.value === 'serial')
      return {
        kind: 'serial',
        name: session.name.value,
        baud: serial.baud.value,
        ...serial.params.value,
        packetTimeout: serial.packetTimeout.value
      }
    if (session.kind.value === 'loop') return { kind: 'loop' }
    const base = {
      kind: session.kind.value,
      host: session.host.value,
      port: session.port.value
    }
    if (session.kind.value === 'telnet')
      return { ...base, encoding: session.telnetEncoding.value }
    if (session.kind.value === 'ssh')
      return {
        ...base,
        user: session.user.value,
        pin: session.pin.value,
        useKey: session.useKey.value
      }
    return base
  }

  async function refresh() {
    await portsMonitor.refresh()
  }

  async function verifyHost() {
    const address = { host: session.host.value, port: session.port.value }
    const fingerprint = await invoke('ssh_fingerprint', address)
    const message = (key) => i18n.global.t('sessionTools.' + key)
    await ElMessageBox.confirm(
      address.host + ':' + address.port + '  ' + fingerprint + '  ' + message('warning'),
      message('pin'),
      { confirmButtonText: message('confirm'), cancelButtonText: message('cancel') }
    )
    if (
      session.kind.value === 'ssh' &&
      session.host.value === address.host &&
      session.port.value === address.port &&
      !session.pin.value &&
      !session.busy.value
    )
      session.pin.value = fingerprint
  }

  function resetProtocol(keepDraft = false) {
    // 顺序与旧面板一致：先停循环、遗忘归档和视图，再清空各模块协议状态。
    send.stopLoop()
    journal.forget()
    viewport.resetView()
    session.networkLog.value = false
    journal.logging.value = false
    session.failed.value = false
    send.resetProtocolState(keepDraft)
    serial.resetProtocolState()
    journal.resetProtocolState()
    font.resetProtocolState()
    session.error.value = ''
    session.telnetEncoding.value = 'utf8'
    viewport.resetProtocolState()
  }

  function load(e, limit) {
    session.credential.value = 'once'
    // 与设置页新安装默认一致，保留单个连接或工作区恢复的显式档位。
    session.history.value =
      limit ?? props.defaultHistory ?? DEFAULT_TERMINAL_HISTORY
    session.password.value = ''
    session.kind.value = e.kind
    resetProtocol()
    session.name.value = canonical(e.name ?? '', portsMonitor.devices.value)
    if (session.kind.value === 'serial') serial.setSerial({ ...serialFor(session.name.value), ...e })
    else serial.hex.value = false
    if (session.kind.value === 'telnet')
      session.telnetEncoding.value = e.encoding ?? 'utf8'
    session.host.value = e.host ?? '127.0.0.1'
    session.port.value = e.port ?? defaultPort(session.kind.value)
    session.user.value = e.user ?? ''
    session.useKey.value = !!e.useKey
    session.pin.value = e.pin ?? ''
    session.error.value = ''
  }
  function applyProfile(e, limit, label) {
    emit('label', label)
    load(e, limit)
  }
  function protocolChanged() {
    emit('label', '')
    resetProtocol(true)
    if (session.kind.value === 'serial') {
      // 仅在用户主动切入串口协议且没有旧目标时填入唯一可见设备。热插拔不替换当前目标。
      if (!session.name.value && session.visibleDevices.value.length === 1)
        session.name.value = session.visibleDevices.value[0].path
      serial.setSerial(serialFor(session.name.value))
    }
    send.restoreDraft?.()
    session.password.value = ''
    session.pin.value = ''
    if (session.kind.value === 'ssh') session.port.value = 22
    else if (session.kind.value === 'telnet') session.port.value = 23
  }

  async function inspectRecent() {
    const sessionId = session.id.value
    const data = await invoke('session_recent', { id: sessionId })
    if (sessionId !== session.id.value) return
    recentBytes.value = Uint8Array.from(data)
    recentOpen.value = true
  }

  // 重连只在配置/回环模式下进行；串口硬件变化或用户切换目标后取消。
  reconnect = createReconnect(
    () =>
      reconnectEnabled.value &&
      !session.busy.value &&
      !session.id.value &&
      !session.record.value &&
      ['serial', 'tcp', 'telnet'].includes(session.kind.value),
    async () => {
      if (
        session.kind.value === 'serial' &&
        boundSerial &&
        session.currentDevice.value?.serialNumber !== boundSerial
      )
        return false
      await toggle(true)
      if (session.id.value) void notify.connection('reconnect', session.address?.value ?? session.kind.value)
      return !!session.id.value
    },
    () => void notify.event('retryFailed', address() + ' · ' + session.error.value),
    (seconds) => (reconnectSeconds.value = seconds)
  )
  const stopReconnectWatch = watch(
    [
      session.kind,
      session.name,
      session.host,
      session.port,
      reconnectEnabled,
      session.record
    ],
    reconnect.cancel,
    { flush: 'sync' }
  )

  async function connect(manual = false) {
    await viewport.fit(true)
    if (session.kind.value === 'serial') {
      if (!session.name.value) throw Error('请先选择串口')
      if (!session.currentDevice.value) await refresh()
      session.name.value = canonical(session.name.value, session.devices.value)
      if (!session.currentDevice.value && !runtime.testing)
        throw Error(portLabel(session.name.value) + ' 已离线，请检查设备')
      if (props.occupied)
        throw Error(portLabel(session.name.value) + ' 已在其他标签使用')
    }
    const target = endpoint()
    // 密码只随本次握手传送，配置列表和终端日志不接收认证参数。
    if (target.kind === 'ssh') {
      target.credential = manual ? session.credential.value : 'once'
      session.credential.value = 'once'
      target.password = session.password.value
      session.password.value = ''
    }
    // 网络会话可能含明文回显，每次新建连接由用户选择是否写入日志。
    const journalConfig =
      target.kind === 'serial'
        ? journal.journalOptions()
        : session.networkLog.value &&
            target.kind !== 'loop' &&
            preferences.value.enableLogStorage
          ? { ...journal.journalOptions(), interactive: true, remark: '' }
          : null
    serial.configError.value = ''
    const size = [viewport.metrics.cols, viewport.metrics.rows]
    const opened = await invoke('session_open', {
      manual,
      // Windows 的隐藏测试没有 PTY。仅替换测试传输层，日志和发送仍走正式路径。
      endpoint:
        runtime.testing && target.kind === 'serial' && !session.ports.value.length
          ? { kind: 'loop' }
          : target,
      // 行数换算和 resize 重算由终端内核统一处理，界面只传偏好。
      history: session.history.value,
      maxDisplayText: preferences.value.maxDisplayText,
      record: session.record.value,
      size,
      journal: journalConfig
    })
    journal.forget()
    boundSerial =
      target.kind === 'serial' ? session.currentDevice.value?.serialNumber : null
    session.id.value = opened
    journal.logging.value = !!journalConfig?.enabled
    viewport.resetView()
    journal.follow.value = true
    serial.persistSerial()
    // 握手期间可以调整窗口或字号，连接建立后补上这段时间的最后一次变更。
    if (viewport.metrics.cols !== size[0] || viewport.metrics.rows !== size[1])
      await viewport.view('resize')
    if (!serial.logMode.value && !serial.wrap.value) await viewport.view('wrap', 0)
    viewport.mode.appCursor = viewport.mode.bracketed = false
    viewport.resetCounters()
    session.failed.value = false
  }

  async function disconnect() {
    reconnect.cancel()
    recentOpen.value = false
    recentBytes.value = new Uint8Array()
    viewport.stopPolling()
    send.stopLoop()
    const sessionId = session.id.value
    if (!sessionId) return
    find.closeFind(false)
    session.closing.value = true
    viewport.invalidate()
    serial.persistSerial()
    try {
      await invoke('session_close', { id: sessionId })
    } finally {
      session.id.value = 0
      session.closing.value = false
      journal.archived.value = sessionId
      if (!journal.logging.value) journal.forget()
    }
  }
  // 关闭标签只允许断开调用方看到的那次连接，避免异步关页把刚重连的设备断掉。
  async function closeSession(sessionId) {
    if (session.busy.value || !sessionId || sessionId !== session.id.value) return false
    session.busy.value = true
    try {
      await disconnect()
      void notify.event('manualDisconnect', address())
      return true
    } catch (e) {
      report(e)
      void notify.event('logFailed', String(e))
      return false
    } finally {
      session.busy.value = false
    }
  }
  async function handleFailure(sessionId, reason, logFailed = false) {
    if (sessionId !== session.id.value || session.busy.value) return
    session.failed.value = session.busy.value = true
    report(reason)
    const detail = address() + ' · ' + reason
    if (logFailed) void notify.event('logFailed', detail)
    else void notify.connection('disconnect', detail)
    try {
      await disconnect()
    } catch (e) {
      // worker 退出后，帧和 join 都会返回同一错误。只有额外的关闭错误才阻止重试。
      if (String(e) !== String(reason)) {
        report(e)
        void notify.event('logFailed', String(e))
        return
      }
    } finally {
      session.busy.value = false
    }
    if (!logFailed && reconnectEnabled.value) reconnect.start()
  }
  async function toggle(retrying = false) {
    if (retrying !== true) reconnect.cancel()
    if (session.busy.value) return
    session.busy.value = true
    session.error.value = ''
    const closing = !!session.id.value
    try {
      if (closing) await disconnect()
      else await connect(retrying !== true)
      if (retrying !== true)
        void notify.event(closing ? 'manualDisconnect' : 'connected', address())
    } catch (e) {
      session.failed.value = !session.id.value
      report(e)
      if (retrying !== true && !String(e).startsWith('已取消'))
        void notify.event(closing ? 'logFailed' : 'connectFailed', address() + ' · ' + e)
    } finally {
      session.busy.value = false
      viewport.poll()
    }
  }
  // 侧栏与表单共用连接入口，避免绕过密码、指纹或日志文件选择。
  async function openProfile(profile, edit = false) {
    if (session.id.value || session.busy.value) return
    load(profile.endpoint, profile.history)
    input.value = ''
    if (edit) profiles.value.edit(profile.label)
    else if (session.kind.value !== 'ssh') await toggle()
  }
  // 布局恢复仅填表，不调用 toggle 或 connect。敏感字段再由工作区白名单过滤。
  function snapshot() {
    return {
      endpoint: endpoint(),
      history: session.history.value,
      fontSize: font.fontSize.value,
      fontFamily: font.fontFamily.value,
      interactive: serial.interactive.value,
      numbered: serial.numbered.value,
      wrap: serial.wrap.value,
      bottomHeight: bottom.panelHeight.value
    }
  }
  function restoreOffline(item) {
    if (session.id.value || session.busy.value) return
    load(item.endpoint, item.history)
    font.fontSize.value = item.fontSize
    if (item.fontFamily) font.fontFamily.value = item.fontFamily
    serial.interactive.value = item.interactive
    serial.numbered.value = item.numbered ?? serial.numbered.value
    serial.wrap.value = item.wrap
    bottom.panelHeight.value =
      Number.isFinite(item.bottomHeight) && item.bottomHeight > 0
        ? Math.min(3000, Math.round(item.bottomHeight))
        : 0
  }
  function dispose() {
    stopReconnectWatch()
    reconnect.cancel()
  }

  return {
    recentOpen,
    recentBytes,
    recentEncoding,
    recentText,
    reconnectEnabled,
    reconnectSeconds,
    endpoint,
    refresh,
    verifyHost,
    load,
    applyProfile,
    protocolChanged,
    inspectRecent,
    connect,
    disconnect,
    closeSession,
    handleFailure,
    toggle,
    openProfile,
    snapshot,
    restoreOffline,
    dispose
  }
}
