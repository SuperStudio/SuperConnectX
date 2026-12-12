import { describe, expect, it } from 'vitest'
import { getNativeCodec } from '@/main/utils/NativeCodec'
import { visitTerminalFrame, type TerminalFrame } from '@/shared/EmbeddedTerminal'

// 同时覆盖生产端 Rust 索引和渲染端 UTF-16 切片，不能用字符串长度代替屏幕列宽。
function unpack(frame: TerminalFrame) {
  const runs: unknown[][] = []
  visitTerminalFrame(frame, (...run) => runs.push(run))
  return runs
}

it('空帧没有样式段', () => {
  expect(unpack({ x: 0, y: 0, offset: 0, text: '', spans: new Uint32Array() })).toEqual([])
})

it('按 UTF-16 结束位置切分，屏幕列与文字偏移彼此独立', () => {
  const frame = {
    x: 3,
    y: 0,
    offset: 0,
    text: '中a',
    spans: Uint32Array.from([0, 0, 2, 256, 257, 0, 1, 2, 0, 1, 256, 257, 0, 2])
  }
  expect(unpack(frame).map((run) => run[6])).toEqual(['中', 'a'])
})

const Grid = getNativeCodec()?.EmbeddedTerminal
describe.skipIf(!Grid)('原生终端可见帧', () => {
  it('跨空格合并，保留双宽、代理对、组合字符和真彩色', () => {
    const term = new Grid!()
    term.writeText('a b 🚀 e\u0301 \x1b[38;2;1;2;3m中')
    const frame = term.renderFrame()
    expect(frame.x).toBe(11)
    expect(unpack(frame)).toEqual([
      [0, 0, 3, 256, 257, 0, 'a b'],
      [4, 0, 2, 256, 257, 0, '🚀'],
      [7, 0, 1, 256, 257, 0, 'e\u0301'],
      [9, 0, 2, 0x1010203, 257, 0, '中']
    ])
  })
  it('不会合并不同背景、下划线和不同屏幕行', () => {
    const term = new Grid!()
    term.writeText('ab\x1b[44m \x1b[0mc\x1b[4m \x1b[0m\r\nd')
    expect(unpack(term.renderFrame())).toEqual([
      [0, 0, 2, 256, 257, 0, 'ab'],
      [2, 0, 1, 256, 4, 0, ' '],
      [3, 0, 1, 256, 257, 0, 'c'],
      [4, 0, 1, 256, 257, 4, ' '],
      [0, 1, 1, 256, 257, 0, 'd']
    ])
  })
  it('隐藏文字与组合音标不会出现在绘制数据中', () => {
    const term = new Grid!()
    term.writeText('x\x1b[8msecret\u0301\x1b[0mz\x1b[?25l')
    const frame = term.renderFrame()
    expect(frame.x).toBe(-1)
    expect(frame.text.trim()).toBe('x      z')
  })
  it('滚动后可见行与光标位置对应，下一帧不改写上一帧', () => {
    const term = new Grid!()
    term.resize(10, 2)
    term.writeText('one\r\ntwo\r\nthree')
    const bottom = term.renderFrame()
    term.scroll(1)
    expect(term.renderFrame()).toMatchObject({ offset: 1, text: 'onetwo', y: 2 })
    term.clear()
    expect(term.renderFrame().text).toBe('')
    expect(unpack(bottom).map((r) => r[6])).toEqual(['two', 'three'])
  })
})
