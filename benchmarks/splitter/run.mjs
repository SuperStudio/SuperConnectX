import assert from 'node:assert/strict'
import '../../scripts/build-codec.mjs'
import { createRequire } from 'node:module'
import { BufferLineSplitter } from '../../tests/reference/apps/superconnectx/src/main/protocol/BufferLineSplitter.ts'

const require = createRequire(import.meta.url)
const native = require(`../../apps/superconnectx/out/native/scx-codec-${process.platform}-${process.arch}.node`)
const splitter = new BufferLineSplitter('utf8', false, null)
const accelerated = new BufferLineSplitter('utf8', false, native)
const ts = input => splitter.split(input)
const rust = input => accelerated.split(input)

// 逐个切分点比对完整行和剩余字节。
const sample = Buffer.from('a'.repeat(512) + '中文\r\n😀\n\na\rb\r\n尾\r')
for (let i = 0; i <= sample.length; i++) {
  const first = sample.subarray(0, i)
  assert.deepEqual(rust(first), ts(first))
  const next = Buffer.concat([ts(first).remainder, sample.subarray(i)])
  assert.deepEqual(rust(next), ts(next))
}

function medianMicros(fn, input) {
  const iterations = Math.max(10, Math.floor(1000000 / input.length))
  const samples = []
  for (let round = 0; round < 8; round++) {
    let count = 0
    const start = performance.now()
    for (let i = 0; i < iterations; i++) count += fn(input).count
    const duration = performance.now() - start
    assert.equal(count, fn(input).count * iterations)
    if (round) samples.push(duration * 1000 / iterations)
  }
  return Number(samples.sort((a, b) => a - b)[3].toFixed(2))
}

console.log(process.version, process.platform, process.arch, 'median µs/batch (lower is better)')
const results = []
for (const lines of [12, 819]) {
  for (const [mode, eol] of [['CRLF', '\r\n'], ['LF', '\n'], ['none', '']]) {
    const input = Buffer.from(('a'.repeat(80 - eol.length) + eol).repeat(lines))
    assert.deepEqual(rust(input), ts(input))
    results.push({ bytes: input.length, mode, TS: medianMicros(ts, input), Rust: medianMicros(rust, input) })
  }
}
const tsHex = new BufferLineSplitter('utf8', true, null)
const rustHex = new BufferLineSplitter('utf8', true, native)
for (const size of [32, 960, 65520]) {
  const input = Buffer.from(Array.from({ length: size }, (_, i) => i & 255))
  assert.deepEqual(rustHex.split(input), tsHex.split(input))
  results.push({ bytes: size, mode: 'HEX', TS: medianMicros(b => tsHex.split(b), input),
    Rust: medianMicros(b => rustHex.split(b), input) })
}
for (const enc of ['utf16le', 'utf16be']) {
  const ref = new BufferLineSplitter(enc, false, null)
  const fast = new BufferLineSplitter(enc, false, native)
  for (const n of [8, 512]) {
    const input = Buffer.from(('中文😀' + 'x'.repeat(58) + '\r\n').repeat(n), 'utf16le')
    if (enc === 'utf16be') input.swap16()
    assert.deepEqual(fast.split(input), ref.split(input))
    results.push({ bytes: input.length, mode: enc, TS: medianMicros(b => ref.split(b), input),
      Rust: medianMicros(b => fast.split(b), input) })
  }
}
console.table(results)
