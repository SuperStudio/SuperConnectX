// 画面、读超时和文本日志落盘是三条独立间隔。
// 读超时 25 ms（Rust 侧 WAIT）决定新数据何时进入状态；有变化时交互终端 33 ms、串口日志 66 ms 再绘一帧。
// 文本日志默认 10 秒落盘（settings.js 的 logWriteInterval），0 表示每次读返回都写盘，持续有数据大约 40 次/秒。
export const FRAME_MS = { interactive: 33, log: 66 }

export function nextFrameDelay(changed, logMode) {
  if (!changed) return 0
  return logMode ? FRAME_MS.log : FRAME_MS.interactive
}

// 不带端口的离线布局按协议给默认端口。只有 SSH 用 22，避免分屏占位出现 127.0.0.1:23 的 SSH。
export function defaultPort(kind) {
  return kind === 'ssh' ? 22 : 23
}

// 串口和底部发送栏共享同一套封包规则。空白输入不发送，直接按键由 VT 单独处理。
export function sendOptions(preset, hex, newline, crc) {
  if (!preset) return { hex, newline, crc }
  const binary = preset.hexMode ?? hex
  return {
    hex: binary,
    newline: preset.appendNewline ?? (!binary && newline),
    crc: binary && preset.appendCrc === true
  }
}

export function buildHex(input, ending, method, checksum) {
  const raw = input.replace(/\s/g, '')
  if (raw.length > 32768 || !/^(?:[\da-fA-F]{2})+$/.test(raw)) return null
  const bytes = raw + ({ CRLF: '0D0A', LF: '0A', CR: '0D' }[ending] || '')
  const suffix = method ? checksum(method, bytes).hexResult : ''
  // 上限按实际写入字节计算，包含用户选择的行尾和校验后缀。
  if (bytes.length + suffix.length > 32768) return null
  return { bytes: bytes + suffix, checksum: suffix }
}

// 先用底栏的行尾和校验规则固化 HEX，生成的脚本必须裸发，避免执行时再次追加行尾或校验。
export function presetSteps(rows, defaults, checksum) {
  return rows.map((row) => {
    const options = sendOptions(row, defaults.hex, defaults.newline, false)
    const ending = options.newline ? defaults.ending : ''
    const delayMs = row.delay ?? 0
    if (!options.hex) return { send: row.command, eol: ending.toLowerCase() || 'none', delayMs }
    const packet = buildHex(row.command, ending, options.crc ? defaults.crcMethod : '', checksum)
    if (!packet) throw Error('请检查预设的 HEX 输入和长度')
    return { send: packet.bytes, hex: true, eol: 'none', delayMs }
  })
}

// 每个面板只允许一个尺寸请求在途。等待期间只提交最后的尺寸，避免旧字号晚到覆盖新网格。
export function createResizeQueue(apply) {
  let generation = 0
  let ready = Promise.resolve()
  return {
    get ready() {
      return ready
    },
    schedule(request) {
      const current = ++generation
      const task = ready.then(() => {
        if (current === generation) return apply(request)
      })
      // 原始任务向调用方报告异常，后续尺寸变化仍可继续提交。
      ready = task.catch(() => {})
      return task
    }
  }
}

// 每次执行只允许一个定时器，等上一包真正写完再安排下一包。
// 停止、换组、断开都使旧回调失效，避免延迟命令落入新连接。
export function createLoop(onStop) {
  let timer,
    generation = 0
  function stop() {
    generation++
    clearTimeout(timer)
    onStop()
  }
  function start(commands, send) {
    if (!commands.length) return
    clearTimeout(timer)
    const current = ++generation
    const items = commands.map((item) => ({ ...item }))
    let index = 0
    async function step() {
      if (current !== generation) return
      const item = items[index++ % items.length]
      const ok = await send(item)
      if (current !== generation) return
      if (!ok) return stop()
      timer = setTimeout(step, Math.max(100, Math.min(2147483647, Number(item.delay) || 0)))
    }
    return step()
  }
  return { start, stop }
}

export function updateHistory(list, text, limit) {
  if (!text.trim() || text.length > 16384) return list
  return [text, ...list.filter((x) => x !== text)].slice(0, limit)
}

export function historyMatches(list, draft) {
  const query = draft.trim().toLowerCase()
  return list.filter((item) => item.toLowerCase().includes(query))
}

// 断线 → 有限退避 → 核对原连接 → 尝试重连。关页、手动操作和改目标均使旧任务失效。
export function createReconnect(eligible, attempt, exhausted, countdown = () => {}) {
  let generation = 0,
    timer
  function cancel() {
    generation++
    clearTimeout(timer)
    countdown(0)
  }
  function start() {
    cancel()
    const ticket = generation
    function schedule(count) {
      // 用截止时间计算剩余秒数，后台计时器降频后不会额外等待一轮。
      const deadline = Date.now() + 1000 * 2 ** count
      async function tick() {
        const remainingMs = Math.max(0, deadline - Date.now())
        countdown(Math.ceil(remainingMs / 1000))
        if (remainingMs) {
          timer = setTimeout(tick, Math.min(1000, remainingMs))
          return
        }
        if (ticket !== generation || !eligible()) return
        const connected = await attempt()
        if (connected || ticket !== generation) return
        if (count < 5) schedule(count + 1)
        else exhausted()
      }
      void tick()
    }
    schedule(0)
  }
  return { start, cancel }
}

export function decodeHistory(bytes, encoding) {
  if (encoding === 'hex')
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')
  if (encoding === 'latin1' || encoding === 'ascii')
    return Array.from(bytes, (b) =>
      encoding === 'ascii' && b > 127 ? '�' : String.fromCharCode(b)
    ).join('')
  const aliases = { utf16le: 'utf-16le', utf16be: 'utf-16be', latin2: 'iso-8859-2' }
  return new TextDecoder(aliases[encoding] || encoding).decode(bytes)
}
