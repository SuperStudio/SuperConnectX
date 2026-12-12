// 从 Rust 已绘制的快照还原屏幕坐标。只有 ASCII 字符会合并成多格文本段，
// 中文、组合字符和 emoji 按完整字形复制。隐藏文本不会出现在绘制帧中。
export function screenSelection({ spans, text, wrapped }, cols, rows, a, b) {
  const first = Math.min(a, b),
    last = Math.max(a, b)
  const soft = new Set(wrapped)
  let string = '',
    offset = 0
  const starts = [],
    ends = []
  function add(value, start, end = start) {
    string += value
    for (let i = 0; i < value.length; i++) {
      starts.push(start)
      ends.push(end)
    }
  }
  let p = 0
  for (let row = 0; row < rows; row++) {
    let x = 0
    const base = row * cols
    if (row && !soft.has(row - 1)) add('\n', base - 0.5)
    while (p < spans.length && spans[p + 1] === row) {
      const left = spans[p],
        width = spans[p + 2],
        end = spans[p + 6]
      while (x < left) add(' ', base + x++)
      const part = text.slice(offset, end)
      if (width > 1 && /^[\x20-\x7e]+$/.test(part)) {
        for (const char of part) add(char, base + x++)
      } else {
        add(part, base + x, base + x + width - 1)
        x += width
      }
      offset = end
      p += 7
    }
  }
  let from = 0,
    to = ends.length
  while (from < to && ends[from] < first) from++
  while (to > from && starts[to - 1] > last) to--
  const value = string.slice(from, to)
  const hits = []
  if (value.trim() && value.length <= 256 && !value.includes('\n')) {
    for (let i = string.indexOf(value); i >= 0; i = string.indexOf(value, i + value.length)) {
      hits.push([starts[i], ends[i + value.length - 1]])
      if (hits.length === 8192) break
    }
  }
  return { value, hits }
}
