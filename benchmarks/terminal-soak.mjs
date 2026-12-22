// 只测解析和滚动历史。每组独立 Node 进程，不启动 Electron，也不创建窗口。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { assertSoakRss } from './soakGate.mjs'

const require = createRequire(import.meta.url)
const [mode, count, duration] = process.argv.slice(2)
const batch = 100
const history = 10000
const rows = 30
const cols = 100
const mib = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10

if (!mode || mode === '--seconds') {
  const seconds = Number(count ?? 0)
  assert(Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 3600)
  for (const tabs of seconds ? [4] : [1, 4, 8]) {
    execFileSync(
      process.execPath,
      ['--expose-gc', fileURLToPath(import.meta.url), '--worker', String(tabs), String(seconds)],
      { stdio: 'inherit' }
    )
  }
} else {
  assert(mode === '--worker' && [1, 4, 8].includes(Number(count)) && global.gc)
  const tabs = Number(count)
  const seconds = Number(duration)
  const lines = seconds ? seconds * 1000 : 100000
  // 预生成输入，两个内核收到相同字符串。Rust 写入计入 UTF-8 编码开销。
  const line = (i) => '日志 🚀 ' + i + ' connected host=localhost bytes=1024'
  const chunks = Array.from({ length: Math.min(lines, 100000) / batch }, (_, n) =>
    Array.from({ length: batch }, (_, j) => '\x1b[32m' + line(n * batch + j) + '\x1b[0m\r\n').join(
      ''
    )
  )
  const { EmbeddedTerminal } = require(
    `../apps/superconnectx/out/native/scx-codec-${process.platform}-${process.arch}.node`
  )
  global.gc()
  const rss = () => process.memoryUsage.rss()
  const base = rss()
  const terms = Array.from({ length: tabs }, () => {
    const term = new EmbeddedTerminal()
    term.resize(cols, rows)
    return term
  })
  const samples = []
  const start = performance.now()
  const cpu = process.cpuUsage()
  let peak = base
  for (let i = 0; i < lines; i += batch) {
    const chunk = chunks[(i / batch) % chunks.length]
    for (const term of terms) term.writeText(chunk)
    if (seconds) await setTimeout(Math.max(0, start + i + batch - performance.now()))
    if ((i + batch) % 1000 === 0) {
      const current = rss()
      peak = Math.max(peak, current)
      if ((i + batch) % 10000 === 0) samples.push(mib(current - base))
    }
  }
  const used = process.cpuUsage(cpu)
  const elapsed = performance.now() - start
  // 计时结束后逐行校验所有保留内容，末尾换行会占用一个空行。
  const retained = Math.min(lines, history + rows - 1)
  for (const term of terms) {
    const content = term.text(-1, -1).trimEnd().split('\n')
    assert.equal(content.length, retained)
    content.forEach((value, i) => assert.equal(value, line((lines - retained + i) % 100000)))
    term.dispose()
  }
  const metrics = {
    engine: 'rust',
    tabs,
    lines,
    retained,
    elapsedMs: Math.round(elapsed),
    cpuMs: Math.round((used.user + used.system) / 1000),
    baseMiB: mib(base),
    peakDeltaMiB: mib(peak - base),
    samplesMiB: samples
  }
  // 先过门禁再输出成功 JSON：超限时抛错使 worker 非零退出，父进程 execFileSync 直接失败，
  // 不会把超预算的组记为成功，也不会继续输出该 worker 的 JSON 掩盖失败。
  // 阈值按 tabs 线性扩展并覆盖默认 10,000 行回滚的最坏情况，细节见 soakGate.mjs。
  assertSoakRss(metrics)
  console.log(JSON.stringify(metrics))
}
