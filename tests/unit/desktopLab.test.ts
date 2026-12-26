import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createCapture,
  checkLogTemplate,
  createDashboardReader,
  metricPath,
  diagnosticSources,
  mergeTrace,
  metrics,
  confirmPaste,
  convert,
  createPlayback,
  createRunner,
  exportLab,
  filePlan,
  intervalMs,
  samples,
  summary
} from '../../native/desktop/ui/lab.js'
import { createMonitor } from '../../native/desktop/ui/labMonitor.js'
import { workspaceState } from '../../native/desktop/ui/workspaceState.js'
import {
  resolveWorkspaceShortcut,
  runShortcutCommand
} from '../../native/desktop/ui/workspaceShortcuts.js'
const one = { id: 1, key: 11, name: 'A', encoding: 'utf8' },
  two = { id: 2, key: 22, name: 'B', encoding: 'gbk' }
const steps = [{ send: 'AT' }]
const plans = [{ bytes: 2, delayMs: 0 }]
afterEach(() => vi.useRealTimers())

describe('日志诊断模板', () => {
  it('仪表盘切换会话和停止后丢弃晚到的结果，断开清空旧值并停止轮询', async () => {
    vi.useFakeTimers()
    const requests = []
    const update = vi.fn(),
      error = vi.fn()
    const invoke = vi.fn(
      (_, { request }) =>
        new Promise((resolve, reject) => requests.push({ request, resolve, reject }))
    )
    const reader = createDashboardReader(invoke, update, error)
    const a = reader.start('A', 'first')
    const b = reader.start('B', 'second')
    requests[1].resolve({ lines: 1 })
    await b
    requests[0].resolve({ lines: 99 })
    await a
    expect(update).toHaveBeenLastCalledWith({ lines: 1 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(requests).toHaveLength(3)
    expect(requests[2].request).toEqual({ action: 'dashboard', id: 'B', template: 'second' })
    requests[2].reject('已关闭')
    await vi.advanceTimersByTimeAsync(2000)
    expect(update).toHaveBeenLastCalledWith(null)
    expect(error).toHaveBeenCalledExactlyOnceWith('已关闭')
    expect(requests).toHaveLength(3)
    const c = reader.start('C', 'third')
    reader.stop()
    requests[3].reject('旧结果')
    await c
    expect(error).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('仪表盘曲线不补零，常量居中，极端读数坐标仍然有限', () => {
    expect(metricPath([3])).toBe('')
    expect(metricPath([0, 0])).toBe('M0.00 19.00 L200.00 19.00')
    expect(metricPath([-1e308, 1e308])).toBe('M0.00 34.00 L200.00 4.00')
  })
  it('保留设备行首并按会话隔离，默认模式沿用接收时间且不包含 TX', () => {
    const rows = [
      { id: 1, at: 0, text: '20 INFO a' },
      { id: 2, at: 1, text: '5 WARN b' },
      { id: 1, at: 2, text: 'secret', tx: true },
      { id: 1, at: 3, text: '30 INFO c' }
    ]
    expect(diagnosticSources(rows, true)).toEqual(['20 INFO a\n30 INFO c', '5 WARN b'])
    expect(diagnosticSources(rows, false)[1]).toBe('1970-01-01T00:00:00.001 5 WARN b')
    expect(() => diagnosticSources([rows[2]], true)).toThrow('请选择日志')
  })
  it('按 UTF-8 字节限长，原样交由 Rust 校验，失败不保存或导出', async () => {
    const invoke = vi.fn().mockRejectedValueOnce(Error('无效'))
    await expect(checkLogTemplate(invoke, '测'.repeat(22000))).rejects.toThrow('64 KiB')
    expect(invoke).not.toHaveBeenCalled()
    await expect(checkLogTemplate(invoke, '{}')).rejects.toThrow('无效')
    expect(invoke).toHaveBeenCalledExactlyOnceWith('lab_tool', {
      request: { action: 'checkLogTemplate', template: '{}' }
    })
  })
})

describe('调试台发送', () => {
  it('整组预检，任一目标编码失败都不会写入', async () => {
    const invoke = vi.fn(async (_, { request }) => {
      if (request.encoding === 'gbk') throw Error('无效编码')
      return plans
    })
    const runner = createRunner({ invoke, active: () => true, record: vi.fn() })
    await expect(runner.run([one, two], { steps, variables: 'x=1\n' })).rejects.toThrow('无效编码')
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['lab_tool', 'lab_tool'])
    expect(invoke.mock.calls[0][1].request.variables).toEqual(['x=1'])
    await expect(runner.run([], { steps })).rejects.toThrow()
    await expect(runner.run([one, one], { steps })).rejects.toThrow()
    await expect(runner.run([one], { steps, count: 0 })).rejects.toThrow()
  })
  it('并发会话独立判定，超时停止本机，统计逐步耗时并导出', async () => {
    const invoke = vi.fn(async (cmd, params) =>
      cmd === 'lab_tool' ? plans : params.id === 1 ? 'passed' : 'timeout'
    )
    const record = vi.fn()
    let time = 0
    const runner = createRunner({ invoke, active: () => true, record, now: () => (time += 10) })
    await runner.run([one, two], { steps, count: 2 })
    const rows = record.mock.calls.map(([r]) => r)
    expect(rows.map((r) => [r.id, r.status, r.iteration])).toEqual([
      [1, 'passed', 1],
      [2, 'timeout', 1],
      [1, 'passed', 2]
    ])
    expect(summary(rows)).toMatchObject({
      successRate: 66.67,
      timeoutRate: 33.33,
      total: 3,
      timeout: 1
    })
    expect(summary([]).averageMs).toBe(0)
    await exportLab(invoke, rows, true)
    expect(invoke).toHaveBeenLastCalledWith('lab_tool', {
      request: {
        action: 'export',
        format: 'json',
        incident: true,
        content: JSON.stringify(rows, null, 2)
      }
    })
  })
  it('文件按原始字节分包，延迟内取消或重连不发下一包', async () => {
    vi.useFakeTimers()
    const file = filePlan(new Uint8Array([1, 0, 255]), 2, 100)
    expect(file.at(1).data).toEqual([255])
    expect(() => filePlan(new Uint8Array(), 1, 1)).toThrow()
    expect(() => filePlan(new Uint8Array(65537), 1, 1)).toThrow()
    expect(() => filePlan(new Uint8Array(2), 0, 1)).toThrow()
    let online = true
    const invoke = vi.fn(async () => false),
      record = vi.fn()
    const runner = createRunner({ invoke, active: () => online, record })
    const a = runner.run([one], { file })
    await vi.advanceTimersByTimeAsync(0)
    await expect(runner.run([one], { file })).rejects.toThrow('先停止')
    runner.stop()
    await a
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'cancelled' }))
    const b = runner.run([one], { file })
    await vi.advanceTimersByTimeAsync(0)
    online = false
    await vi.advanceTimersByTimeAsync(100)
    await b
    expect(invoke.mock.calls).toEqual(Array(2).fill(['session_send', { id: 1, data: [1, 0] }]))
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'disconnected' }))
    expect(vi.getTimerCount()).toBe(0)
  })
  it('中止等待只取消本次会话，驱动异常不追加步骤', async () => {
    let finish
    const pending = new Promise((resolve) => {
      finish = resolve
    })
    const record = vi.fn()
    const invoke = vi.fn(async (cmd) => {
      if (cmd === 'lab_tool') return plans
      if (cmd === 'lab_step') return pending
    })
    const runner = createRunner({ invoke, active: () => true, record })
    const task = runner.run([one], { steps, count: 3 })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
    runner.stop()
    runner.stop()
    finish('passed')
    await task
    expect(invoke).toHaveBeenLastCalledWith('lab_feed', { id: 1, action: 'cancel' })
    expect(record).toHaveBeenCalledTimes(1)
    expect(record.mock.calls[0][0].status).toBe('cancelled')
    invoke.mockRejectedValueOnce(Error('busy'))
    await runner.run([one], { file: filePlan(new Uint8Array([1, 2]), 1, 0) })
    expect(record.mock.calls[1][0]).toMatchObject({ error: 'Error: busy', status: 'error' })
  })
})
describe('监视与日志', () => {
  const options = {
    keywords: ['ERROR'],
    before: 1,
    after: 1,
    save: true,
    auto: { match: 'ready', send: 'AT', delay: 300, count: 1 }
  }
  function fixture(batches) {
    vi.useFakeTimers()
    vi.setSystemTime(10000)
    const invoke = vi.fn(async (cmd, { action }) => {
      if (cmd === 'lab_tool') return plans
      if (action === 'poll') return batches.shift() || { rows: [] }
    })
    const api = {
      invoke,
      active: vi.fn(() => true),
      state: vi.fn(),
      archive: vi.fn(async () => {}),
      update: vi.fn(),
      alert: vi.fn(),
      report: vi.fn()
    }
    return { ...createMonitor(api), ...api }
  }
  it('仅接收行触发一次延迟应答，告警去重并保留指定前后文', async () => {
    const m = fixture([
      {
        rows: [
          { at: 10000, text: 'ERROR ready' },
          { at: 8000, text: 'old' },
          { at: 9900, text: 'before' }
        ]
      },
      { rows: [{ at: 10250, text: 'ERROR ready' }] },
      { rows: [{ at: 10500, text: 'ready' }] }
    ])
    await m.start([one], options)
    await vi.advanceTimersByTimeAsync(299)
    expect(m.invoke.mock.calls.some(([cmd]) => cmd === 'lab_step')).toBe(false)
    await vi.advanceTimersByTimeAsync(1300)
    expect(m.invoke.mock.calls.filter(([cmd]) => cmd === 'lab_step')).toHaveLength(1)
    expect(m.state).toHaveBeenLastCalledWith(true, 0)
    expect(m.alert).toHaveBeenCalledTimes(1)
    expect(m.archive.mock.calls[0][0].rows.map((r) => r.text)).toEqual([
      'before',
      'ERROR ready',
      'ERROR ready',
      'ready'
    ])
    m.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('多目标禁用自动回复，合并按时排序且不匹配本地回显', async () => {
    const m = fixture([
      { rows: [{ at: 5, text: 'ERROR ready', tx: true }] },
      { rows: [{ at: 4, text: 'B' }] }
    ])
    await expect(m.start([one, two], options)).rejects.toThrow('一个目标')
    await m.start([one, two], { ...options, auto: null })
    expect(m.update.mock.calls.at(-1)[0].map((r) => r.id)).toEqual([2, 1])
    expect(m.alert).not.toHaveBeenCalled()
    m.stop()
  })
  it('丢包停机、旧轮询晚到、断开和手动停止都不会误发', async () => {
    const m = fixture([{ rows: [{ at: 10000, text: 'ready' }] }, { dropped: 1 }])
    await m.start([one], options)
    await vi.advanceTimersByTimeAsync(400)
    expect(String(m.report.mock.calls[0][0])).toContain('溢出')
    expect(m.state).toHaveBeenLastCalledWith(false, 0)
    expect(m.invoke.mock.calls.some(([cmd]) => cmd === 'lab_step')).toBe(false)
    let finish
    const late = fixture([
      new Promise((resolve) => {
        finish = resolve
      })
    ])
    const wait = late.start([one], { ...options, auto: null })
    await vi.advanceTimersByTimeAsync(0)
    late.stop()
    finish({ rows: [{ at: 10000, text: 'ERROR ready' }] })
    await wait
    expect(late.alert).not.toHaveBeenCalled()
    const disconnected = fixture([{ rows: [{ at: 10000, text: 'ready' }] }])
    await disconnected.start([one], options)
    disconnected.active.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(350)
    expect(disconnected.invoke.mock.calls.some(([cmd]) => cmd === 'lab_step')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('数值曲线、跨日书签和转换只处理有效值', () => {
    expect(
      samples(
        [
          { text: 'temp=-1.3' },
          { text: 'temp: 2e2' },
          { text: 'temp:no' },
          { text: 'temp=3', tx: true }
        ],
        'temp'
      )
    ).toEqual([-1.3, 200])
    expect(samples([], '')).toEqual([])
    expect(intervalMs('23:59:59.880', '00:00:00.02')).toBe(140)
    expect(intervalMs('2026-01-01 12:00:00.001', '2026-01-01 12:00:01.301')).toBe(1300)
    expect(intervalMs('', '')).toBeNull()
    expect(convert('0x41 42', 'HEX')['ASCII / UTF-8']).toBe('AB')
    expect(convert('中', 'ASCII').HEX).toBe('E4 B8 AD')
    expect(convert('65 66', '十进制').HEX).toBe('41 42')
    expect(convert('1700000000', '时间戳').毫秒).toBe(1700000000000)
    expect(convert('1700000000000', '时间戳').毫秒).toBe(1700000000000)
    expect(convert('', 'HEX')).toBeNull()
    expect(() => convert('xyz', '时间戳')).toThrow()
    expect(() => convert('AA0', 'HEX')).toThrow()
    expect(() => convert('256', '十进制')).toThrow()
    expect(() => convert('65,', '十进制')).toThrow()
    expect(() => convert('0x41', '十进制')).toThrow()
  })
})
it('模板只接受外观和分组白名单，Ctrl+数字定位目标，命令快捷键不写设备', () => {
  const item = {
    endpoint: { kind: 'ssh', host: 'local', password: 'private' },
    color: '#3884dc',
    nickname: '  串口 A ',
    commandGroup: '常用',
    draft: 'private'
  }
  const layout = workspaceState({ tabs: [item, { ...item, color: 'url(bad)' }] }, {})
  expect(layout.tabs[0]).toMatchObject({
    nickname: '串口 A',
    color: '#3884dc',
    commandGroup: '常用'
  })
  expect(JSON.stringify(layout)).not.toContain('private')
  expect(layout.tabs[1]).not.toHaveProperty('color')
  const api = {
    tabs: { value: [one, two] },
    selected: { value: 11 },
    panels: new Map(),
    select: vi.fn(),
    openLab: vi.fn()
  }
  const event = { ctrlKey: true, key: '2', preventDefault: vi.fn(), stopPropagation: vi.fn() }
  const context = { active: true, documentRef: { querySelector: () => null } }
  const action = resolveWorkspaceShortcut(event, context)
  runShortcutCommand(action.command, api)
  expect(api.select).toHaveBeenCalledWith(22)
  runShortcutCommand(
    resolveWorkspaceShortcut({ ...event, key: 'P', shiftKey: true }, context).command,
    api
  )
  expect(api.openLab).toHaveBeenCalledWith('命令')
  expect(resolveWorkspaceShortcut({ ...event, isComposing: true }, context)).toBeNull()
})
it('单行粘贴直发，多行取消或回调晚于会话切换时不写入', async () => {
  let active = 1
  const confirm = vi.fn(),
    write = vi.fn()
  const paste = (text) => confirmPaste(text, 1, () => active, confirm, write)
  await paste('AT')
  expect(confirm).not.toHaveBeenCalled()
  await paste('AT\r\n')
  expect(confirm).toHaveBeenLastCalledWith(2)
  confirm.mockRejectedValueOnce('cancel')
  await paste('a\nb')
  confirm.mockImplementationOnce(() => {
    active = 2
  })
  await paste('a\rb')
  expect(write.mock.calls).toEqual([['AT'], ['AT\r\n']])
})

it('回放从首行开始，暂停保留剩余时间，倍速、拖动与结束释放定时器', () => {
  vi.useFakeTimers()
  const rows = { value: [{ time: '12:00:00.000' }, { time: '12:00:01.000' }, { time: '' }] }
  const cursor = { value: 2 },
    playing = { value: false },
    speed = { value: 1 }
  const player = createPlayback({ rows, cursor, playing, speed })
  player.play()
  vi.advanceTimersByTime(400)
  player.pause()
  vi.advanceTimersByTime(5000)
  expect(cursor.value).toBe(1)
  speed.value = 2
  player.play()
  vi.advanceTimersByTime(299)
  expect(cursor.value).toBe(1)
  vi.advanceTimersByTime(1)
  expect(cursor.value).toBe(2)
  vi.advanceTimersByTime(125)
  expect(cursor.value).toBe(3)
  expect(playing.value).toBe(false)
  player.seek(1)
  player.play()
  player.seek(0)
  expect(cursor.value).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('首轮完成后停止不把未发送的下一步算作失败', async () => {
  const rows = []
  const invoke = vi.fn(async (cmd) => (cmd === 'lab_tool' ? plans : 'passed'))
  const runner = createRunner({
    invoke,
    active: () => true,
    record: (row) => {
      rows.push(row)
      runner.stop()
    }
  })
  await runner.run([one], { steps, count: 2 })
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'lab_step')).toHaveLength(1)
  expect(summary(rows)).toMatchObject({ total: 1, cancelled: 1, successRate: 100 })
})
it('监视故障只隔离异常来源，丢行计数可见', async () => {
  vi.useFakeTimers()
  const update = vi.fn(),
    report = vi.fn(),
    state = vi.fn(),
    lost = vi.fn()
  const invoke = vi.fn(async (_, p) =>
    p.action === 'poll'
      ? p.id === 1
        ? { dropped: 4, rows: [] }
        : { rows: [{ at: 5, text: 'alive' }] }
      : null
  )
  const monitor = createMonitor({
    invoke,
    update,
    active: (t) => t.id !== 3,
    report,
    alert: vi.fn(),
    archive: vi.fn(),
    state,
    lost
  })
  await monitor.start([one, two, { id: 3, name: 'C' }], {
    before: 0,
    after: 0,
    keywords: [],
    capacity: 512
  })
  expect(invoke).toHaveBeenCalledWith('lab_feed', { id: 2, action: 'start', capacity: 512 })
  await vi.advanceTimersByTimeAsync(250)
  expect(update.mock.calls.at(-1)[0].map((r) => r.id)).toEqual([2, 2])
  expect(lost).toHaveBeenCalledWith(1, 4)
  expect(report).toHaveBeenCalledTimes(2)
  expect(state).toHaveBeenLastCalledWith(true, 0)
  monitor.stop()
  expect(vi.getTimerCount()).toBe(0)
})

describe('定时压测和录制', () => {
  it.each([8, 24])('运行 %i 小时，到期不发下一轮并保留独立累计值', async (hours) => {
    vi.useFakeTimers()
    const durationMs = hours * 3600000
    const totals = metrics()
    const record = vi.fn(totals.add)
    const invoke = vi.fn(async (cmd, req) => {
      if (cmd === 'lab_tool') return plans
      expect(req.packet.keepReply).toBe(true)
      return { status: record.mock.calls.length ? 'passed' : 'failed', reply: 'OK' }
    })
    const runner = createRunner({ invoke, active: () => true, record })
    const task = runner.run([one], {
      steps,
      stress: { durationMs, intervalMs: 600000, keepGoing: true },
      keepReply: true
    })
    await vi.advanceTimersByTimeAsync(durationMs)
    await task
    expect(totals.snapshot()).toMatchObject({
      total: hours * 6,
      success: hours * 6 - 1,
      cancelled: 0
    })
    expect(record.mock.calls.at(-1)[0].reply).toBe('OK')
    expect(vi.getTimerCount()).toBe(0)
    expect(plans[0]).not.toHaveProperty('keepReply')
  })
  it('压测校验参数，默认失败即停，允许超时继续也不会跨断线重试', async () => {
    vi.useFakeTimers()
    const stress = { intervalMs: 100, durationMs: 3000 }
    const record = vi.fn()
    const invoke = vi.fn(async (cmd) =>
      cmd === 'lab_tool' ? plans : { status: 'timeout', reply: 'SECRET' }
    )
    const runner = createRunner({ invoke, active: () => record.mock.calls.length < 2, record })
    await expect(runner.run([one, two], { steps, stress })).rejects.toThrow()
    await expect(
      runner.run([one], { steps, stress: { ...stress, durationMs: 8 * 86400000 } })
    ).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
    await runner.run([one], { steps, stress })
    expect(record.mock.calls[0][0].reply).toBeUndefined()
    const task = runner.run([one], { steps, stress: { ...stress, keepGoing: true } })
    await vi.advanceTimersByTimeAsync(100)
    await task
    expect(record.mock.calls.map(([r]) => r.status)).toEqual(['timeout', 'timeout', 'disconnected'])
    expect(
      summary(Array.from({ length: 20 }, (_, i) => ({ status: 'passed', elapsedMs: i + 1 })))
    ).toMatchObject({ p95Ms: 19, maxMs: 20 })
  })
  it('停止时等增量返回再合并尾包，重复停止只回收一次', async () => {
    vi.useFakeTimers()
    const update = vi.fn(),
      state = vi.fn(),
      report = vi.fn()
    let resume
    const invoke = vi.fn(async (_, { action }) => {
      if (action === 'drain')
        return new Promise((resolve) => {
          resume = resolve
        })
      if (action === 'finish') return { dropped: 0, frames: [{ bytes: 2 }] }
    })
    const cap = createCapture({ invoke, update, state, report })
    await cap.start(1)
    await expect(cap.start(2)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(250)
    const done = cap.stop()
    expect(cap.stop()).toBe(done)
    expect(invoke).toHaveBeenCalledTimes(2)
    resume({ dropped: 3, frames: [{ bytes: 1 }] })
    await done
    expect(update).toHaveBeenLastCalledWith({
      version: 1,
      dropped: 3,
      frames: [{ bytes: 1 }, { bytes: 2 }]
    })
    expect(invoke).toHaveBeenLastCalledWith('lab_feed', { action: 'finish', id: 1 })
    expect(state).toHaveBeenLastCalledWith(null)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('总字节及条数分别限流，断线后的记录标记缺失', async () => {
    vi.useFakeTimers()
    const update = vi.fn(),
      state = vi.fn(),
      report = vi.fn()
    const invoke = vi.fn(async (_, { action }) => {
      if (action !== 'capture') throw Error('已断开')
    })
    const cap = createCapture({ invoke, update, state, report })
    await cap.start(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(state).toHaveBeenLastCalledWith(null)
    expect(report).toHaveBeenCalled()
    expect(update.mock.calls.at(-1)[0].dropped).toBeGreaterThan(0)
    const near = { frames: Array(64).fill({ bytes: 65536 }), dropped: 0 }
    expect(mergeTrace(near, { frames: [{ bytes: 1 }], dropped: 1 }).dropped).toBe(2)
    expect(
      mergeTrace(near, { frames: Array(8193).fill({ bytes: 1 }), dropped: 1 }).frames
    ).toHaveLength(8192)
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('抓包回放依据微秒差调速和定位，启动失败保留上次录制', async () => {
  vi.useFakeTimers()
  const update = vi.fn(),
    report = vi.fn(),
    state = vi.fn()
  const cap = createCapture({
    invoke: vi.fn().mockRejectedValue(Error('禁止抓包')),
    update,
    report,
    state
  })
  await expect(cap.start(5)).rejects.toThrow('禁止抓包')
  expect(update).not.toHaveBeenCalled()
  const cursor = { value: 2 },
    playing = { value: false }
  const playback = createPlayback({
    rows: { value: [{ atUs: 4000 }, { atUs: 204000 }] },
    cursor,
    playing,
    speed: { value: 2 },
    gap: (a, b) => (b.atUs - a.atUs) / 1000
  })
  playback.play()
  await vi.advanceTimersByTimeAsync(99)
  expect(cursor.value).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(cursor.value).toBe(2)
  expect(playing.value).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

describe('示波器订阅和视图', () => {
  it('停止后丢弃晚到批次，再次开始用新的令牌且不跨设备', async () => {
    const { createScope } = await import('../../native/desktop/ui/labScope.js')
    vi.useFakeTimers()
    let finish
    const invoke = vi.fn(async (_cmd, { request }) => {
      if (request.op === 'poll')
        return new Promise((resolve) => {
          finish = resolve
        })
    })
    const update = vi.fn()
    const report = vi.fn()
    const scope = createScope(invoke, update, report)
    await scope.start(one, null)
    await vi.advanceTimersByTimeAsync(250)
    expect(finish).toBeTypeOf('function')
    await scope.stop()
    await scope.start(two, { mode: 'text', names: ['a'] })
    finish({ bytes: [42] })
    await vi.advanceTimersByTimeAsync(0)
    expect(update).not.toHaveBeenCalled()
    const requests = invoke.mock.calls.map((c) => c[1].request)
    expect(requests[2]).toMatchObject({ op: 'stop', token: requests[0].token, id: 1 })
    expect(requests[3].token).not.toEqual(requests[0].token)
    expect(requests[3].encoding).toEqual('gbk')
    await scope.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('启动被取消时等待订阅回执再释放，接收失败不会继续拉取', async () => {
    const { createScope } = await import('../../native/desktop/ui/labScope.js')
    vi.useFakeTimers()
    let ready
    const invoke = vi.fn(async (_cmd, { request }) => {
      if (request.op === 'start' && !ready)
        return new Promise((resolve) => {
          ready = resolve
        })
      if (request.op === 'poll') throw Error('断线')
    })
    const report = vi.fn()
    const scope = createScope(invoke, vi.fn(), report)
    const pending = scope.start(one, null)
    const stopping = scope.stop()
    ready()
    await Promise.all([pending, stopping])
    expect(invoke.mock.calls.map((c) => c[1].request.op)).toEqual(['start', 'stop'])
    await scope.start(two, null)
    await vi.advanceTimersByTimeAsync(600)
    expect(report).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('旧订阅读取失败且清理晚到时，不误报到新设备或打断它的轮询', async () => {
    const { createScope } = await import('../../native/desktop/ui/labScope.js')
    vi.useFakeTimers()
    let release
    const invoke = vi.fn(async (_cmd, { request }) => {
      if (request.op === 'poll') {
        if (request.id === 1) throw Error('旧会话已断开')
        return { bytes: [42] }
      }
      if (request.id === 1 && request.op === 'stop')
        return new Promise((resolve) => {
          release = resolve
        })
    })
    const report = vi.fn()
    const update = vi.fn()
    const scope = createScope(invoke, update, report)
    await scope.start(one, null)
    await vi.advanceTimersByTimeAsync(200)
    expect(release).toBeTypeOf('function')
    await scope.stop()
    await scope.start(two, null)
    release()
    await vi.advanceTimersByTimeAsync(400)
    expect(report).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenLastCalledWith({ bytes: [42] })
    await scope.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('同一批数据中途或末尾失步，只用最后连续的样本重建波形和主频', async () => {
    const { appendScopeBatch } = await import('../../native/desktop/ui/labScope.js')
    const initial = {
      samples: [{ A: 0 }],
      analysis: { frequency: 512 },
      trend: [{ at: 0, value: 512 }],
      bytes: [7],
      timeline: [],
      received: 1,
      omitted: 0,
      skipped: 0
    }
    const batch = (skipped, continuousSamples, omitted = 0) => ({
      atMs: 5,
      histogram: [],
      bytes: [42],
      decoded: { samples: [{ A: 1 }, { A: 2 }], continuousSamples, skipped, omitted }
    })
    const next = appendScopeBatch(initial, batch(2, 1))
    expect(next.samples).toEqual([{ A: 2 }])
    expect(next.analysis.spectrum).toEqual([])
    expect(next.trend).toEqual([])
    expect(next.received).toBe(3)
    expect(next.skipped).toBe(2)
    expect(next.bytes).toEqual([7, 42])
    expect(appendScopeBatch(initial, batch(1, 0)).samples).toEqual([])
    expect(appendScopeBatch(initial, batch(0, 2)).samples).toEqual([{ A: 0 }, { A: 1 }, { A: 2 }])
    const clipped = appendScopeBatch(initial, batch(0, 2, 5))
    expect(clipped.samples).toEqual([{ A: 1 }, { A: 2 }])
    expect(clipped.received).toBe(8)
    expect(initial.received).toBe(1)
    expect(initial.samples).toEqual([{ A: 0 }])
  })
  it('读写图用真实时刻，缺失样本断开，字节分布保留 00 和 FF', async () => {
    const { plot } = await import('../../native/desktop/ui/labScope.js')
    const stats = {
      timeline: [
        { atMs: 100, rxGapMs: 2 },
        { atMs: 230, rxGapMs: null },
        { atMs: 1000, rxGapMs: 3 }
      ],
      bytes: [0, 13, 255],
      histogram: Array(256).fill(0)
    }
    const graph = plot('间隔', stats)
    expect(graph.x).toEqual([0.1, 0.23, 1])
    expect(graph.lines[0].data).toEqual([2, null, 3])
    expect(plot('分布', stats).x.at(-1)).toEqual(255)
    expect(plot('字节', stats).lines[0].data).toEqual([0, 13, 255])
    expect(plot('频谱', { analysis: { spectrum: [0, 1, 2], resolution: 3 } }).x).toEqual([0, 3, 6])
  })
})

it('换通道后仅分析末尾连续有效的数据，缺测点不补零或跨越连线', async () => {
  const { plot, seriesPath, format, continuous } =
    await import('../../native/desktop/ui/labScope.js')
  const samples = [{ A: 0, B: 3 }, { A: 1 }, { A: 2, B: 5 }, { A: 3, B: 6 }]
  const wave = plot('波形', { fields: ['A', 'B'], samples, rate: 500 })
  expect(wave.x).toEqual([0, 2, 4, 6])
  expect(wave.lines[1].data).toEqual([3, undefined, 5, 6])
  expect(continuous(samples, 'A')).toEqual([0, 1, 2, 3])
  expect(continuous(samples, 'B')).toEqual([5, 6])
  expect(continuous(samples, 'C')).toEqual([])
  const xy = (n: number) => n
  expect(seriesPath(wave.lines[1].data, xy, xy, 0, 4, false, 10)).toBe(
    'M0.00 3.00l.1 0M2.00 5.00l.1 0L3.00 6.00'
  )
  expect(seriesPath([42], xy, xy, 0, 1, true, 100)).toBe('M0.00 100V42.00')
  expect(
    plot('主频', {
      trend: [
        { at: 500, value: 100 },
        { at: 875, value: null }
      ]
    }).lines[0].data
  ).toEqual([100, null])
  expect(format(null)).toBe('—')
  expect(format(123.456)).toBe('123.46')
})

describe('CLI 会话互通', () => {
  it('拼接跨包 UTF-8，保留原始 HEX，发生遗漏后断开旧曲线', async () => {
    const { appendCliChunk, cliText, bytePath } = await import('../../native/desktop/ui/labCli.js')
    const first = appendCliChunk(null, { base64: '5L0=', next: 2, lost: 0 })
    expect(cliText(first.bytes, false)).toBe('')
    const second = appendCliChunk(first, { base64: 'oA==', next: 3, lost: 0 })
    expect(cliText(second.bytes, false)).toBe('你')
    expect(cliText(second.bytes, true)).toBe('E4 BD A0')
    const gap = appendCliChunk(second, { base64: 'AP+A', next: 9, lost: 3 })
    expect(gap.lost).toBe(3)
    expect(cliText(gap.bytes, true)).toBe('00 FF 80')
    expect(bytePath(gap.bytes).split(' ')).toHaveLength(3)
    expect(appendCliChunk(gap, { base64: '', next: 9, lost: 0 })).toBe(gap)
    expect(() => appendCliChunk(gap, { base64: 'QQ==', next: 8, lost: 0 })).toThrow('位置')
    expect(() => appendCliChunk(gap, { base64: 'QQ==', next: 10, lost: -1 })).toThrow('位置')
  })

  it('只保留 64 KiB，正常窗口滚动不计作读取缺口', async () => {
    const { appendCliChunk, cliText, bytePath } = await import('../../native/desktop/ui/labCli.js')
    const first = appendCliChunk(null, { base64: btoa('x'.repeat(65536)), next: 65536, lost: 0 })
    const second = appendCliChunk(first, { base64: 'QQ==', next: 65537, lost: 0 })
    expect(second.lost).toBe(0)
    expect(second.bytes.length).toBe(65536)
    expect(second.bytes.at(-1)).toBe(65)
    expect(bytePath(second.bytes).split(' ')).toHaveLength(256)
    expect(bytePath(new Uint8Array([0]))).not.toContain('NaN')
    expect(cliText(second.bytes, true).split('\n').at(-1)).toMatch(/41$/)
  })

  it('同一时刻只有一次拉取。切换、收起后丢弃晚到结果且从不关闭后台', async () => {
    vi.useFakeTimers()
    const { createCliReader } = await import('../../native/desktop/ui/labCli.js')
    const late = Promise.withResolvers()
    const last = Promise.withResolvers()
    const update = vi.fn(),
      report = vi.fn()
    const invoke = vi
      .fn()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ base64: 'QQ==', next: 1, lost: 0 })
      .mockReturnValueOnce(last.promise)
    const reader = createCliReader(invoke, update, report)
    reader.start('A')
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).toHaveBeenCalledTimes(1)
    reader.start('B')
    late.resolve({ base64: 'Qg==', next: 1, lost: 0 })
    await vi.advanceTimersByTimeAsync(200)
    expect(update).toHaveBeenCalledTimes(1)
    expect([...update.mock.calls[0][0].bytes]).toEqual([65])
    expect(invoke.mock.calls.map(([, x]) => x.request)).toEqual([
      { action: 'cliRead', id: 'A', offset: 0 },
      { action: 'cliRead', id: 'B', offset: 0 },
      { action: 'cliRead', id: 'B', offset: 1 }
    ])
    reader.stop()
    last.reject(Error('late'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(report).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledTimes(3)
  })

  it('断线立即停止，不自动重连到同名设备', async () => {
    vi.useFakeTimers()
    const { createCliReader } = await import('../../native/desktop/ui/labCli.js')
    const invoke = vi.fn().mockRejectedValue(Error('旧会话已结束')),
      report = vi.fn()
    const reader = createCliReader(invoke, vi.fn(), report)
    reader.start('A')
    await vi.advanceTimersByTimeAsync(2000)
    expect(report).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
