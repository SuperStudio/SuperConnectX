import { tool } from './lab'

const maxBytes = 64 * 1024
export function appendCliChunk(previous, { base64, next, lost }) {
  const binary = atob(base64)
  if (
    !Number.isSafeInteger(next) ||
    !Number.isSafeInteger(lost) ||
    lost < 0 ||
    binary.length > maxBytes ||
    next !== (previous?.next ?? 0) + lost + binary.length
  )
    throw Error('CLI 接收位置不连续，请重新选择会话')
  if (previous && next === previous.next) return previous
  // 遗漏之后不得把半个 UTF-8 字符、协议帧或曲线与新数据拼起来。
  const retained = !lost && previous ? Math.min(previous.bytes.length, maxBytes - binary.length) : 0
  const bytes = new Uint8Array(retained + binary.length)
  if (retained) bytes.set(previous.bytes.subarray(-retained))
  for (let i = 0; i < binary.length; i++) bytes[retained + i] = binary.charCodeAt(i)
  return { bytes, next, lost: (previous?.lost ?? 0) + lost }
}

export function cliText(bytes, hex) {
  // 每次按当前窗口解码，使切换模式无需重新订阅。保留末尾半字符等待下个接收批次。
  if (!hex) return new TextDecoder().decode(bytes, { stream: true })
  const lines = []
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push(
      Array.from(bytes.subarray(i, i + 16), (b) => b.toString(16).padStart(2, '0'))
        .join(' ')
        .toUpperCase()
    )
  }
  return lines.join('\n')
}

export function bytePath(bytes) {
  const recent = bytes.subarray(-256)
  return Array.from(
    recent,
    (b, i) => (i * 510) / Math.max(1, recent.length - 1) + ',' + (86 - (80 * b) / 255)
  ).join(' ')
}

// 选择会话 → 只在上一次读取完成后安排下一次 → 收起时取消订阅。
// 已经发出的读取可能晚到，必须同时隔离成功与失败结果。这里从不发送关闭会话的命令。
export function createCliReader(invoke, update, report) {
  let current
  function stop() {
    clearTimeout(current?.timer)
    current = null
  }
  async function poll(run) {
    try {
      const row = await tool(invoke, { action: 'cliRead', id: run.id, offset: run.data?.next ?? 0 })
      if (current !== run) return
      const data = appendCliChunk(run.data, row)
      if (run.data !== data) update(data)
      run.data = data
      if (current === run) run.timer = setTimeout(() => poll(run), 200)
    } catch (e) {
      if (current !== run) return
      stop()
      report(e)
    }
  }
  function start(id) {
    stop()
    current = { id }
    void poll(current)
  }
  return { start, stop }
}
