// 只测日志视图的 SGR 解析，不含 Monaco 布局和绘制。
import assert from 'node:assert/strict'
import { parseAnsiToSegments } from '../apps/superconnectx/src/renderer/src/utils/AnsiParser.ts'

for (const width of [3, 120]) {
  const body = '中文😀' + 'x'.repeat(width)
  const input = ('\x1b[31m' + body + '\x1b[0m\r\n').repeat(350)
  const result = parseAnsiToSegments(input)
  assert.equal(result.cleanText, (body + '\n').repeat(350))
  assert.equal(result.segments.length, 350)
  for (const { start, end } of result.segments) assert.equal(result.cleanText.slice(start, end), body)
  const samples = []
  for (let round = 0; round < 8; round++) {
    const start = performance.now()
    for (let i = 0; i < 100; i++) parseAnsiToSegments(input)
    if (round) samples.push((performance.now() - start) / 100)
  }
  console.log('ANSI', input.length, 'UTF-16 码元，单批中位数', samples.sort((a, b) => a - b)[3].toFixed(3), 'ms')
}
