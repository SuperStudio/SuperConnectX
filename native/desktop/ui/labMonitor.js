import { bounded, feed, prepare } from './lab'

// 只订阅本次勾选的会话。轮询串行化，异步结果必须仍属于同一次启动。
export function createMonitor({
  invoke,
  active,
  update,
  alert,
  archive,
  report,
  state,
  lost = () => {},
  now = Date.now
}) {
  let current
  function finish(run) {
    const incident = run.incident
    if (!incident) return
    run.incident = null
    clearTimeout(incident.timer)
    void archive({ ...incident.meta, rows: incident.rows }).catch(report)
  }
  function stop() {
    const run = current
    if (!run) return
    current = null
    clearTimeout(run.timer)
    clearTimeout(run.replyTimer)
    finish(run)
    state(false, 0)
    for (const t of run.targets) void feed(invoke, t.id, 'stop').catch(report)
  }
  function observe(run, rows) {
    const { keywords, before, after, auto } = run.options
    const hit = rows.find((row) => !row.tx && keywords.some((word) => row.text.includes(word)))
    if (run.incident) {
      const incident = run.incident
      incident.rows.push(...rows.filter((r) => r.at <= incident.meta.until))
      if (incident.rows.length >= 3000 || now() >= incident.meta.until) {
        incident.rows.length = Math.min(incident.rows.length, 3000)
        finish(run)
      }
    }
    if (hit) {
      for (const target of run.targets) {
        const line = rows.find(
          (row) => !row.tx && row.id === target.id && keywords.some((k) => row.text.includes(k))
        )
        if (line && now() >= (run.nextAlert.get(target.id) || 0)) {
          run.nextAlert.set(target.id, now() + 3000)
          alert(line)
        }
      }
      if (run.options.save && !run.incident && now() >= run.nextArchive) {
        const until = hit.at + after * 1000
        run.nextArchive = until + 3000
        run.incident = {
          meta: { hit, until },
          rows: run.rows.filter((r) => r.at >= hit.at - before * 1000 && r.at <= until),
          timer: setTimeout(() => finish(run), Math.max(0, until - now()) + 300)
        }
      }
    }
    // 自动应答只允许一个目标。延迟中合并重复命中，防止设备回显造成队列堆积。
    if (
      !auto ||
      !run.remaining ||
      run.replyTimer ||
      !rows.some((r) => !r.tx && r.text.includes(auto.match))
    )
      return
    run.replyTimer = setTimeout(async () => {
      const target = run.targets[0]
      if (current !== run) return
      if (!active(target)) return stop()
      try {
        await invoke('lab_step', { id: target.id, packet: run.packet })
        if (current === run) state(true, --run.remaining)
      } catch (e) {
        if (current === run) {
          report(e)
          stop()
        }
      } finally {
        run.replyTimer = null
      }
    }, auto.delay)
  }
  // 单路失败只回收该订阅。所有异步结果先核对本次启动对象，不能释放后来创建的队列。
  async function collect(run, action) {
    const results = await Promise.allSettled(
      run.targets.map(async (t) => {
        if (!active(t)) throw new Error('会话已变化')
        const batch = await feed(
          invoke,
          t.id,
          action,
          action === 'start' ? run.options.capacity : undefined
        )
        if (action === 'start') return []
        if (batch.dropped) {
          if (current === run) lost(t.id, batch.dropped)
          throw new Error('接收溢出，丢弃 ' + batch.dropped + ' 行')
        }
        return batch.rows.map((r) => ({ ...r, id: t.id, name: t.name }))
      })
    )
    if (current !== run) return []
    const rows = []
    run.targets = run.targets.filter((target, i) => {
      const result = results[i]
      if (result.status === 'fulfilled') {
        rows.push(...result.value)
        return true
      }
      report(target.name + ' 监视停止，' + String(result.reason))
      if (active(target)) void feed(invoke, target.id, 'stop').catch(report)
      return false
    })
    if (!run.targets.length) stop()
    return rows.sort((a, b) => a.at - b.at)
  }
  async function poll(run) {
    if (current !== run) return
    try {
      const rows = await collect(run, 'poll')
      if (current !== run) return
      if (rows.length) {
        run.rows = run.rows
          .concat(rows)
          .sort((a, b) => a.at - b.at)
          .slice(-3000)
        update(run.rows)
        observe(run, rows)
      }
      run.timer = setTimeout(() => poll(run), 250)
    } catch (e) {
      if (current === run) {
        report(e)
        stop()
      }
    }
  }
  async function start(targets, options) {
    if (!targets.length || current) throw new Error('请选择已连接的目标，并先停止旧监视')
    const { auto, before, after } = options
    bounded(before, 0, 120)
    bounded(after, 0, 120)
    if (auto) {
      if (targets.length !== 1 || !auto.match.trim() || !auto.send.trim())
        throw new Error('自动应答需要一个目标、关键词和应答命令')
      bounded(auto.count, 1, 1000)
      bounded(auto.delay, 100, 60000)
    }
    const run = (current = {
      targets,
      options,
      rows: [],
      nextAlert: new Map(),
      nextArchive: 0,
      remaining: auto?.count || 0
    })
    try {
      if (auto) [run.packet] = await prepare(invoke, [{ send: auto.send }], '', targets[0].encoding)
      if (current !== run) return
      await collect(run, 'start')
      if (current !== run) return
      state(true, run.remaining)
      update([])
      await poll(run)
    } catch (e) {
      if (current === run) {
        stop()
        throw e
      }
    }
  }
  return { start, stop }
}
