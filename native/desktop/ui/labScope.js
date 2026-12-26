import { tool } from './lab'
let generation = 0

// 订阅建立 → 定时拉取 → 停止并释放。停止时只等启动回执，不等正在计算的旧波形。
export function createScope(invoke, update, report) {
  let current, latestToken
  const call = (run, op, input) =>
    tool(invoke, {
      action: 'scope',
      id: run.id,
      token: run.token,
      op,
      encoding: run.encoding,
      input
    })
  function stop() {
    latestToken = null
    return release()
  }
  async function release() {
    const run = current
    if (!run) return
    current = null
    clearTimeout(run.timer)
    try {
      await run.ready
    } catch {
      return
    }
    await call(run, 'stop')
  }
  async function poll(run) {
    if (current !== run) return
    try {
      const data = await call(run, 'poll')
      if (current !== run) return
      await update(data)
      if (current === run) run.timer = setTimeout(() => poll(run), 200)
    } catch (e) {
      if (current !== run) return
      try {
        await release()
      } catch {
        /* 原会话已断开，优先保留读取错误 */
      }
      // 释放期间用户可能已手动停止或重新开始，旧错误不能关掉刚启动的采集。
      if (latestToken === run.token) report(e)
    }
  }
  async function start(target, input) {
    if (current) throw Error('正在示波')
    const run = (current = {
      id: target.id,
      encoding: target.encoding || 'utf8',
      token: 'scope-' + Date.now() + '-' + ++generation
    })
    latestToken = run.token
    run.ready = call(run, 'start', input)
    try {
      await run.ready
      if (current === run) run.timer = setTimeout(() => poll(run), 200)
    } catch (e) {
      if (current === run) {
        current = null
        throw e
      }
    }
  }
  return { start, stop }
}
export function appendScopeBatch(live, batch) {
  const { bytes, histogram, decoded, ...stats } = batch
  const { samples = [], skipped = 0, omitted = 0, continuousSamples = 0 } = decoded || {}
  const reset = skipped > 0 || omitted > 0
  // 同一次轮询内也可能先后收到两段有效帧。失步后只保留末段，末尾是坏帧时窗口为空。
  const tail = skipped ? samples.slice(samples.length - continuousSamples) : samples
  return {
    ...live,
    ...(reset ? { analysis: { spectrum: [] }, trend: [] } : {}),
    received: live.received + samples.length + omitted,
    omitted: live.omitted + omitted,
    skipped: live.skipped + skipped,
    timeline: [...live.timeline.slice(-599), { ...stats, pending: decoded?.pending }],
    bytes: [...live.bytes, ...bytes].slice(-4096),
    histogram,
    samples: reset ? tail : [...live.samples, ...tail].slice(-8192)
  }
}
export const trafficTabs = ['吞吐', '频次', '间隔', '字节', '分布']
export const signalTabs = ['波形', '频谱', '主频']
export function plot(tab, stats) {
  const { timeline, bytes, histogram, samples, fields, rate, analysis, trend } = stats
  const scale = (data, step = 1) => data.map((_, i) => i * step)
  const single = (data, xUnit, yUnit, name, step) => ({
    x: scale(data, step),
    xUnit,
    yUnit,
    lines: [{ name, data }]
  })
  if (tab === '分布') return single(histogram, 'HEX', '次', 'RX')
  if (tab === '字节') return single(bytes, '序号', '码值', 'RX')
  if (tab === '频谱') return single(analysis.spectrum, 'Hz', '幅值', '峰值', analysis.resolution)
  if (tab === '主频')
    return {
      x: trend.map((t) => t.at / 1000),
      xUnit: 's',
      yUnit: 'Hz',
      lines: [{ name: '主频', data: trend.map((t) => t.value) }]
    }
  if (tab === '波形')
    return {
      x: scale(samples, 1000 / rate),
      xUnit: 'ms',
      yUnit: '值',
      lines: fields.map((name) => ({ name, data: samples.map((row) => row[name]) }))
    }
  const [key, yUnit] = { 吞吐: ['PerSec', 'B/s'], 间隔: ['GapMs', 'ms'], 频次: ['Ops', '次/s'] }[
    tab
  ]
  return {
    x: timeline.map((t) => t.atMs / 1000),
    xUnit: 's',
    yUnit,
    lines: ['rx', 'tx'].map((k) => ({
      name: k.toUpperCase(),
      data: timeline.map((t) => t[k + key])
    }))
  }
}
// 跳过缺测点再连起来会造成虚假高频，只取所选通道末尾连续的样本。
export function continuous(samples, key) {
  const values = samples.map((row) => row[key])
  return values.slice(values.findLastIndex((n) => !Number.isFinite(n)) + 1)
}
export function format(n) {
  if (!Number.isFinite(n)) return '—'
  return String(+n.toPrecision(5))
}
export function seriesPath(data, x, y, start, end, bars, baseline) {
  let d = '',
    move = true
  for (let i = start; i < end; i++) {
    if (!Number.isFinite(data[i])) {
      move = true
      continue
    }
    const a = x(i).toFixed(2),
      b = y(data[i]).toFixed(2)
    d += bars ? 'M' + a + ' ' + baseline + 'V' + b : (move ? 'M' : 'L') + a + ' ' + b
    if (move && !bars) d += 'l.1 0'
    move = false
  }
  return d
}
