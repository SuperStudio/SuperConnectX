// 调试台的输入和会话快照都在开始时固定。每次写入前再检查 ID，不能追随重连后的同名标签。
export const tool = (invoke, request) => invoke('lab_tool', { request })

// 默认按主机接收时间对齐。模板必须看到原始行首，且不同会话的起止事件不能配成一对。
export function diagnosticSources(rows, useTemplate) {
  const sources = new Map()
  for (const row of rows) {
    if (row.tx) continue
    if (!sources.has(row.id)) sources.set(row.id, [])
    const prefix = useTemplate ? '' : new Date(row.at).toISOString().slice(0, 23) + ' '
    sources.get(row.id).push(prefix + row.text)
  }
  if (!sources.size) throw Error('请选择日志文件，或先在监视页采集数据')
  return Array.from(sources.values(), (lines) => lines.join('\n'))
}

export async function checkLogTemplate(invoke, template) {
  if (new TextEncoder().encode(template).length > 65536) throw Error('日志模板超过 64 KiB')
  return tool(invoke, { action: 'checkLogTemplate', template })
}

// 订阅期间最多一个请求在途。切换会话或模板 → 作废旧结果 → 清屏后再请求新窗口。
export function createDashboardReader(invoke, update, report) {
  let generation = 0,
    timer
  function stop() {
    generation++
    clearTimeout(timer)
    update(null)
  }
  function start(id, template) {
    stop()
    const token = generation
    async function refresh() {
      try {
        const result = await tool(invoke, { action: 'dashboard', id, template })
        if (token !== generation) return
        update(result)
        timer = setTimeout(refresh, 1000)
      } catch (e) {
        if (token !== generation) return
        stop()
        report(e)
      }
    }
    return refresh()
  }
  return { start, stop }
}

export function metricPath(samples) {
  if (samples.length < 2) return ''
  const low = Math.min(...samples)
  const high = Math.max(...samples)
  // 先缩放再做差值，避免正负极大有限值相减溢出。横轴按样本顺序，不假设采样等间隔。
  const scale = Math.max(Math.abs(low), Math.abs(high)) || 1
  const span = high / scale - low / scale
  return samples
    .map((v, i) => {
      const y = span ? 34 - (30 * (v / scale - low / scale)) / span : 19
      return (i ? 'L' : 'M') + ((i * 200) / (samples.length - 1)).toFixed(2) + ' ' + y.toFixed(2)
    })
    .join(' ')
}
export const feed = (invoke, id, action, capacity) =>
  invoke('lab_feed', { id, action, ...(capacity ? { capacity } : {}) })
export function exportLab(invoke, value, incident = false) {
  return tool(invoke, {
    action: 'export',
    content: JSON.stringify(value, null, 2),
    format: 'json',
    incident
  })
}
export function bounded(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error('请输入 ' + min + '–' + max + ' 之间的整数')
  return value
}
export function filePlan(bytes, chunk, delayMs) {
  bounded(bytes.length, 1, 16 * 1024 * 1024)
  bounded(chunk, 1, 16384)
  bounded(delayMs, 0, 600000)
  const length = bounded(Math.ceil(bytes.length / chunk), 1, 65536)
  // 按需取当前包，避免把整个 BIN 展开为 JS 数字数组。
  return {
    length,
    at: (i) => ({ data: Array.from(bytes.subarray(i * chunk, (i + 1) * chunk)), delayMs })
  }
}
export async function prepare(invoke, steps, variables, encoding = 'utf8') {
  return tool(invoke, {
    action: 'prepare',
    steps,
    variables: variables.split(/\r?\n/).filter(Boolean),
    encoding: encoding || 'utf8'
  })
}
export function createRunner({ invoke, active, record, now = Date.now }) {
  let current
  function stop() {
    if (!current || current.stopped) return
    current.stopped = true
    for (const wake of current.timers) wake()
    // 等取消请求返回后才允许启动下一批，避免晚到的取消中断同会话的新任务。
    current.cancel = Promise.allSettled(
      [...current.waiting].map((id) => feed(invoke, id, 'cancel'))
    )
  }
  function pause(run, ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(handle)
        run.timers.delete(wake)
        resolve()
      }
      const handle = setTimeout(wake, ms)
      run.timers.add(wake)
    })
  }
  async function send(run, target, plan, count, file, stress, keepReply) {
    const { id, name } = target
    const total = stress ? null : count * plan.length
    const deadline = stress ? now() + stress.durationMs : Infinity
    let delay = 0
    for (let i = 0; total === null || i < total; i++) {
      if (delay && !run.stopped) await pause(run, Math.min(delay, Math.max(0, deadline - now())))
      if (stress && now() >= deadline && !run.stopped) break
      const packet = plan.at(i % plan.length)
      const start = now()
      let status, error, reply
      try {
        if (!run.stopped && active(target)) {
          if (file) {
            await invoke('session_send', { id, data: packet.data })
            status = 'written'
          } else {
            run.waiting.add(id)
            const result = await invoke('lab_step', {
              id,
              packet: keepReply ? { ...packet, keepReply: true } : packet
            })
            status = result.status ?? result
            if (keepReply) reply = result.reply ?? undefined
          }
        }
      } catch (e) {
        status = 'error'
        error = String(e)
      } finally {
        run.waiting.delete(id)
      }
      if (run.stopped) status = 'cancelled'
      else if (!active(target)) status = 'disconnected'
      record({
        id,
        name,
        status,
        error,
        reply,
        iteration: Math.floor(i / plan.length) + 1,
        step: (i % plan.length) + 1,
        index: i + 1,
        total,
        bytes: file ? packet.data.length : packet.bytes,
        elapsedMs: now() - start
      })
      // 只有明确允许的超时或断言失败可以继续。断线、写错误和取消始终终止。
      const retry = stress?.keepGoing && ['failed', 'timeout'].includes(status)
      if (!retry && !['written', 'passed'].includes(status)) break
      delay = Math.max(
        packet.delayMs ?? 0,
        stress && (i + 1) % plan.length === 0 ? stress.intervalMs : 0
      )
    }
  }
  async function run(
    targets,
    { steps, variables = '', count = 1, file, stress, keepReply = false }
  ) {
    if (current) throw new Error('请先停止当前任务')
    if (!targets.length || new Set(targets.map((t) => t.id)).size !== targets.length)
      throw new Error('请选择已连接的目标')
    bounded(count, 1, 10000)
    if (stress) {
      if (targets.length !== 1 || file) throw Error('压测只支持单台设备脚本')
      bounded(stress.durationMs, 100, 7 * 86400000)
      bounded(stress.intervalMs, 100, 600000)
    }
    const task = (current = { stopped: false, waiting: new Set(), timers: new Set() })
    try {
      // 所有设备编码预检 → 并行下发 → 每台设备遇错独立停止，其他设备保留自己的结果。
      const plans = await Promise.all(
        targets.map((t) => file || prepare(invoke, steps, variables, t.encoding))
      )
      for (const plan of plans) bounded(count * plan.length, 1, 65536)
      if (!task.stopped)
        await Promise.all(
          targets.map((t, i) => send(task, t, plans[i], count, !!file, stress, keepReply))
        )
    } finally {
      await task.cancel
      current = null
    }
  }
  return { run, stop }
}

// 长测仅按毫秒记录频次。明细可滚动淘汰，累计结果和 P95 不受明细上限影响。
export function metrics() {
  const counts = {
    total: 0,
    success: 0,
    cancelled: 0,
    timeout: 0,
    disconnected: 0,
    elapsedMs: 0,
    maxMs: 0
  }
  const histogram = new Map()
  function add(row) {
    if (row.status === 'cancelled') {
      counts.cancelled++
      return
    }
    counts.total++
    if (['written', 'passed'].includes(row.status)) counts.success++
    if (['timeout', 'disconnected'].includes(row.status)) counts[row.status]++
    const ms = Math.max(0, Math.round(row.elapsedMs))
    counts.elapsedMs += ms
    counts.maxMs = Math.max(counts.maxMs, ms)
    histogram.set(ms, (histogram.get(ms) || 0) + 1)
  }
  function snapshot() {
    const n = counts.total || 1
    let rank = Math.ceil(n * 0.95),
      p95Ms = 0
    for (const [ms, freq] of [...histogram].sort((a, b) => a[0] - b[0])) {
      rank -= freq
      if (rank <= 0) {
        p95Ms = ms
        break
      }
    }
    return {
      ...counts,
      p95Ms,
      successRate: +((100 * counts.success) / n).toFixed(2),
      timeoutRate: +((100 * counts.timeout) / n).toFixed(2),
      averageMs: Math.round(counts.elapsedMs / n)
    }
  }
  return { add, snapshot }
}
export function summary(rows) {
  const stats = metrics()
  rows.forEach(stats.add)
  return stats.snapshot()
}

export function samples(rows, key) {
  if (!key) return []
  const values = []
  for (const row of rows) {
    const at = row.text.indexOf(key)
    if (at < 0 || row.tx) continue
    const hit = /^\s*[:=：]?\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(
      row.text.slice(at + key.length)
    )
    if (hit && Number.isFinite(Number(hit[1]))) values.push(Number(hit[1]))
  }
  return values.slice(-150)
}
export function timeMs(stamp) {
  const match = /^(\d\d):(\d\d):(\d\d)(?:[.,](\d+))?$/.exec(stamp)
  if (match)
    return (
      (+match[1] * 3600 + +match[2] * 60 + +match[3]) * 1000 +
      Number((match[4] || '').padEnd(3, '0').slice(0, 3))
    )
  return Date.parse(String(stamp).replace(' ', 'T'))
}
export function intervalMs(a, b) {
  const delta = timeMs(b) - timeMs(a)
  if (!Number.isFinite(delta)) return null
  return delta < 0 && /^\d\d:/.test(a) ? delta + 86400000 : delta
}
export function convert(value, kind) {
  const text = value.trim()
  if (!text) return null
  if (kind === '时间戳') {
    const ms = /^\d{10}$/.test(text)
      ? Number(text) * 1000
      : /^\d{13}$/.test(text)
        ? Number(text)
        : timeMs(text)
    if (!Number.isFinite(ms)) throw new Error('请输入秒、毫秒时间戳或日期时间')
    return { 毫秒: ms, UTC: new Date(ms).toISOString(), 本地: new Date(ms).toLocaleString() }
  }
  let data
  if (kind === 'HEX') {
    const hex = text.replace(/0x|\s/gi, '')
    if (!/^(?:[\da-f]{2})+$/i.test(hex)) throw new Error('请输入完整 HEX 字节')
    data = Uint8Array.from(hex.match(/../g), (s) => parseInt(s, 16))
  } else if (kind === '十进制') {
    if (!/^\d+(?:(?:\s*,\s*|\s+)\d+)*$/.test(text))
      throw new Error('请输入十进制字节，以空格或逗号分隔')
    data = Uint8Array.from(text.split(/[,\s]+/), (s) => bounded(Number(s), 0, 255))
  } else data = new TextEncoder().encode(value)
  return {
    HEX: Array.from(data, (n) => n.toString(16).padStart(2, '0'))
      .join(' ')
      .toUpperCase(),
    十进制: Array.from(data).join(' '),
    'ASCII / UTF-8': new TextDecoder().decode(data)
  }
}

export async function confirmPaste(text, target, current, confirm, write) {
  if (!text || !target) return
  if (/[\r\n]/.test(text)) {
    try {
      await confirm(text.split(/\r\n?|\n/).length)
    } catch {
      return
    }
  }
  // 系统剪贴板读取和确认框均可能跨越重连，晚到的文本不能发给新会话。
  if (target === current()) write(text)
}

// 回放游标表示已经显示的行数。暂停或变速时记住日志时间中的剩余间隔，不能重等整段。
export function createPlayback({ rows, cursor, playing, speed, gap }) {
  let timer, started, multiplier, remaining
  let preview = true
  function pause() {
    if (!playing.value) return
    clearTimeout(timer)
    remaining = Math.max(0, remaining - (Date.now() - started) * multiplier)
    playing.value = false
  }
  function seek(index, initial = false) {
    pause()
    remaining = undefined
    cursor.value = index
    preview = initial
  }
  function schedule() {
    const i = cursor.value
    if (i >= rows.value.length) {
      playing.value = false
      return
    }
    multiplier = speed.value
    started = Date.now()
    remaining ??= i
      ? Math.max(
          0,
          gap
            ? gap(rows.value[i - 1], rows.value[i])
            : (intervalMs(rows.value[i - 1].time, rows.value[i].time) ?? 250)
        )
      : 0
    timer = setTimeout(
      () => {
        cursor.value++
        remaining = undefined
        schedule()
      },
      Math.min(2147483647, remaining / multiplier)
    )
  }
  function play() {
    if (playing.value) return pause()
    if (preview || cursor.value === rows.value.length) seek(0)
    playing.value = true
    schedule()
  }
  return { pause, seek, play }
}

// 原生侧每次 drain 只返回增量。前端合并后再次限流，防止长时间抓包耗尽 WebView 内存。
export function mergeTrace(trace, batch) {
  const frames = trace.frames.concat(batch.frames)
  let size = frames.reduce((sum, f) => sum + f.bytes, 0)
  let start = 0
  while (frames.length - start > 8192 || size > 4 * 1024 * 1024) size -= frames[start++].bytes
  return { version: 1, dropped: trace.dropped + batch.dropped + start, frames: frames.slice(start) }
}

export function createCapture({ invoke, update, report, state }) {
  let current
  async function start(id) {
    if (current) throw Error('请先停止抓包')
    const run = { id }
    current = run
    try {
      run.ready = feed(invoke, id, 'capture')
      await run.ready
      let data = { version: 1, dropped: 0, frames: [] }
      update(data)
      state(id)
      run.append = (batch) => {
        if (!batch.frames.length && !batch.dropped) return
        data = mergeTrace(data, batch)
        update(data)
      }
      function schedule() {
        if (!run.ending) run.timer = setTimeout(poll, 250)
      }
      async function poll() {
        try {
          run.pending = feed(invoke, id, 'drain').then(run.append)
          await run.pending
          schedule()
        } catch (error) {
          // 断线时保留已经读取的部分，标记为不完整，禁止导出缺少尾部的脚本。
          if (!run.ending) void stop().catch(report)
          report(error)
        }
      }
      schedule()
    } catch (error) {
      current = undefined
      throw error
    }
  }
  function stop() {
    const run = current
    if (!run) return
    if (run.ending) return run.ending
    // 先等正在返回的增量，再取最后一批，避免停止按钮与轮询互换顺序、漏掉最后一条发送。
    clearTimeout(run.timer)
    run.ending = (async () => {
      try {
        await run.ready
        await run.pending?.catch(() => run.append({ frames: [], dropped: 1 }))
        run.append(await feed(invoke, run.id, 'finish'))
      } catch (error) {
        run.append?.({ frames: [], dropped: 1 })
        throw error
      } finally {
        current = undefined
        state(null)
      }
    })()
    return run.ending
  }
  return { start, stop }
}
