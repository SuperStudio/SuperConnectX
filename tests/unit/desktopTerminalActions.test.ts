import { afterEach, expect, it, vi } from 'vitest'
import { screenSelection } from '../../native/desktop/ui/terminalSelection.js'
import { checkData } from '../../apps/superconnectx/src/core/DataCheckEngine'
import {
  buildHex,
  createLoop,
  createResizeQueue,
  historyMatches,
  updateHistory
} from '../../native/desktop/ui/terminalActions.js'

afterEach(() => vi.useRealTimers())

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
  expect(send.mock.calls).toEqual([['A']])
  await vi.advanceTimersByTimeAsync(250)
  expect(send.mock.calls).toEqual([['A'], ['B']])
  await vi.advanceTimersByTimeAsync(1)
  loop.stop()
  await vi.advanceTimersByTimeAsync(500)
  expect(send.mock.calls).toEqual([['A'], ['B'], ['A']])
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
  expect(send.mock.calls).toEqual([['old'], ['new']])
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
