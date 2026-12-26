import { afterEach, expect, it, vi } from 'vitest'
import { screenSelection } from '../../native/desktop/ui/terminalSelection.js'
import { checkData } from '../../apps/superconnectx/src/core/DataCheckEngine'
import {
  createReconnect,
  decodeHistory,
  buildHex,
  sendOptions,
  presetSteps,
  createLoop,
  nextFrameDelay,
  defaultPort,
  createResizeQueue,
  historyMatches,
  updateHistory
} from '../../native/desktop/ui/terminalActions.js'

afterEach(() => vi.useRealTimers())

it('重连按退避时间逐秒提示，取消后不再倒数或尝试', async () => {
  vi.useFakeTimers()
  const countdown = vi.fn()
  const attempt = vi.fn(async () => false)
  const reconnect = createReconnect(() => true, attempt, vi.fn(), countdown)
  reconnect.start()
  expect(countdown).toHaveBeenLastCalledWith(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(countdown).toHaveBeenLastCalledWith(2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(countdown).toHaveBeenLastCalledWith(1)
  reconnect.cancel()
  await vi.advanceTimersByTimeAsync(60000)
  expect(countdown).toHaveBeenLastCalledWith(0)
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('有变化时按模式延后一帧，空帧立即再拉', () => {
  expect(nextFrameDelay(true, false)).toBe(33)
  expect(nextFrameDelay(true, true)).toBe(66)
  expect(nextFrameDelay(false, false)).toBe(0)
  expect(nextFrameDelay(false, true)).toBe(0)
})

it('无端口占位按协议补默认端口，SSH 使用 22 其他使用 23', () => {
  expect(defaultPort('ssh')).toBe(22)
  for (const kind of ['serial', 'telnet', 'tcp', 'udp', 'loop', undefined])
    expect(defaultPort(kind)).toBe(23)
})

it('旧字号请求在途时合并后续调整，另一分屏无需等待', async () => {
  let finish!: () => void
  const blocked = new Promise<void>((resolve) => {
    finish = resolve
  })
  const sent: number[] = []
  const left = createResizeQueue(async (cols: number) => {
    if (cols === 77) await blocked
    sent.push(cols)
  })
  const right = createResizeQueue((cols: number) => sent.push(cols))
  const first = left.schedule(77)
  await Promise.resolve()
  left.schedule(75)
  left.schedule(72)
  left.schedule(82)
  await right.schedule(40)
  expect(sent).toEqual([40])
  finish()
  await first
  await left.ready
  expect(sent).toEqual([40, 77, 82])
})

it('尺寸请求失败保留原异常，恢复后最后一次调整仍生效', async () => {
  const apply = vi.fn().mockRejectedValueOnce(new Error('会话已关闭')).mockResolvedValueOnce(82)
  const panel = createResizeQueue(apply)
  await expect(panel.schedule(77)).rejects.toThrow('会话已关闭')
  await expect(panel.schedule(82)).resolves.toBe(82)
  expect(apply).toHaveBeenCalledTimes(2)
})

it('空白、残缺或超过 16 KiB 的 HEX 不产生数据包', () => {
  for (const text of ['', '  ', '0', '00 XY', 'ff'.repeat(16385)])
    expect(buildHex(text, 'LF', 'CRC-16/MODBUS', checkData)).toBeNull()
  expect(buildHex('ff'.repeat(16384), '', '', checkData)?.bytes.length).toBe(32768)
  expect(buildHex('ff'.repeat(16384), 'LF', '', checkData)).toBeNull()
  expect(buildHex('ff'.repeat(16383), '', 'CRC-16/MODBUS', checkData)).toBeNull()
  expect(buildHex('1A', '', '', checkData)?.bytes).toBe('1A')
})

it('先拼行尾再校验，预览值与实际后缀一致', () => {
  const method = 'CRC-16/MODBUS'
  expect(buildHex('31 32 33\n343536373839', '', method, checkData)).toEqual({
    bytes: '3132333435363738394B37',
    checksum: '4B37'
  })
  for (const [ending, hex] of Object.entries({ CR: '0D', LF: '0A', CRLF: '0D0A' })) {
    const raw = '41' + hex
    const checksum = checkData(method, raw).hexResult
    expect(buildHex('41', ending, method, checkData)).toEqual({ bytes: raw + checksum, checksum })
    expect(buildHex('41', ending, '', checkData)).toEqual({ bytes: raw, checksum: '' })
  }
})

it('命令历史去重、限长，保留原始缩进，输入过滤忽略大小写', () => {
  const items = updateHistory(['at', '  AT+X', 'AT+Y'], '  AT+X', 2)
  expect(items).toEqual(['  AT+X', 'at'])
  expect(historyMatches(items, ' at+ ')).toEqual(['  AT+X'])
  for (const invalid of [' ', 'x'.repeat(16385)])
    expect(updateHistory(items, invalid, 2)).toBe(items)
})

it('循环使用开始时的命令和间隔，最小 100 ms，停止后不再下发', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const loop = createLoop(stop)
  const send = vi.fn().mockResolvedValue(true)
  const items = [
    { command: 'A', delay: 0 },
    { command: 'B', delay: 250 }
  ]
  await loop.start([], send)
  await loop.start(items, send)
  items[1].command = 'edited'
  await vi.advanceTimersByTimeAsync(99)
  expect(send.mock.calls.map(([item]) => [item.command])).toEqual([['A']])
  await vi.advanceTimersByTimeAsync(250)
  expect(send.mock.calls.map(([item]) => [item.command])).toEqual([['A'], ['B']])
  await vi.advanceTimersByTimeAsync(1)
  loop.stop()
  await vi.advanceTimersByTimeAsync(500)
  expect(send.mock.calls.map(([item]) => [item.command])).toEqual([['A'], ['B'], ['A']])
  expect(stop).toHaveBeenCalledTimes(1)
})

it('换组或断开后旧写入回执不能重启循环，新写入失败自动停止', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const loop = createLoop(stop)
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const send = vi.fn().mockReturnValueOnce(promise).mockResolvedValue(false)
  const pending = loop.start([{ command: 'old', delay: 100 }], send)
  await vi.advanceTimersByTimeAsync(1000)
  expect(send).toHaveBeenCalledTimes(1)
  loop.stop()
  await loop.start([{ command: 'new', delay: 100 }], send)
  resolve(true)
  await pending
  await vi.advanceTimersByTimeAsync(1000)
  expect(send.mock.calls.map(([item]) => [item.command])).toEqual([['old'], ['new']])
  expect(stop).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('VT 选区支持逆向、宽字符、同词高亮、软换行与空格', () => {
  const frame = {
    text: 'ab中🚀ab中',
    spans: [
      0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 0, 0, 0, 3, 0, 1, 2, 0, 0, 0, 5, 0, 2, 2, 0, 0, 0, 7, 2, 2, 2,
      0, 0, 0, 8
    ],
    wrapped: [0]
  }
  expect(screenSelection(frame, 4, 3, 3, 0)).toEqual({
    value: 'ab中',
    hits: [
      [0, 3],
      [8, 11]
    ]
  })
  expect(screenSelection(frame, 4, 3, 3, 5).value).toBe('中🚀')
  expect(screenSelection(frame, 4, 3, 5, 11).value).toBe('🚀\nab中')
  expect(screenSelection({ ...frame, spans: [3, 0, 1, 0, 0, 0, 1] }, 4, 1, 0, 3).value).toBe('   a')
})

it('显式预设优先，旧 HEX 裸发，旧文本继承换行，手动发送保持底栏选项', () => {
  expect(sendOptions(undefined, true, true, true)).toEqual({ hex: true, newline: true, crc: true })
  expect(sendOptions({}, true, true, true)).toEqual({ hex: true, newline: false, crc: false })
  expect(sendOptions({}, false, true, true)).toEqual({ hex: false, newline: true, crc: false })
  expect(
    sendOptions({ hexMode: false, appendNewline: false, appendCrc: true }, true, true, true)
  ).toEqual({ hex: false, newline: false, crc: false })
  expect(
    sendOptions({ hexMode: true, appendNewline: true, appendCrc: true }, false, false, false)
  ).toEqual({ hex: true, newline: true, crc: true })
})

it('循环发送快照保留每条命令的独立选项', async () => {
  const item = { command: '1A', delay: 100, hexMode: true, appendNewline: false, appendCrc: false }
  const send = vi.fn().mockResolvedValue(false)
  await createLoop(vi.fn()).start([item], send)
  expect(send).toHaveBeenCalledWith(item)
})

it('只重试未被取消的原连接，达到上限或连接成功即停止', async () => {
  vi.useFakeTimers()
  let enabled = true
  const connect = vi.fn(async () => false)
  const exhausted = vi.fn()
  const retry = createReconnect(() => enabled, connect, exhausted)
  retry.start()
  retry.cancel()
  await vi.runAllTimersAsync()
  expect(connect).not.toHaveBeenCalled()
  retry.start()
  await vi.runAllTimersAsync()
  expect(connect).toHaveBeenCalledTimes(6)
  expect(exhausted).toHaveBeenCalledOnce()
  connect.mockResolvedValueOnce(true)
  retry.start()
  await vi.runAllTimersAsync()
  expect(connect).toHaveBeenCalledTimes(7)
  retry.start()
  enabled = false
  await vi.runAllTimersAsync()
  expect(connect).toHaveBeenCalledTimes(7)
  expect(exhausted).toHaveBeenCalledOnce()
})
it('同一份接收快照可反复切换 HEX、国标和单字节显示', () => {
  const bytes = Uint8Array.from([0xd6, 0xd0])
  expect(decodeHistory(bytes, 'gbk')).toBe('中')
  expect(decodeHistory(bytes, 'hex')).toBe('D6 D0')
  expect(decodeHistory(bytes, 'latin1')).toBe('ÖÐ')
  expect(decodeHistory(bytes, 'ascii')).toBe('��')
  expect(decodeHistory(bytes, 'utf16le')).toBe('탖')
})

it('快捷组合沿用已选行尾与校验，HEX 固化后不会再追加，非法输入阻止整组生成', () => {
  const defaults = { hex: false, newline: true, ending: 'CRLF', crcMethod: 'CRC-16/MODBUS' }
  const binary = { command: '41', hexMode: true, appendNewline: true, appendCrc: true }
  expect(presetSteps([{ command: 'AT', delay: 250 }, binary], defaults, checkData)).toEqual([
    { send: 'AT', eol: 'crlf', delayMs: 250 },
    {
      send: '410D0A' + checkData(defaults.crcMethod, '410D0A').hexResult,
      hex: true,
      eol: 'none',
      delayMs: 0
    }
  ])
  expect(() => presetSteps([binary, { command: 'F', hexMode: true }], defaults, checkData)).toThrow(
    'HEX'
  )
})
