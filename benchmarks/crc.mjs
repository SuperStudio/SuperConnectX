import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkData } from '../tests/reference/apps/superconnectx/src/main/utils/DataCheckEngine.ts'
import { getNativeCodec } from '../tests/reference/apps/superconnectx/src/main/utils/NativeCodec.ts'

function measure(name, size) {
  const payload = '0123456789abcdef'.repeat(size / 8)
  const iterations = Math.max(8, Math.floor(262144 / size))
  const run = () => checkData(name, payload).hexResult
  const value = run()
  const times = []
  for (let round = 0; round < 8; round++) {
    const start = performance.now()
    let last
    for (let i = 0; i < iterations; i++) last = run()
    const elapsed = performance.now() - start
    assert.equal(last, value)
    if (round) times.push(elapsed * 1000 / iterations)
  }
  return { name, size, value, us: times.sort((a, b) => a - b)[3] }
}

if (process.argv[2] === '--measure') {
  assert.equal(!!getNativeCodec()?.crcUpdate, process.env.SCX_DISABLE_RUST !== '1')
  assert.equal(!!getNativeCodec()?.checksum, process.env.SCX_DISABLE_RUST !== '1')
  const names = ['CRC-32', 'BCC(异或校验)', 'LRC(纵向冗余校验)', '累加和校验(最大65535)']
  console.log(JSON.stringify(names.flatMap(name => [64, 1024, 65536].map(size => measure(name, size)))))
} else {
  await import('../scripts/build-codec.mjs')
  const run = disable => JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--measure'], {
    env: { ...process.env, SCX_DISABLE_RUST: disable }, encoding: 'utf8'
  }))
  const ts = run('1')
  const native = run('0')
  console.log('checkData, median µs including hex parsing and result formatting')
  console.table(ts.map(({ name, size, value, us }, i) => {
    assert.equal(native[i].value, value)
    return { name, size, TS: us.toFixed(2), Rust: native[i].us.toFixed(2), speedup: (us / native[i].us).toFixed(2) }
  }))
}
