// 仅测 Rust 可见帧生成、跨 Node-API 返回和前端遍历，排除 Canvas、合成及显示器刷新。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { visitTerminalFrame } from '../apps/superconnectx/src/shared/EmbeddedTerminal.ts'

const require = createRequire(import.meta.url)
const { EmbeddedTerminal } = require(
  `../apps/superconnectx/out/native/scx-codec-${process.platform}-${process.arch}.node`
)
for (const [label, line] of [
  ['ascii', '2026-12-12 12:30:01 INFO device=serial port=7 connected bytes=1024'],
  ['mixed', '\x1b[32m正常\x1b[0m 设备 🚀 connected bytes=1024 e\u0301'],
  ['dense', '\x1b[34m中\x1b[31m文\x1b[0m'.repeat(24)]
]) {
  const term = new EmbeddedTerminal()
  term.resize(120, 40)
  term.writeText(Array(40).fill(line).join('\r\n'))
  let runs = 0
  const visit = (col, row, width, fg, bg, style, text) => {
    runs += text.length > 0 ? 1 : 0
  }
  const frame = () => visitTerminalFrame(term.renderFrame(), visit)
  for (let i = 0; i < 30; i++) frame()
  const expected = runs / 30
  assert.equal(expected, { ascii: 40, mixed: 280, dense: 1920 }[label])
  const samples = []
  for (let pass = 0; pass < 7; pass++) {
    runs = 0
    const start = performance.now()
    for (let i = 0; i < 150; i++) frame()
    samples.push((performance.now() - start) / 150)
    assert.equal(runs, expected * 150)
  }
  console.log({
    label,
    runs: expected,
    medianUs: Math.round(samples.sort((a, b) => a - b)[3] * 1000)
  })
  term.dispose()
}
