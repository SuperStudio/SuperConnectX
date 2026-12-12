// 测量空闲与可选的八路满历史工作集，绝不打开可见窗口。
import { execFileSync, spawn } from 'node:child_process'
import { resolve, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'

assert.equal(process.platform, 'darwin', '此对照使用 macOS 的进程模型')
const history = process.argv.includes('--history')
const limit = process.argv.includes('--compact') ? 1000 : 10000
const tauri = resolve('native/desktop/target/release/superconnectx')

function processes() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024
  })
  const map = new Map()
  for (const line of rows.split('\n')) {
    const fields = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/)
    if (fields)
      map.set(+fields[1], { parent: +fields[2], rss: +fields[3], name: basename(fields[4]) })
  }
  return map
}

async function run() {
  const before = processes()
  const start = performance.now()
  const child = spawn(tauri, ['--measure-idle'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 15000,
    env: {
      ...process.env,
      SCX_HISTORY_LIMIT: String(limit),
      SCX_HISTORY: history ? '8' : '0'
    }
  })
  const finished = once(child, 'exit')
  try {
    let output = ''
    for await (const data of child.stdout) {
      output += data
      if (output.includes('SCX_IDLE')) break
    }
    assert.ok(output.includes('SCX_IDLE'), '未完成页面挂载')
    const readyMs = Math.round(performance.now() - start)
    await delay(1200)
    const after = processes()
    assert.ok(after.has(child.pid))
    const ids = new Set([child.pid])
    for (let depth = 0; depth < 5; depth++) {
      for (const [pid, proc] of after) if (ids.has(proc.parent)) ids.add(pid)
    }
    // WebKit 辅助进程由 launchd 创建，无法靠 PPID 归属。只计入新增 PID，存在歧义就拒绝本轮。
    for (const name of ['WebContent', 'GPU', 'Networking']) {
      const found = [...after].filter(
        ([pid, p]) => !before.has(pid) && p.name === 'com.apple.WebKit.' + name
      )
      assert.equal(found.length, 1, '无法唯一识别 WebKit ' + name)
      ids.add(found[0][0])
    }
    const rssMiB = Math.round([...ids].reduce((sum, id) => sum + after.get(id).rss, 0) / 1024)
    const [code] = await finished
    assert.equal(code, 0)
    console.log({ readyMs, rssMiB, processes: ids.size })
    return { readyMs, rssMiB }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

const samples = []
for (let i = 0; i < 3; i++) samples.push(await run())
const median = (key) => samples.map((s) => s[key]).sort((a, b) => a - b)[1]
console.log(history ? limit + ' 行历史中位数' : '空闲中位数', {
  readyMs: median('readyMs'),
  rssMiB: median('rssMiB')
})
