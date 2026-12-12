// 用固定的合成日志比较顺序扫描与重复检索，包含进程启动和文件读取时间。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '../scripts/build-capture.mjs'

const name = process.platform === 'win32' ? 'scx-capture.exe' : 'scx-capture'
const bin = fileURLToPath(new URL('../native/capture/target/dist/' + name, import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'scx-search-'))
const log = join(cwd, 'capture.log')
const index = join(cwd, 'capture.idx')
const run = (...args) => execFileSync(bin, args, { cwd, encoding: 'utf8' })
try {
  const block = Array.from({ length: 4096 }, (_, i) =>
    `[${i.toString().padStart(4, '0')}] RX channel=${i % 16} value=${i * 7} status=connected 设备正常\n`).join('')
  for (let i = 0; i < 128; i++) {
    appendFileSync(log, block)
    if (i % 32 === 0) appendFileSync(log, 'ERROR timeout\n')
  }
  const start = performance.now()
  const stats = JSON.parse(run('index', log, '--output', index))
  console.log({ ...stats, indexBytes: statSync(index).size, buildMs: Math.round(performance.now() - start) })
  for (const query of ['ERROR timeout', 'not-found', '设备正常']) {
    const search = (...extra) => run('search', log, query, ...extra)
    const expected = search()
    const measure = (...extra) => {
      const samples = []
      for (let i = 0; i < 8; i++) {
        const start = performance.now()
        const actual = search(...extra)
        const elapsed = performance.now() - start
        assert.equal(actual, expected)
        if (i) samples.push(elapsed)
      }
      return Number(samples.sort((a, b) => a - b)[3].toFixed(2))
    }
    console.log({ query, scanMs: measure(), indexedMs: measure('--index', index) })
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
