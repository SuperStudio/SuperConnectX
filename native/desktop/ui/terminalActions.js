// 串口和底部发送栏共享同一套封包规则。空白输入不发送，直接按键由 VT 单独处理。
export function buildHex(input, ending, method, checksum) {
  const raw = input.replace(/\s/g, '')
  if (raw.length > 32768 || !/^(?:[\da-fA-F]{2})+$/.test(raw)) return null
  const bytes = raw + ({ CRLF: '0D0A', LF: '0A', CR: '0D' }[ending] || '')
  const suffix = method ? checksum(method, bytes).hexResult : ''
  // 上限按实际写入字节计算，包含用户选择的行尾和校验后缀。
  if (bytes.length + suffix.length > 32768) return null
  return { bytes: bytes + suffix, checksum: suffix }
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
    const items = commands.map(({ command, delay }) => ({ command, delay }))
    let index = 0
    async function step() {
      if (current !== generation) return
      const item = items[index++ % items.length]
      const ok = await send(item.command)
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
