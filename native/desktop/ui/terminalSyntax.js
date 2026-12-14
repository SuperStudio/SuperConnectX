// 只对当前帧建立 UTF-16 索引。匹配跨软折行时保留原网格的位置和宽度。
export async function decorateTerminal(frame, rules, match) {
  if (!rules?.length || frame.alternate || !frame.text) return frame
  const { spans, text } = frame
  const wrapped = new Set(frame.wrapped)
  const lines = [''],
    runs = []
  let row = 0,
    x = 0,
    start = 0
  for (let i = 0; i < spans.length; i += 7) {
    const [left, y, width, fg, bg, style, end] = spans.slice(i, i + 7)
    while (row < y) {
      if (!wrapped.has(row++)) lines.push('')
      x = 0
    }
    const line = lines.length - 1
    lines[line] += ' '.repeat(Math.max(0, left - x))
    const part = text.slice(start, end)
    runs.push({
      left,
      y,
      width,
      fg,
      bg,
      style,
      start,
      end,
      line,
      offset: lines[line].length,
      ascii: /^[ -~]+$/.test(part) && width === part.length
    })
    lines[line] += part
    x = left + width
    start = end
  }
  const matches = await match(lines)
  if (!matches.length) return frame
  const mask = lines.map((line) => new Uint8Array(line.length))
  for (const [line, rule, from, to] of matches) mask[line].fill(rule + 1, from, to)
  const color = (value, fallback) => {
    if (!value) return fallback
    const hex =
      value.length <= 5 ? [...value.slice(1, 4)].map((c) => c + c).join('') : value.slice(1, 7)
    return 0x1000000 | parseInt(hex, 16)
  }
  const output = []
  for (const run of runs) {
    const { left, y, width, fg, bg, style, start, end, line, offset, ascii } = run
    if (fg !== 256 || bg !== 257) {
      output.push(left, y, width, fg, bg, style, end)
      continue
    }
    // 合并相邻同样式 ASCII。中文、组合字符和 emoji 不能拆开。
    for (let pos = start; pos < end;) {
      const id = mask[line][offset + pos - start]
      let next = ascii ? pos + 1 : end
      while (next < end && mask[line][offset + next - start] === id) next++
      const rule = rules[id - 1]
      const flags =
        style | (rule?.bold ? 1 : 0) | (rule?.italic ? 2 : 0) | (rule?.underline ? 4 : 0)
      output.push(
        left + pos - start,
        y,
        ascii ? next - pos : width,
        color(rule?.foreground, fg),
        color(rule?.background, bg),
        flags,
        next
      )
      pos = next
    }
  }
  return { ...frame, spans: output }
}
