import { computed, nextTick, reactive, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sleep } from '../../native/desktop/ui/wait.js'

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') }
}))
vi.mock('@renderer/locales', () => ({
  i18n: { global: { t: (key: string) => key } }
}))
vi.mock('@renderer/features/terminal/TerminalCanvas', () => ({
  palette: (theme: { palette: string[]; foreground: string; background: string }) => [
    ...theme.palette,
    theme.foreground,
    theme.background
  ]
}))
vi.mock('@renderer/utils/AnsiParser', () => ({
  ANSI_FG_COLORS: Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [30 + i, '#00000' + i])
  ),
  ANSI_FG_BRIGHT: Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [90 + i, '#fffff' + i])
  )
}))

import { notify } from '../../apps/superconnectx/src/renderer/src/notifications'
import { createTerminalSerial } from '../../native/desktop/ui/terminalSerial.js'
import { createTerminalSession } from '../../native/desktop/ui/terminalSession.js'
import { createTerminalJournal } from '../../native/desktop/ui/terminalJournal.js'
import { changeBook } from '../../native/desktop/ui/commands.js'
import { createTerminalSend } from '../../native/desktop/ui/terminalSend.js'
import { createTerminalConnection } from '../../native/desktop/ui/terminalConnection.js'
import { createTerminalViewport } from '../../native/desktop/ui/terminalViewport.js'
import { createTerminalBottom } from '../../native/desktop/ui/terminalBottom.js'
import { createTerminalSmoke } from '../../native/desktop/ui/terminalSmoke.js'
import { portsMonitor } from '../../native/desktop/ui/serialPorts.js'
import { restoreSerial } from '../../native/desktop/ui/serialPreferences.js'
import { showChoiceMenu } from '../../native/desktop/ui/choicePopup.js'

vi.mock('../../native/desktop/ui/choicePopup.js', () => ({ showChoiceMenu: vi.fn() }))
import { defaultPort } from '../../native/desktop/ui/terminalActions.js'
import { observeTheme } from '../../native/desktop/ui/terminalTheme.js'

const pause = sleep
const originalDevices = portsMonitor.devices.value
const originalScanned = portsMonitor.scanned.value

beforeEach(() => {
  vi.stubGlobal('window', { devicePixelRatio: 1 })
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const root = { dataset: {}, getAttribute: vi.fn(), setAttribute: vi.fn() }
  vi.stubGlobal('document', { documentElement: root, activeElement: null })
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (name: string) =>
      name === '--terminal-output-bg' ? '#000000' : '#ffffff'
  }))
  vi.stubGlobal('MutationObserver', class {
    observe() {}
    disconnect() {}
  })
  observeTheme()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(showChoiceMenu).mockReset()
  portsMonitor.devices.value = originalDevices
  portsMonitor.scanned.value = originalScanned
  vi.restoreAllMocks()
})

function setupSerial(overrides = {}) {
  const session = {
    kind: ref('serial'),
    name: ref('/dev/cu.serial-test'),
    id: ref(0),
    busy: ref(false),
    error: ref(''),
    portRemark: ref('测试备注'),
    ...overrides.session
  }
  const font = {
    fontSize: ref(14),
    fontFamily: ref('default'),
    defaultFont: 'default',
    ...overrides.font
  }
  const input = ref('')
  const invoke = vi.fn().mockResolvedValue(undefined)
  const view = vi.fn().mockResolvedValue(undefined)
  // 调用发生在 serial 初始化之后，闭包按当前串口参数生成连接端点。
  function endpoint() {
    return {
      kind: 'serial',
      name: session.name.value,
      baud: serial.baud.value
    }
  }
  const report = vi.fn()
  const runtime = { testing: true }
  const serial = createTerminalSerial({
    session,
    font,
    input,
    invoke,
    view,
    endpoint,
    report,
    runtime
  })
  return {
    serial,
    session,
    font,
    input,
    invoke,
    view,
    endpoint,
    report,
    runtime
  }
}

describe('terminalSerial', () => {
  it('发送预览包含编码、行尾与校验，并定位原文中错误的十六进制字符', async () => {
    const { serial, input, invoke } = setupSerial()
    input.value = '中'
    expect(serial.preview.value).toEqual({ bytes: 5 })
    serial.hex.value = true
    input.value = 'AA 7x'
    expect(serial.preview.value.error).toContain('第 5')
    input.value = ' AA 7 '
    expect(serial.preview.value.error).toContain('第 5')
    input.value = 'AB'
    serial.crcEnabled.value = true
    expect(serial.preview.value.bytes).toBe(5)
    expect(serial.payload.value.checksum).toHaveLength(4)
    input.value = '00'.repeat(16384)
    expect(serial.preview.value.error).toContain('16 KiB')
    serial.hex.value = false
    input.value = 'a'.repeat(16383)
    expect(serial.preview.value.error).toContain('16 KiB')
    input.value = ''
    expect(serial.preview.value.bytes).toBe(0)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('旧编码异步预览晚到时不覆盖新文本，无法表示的字符显示错误', async () => {
    vi.useFakeTimers()
    const { serial, input, invoke } = setupSerial()
    let resolve
    invoke
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done
        })
      )
      .mockResolvedValueOnce(4)
      .mockRejectedValueOnce(Error('无法表示'))
    serial.params.value.encoding = 'gbk'
    input.value = '你好'
    await vi.advanceTimersByTimeAsync(200)
    input.value = '你'
    await vi.advanceTimersByTimeAsync(200)
    expect(invoke).toHaveBeenLastCalledWith('encoded_length', { encoding: 'gbk', text: '你\r\n' })
    resolve(6)
    await nextTick()
    expect(serial.preview.value.bytes).toBe(4)
    input.value = '😀'
    await vi.advanceTimersByTimeAsync(200)
    expect(serial.preview.value.error).toContain('无法表示')
    vi.useRealTimers()
  })

  it('行尾菜单标记当前值，选择时不切换追加开关，设备变更后忽略旧操作', () => {
    const { serial, session } = setupSerial()
    const anchor = {}
    serial.newline.value = false
    serial.showEndingMenu({ currentTarget: anchor })
    const [target, items, select] = vi.mocked(showChoiceMenu).mock.calls[0]
    expect(target).toBe(anchor)
    expect(items).toContainEqual(['CRLF', 'CRLF', true, true])
    select('LF')
    expect(serial.ending.value).toBe('LF')
    expect(serial.newline.value).toBe(false)
    serial.showEndingMenu({ currentTarget: anchor })
    session.name.value = 'other'
    vi.mocked(showChoiceMenu).mock.calls[1][2]('CR')
    expect(serial.ending.value).toBe('LF')
  })

  it('恢复串口配置、钳制取值并计算 HEX/CRC 预览', () => {
    const { serial, font } = setupSerial()
    serial.setSerial({
      fontSize: 20,
      showTimestamp: false,
      packetTimeout: 120,
      interactive: true,
      numbered: false,
      wrap: false,
      fontFamily: "'Menlo', monospace",
      baud: 115200,
      encoding: 'gbk',
      dataBits: 7,
      stopBits: 2,
      parity: 'even',
      flowControl: 'hardware',
      autoNewline: false,
      lineEnding: 'LF',
      hexMode: true,
      crcEnabled: false,
      crcMethod: 'CRC-16/MODBUS'
    })
    expect(font.fontSize.value).toBe(20)
    expect(font.fontFamily.value).toBe("'Menlo', monospace")
    expect(serial.timestamp.value).toBe(false)
    expect(serial.packetTimeout.value).toBe(120)
    expect(serial.interactive.value).toBe(true)
    expect(serial.numbered.value).toBe(false)
    expect(serial.wrap.value).toBe(false)
    expect(serial.baud.value).toBe(115200)
    expect(serial.params.value).toMatchObject({
      encoding: 'gbk',
      dataBits: 7,
      stopBits: 2,
      parity: 'even',
      flowControl: 'hardware'
    })
    expect(serial.newline.value).toBe(false)
    expect(serial.ending.value).toBe('LF')
    expect(serial.hex.value).toBe(true)
    expect(serial.crcEnabled.value).toBe(false)
    expect(serial.serialValue('baud')).toBe(115200)
    expect(serial.serialValue('packetTimeout')).toBe(120)
    expect(serial.serialValue('dataBits')).toBe(7)
    expect(serial.logMode.value).toBe(false)

    // 非法字体、行尾和校验算法回退到默认值；缺失布尔项使用约定默认。
    serial.setSerial({
      fontFamily: '<script>',
      lineEnding: 'INVALID',
      crcMethod: 'NOPE',
      crcEnabled: undefined
    })
    expect(font.fontFamily.value).toBe('default')
    expect(serial.ending.value).toBe('CRLF')
    expect(serial.crcMethod.value).toBe('CRC-16/MODBUS')
    expect(serial.crcEnabled.value).toBe(true)
    expect(serial.timestamp.value).toBe(true)
    expect(serial.packetTimeout.value).toBe(50)
    expect(serial.interactive.value).toBe(false)
    expect(serial.numbered.value).toBe(true)
    expect(serial.wrap.value).toBe(true)
    expect(serial.logMode.value).toBe(true)
  })

  it('HEX 预览追加行尾和 CRC 后与实际发送一致', () => {
    const setup = setupSerial()
    const { serial, input } = setup
    input.value = '313233343536373839'
    serial.hex.value = true
    serial.crcEnabled.value = false
    serial.newline.value = false
    serial.ending.value = 'CRLF'
    expect(serial.payload.value?.bytes).toBe('313233343536373839')
    expect(serial.payload.value?.checksum).toBe('')
    serial.crcEnabled.value = true
    serial.crcMethod.value = 'CRC-16/MODBUS'
    expect(serial.payload.value?.checksum).toBe('4B37')
    expect(serial.payload.value?.bytes).toBe('3132333435363738394B37')
    serial.crcEnabled.value = false
    serial.newline.value = true
    serial.ending.value = 'LF'
    expect(serial.payload.value?.bytes).toBe('3132333435363738390A')
  })

  it('串口输入校验、同会话提交与旧连接回执隔离', async () => {
    const { serial, session, invoke, report } = setupSerial()
    session.id.value = 5
    const input = { target: { value: '60001' } }
    serial.selectSerial('packetTimeout', input)
    expect(input.target.value).toBe('50')
    expect(serial.configError.value).toBe('超时应为 0 到 60000 毫秒')
    expect(invoke).not.toHaveBeenCalled()

    // 数字字段转换类型并提交驱动，成功后才更新字段。
    serial.params.value.dataBits = 8
    const dataBits = { target: { value: '7' } }
    await serial.selectSerial('dataBits', dataBits)
    expect(dataBits.target.value).toBe('8')
    expect(invoke).toHaveBeenCalledWith('session_serial', {
      id: 5,
      update: { field: 'dataBits', value: 7 }
    })
    expect(serial.params.value.dataBits).toBe(7)

    invoke.mockClear()
    await serial.updateSerial('dataBits', 7)
    expect(invoke).not.toHaveBeenCalled()

    // 交互模式下禁止切到 HEX 接收或用 UTF-16 接收。
    serial.interactive.value = true
    await serial.updateSerial('encoding', 'utf16le')
    expect(report).toHaveBeenCalledWith('请先切换到日志视图')
    expect(invoke).not.toHaveBeenCalled()
    serial.interactive.value = false

    // 等待驱动回执期间连接或路径切换时，旧回执不能写回新标签。
    const pending = Promise.withResolvers<void>()
    invoke.mockReturnValueOnce(pending.promise)
    const update = serial.updateSerial('dataBits', 8)
    expect(serial.configuring.value).toBe(true)
    session.id.value = 6
    pending.resolve()
    await update
    expect(serial.params.value.dataBits).toBe(7)
    expect(serial.configuring.value).toBe(false)

    // 当前连接失败记录到 configError，不留下 configuring 标志。
    invoke.mockRejectedValueOnce(new Error('驱动拒绝'))
    await serial.updateSerial('dataBits', 8)
    expect(serial.params.value.dataBits).toBe(7)
    expect(serial.configError.value).toContain('串口参数未生效')
    expect(serial.configError.value).toContain('驱动拒绝')
    expect(serial.configuring.value).toBe(false)

    // choice 下拉先还原 DOM 值；未连接时允许设置为 true/null。
    const line = { target: { value: 'true' } }
    invoke.mockClear()
    session.id.value = 0
    await serial.chooseLine('dtr', line)
    expect(line.target.value).toBe('null')
    expect(serial.params.value.dtr).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
    const nullLine = { target: { value: 'false' } }
    await serial.chooseLine('dtr', nullLine)
    expect(nullLine.target.value).toBe('true')
    expect(serial.params.value.dtr).toBe(false)
  })

  it('切换交互/换行模式失败回滚，重置协议状态清除串口专属项', async () => {
    const { serial, view, report, runtime, session } = setupSerial()
    serial.params.value.hexDisplayMode = true
    await serial.toggleMode()
    expect(report).toHaveBeenCalledWith('请先关闭 HEX 接收并切换到非 UTF-16 编码')
    expect(view).not.toHaveBeenCalled()
    serial.params.value.hexDisplayMode = false

    view.mockRejectedValueOnce(new Error('驱动忙'))
    await serial.toggleMode()
    expect(serial.interactive.value).toBe(false)
    expect(report).toHaveBeenCalledWith(expect.any(Error))
    view.mockResolvedValue(undefined)
    await serial.toggleMode()
    expect(view).toHaveBeenCalledWith('interactive', 1)
    expect(serial.interactive.value).toBe(true)

    // 交互模式不在日志模式中：toggleNumbers 不生效，toggleWrap 同步驱动。
    const numbered = serial.numbered.value
    serial.toggleNumbers()
    expect(serial.numbered.value).toBe(numbered)
    view.mockClear()
    serial.wrap.value = true
    view.mockRejectedValueOnce(new Error('wrap failed'))
    await serial.toggleWrap()
    expect(serial.wrap.value).toBe(true)
    expect(report).toHaveBeenCalledWith(expect.any(Error))
    view.mockResolvedValue(undefined)
    await serial.toggleWrap()
    expect(view).toHaveBeenCalledWith('wrap', 0)
    expect(serial.wrap.value).toBe(false)

    // 日志模式下切换行号/换行只改显示，不调用终端视图。
    serial.interactive.value = false
    serial.toggleNumbers()
    expect(serial.numbered.value).toBe(!numbered)
    view.mockClear()
    await serial.toggleWrap()
    expect(view).not.toHaveBeenCalled()
    expect(serial.wrap.value).toBe(true)

    serial.hex.value = true
    serial.crcEnabled.value = true
    serial.interactive.value = true
    serial.newline.value = false
    serial.wrap.value = false
    serial.ending.value = 'LF'
    serial.numbered.value = false
    serial.configError.value = '旧错误'
    serial.resetProtocolState()
    expect(serial.hex.value).toBe(false)
    expect(serial.crcEnabled.value).toBe(false)
    expect(serial.interactive.value).toBe(false)
    expect(serial.newline.value).toBe(true)
    expect(serial.wrap.value).toBe(true)
    expect(serial.ending.value).toBe('CRLF')
    expect(serial.numbered.value).toBe(true)
    expect(serial.configError.value).toBe('')

    // 测试模式不写偏好，也不应因非串口协议写偏好。
    runtime.testing = false
    session.kind.value = 'loop'
    await serial.persistSerial()
    expect(serial.payload.value).toBeNull()
  })

  it('持久化仅对串口生效，测试模式跳过，正常模式写入本地偏好', async () => {
    const store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value)
    })
    vi.stubGlobal('window', {})
    await restoreSerial({}, {})
    const { serial, runtime } = setupSerial()
    runtime.testing = false
    serial.setSerial({ baud: 19200, wrap: false, numbered: false })
    serial.persistSerial()
    const saved = JSON.parse(store.get('scx.serial') ?? '{}')
    expect(saved['/dev/cu.serial-test']).toMatchObject({
      kind: 'serial',
      name: '/dev/cu.serial-test',
      baud: 19200,
      wrap: false,
      numbered: false
    })
    store.clear()
    runtime.testing = true
    serial.persistSerial()
    expect(store.has('scx.serial')).toBe(false)
  })
})

describe('terminalSession', () => {
  it('派生地址、备注、描述与阶段，并在未连接时同步串口别名和历史档位', async () => {
    portsMonitor.devices.value = []
    portsMonitor.scanned.value = true
    const props = reactive({
      occupied: false,
      remarks: { '/dev/cu.usb0': '设备备注' },
      defaultHistory: 1000
    })
    const preferences = ref({
      visiblePortTypes: ['usb'],
      showSerialPortFriendlyName: true
    })
    const session = createTerminalSession({ props, preferences })
    expect(session.history.value).toBe(1000)
    props.defaultHistory = 2000
    await nextTick()
    expect(session.history.value).toBe(2000)

    session.kind.value = 'serial'
    session.name.value = '/dev/tty.usb0'
    portsMonitor.devices.value = [
      {
        path: '/dev/cu.usb0',
        serialNumber: 'SN1',
        friendlyName: 'USB 串口',
        portType: 'usb'
      }
    ]
    await nextTick()
    expect(session.name.value).toBe('/dev/cu.usb0')
    expect(session.address.value).toBe('usb0')
    expect(session.currentDevice.value?.serialNumber).toBe('SN1')
    expect(session.ports.value).toEqual(['/dev/cu.usb0'])
    expect(session.visibleDevices.value.length).toBe(1)
    expect(session.portRemark.value).toBe('设备备注')
    expect(session.description.value).toBe('设备备注 · USB 串口')
    expect(session.summary.value).toContain('usb0')
    expect(session.phase.value).toBeTypeOf('string')

    // 已连接标签不跟随父级默认档位；切回无串口协议后地址与备注同步变化。
    session.id.value = 9
    props.defaultHistory = 3000
    await nextTick()
    expect(session.history.value).toBe(2000)
    session.kind.value = 'loop'
    session.id.value = 0
    await nextTick()
    expect(session.address.value).toBe('本机回环')
    expect(session.description.value).toBe('')
    session.kind.value = 'ssh'
    session.host.value = '192.0.2.10'
    session.port.value = 2222
    expect(session.address.value).toBe('SSH 192.0.2.10:2222')

    session.dispose()
    props.defaultHistory = 4000
    await nextTick()
    expect(session.history.value).toBe(2000)
  })
})

describe('terminalJournal', () => {
  function setupJournal(overrides = {}) {
    const session = {
      id: ref(0),
      portRemark: ref('备注'),
      ...overrides.session
    }
    const serial = {
      interactive: ref(false),
      packetTimeout: ref(50),
      timestamp: ref(true)
    }
    const preferences = ref({
      enableLogStorage: true,
      maxDisplayText: 10000,
      logFileName: 'term.log',
      logSplit: true,
      logSplitSize: 8,
      logWriteInterval: 1500,
      sendDisplayText: 'TX',
      recvDisplayText: 'RX',
      autoScrollToast: false,
      notificationDuration: 0,
      exportTimeRange: 24,
      syntaxRuleGroups: [{ id: 'basic', subRules: [{ name: 'r' }] }]
    })
    const invoke = vi.fn().mockResolvedValue(undefined)
    const view = vi.fn().mockResolvedValue(undefined)
    const report = vi.fn()
    const root = ref({})
    const journalView = ref(null)
    const journal = createTerminalJournal({
      session,
      serial,
      preferences,
      invoke,
      view,
      report,
      root
    })
    return { journal, session, serial, preferences, invoke, view, report, root, journalView }
  }

  it('显示日志仅在当前会话确认后改变，失败和旧回调不覆盖新会话', async () => {
    const { journal, session, view, report } = setupJournal()
    await journal.changeShowLog(false)
    expect(view).not.toHaveBeenCalled()
    session.id.value = 1
    await journal.changeShowLog(false)
    expect(view).toHaveBeenCalledWith('show_log', 0)
    expect(journal.showLog.value).toBe(false)
    view.mockRejectedValueOnce('失败')
    await journal.changeShowLog(true)
    expect(report).toHaveBeenCalledWith('失败')
    expect(journal.showLog.value).toBe(false)
    session.id.value = 2
    const pending = journal.changeShowLog(false)
    await journal.changeShowLog(false)
    session.id.value = 3
    await pending
    expect(view).toHaveBeenCalledTimes(3)
    expect(journal.showLog.value).toBe(true)
    journal.dispose()
  })

  it('导出取消无提醒，完成和失败分别通知', async () => {
    const { journal, session, invoke } = setupJournal()
    const event = vi.spyOn(notify, 'event')
    session.id.value = 3
    invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce(Error('disk'))
    await journal.saveLog()
    expect(event).not.toHaveBeenCalled()
    await journal.saveLog(true)
    await journal.saveLog()
    expect(event.mock.calls.map(([name]) => name)).toEqual(['saved', 'logFailed'])
    event.mockRestore()
  })

  it('汇总日志参数、跟随滚动和保存/遗忘操作', async () => {
    const { journal, session, serial, invoke, report } = setupJournal()
    expect(journal.journalOptions()).toEqual({
      enabled: true,
      interactive: serial.interactive.value,
      maxDisplayText: 10000,
      logFileName: 'term.log',
      remark: '备注',
      splitMb: 8,
      flushMs: 1500,
      packetMs: 50,
      timestamp: true,
      txPrefix: 'TX',
      rxPrefix: 'RX'
    })

    const bottom = vi.fn()
    const close = vi.fn()
    journal.journalView.value = { bottom, close }
    journal.followEnd(false)
    expect(journal.follow.value).toBe(false)
    expect(bottom).not.toHaveBeenCalled()
    journal.followEnd(true)
    expect(journal.follow.value).toBe(true)
    expect(bottom).toHaveBeenCalledTimes(1)

    await journal.saveLog()
    expect(report).toHaveBeenCalledWith('请先连接终端')
    expect(invoke).not.toHaveBeenCalled()

    session.id.value = 12
    await journal.saveLog(true)
    expect(invoke).toHaveBeenCalledWith('save_terminal', {
      id: 12,
      snapshot: true,
      hours: 24
    })
    invoke.mockRejectedValueOnce(new Error('保存失败'))
    await journal.saveLog()
    expect(report).toHaveBeenCalledWith(expect.any(Error))

    journal.archived.value = 33
    journal.forget()
    expect(invoke).toHaveBeenCalledWith('forget_session', { id: 33 })
    expect(journal.archived.value).toBe(0)

    journal.logging.value = true
    journal.filter.value = true
    journal.follow.value = false
    journal.resetProtocolState()
    expect(journal.logging.value).toBe(false)
    expect(journal.filter.value).toBe(false)
    expect(journal.follow.value).toBe(true)
    expect(journal.syntaxRules.value).toBeUndefined()
    journal.syntaxId.value = 'basic'
    expect(journal.syntaxRules.value).toEqual([{ name: 'r' }])
  })

  it('日志菜单绑定打开时会话，切换会话后旧操作不落到新会话', async () => {
    const { journal, session, invoke, root } = setupJournal()
    let selectAction: ((key: string) => void) | undefined
    vi.mocked(showChoiceMenu).mockImplementation((_anchor, _items, select) => {
      selectAction = select
    })
    session.id.value = 5
    const event = { currentTarget: {} }
    journal.showLogMenu(event)
    await pause()
    expect(selectAction).toBeTypeOf('function')
    session.id.value = 6
    selectAction?.('save')
    expect(invoke).not.toHaveBeenCalledWith('save_terminal', expect.anything())

    journal.showLogMenu(event)
    await pause()
    selectAction?.('folder')
    expect(invoke).toHaveBeenCalledWith('open_journal', { id: 6, folder: true })
    expect(root.value).toBeTruthy()

    // 日志动作：保存转交 saveLog，rotate 转交视图，其他动作打开日志目录。
    invoke.mockClear()
    journal.logAction('rotate')
    expect(journal.logAction('snapshot') instanceof Promise).toBe(true)
    await journal.logAction('snapshot')
    expect(invoke).toHaveBeenCalledWith('save_terminal', expect.objectContaining({ id: 6 }))
    journal.logAction('open')
    expect(invoke).toHaveBeenCalledWith('open_journal', { id: 6, folder: false })
  })
})

function setupSend(overrides = {}) {
  const session = {
    id: ref(1),
    kind: ref('loop'),
    busy: ref(false),
    failed: ref(false),
    error: ref(''),
    ...overrides.session
  }
  const serial = {
    hex: ref(false),
    newline: ref(true),
    ending: ref('CRLF'),
    endings: { CRLF: '\r\n', CR: '\r', LF: '\n' },
    crcEnabled: ref(false),
    crcMethod: ref('CRC-16/MODBUS'),
    persistSerial: vi.fn(),
    ...overrides.serial
  }
  const journal = { follow: ref(true), ...overrides.journal }
  const viewport = {
    clearSelection: vi.fn(),
    view: vi.fn().mockResolvedValue(undefined),
    offset: ref(0),
    selection: { active: false, value: '', clear: vi.fn() },
    mode: { appCursor: false },
    ...overrides.viewport
  }
  const preferences = ref({
    showCommandHistory: true,
    commandHistoryMaxCount: 20,
    clearInputAfterSend: false,
    autoScrollAfterSend: false,
    ...overrides.preferences
  })
  const runtime = { testing: true, ...overrides.runtime }
  const emit = vi.fn()
  const invoke = vi.fn().mockResolvedValue(false)
  const report = vi.fn()
  const input = ref('')
  const send = createTerminalSend({
    session,
    serial,
    journal,
    viewport,
    preferences,
    runtime,
    emit,
    invoke,
    report,
    input
  })
  return { send, session, serial, journal, viewport, preferences, runtime, emit, invoke, report, input }
}

describe('terminalSend', () => {
  it.each([['CRLF', [13, 10]], ['CR', [13]], ['LF', [10]]] as const)(
    '手动 HEX 发送按独立的 %s 开关追加行尾，格式错误不写入',
    async (ending, suffix) => {
      const { send, input, serial, invoke } = setupSend()
      serial.ending.value = ending
      serial.newline.value = true
      serial.hex.value = true
      input.value = '41'
      expect(await send.submit()).toBe(true)
      expect(invoke).toHaveBeenLastCalledWith('session_send', { id: 1, data: [65, ...suffix] })
      serial.newline.value = false
      expect(await send.submit()).toBe(true)
      expect(invoke).toHaveBeenLastCalledWith('session_send', { id: 1, data: [65] })
      input.value = '4'
      expect(await send.submit()).toBe(false)
      expect(invoke).toHaveBeenCalledTimes(2)
      send.dispose()
    }
  )

  it('仅切换协议保留本标签草稿与发送格式，加载配置和其他标签不继承', () => {
    const { send, input, serial, session } = setupSend()
    input.value = '41'
    serial.hex.value = true
    session.kind.value = 'ssh'
    send.resetProtocolState(true)
    expect(input.value).toBe('')
    serial.hex.value = false
    input.value = 'ssh draft'
    session.kind.value = 'loop'
    send.resetProtocolState(true)
    send.restoreDraft()
    expect(input.value).toBe('41')
    expect(serial.hex.value).toBe(true)
    expect(setupSend().input.value).toBe('')
    send.resetProtocolState()
    session.kind.value = 'ssh'
    send.resetProtocolState(true)
    send.restoreDraft()
    expect(input.value).toBe('')
    send.dispose()
  })

  it('只在当前组发送内容变化时停止循环，其他协议、其他组与重复刷新不影响', async () => {
    const groups = ['loop', 'ssh', 'loop'].map((connectionType, id) => ({
      connectionType,
      groupId: id + 1,
      name: 'g' + id
    }))
    const commands = groups.map(({ groupId }) => ({
      id: groupId,
      groupId,
      command: 'AT',
      seqNum: 1
    }))
    const invoke = vi.fn(async () => structuredClone({ groups, commands }))
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    const { send } = setupSend()
    try {
      await changeBook({ action: 'list' })
      await nextTick()
      send.repeat()
      for (const id of [1, 2, 0]) {
        commands[id].command += '1'
        await changeBook({ action: 'list' })
        await nextTick()
        expect(send.repeating.value).toBe(id === 0 ? '' : 'all')
      }
    } finally {
      send.dispose()
      commands.length = 0
      await changeBook({ action: 'list' })
      vi.unstubAllGlobals()
    }
  })

  it('发送预览出错时 Enter 也不能写设备，独立预设仍可发送', async () => {
    const { send, input, invoke, report } = setupSend({
      serial: { preview: ref({ error: '第 3 位无效' }) }
    })
    input.value = '11G'
    expect(await send.submit()).toBe(false)
    expect(report).toHaveBeenCalledWith('第 3 位无效')
    expect(invoke).not.toHaveBeenCalled()
    expect(await send.submit({ command: 'AT' })).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    send.dispose()
  })

  it('提交文本、预设与脱敏结果，并在会话切换后丢弃旧回执', async () => {
    const setup = setupSend()
    const { send, input, invoke, emit, serial, journal } = setup
    input.value = 'AT'
    expect(await send.submit()).toBe(true)
    expect(invoke).toHaveBeenCalledWith('session_send', { id: 1, text: 'AT\r\n' })
    expect(emit).toHaveBeenCalledWith('sent', 'AT')
    expect(send.inputHistory.value).toEqual(['AT'])
    expect(serial.persistSerial).toHaveBeenCalled()
    expect(journal.follow.value).toBe(true)

    // 写入回执为脱敏时不记录最近发送与历史。
    input.value = 'secret'
    invoke.mockResolvedValueOnce(true)
    setup.preferences.value.clearInputAfterSend = true
    setup.preferences.value.autoScrollAfterSend = true
    expect(await send.submit()).toBe(true)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(send.inputHistory.value).toEqual(['AT'])
    expect(input.value).toBe('')
    expect(journal.follow.value).toBe(false)

    // 预设 HEX：不改写底栏设置，发送原始字节。
    serial.hex.value = false
    serial.newline.value = true
    serial.crcEnabled.value = false
    invoke.mockResolvedValueOnce(false)
    expect(await send.submit({ command: '410D0A', hexMode: true })).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('session_send', {
      id: 1,
      data: [65, 13, 10]
    })
    expect(serial.hex.value).toBe(false)
    expect(serial.newline.value).toBe(true)
    expect(serial.crcEnabled.value).toBe(false)

    expect(await send.submit({ command: 'ABC', hexMode: true })).toBe(false)
    expect(setup.report).toHaveBeenCalledWith(expect.any(Error))

    // 异步发送期间连接变化：不更新历史/日志/输入。
    input.value = 'stale'
    serial.persistSerial.mockClear()
    emit.mockClear()
    setup.report.mockClear()
    const pending = Promise.withResolvers<boolean>()
    invoke.mockReturnValueOnce(pending.promise)
    const submitting = send.submit()
    await pause(0)
    setup.session.id.value = 2
    pending.resolve(false)
    expect(await submitting).toBe(false)
    expect(serial.persistSerial).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('提交前校验空白、连接状态、失败/忙碌和发送中', async () => {
    const { send, input, session } = setupSend()
    input.value = ' '
    expect(await send.submit()).toBe(false)
    input.value = 'AT'
    session.id.value = 0
    expect(await send.submit()).toBe(false)
    session.id.value = 1
    session.busy.value = true
    expect(await send.submit()).toBe(false)
    session.busy.value = false
    session.failed.value = true
    expect(await send.submit()).toBe(false)
    session.failed.value = false
    send.sending.value = true
    expect(await send.submit()).toBe(false)
  })

  it('直接输入串行排队，限制队列并丢弃断线后的旧按键', async () => {
    const { send, input, session, viewport, invoke, report } = setupSend()
    void input
    const pending = Promise.withResolvers<boolean>()
    invoke.mockReturnValue(pending.promise)
    viewport.offset.value = 5
    send.direct('a')
    send.direct('b')
    expect(invoke).not.toHaveBeenCalled()
    session.id.value = 2
    pending.resolve(false)
    await send.outgoing
    expect(viewport.clearSelection).toHaveBeenCalledTimes(2)
    expect(invoke).not.toHaveBeenCalled()

    // 超过 32 条排队限制后提示并拒绝新输入。
    session.id.value = 2
    viewport.offset.value = 0
    const many = Promise.withResolvers<boolean>()
    invoke.mockReturnValue(many.promise)
    invoke.mockClear()
    for (let i = 0; i < 33; i++) send.direct('x')
    expect(report).toHaveBeenCalledWith('输入过长或发送队列已满')
    many.resolve(false)
    await send.outgoing
    expect(invoke).toHaveBeenCalledTimes(32)

    // 超长文本和空文本不入队；断线、失败或忙碌状态直接忽略。
    invoke.mockClear()
    report.mockClear()
    send.direct('x'.repeat(16385))
    expect(report).toHaveBeenCalledWith('输入过长或发送队列已满')
    send.direct('')
    session.failed.value = true
    send.direct('x')
    session.failed.value = false
    session.busy.value = true
    send.direct('x')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('直接按键复制选区、Esc 清除选区，提交忽略组合输入', async () => {
    const { send, viewport, runtime, invoke, report } = setupSend()
    runtime.testing = false
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    viewport.selection.active = true
    viewport.selection.value = '复制文本'
    const prevented = vi.fn()
    send.keydown({ ctrlKey: true, key: 'C', preventDefault: prevented })
    expect(prevented).toHaveBeenCalled()
    expect(writeText).toHaveBeenCalledWith('复制文本')
    expect(invoke).not.toHaveBeenCalled()

    const escape = vi.fn()
    send.keydown({ key: 'Escape', preventDefault: escape })
    expect(escape).toHaveBeenCalled()
    expect(viewport.clearSelection).toHaveBeenCalled()

    // 组合中的提交不发送也不清空输入框。
    const target = { value: '中文' }
    send.commit({ isComposing: true, target })
    expect(target.value).toBe('中文')
    expect(invoke).not.toHaveBeenCalled()
    send.commit({ target })
    expect(target.value).toBe('')
    await send.outgoing
    expect(invoke).toHaveBeenCalledWith('session_send', {
      id: 1,
      direct: true,
      text: '中文'
    })
    expect(report).not.toHaveBeenCalled()
  })

  it('预设点击与循环发送在未连接时只填草稿，修改选项停止循环', async () => {
    vi.useFakeTimers()
    const setup = setupSend({ session: { id: ref(0) } })
    const { send, serial, input, runtime } = setup
    send.presetClick({ command: 'AT', hexMode: true, appendNewline: false, appendCrc: true })
    expect(input.value).toBe('AT')
    expect(serial.hex.value).toBe(true)
    expect(serial.newline.value).toBe(false)
    expect(serial.crcEnabled.value).toBe(true)

    // 已连接时启动循环，返回成功后等待延迟再发下一条；修改选项会停止并清理定时器。
    setup.session.id.value = 1
    serial.hex.value = false
    serial.newline.value = true
    serial.crcEnabled.value = false
    setup.invoke.mockResolvedValue(true)
    runtime.testing = true
    const command = { id: 7, command: 'AT', delay: 100 }
    send.repeat(command)
    expect(send.repeating.value).toBe('7')
    await vi.advanceTimersByTimeAsync(0)
    expect(setup.invoke).toHaveBeenCalledTimes(1)
    serial.hex.value = true
    await nextTick()
    expect(send.repeating.value).toBe('')
    await vi.advanceTimersByTimeAsync(500)
    expect(setup.invoke).toHaveBeenCalledTimes(1)

    // resetProtocolState 清空输入、历史、弹层和预设分组。
    input.value = '旧值'
    send.inputHistory.value = ['旧值']
    send.historyOpen.value = true
    send.selectedGroup.value = 'g'
    send.resetProtocolState()
    expect(input.value).toBe('')
    expect(send.inputHistory.value).toEqual([])
    expect(send.historyOpen.value).toBe(false)
    expect(send.selectedGroup.value).toBeNull()

    // 未连接/忙碌/空命令不会启动循环；运行中再次点击则停止。
    serial.hex.value = false
    await nextTick()
    send.repeat(command)
    expect(send.repeating.value).toBe('7')
    await vi.advanceTimersByTimeAsync(0)
    send.repeat(command)
    expect(send.repeating.value).toBe('')
    send.dispose()
  })
})

function setupConnection(overrides = {}) {
  const props = reactive({
    defaultHistory: 1000,
    occupied: false,
    remarks: {},
    showBottom: false,
    alignedBottomHeight: null,
    ...overrides.props
  })
  const preferences = ref({
    enableLogStorage: true,
    maxDisplayText: 10000,
    exportTimeRange: 24,
    supportedBaudRates: [9600]
  })
  const session = {
    kind: ref('loop'),
    name: ref(''),
    host: ref('127.0.0.1'),
    telnetEncoding: ref('utf8'),
    port: ref(23),
    networkLog: ref(false),
    record: ref(false),
    id: ref(0),
    busy: ref(false),
    closing: ref(false),
    error: ref(''),
    failed: ref(false),
    history: ref(1000),
    credential: ref('once'),
    user: ref(''),
    useKey: ref(false),
    password: ref(''),
    pin: ref(''),
    ports: ref([]),
    devices: ref([]),
    currentDevice: computed(() => undefined),
    visibleDevices: ref([]),
    serialPath: computed(() =>
      session.kind.value === 'serial' ? session.name.value : null
    ),
    phase: ref('idle'),
    portRemark: ref('备注'),
    dispose: vi.fn(),
    ...overrides.session
  }
  const serial = {
    baud: ref(9600),
    params: ref({ dataBits: 8, stopBits: 1, parity: 'none' }),
    packetTimeout: ref(50),
    configError: ref(''),
    configuring: ref(false),
    hex: ref(false),
    newline: ref(true),
    crcEnabled: ref(false),
    interactive: ref(false),
    wrap: ref(true),
    numbered: ref(true),
    logMode: ref(false),
    configLocked: ref(false),
    persistSerial: vi.fn(),
    resetProtocolState: vi.fn(),
    setSerial: vi.fn(),
    journalOptions: vi.fn(() => ({ enabled: true, remark: '备注' })),
    ...overrides.serial
  }
  const journal = {
    journalView: ref(null),
    logging: ref(false),
    follow: ref(true),
    archived: ref(0),
    filter: ref(false),
    syntaxRules: ref([]),
    journalOptions: vi.fn(() => ({ enabled: true, remark: '备注' })),
    forget: vi.fn(),
    resetProtocolState: vi.fn(),
    ...overrides.journal
  }
  const viewport = {
    fit: vi.fn().mockResolvedValue(undefined),
    view: vi.fn().mockResolvedValue(undefined),
    resetView: vi.fn(),
    resetCounters: vi.fn(),
    resetProtocolState: vi.fn(),
    stopPolling: vi.fn(),
    invalidate: vi.fn(),
    poll: vi.fn(),
    metrics: { cols: 80, rows: 24 },
    mode: { appCursor: true, bracketed: true },
    ...overrides.viewport
  }
  const send = {
    stopLoop: vi.fn(),
    resetProtocolState: vi.fn(),
    ...overrides.send
  }
  const font = {
    fontSize: ref(14),
    fontFamily: ref('default'),
    resetProtocolState: vi.fn(),
    ...overrides.font
  }
  const bottom = { panelHeight: ref(250) }
  const find = { closeFind: vi.fn() }
  const input = ref('旧输入')
  const profiles = ref({ edit: vi.fn() })
  const invoke = vi.fn().mockResolvedValue(42)
  const report = vi.fn()
  const runtime = { testing: false, ...overrides.runtime }
  const emit = vi.fn()
  const connection = createTerminalConnection({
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
  })
  return {
    connection,
    props,
    preferences,
    session,
    serial,
    journal,
    viewport,
    send,
    font,
    bottom,
    find,
    input,
    profiles,
    invoke,
    report,
    runtime,
    emit
  }
}

describe('terminalConnection', () => {
  it('回收线程重复返回本次掉线错误时仍重试，耗尽只通知一次', async () => {
    vi.useFakeTimers()
    const event = vi.spyOn(notify, 'event')
    const { session, connection, invoke } = setupConnection()
    session.kind.value = 'tcp'
    session.id.value = 9
    connection.reconnectEnabled.value = true
    invoke.mockImplementation(async (command) => {
      if (command === 'session_close') throw 'offline'
      if (command === 'session_open') throw 'refused'
    })
    await connection.handleFailure(9, 'offline')
    await vi.runAllTimersAsync()
    expect(invoke.mock.calls.filter(([name]) => name === 'session_open')).toHaveLength(6)
    expect(event.mock.calls.map(([key]) => key)).toEqual(['retryFailed'])
    connection.dispose()
    event.mockRestore()
  })

  it('过期掉线无效，手动断开不触发意外断开或自动重连提醒', async () => {
    vi.useFakeTimers()
    const notice = vi.spyOn(notify, 'connection').mockResolvedValue(undefined)
    const { session, connection, invoke } = setupConnection()
    session.kind.value = 'tcp'
    session.id.value = 9
    connection.reconnectEnabled.value = true
    invoke.mockImplementation(async (command) => command === 'session_open' ? 10 : undefined)
    await connection.handleFailure(8, 'stale')
    expect(notice).not.toHaveBeenCalled()
    await connection.handleFailure(9, 'broken')
    expect(notice.mock.calls.map(([event]) => event)).toEqual(['disconnect'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(session.id.value).toBe(10)
    await connection.disconnect()
    expect(notice.mock.calls.map(([event]) => event)).toEqual(['disconnect', 'reconnect'])
    connection.dispose()
  })

  it('endpoint 覆盖串口、回环、Telnet、SSH 和未知协议', () => {
    const { connection, session, serial } = setupConnection()
    expect(connection.endpoint()).toEqual({ kind: 'loop' })
    session.kind.value = 'serial'
    session.name.value = '/dev/cu.x'
    serial.baud.value = 115200
    serial.params.value = { dataBits: 7 }
    serial.packetTimeout.value = 80
    expect(connection.endpoint()).toEqual({
      kind: 'serial',
      name: '/dev/cu.x',
      baud: 115200,
      dataBits: 7,
      packetTimeout: 80
    })
    session.kind.value = 'telnet'
    session.telnetEncoding.value = 'gbk'
    expect(connection.endpoint()).toEqual({
      kind: 'telnet',
      host: '127.0.0.1',
      port: 23,
      encoding: 'gbk'
    })
    session.kind.value = 'ssh'
    session.user.value = 'u'
    session.pin.value = 'p'
    session.useKey.value = true
    expect(connection.endpoint()).toEqual({
      kind: 'ssh',
      host: '127.0.0.1',
      port: 23,
      user: 'u',
      pin: 'p',
      useKey: true
    })
    session.kind.value = 'tcp'
    expect(connection.endpoint()).toEqual({ kind: 'tcp', host: '127.0.0.1', port: 23 })
    expect(defaultPort('ssh')).toBe(22)
  })

  it('连接建立后更新归档、视图与日志，并识别离线/占用串口', async () => {
    const { connection, session, journal, viewport, invoke, emit, serial } = setupConnection()
    session.kind.value = 'serial'
    await expect(connection.connect()).rejects.toThrow('请先选择串口')
    session.name.value = '/dev/cu.x'
    session.currentDevice = computed(() => undefined)
    session.devices.value = []
    vi.stubGlobal('window', {
      __TAURI__: {
        core: {
          invoke: vi.fn().mockResolvedValue({ aliases: {}, devices: [] })
        }
      }
    })
    invoke.mockImplementation(async (command: string) => {
      if (command === 'session_open') return 42
      return undefined
    })
    await expect(connection.connect()).rejects.toThrow('已离线')
    // 隐藏测试模式允许离线串口，以 loop 传输层替代。
    const runtimeSetup = setupConnection({ runtime: { testing: true } })
    runtimeSetup.session.kind.value = 'serial'
    runtimeSetup.session.name.value = '/dev/cu.x'
    runtimeSetup.session.currentDevice = computed(() => undefined)
    runtimeSetup.invoke.mockResolvedValue(42)
    await runtimeSetup.connection.connect(true)
    expect(runtimeSetup.invoke).toHaveBeenCalledWith(
      'session_open',
      expect.objectContaining({
        manual: true,
        endpoint: { kind: 'loop' },
        history: 1000
      })
    )
    expect(runtimeSetup.session.id.value).toBe(42)
    expect(runtimeSetup.journal.logging.value).toBe(true)
    expect(runtimeSetup.viewport.resetView).toHaveBeenCalled()

    // 占用串口拒绝连接。
    const occupied = setupConnection({ props: { occupied: true } })
    occupied.session.kind.value = 'serial'
    occupied.session.name.value = '/dev/cu.x'
    occupied.session.currentDevice = computed(() => ({ path: '/dev/cu.x' }))
    await expect(occupied.connection.connect()).rejects.toThrow('已在其他标签使用')

    // 正常回环连接参数与状态重置。
    const loop = setupConnection()
    loop.session.kind.value = 'loop'
    loop.invoke.mockResolvedValue(77)
    await loop.connection.connect()
    expect(loop.invoke).toHaveBeenCalledWith('session_open', {
      manual: false,
      endpoint: { kind: 'loop' },
      history: 1000,
      maxDisplayText: 10000,
      record: false,
      size: [80, 24],
      journal: null
    })
    expect(loop.session.id.value).toBe(77)
    expect(loop.journal.logging.value).toBe(false)
    expect(loop.journal.follow.value).toBe(true)
    expect(loop.viewport.mode).toEqual({ appCursor: false, bracketed: false })
    expect(loop.viewport.resetCounters).toHaveBeenCalled()
    expect(loop.serial.persistSerial).toHaveBeenCalled()
    expect(loop.journal.forget).toHaveBeenCalled()
    expect(loop.emit).not.toHaveBeenCalledWith('sent', expect.anything())

    // 网络日志模式附带 interactive/remark 覆盖。
    const telnet = setupConnection()
    telnet.session.kind.value = 'telnet'
    telnet.session.networkLog.value = true
    telnet.invoke.mockResolvedValue(88)
    await telnet.connection.connect()
    expect(telnet.invoke.mock.calls[0][1].journal).toEqual({
      enabled: true,
      remark: '',
      interactive: true
    })
    expect(telnet.journal.logging.value).toBe(true)

    // 连接期间窗口尺寸变化时补发 resize；不活跃日志模式补发 wrap。
    const resized = setupConnection()
    resized.invoke.mockImplementation(async (command: string) => {
      if (command === 'session_open') {
        resized.viewport.metrics.cols = 100
        resized.viewport.metrics.rows = 30
        return 91
      }
      return undefined
    })
    resized.serial.wrap.value = false
    await resized.connection.connect()
    expect(resized.viewport.view).toHaveBeenNthCalledWith(1, 'resize')
    expect(resized.viewport.view).toHaveBeenNthCalledWith(2, 'wrap', 0)

    // SSH 连接只把密码用于握手并不落盘。
    const ssh = setupConnection()
    ssh.session.kind.value = 'ssh'
    ssh.session.password.value = 'pw'
    ssh.session.credential.value = 'always'
    ssh.invoke.mockResolvedValue(99)
    await ssh.connection.connect(true)
    expect(ssh.invoke.mock.calls[0][1].endpoint).toMatchObject({
      kind: 'ssh',
      password: 'pw',
      credential: 'always'
    })
    expect(ssh.session.credential.value).toBe('once')
    expect(ssh.session.password.value).toBe('')
    void connection
    void session
    void journal
    void viewport
    void emit
    void serial
  })

  it('断开、关闭与失败路径维护归档和清理，旧会话关闭请求不生效', async () => {
    const { connection, session, journal, viewport, send, find, serial, invoke, report } =
      setupConnection()
    session.id.value = 5
    journal.logging.value = false
    const pending = Promise.withResolvers<void>()
    invoke.mockReturnValueOnce(pending.promise)
    const closing = connection.disconnect()
    expect(session.closing.value).toBe(true)
    expect(find.closeFind).toHaveBeenCalledWith(false)
    expect(viewport.stopPolling).toHaveBeenCalled()
    expect(send.stopLoop).toHaveBeenCalled()
    expect(viewport.invalidate).toHaveBeenCalled()
    expect(serial.persistSerial).toHaveBeenCalled()
    pending.resolve()
    await closing
    expect(session.id.value).toBe(0)
    expect(session.closing.value).toBe(false)
    expect(journal.archived.value).toBe(5)
    expect(journal.forget).toHaveBeenCalled()

    // 未连接断开只清理最近记录和定时器，不请求 session_close 或归档。
    session.id.value = 0
    journal.archived.value = 0
    journal.forget.mockClear()
    invoke.mockClear()
    await connection.disconnect()
    expect(viewport.stopPolling).toHaveBeenCalledTimes(2)
    expect(invoke).not.toHaveBeenCalled()
    expect(journal.forget).not.toHaveBeenCalled()

    // 关闭标签校验会话 ID 与忙碌状态；错误上报但最终释放忙碌。
    expect(await connection.closeSession(0)).toBe(false)
    session.id.value = 5
    expect(await connection.closeSession(6)).toBe(false)
    session.busy.value = true
    expect(await connection.closeSession(5)).toBe(false)
    session.busy.value = false
    invoke.mockRejectedValueOnce(new Error('关闭失败'))
    expect(await connection.closeSession(5)).toBe(false)
    expect(report).toHaveBeenCalledWith(expect.any(Error))
    expect(session.busy.value).toBe(false)

    // 失败只处理当前会话；标记 failed 并断开，错误详情上报。
    const failure = setupConnection()
    failure.session.id.value = 9
    failure.invoke.mockRejectedValueOnce(new Error('通道关闭'))
    await failure.connection.handleFailure(8, 'stale')
    expect(failure.report).not.toHaveBeenCalled()
    await failure.connection.handleFailure(9, 'broken')
    expect(failure.report.mock.calls[0][0]).toBe('broken')
    expect(failure.session.failed.value).toBe(true)
    expect(failure.session.busy.value).toBe(false)
    expect(failure.session.id.value).toBe(0)
    await Promise.resolve()

    // toggle 连接失败记录 failed；再次 toggle 则正常断开并 poll。
    const toggle = setupConnection()
    toggle.session.kind.value = 'loop'
    toggle.invoke.mockRejectedValueOnce(new Error('握手失败'))
    await toggle.connection.toggle()
    expect(toggle.session.failed.value).toBe(true)
    expect(toggle.report).toHaveBeenCalledWith(expect.any(Error))
    expect(toggle.viewport.poll).toHaveBeenCalled()
    toggle.invoke.mockResolvedValueOnce(undefined)
    toggle.session.id.value = 3
    toggle.session.failed.value = false
    await toggle.connection.toggle()
    expect(toggle.session.id.value).toBe(0)
    expect(toggle.viewport.poll).toHaveBeenCalled()
    toggle.session.busy.value = true
    await toggle.connection.toggle()
    expect(toggle.viewport.poll).toHaveBeenCalledTimes(2)
  })

  it('协议切换、加载、离线恢复与快照保持字段兼容', async () => {
    const { connection, session, serial, journal, font, bottom, input, profiles, emit, invoke } =
      setupConnection()
    session.id.value = 1
    session.password.value = 'pw'
    session.pin.value = 'pin'
    session.kind.value = 'serial'
    session.visibleDevices.value = [{ path: '/dev/cu.only' }]
    connection.protocolChanged()
    expect(emit).toHaveBeenCalledWith('label', '')
    expect(serial.resetProtocolState).toHaveBeenCalled()
    expect(journal.resetProtocolState).toHaveBeenCalled()
    expect(font.resetProtocolState).toHaveBeenCalled()
    expect(serial.setSerial).toHaveBeenCalled()
    expect(session.name.value).toBe('/dev/cu.only')
    expect(session.password.value).toBe('')
    expect(session.pin.value).toBe('')

    session.kind.value = 'ssh'
    session.port.value = 9999
    connection.protocolChanged()
    expect(session.port.value).toBe(22)
    session.kind.value = 'telnet'
    connection.protocolChanged()
    expect(session.port.value).toBe(23)

    // load 恢复协议默认值和默认端口，resetProtocol 清理所有子模块。
    serial.setSerial.mockClear()
    session.kind.value = 'loop'
    connection.load({ kind: 'telnet', host: 'example.test', port: 2323, encoding: 'gbk' }, 500)
    expect(session.credential.value).toBe('once')
    expect(session.history.value).toBe(500)
    expect(session.password.value).toBe('')
    expect(session.telnetEncoding.value).toBe('gbk')
    expect(session.host.value).toBe('example.test')
    expect(session.port.value).toBe(2323)
    expect(serial.setSerial).not.toHaveBeenCalled()

    connection.load({ kind: 'serial', name: '/dev/cu.x', encoding: 'gbk' })
    expect(serial.setSerial).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'serial', name: '/dev/cu.x' })
    )
    expect(invoke).not.toHaveBeenCalled()

    // snapshot / restoreOffline 仅操作表单与高度，不发起连接。
    session.id.value = 1
    session.history.value = 3000
    font.fontSize.value = 18
    font.fontFamily.value = 'x'
    serial.interactive.value = true
    serial.numbered.value = false
    serial.wrap.value = false
    bottom.panelHeight.value = 222
    expect(connection.snapshot()).toEqual({
      endpoint: connection.endpoint(),
      history: 3000,
      fontSize: 18,
      fontFamily: 'x',
      interactive: true,
      numbered: false,
      wrap: false,
      bottomHeight: 222
    })
    session.id.value = 1
    connection.restoreOffline({ endpoint: { kind: 'loop' }, history: 10 })
    expect(session.kind.value).toBe('serial')
    session.id.value = 0
    connection.restoreOffline({
      endpoint: { kind: 'loop' },
      history: 10,
      fontSize: 20,
      fontFamily: 'Family',
      interactive: false,
      numbered: null,
      wrap: false,
      bottomHeight: 4000
    })
    expect(font.fontSize.value).toBe(20)
    expect(font.fontFamily.value).toBe('Family')
    expect(serial.interactive.value).toBe(false)
    expect(serial.wrap.value).toBe(false)
    expect(bottom.panelHeight.value).toBe(3000)

    // openProfile：编辑时调起编辑，否则清空输入并对非 SSH 发起连接。
    profiles.value.edit = vi.fn()
    connection.openProfile({ endpoint: { kind: 'loop' }, history: 1000, label: 'L' }, true)
    expect(input.value).toBe('')
    expect(profiles.value.edit).toHaveBeenCalledWith('L')
    session.id.value = 1
    connection.openProfile({ endpoint: { kind: 'loop' }, history: 1000, label: 'L' }, false)
    expect(profiles.value.edit).toHaveBeenCalledTimes(1)

    // 旧最近记录响应在会话切换后丢弃，当前响应才打开面板。
    const pending = Promise.withResolvers<number[]>()
    session.id.value = 3
    invoke.mockReturnValueOnce(pending.promise)
    const recent = connection.inspectRecent()
    session.id.value = 4
    pending.resolve([65, 66])
    await recent
    expect(connection.recentOpen.value).toBe(false)
    invoke.mockResolvedValueOnce([0x41, 0x42])
    await connection.inspectRecent()
    expect(Array.from(connection.recentBytes.value)).toEqual([65, 66])
    expect(connection.recentText.value).toBe('41 42')
    connection.recentEncoding.value = 'utf8'
    expect(connection.recentText.value).toBe('AB')
    expect(connection.recentOpen.value).toBe(true)

    // applyProfile 先更新标签再加载配置。
    emit.mockClear()
    connection.applyProfile({ kind: 'loop' }, 20, '新标签')
    expect(emit).toHaveBeenCalledWith('label', '新标签')
    expect(session.history.value).toBe(20)
    connection.dispose()
  })
})

function setupViewport(overrides = {}) {
  const props = reactive({ active: true, showBottom: false, alignedBottomHeight: null })
  const session = {
    kind: ref('loop'),
    id: ref(1),
    busy: ref(false),
    failed: ref(false),
    ...overrides.session
  }
  const font = {
    fontSize: ref(14),
    fontFamily: ref('default'),
    ...overrides.font
  }
  const serial = { logMode: ref(false), ...overrides.serial }
  const journal = { syntaxRules: ref([]), journalView: ref(null), ...overrides.journal }
  const mode = { appCursor: false, bracketed: false }
  const runtime = { testing: true, ...overrides.runtime }
  const invoke = vi.fn()
  const report = vi.fn()
  const closeFind = vi.fn()
  const handleFailure = vi.fn().mockResolvedValue(undefined)
  const focusState = { restoringFromFind: false }
  const viewport = createTerminalViewport({
    props,
    invoke,
    report,
    runtime,
    session,
    font,
    serial,
    journal,
    mode,
    focusState,
    closeFind,
    handleFailure
  })
  return {
    viewport,
    props,
    session,
    font,
    serial,
    journal,
    mode,
    runtime,
    invoke,
    report,
    closeFind,
    handleFailure,
    focusState
  }
}

function fakeCanvas() {
  const ctx = {
    canvas: null as { width: number; height: number } | null,
    font: '',
    fillStyle: '',
    textBaseline: '',
    globalAlpha: 1,
    setTransform: vi.fn(),
    measureText: vi.fn(() => ({ width: 9 })),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    getImageData: vi.fn()
  }
  const canvas = {
    clientWidth: 800,
    clientHeight: 600,
    width: 0,
    height: 0,
    style: {},
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0 })),
    setPointerCapture: vi.fn(),
    focus: vi.fn()
  }
  ctx.canvas = canvas
  return { canvas, ctx }
}

describe('terminalViewport', () => {
  it('清空成功才提醒，旧会话晚到和失败均不重置当前视图', async () => {
    const { viewport, session, invoke, report, closeFind } = setupViewport()
    const notice = vi.spyOn(notify, 'cleared').mockResolvedValue(undefined)
    try {
      await viewport.clear()
      expect(invoke).toHaveBeenCalledWith('session_view', expect.objectContaining({ action: 'clear', id: 1 }))
      expect(notice).toHaveBeenCalledWith('loop')
      invoke.mockRejectedValueOnce(Error('清空失败'))
      await viewport.clear()
      expect(report).toHaveBeenCalledOnce()
      invoke.mockImplementationOnce(() => { session.id.value = 2 })
      await viewport.clear()
      expect(closeFind).toHaveBeenCalledOnce()
      expect(notice).toHaveBeenCalledOnce()
      session.id.value = 0
      await viewport.clear()
      expect(notice).toHaveBeenCalledTimes(2)
      expect(invoke).toHaveBeenCalledTimes(3)
    } finally {
      notice.mockRestore()
    }
  })

  it('按窗口尺寸和字号计算网格，隐藏或后台时退化为 1 像素画布', async () => {
    vi.stubGlobal('window', { devicePixelRatio: 2 })
    const { viewport, invoke, props, session, serial } = setupViewport()
    const { canvas } = fakeCanvas()
    viewport.canvas.value = canvas
    await viewport.fit()
    expect(canvas.width).toBe(1600)
    expect(canvas.height).toBe(1200)
    expect(viewport.metrics).toEqual({
      cols: 86,
      rows: 28,
      cell: 9,
      height: 20,
      padding: 12
    })
    expect(invoke).toHaveBeenCalledWith('session_view', {
      id: 1,
      action: 'resize',
      delta: 0,
      cols: 86,
      rows: 28
    })

    // 日志模式或断开且没有接收数据时释放高分屏像素缓冲，但仍重算字宽/网格。
    serial.logMode.value = true
    invoke.mockClear()
    await viewport.fit()
    expect(canvas.width).toBe(1)
    expect(canvas.height).toBe(1)
    expect(invoke).toHaveBeenCalledWith('session_view', expect.objectContaining({ action: 'resize' }))
    serial.logMode.value = false
    session.id.value = 0
    canvas.width = 100
    invoke.mockClear()
    await viewport.fit(false)
    expect(canvas.width).toBe(1)
    expect(invoke).not.toHaveBeenCalled()

    // 非激活且非连接时不重排。
    props.active = false
    canvas.width = 10
    expect(viewport.fit(false)).toBeUndefined()
    expect(canvas.width).toBe(10)

    // 视图动作先清选区；无会话不请求。
    session.id.value = 0
    invoke.mockClear()
    await viewport.view('scroll', 5)
    expect(viewport.selection.active).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
    session.id.value = 1
    await viewport.view('scroll', 5)
    expect(invoke).toHaveBeenCalledWith('session_view', {
      id: 1,
      action: 'scroll',
      delta: 5,
      cols: 86,
      rows: 28
    })
    viewport.dispose()
  })

  it('绘制帧更新计数与模式，日志帧只追加不绘制，错误交给失败处理', async () => {
    const { viewport, invoke, handleFailure, journal, closeFind } = setupViewport({
      serial: { logMode: ref(true) }
    })
    const { canvas } = fakeCanvas()
    viewport.canvas.value = canvas
    const log = { append: vi.fn(), reset: vi.fn() }
    journal.journalView.value = log
    invoke.mockResolvedValueOnce({
      revision: 5,
      rx: 2,
      tx: 3,
      offset: 4,
      app_cursor: true,
      bracketed: true,
      lines: [{ seq: 11 }, { seq: 12 }],
      oldest: true
    })
    const first = await viewport.draw(false)
    expect(first.lines.length).toBe(2)
    expect(log.append).toHaveBeenCalledWith([{ seq: 11 }, { seq: 12 }], true)
    expect(viewport.rx.value).toBe(2)
    expect(viewport.tx.value).toBe(3)
    expect(viewport.offset.value).toBe(4)
    expect(viewport.mode.appCursor).toBe(true)
    expect(viewport.mode.bracketed).toBe(true)
    expect(invoke).toHaveBeenCalledWith('session_frame', {
      id: 1,
      seen: 0,
      wait: false,
      after: 0
    })
    expect(canvas.getContext).not.toHaveBeenCalled()

    invoke.mockResolvedValueOnce({
      revision: 6,
      rx: 2,
      tx: 3,
      offset: 4,
      lines: [{ seq: 13 }],
      oldest: false
    })
    await viewport.draw(false)
    expect(invoke).toHaveBeenLastCalledWith('session_frame', {
      id: 1,
      seen: 5,
      wait: false,
      after: 12
    })

    const failed = { error: 'broken', revision: 7, rx: 2, tx: 3, offset: 4 }
    invoke.mockResolvedValueOnce(failed)
    expect(await viewport.draw(false)).toBe(failed)
    expect(handleFailure).toHaveBeenCalledWith(1, 'broken', false)

    // 等待旧帧期间切换会话或 epoch 失效：忽略响应。
    const pending = Promise.withResolvers<Record<string, unknown>>()
    invoke.mockReturnValueOnce(pending.promise)
    const drawing = viewport.draw(false)
    await Promise.resolve()
    const stale = { revision: 8, rx: 99, tx: 99, offset: 99, x: -1, y: -1, spans: [], text: '' }
    viewport.resetView()
    pending.resolve(stale)
    expect(await drawing).toBeUndefined()
    expect(viewport.rx.value).toBe(2)
    expect(viewport.offset.value).toBe(4)
    expect(closeFind).toHaveBeenCalledWith(false)
    viewport.dispose()
  })

  it('鼠标拖选按帧网格定位、复制并清理选区', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    const { viewport, invoke, report } = setupViewport()
    const { canvas, ctx } = fakeCanvas()
    viewport.canvas.value = canvas
    await viewport.fit()
    const frame = {
      revision: 1,
      rx: 0,
      tx: 0,
      offset: 0,
      x: -1,
      y: -1,
      size: [80, 24],
      spans: [0, 0, 1, 1, 2, 0, 1],
      text: 'A',
      hits: []
    }
    invoke.mockResolvedValueOnce(frame)
    await viewport.draw(false)
    expect(ctx.fillRect).toHaveBeenCalled()
    const down = {
      button: 0,
      clientX: 13,
      clientY: 13,
      pointerId: 1,
      isTrusted: true
    }
    viewport.startSelection(down)
    expect(viewport.selection.active).toBe(true)
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1)
    const move = {
      pointerId: 1,
      clientX: 40,
      clientY: 13
    }
    viewport.selectCells(move, true)
    expect(viewport.selection.value).toBe('A')
    expect(viewport.selection.drag?.pointer).toBeNull()
    const copied = { preventDefault: vi.fn(), clipboardData: { setData: vi.fn() } }
    viewport.copyCells(copied)
    expect(copied.preventDefault).toHaveBeenCalled()
    expect(copied.clipboardData.setData).toHaveBeenCalledWith('text/plain', 'A')
    viewport.clearSelection()
    expect(viewport.selection.active).toBe(false)

    // 点击同一起点结束拖选等同取消选区；非左键不启动拖选。
    invoke.mockResolvedValueOnce(frame)
    await viewport.draw(false)
    viewport.startSelection(down)
    viewport.selectCells({ pointerId: 1, clientX: 13, clientY: 13 }, true)
    expect(viewport.selection.active).toBe(false)
    viewport.startSelection({ ...down, button: 2 })
    expect(viewport.selection.active).toBe(false)

    // report 仅用于异常帧处理失败时上报。
    expect(report).not.toHaveBeenCalled()
    viewport.dispose()
  })

  it('切换日志模式重置视图，poll 按帧调度并在 dispose 清理定时器与观察器', async () => {
    vi.useFakeTimers()
    const { viewport, invoke, serial, runtime, props } = setupViewport({ runtime: { testing: false } })
    const { canvas } = fakeCanvas()
    viewport.canvas.value = canvas
    await viewport.fit()
    invoke.mockResolvedValue({
      revision: 1,
      rx: 0,
      tx: 0,
      offset: 0,
      x: -1,
      y: -1,
      spans: [],
      text: ''
    })
    await viewport.poll()
    const calls = invoke.mock.calls.length
    expect(calls).toBeGreaterThan(0)
    viewport.dispose()
    await vi.advanceTimersByTimeAsync(200)
    expect(invoke.mock.calls.length).toBe(calls)

    // 日志模式切换异步 fit/poll；测试模式跳过重排。
    runtime.testing = true
    serial.logMode.value = true
    await nextTick()
    await nextTick()
    expect(viewport.selection.active).toBe(false)
    props.active = false
    serial.logMode.value = false
    await nextTick()
    await nextTick()

    // 观察器与 rAF 由 mount 注入，dispose 负责断开并取消。
    const observer = { observe: vi.fn(), disconnect: vi.fn() }
    class FakeResizeObserver {
      constructor() {}
      observe = observer.observe
      disconnect = observer.disconnect
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const mounted = setupViewport()
    const { canvas: canvas2 } = fakeCanvas()
    mounted.viewport.canvas.value = canvas2
    mounted.viewport.mount()
    expect(observer.observe).toHaveBeenCalledWith(canvas2)
    mounted.viewport.dispose()
    expect(observer.disconnect).toHaveBeenCalled()
  })
})

describe('terminalBottom observers', () => {
  it('mount 观察根与直接子项，Mutation 与 Resize 变化合并量高，dispose 断开并清计时器', () => {
    vi.useFakeTimers()
    const emit = vi.fn()
    const props = reactive({ showBottom: true, alignedBottomHeight: null })
    const bottom = createTerminalBottom({ props, emit })
    const root = {
      clientHeight: 500,
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ bottom: 500 })
    }
    const childA = {}
    const bottomEl = {
      style: {},
      children: [childA],
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ height: 150 })
    }
    bottom.root.value = root
    bottom.bottomEl.value = bottomEl

    const resizeCallbacks: (() => void)[] = []
    const mutationCallbacks: (() => void)[] = []
    const resizeInstances: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] =
      []
    const mutationInstances: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] =
      []
    class FakeResizeObserver {
      observe = vi.fn()
      disconnect = vi.fn()
      constructor(callback: () => void) {
        resizeCallbacks.push(callback)
        resizeInstances.push(this)
      }
    }
    class FakeMutationObserver {
      observe = vi.fn()
      disconnect = vi.fn()
      constructor(callback: () => void) {
        mutationCallbacks.push(callback)
        mutationInstances.push(this)
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    vi.stubGlobal('MutationObserver', FakeMutationObserver)
    bottom.mount()
    expect(resizeInstances[0].observe).toHaveBeenCalledWith(root)
    expect(resizeInstances[0].observe).toHaveBeenCalledWith(bottomEl)
    expect(resizeInstances[0].observe).toHaveBeenCalledWith(childA)
    expect(mutationInstances[0].observe).toHaveBeenCalledWith(bottomEl, {
      childList: true,
      subtree: true,
      characterData: true
    })

    resizeCallbacks[0]()
    mutationCallbacks[0]()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    vi.runAllTimers()
    expect(bottom.naturalHeight.value).toBe(150)
    bottom.dispose()
    expect(resizeInstances[0].disconnect).toHaveBeenCalled()
    expect(mutationInstances[0].disconnect).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('terminalSmoke guards', () => {
  function setupSmoke(overrides = {}) {
    const runtime = { testing: false }
    const session = {
      kind: ref(overrides.kind ?? 'loop'),
      name: ref(overrides.name ?? ''),
      history: ref(3000),
      ports: ref([]),
      ...overrides.session
    }
    const serial = {
      hex: ref(false),
      newline: ref(true),
      crcEnabled: ref(false),
      baud: ref(9600),
      ...overrides.serial
    }
    const font = { fontSize: ref(14), fontFamily: ref('default'), ...overrides.font }
    const journal = { journalView: ref(null), logging: ref(false), ...overrides.journal }
    const viewport = {
      canvas: ref(null),
      keyboard: ref(null),
      rx: ref(0),
      tx: ref(0),
      metrics: { cols: 80, rows: 24, cell: 9, height: 20, padding: 12 },
      selection: { active: false, value: '', drag: null, clear: vi.fn() },
      fit: vi.fn().mockResolvedValue(undefined),
      draw: vi.fn().mockResolvedValue(null),
      view: vi.fn().mockResolvedValue(undefined),
      clearSelection: vi.fn(),
      ...overrides.viewport
    }
    const send = {
      send: vi.fn().mockResolvedValue(false),
      submit: vi.fn().mockResolvedValue(false),
      outgoing: Promise.resolve(),
      inputHistory: ref([]),
      sending: ref(false),
      hideHistory: vi.fn(),
      ...overrides.send
    }
    const find = {
      findOpen: ref(false),
      findInput: ref(null),
      hitCount: ref(0),
      searchQueue: Promise.resolve(),
      showFind: vi.fn(),
      ...overrides.find
    }
    const connection = {
      snapshot: vi.fn(() => ({ history: overrides.history ?? 3000 })),
      refresh: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      protocolChanged: vi.fn(),
      endpoint: vi.fn(() => ({ kind: 'loop' })),
      ...overrides.connection
    }
    const bottom = { root: ref(overrides.root ?? null) }
    const preferences = ref({ maxDisplayText: 10000 })
    const profiles = ref({ smoke: vi.fn().mockResolvedValue(undefined) })
    const invoke = vi.fn().mockResolvedValue({})
    const input = ref('')
    const smokeModule = createTerminalSmoke({
      session,
      serial,
      font,
      journal,
      viewport,
      send,
      find,
      connection,
      bottom,
      preferences,
      profiles,
      runtime,
      invoke,
      input
    })
    return {
      smokeModule,
      runtime,
      session,
      serial,
      font,
      journal,
      viewport,
      send,
      find,
      connection,
      bottom,
      preferences,
      profiles,
      invoke,
      input
    }
  }

  it('smoke 先启用测试模式并应用串口 fixture，配置或历史档位不符时停止', async () => {
    const first = setupSmoke()
    await expect(first.smokeModule.smoke()).rejects.toThrow('应用串口配置失败')
    expect(first.runtime.testing).toBe(true)
    expect(first.profiles.value.smoke).toHaveBeenCalled()

    const second = setupSmoke({ kind: 'serial', name: 'fixture', history: 1000 })
    await expect(second.smokeModule.smoke()).rejects.toThrow('新终端默认回滚行数不是 3,000')

    const third = setupSmoke({
      kind: 'serial',
      name: 'fixture',
      connection: { refresh: vi.fn().mockRejectedValue(new Error('刷新失败')) }
    })
    await expect(third.smokeModule.smoke()).rejects.toThrow('刷新失败')
  })

  it('smoke 在侧栏/筛选参数不同步或缺少预设按钮时失败，smokeJournal 同步检查按钮', async () => {
    const setup = setupSmoke({
      kind: 'serial',
      name: 'fixture',
      session: { ports: ref([{ path: 'only' }]) }
    })
    const documentStub = {
      querySelectorAll: vi.fn((selector: string) => {
        if (selector === '.serial-port-card') return [{}, {}]
        if (selector === '.param-row .param-item') return [{}, {}, {}, {}, {}]
        return []
      }),
      querySelector: vi.fn(() => null),
      documentElement: { getAttribute: vi.fn(), setAttribute: vi.fn(), removeAttribute: vi.fn() }
    }
    vi.stubGlobal('document', documentStub)
    await expect(setup.smokeModule.smoke()).rejects.toThrow('侧栏与串口列表不同步')
    expect(setup.smokeModule.smokeJournal).toBeTypeOf('function')
  })
})
