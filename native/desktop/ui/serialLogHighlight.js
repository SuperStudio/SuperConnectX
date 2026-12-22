// 按文本节点切分命中区间，避免替换设备文本导致 ANSI 颜色丢失或 HTML 注入。
// 纯函数部分只依赖节点文本，便于验证跨节点、多命中和当前项标记。
export function planTextHighlight(nodes, pattern, activeFrom = null) {
  const text = nodes.join('')
  pattern.lastIndex = 0
  let hit = pattern.exec(text)
  if (!hit) return null
  const result = []
  let offset = 0
  for (const data of nodes) {
    const limit = offset + data.length
    let start = 0
    const pieces = []
    while (hit && hit.index < limit) {
      const matchIndex = hit.index
      const from = Math.max(0, matchIndex - offset)
      const to = Math.min(data.length, pattern.lastIndex - offset)
      if (from > start) {
        pieces.push({ text: data.slice(start, from), mark: false, current: false })
      }
      pieces.push({
        text: data.slice(from, to),
        mark: true,
        current: activeFrom !== null && matchIndex === activeFrom
      })
      start = to
      if (pattern.lastIndex > limit) break
      // 零长度匹配时手动前进，避免正则停在原地无限循环。
      if (pattern.lastIndex === matchIndex) pattern.lastIndex = matchIndex + 1
      hit = pattern.exec(text)
    }
    if (start) {
      pieces.push({ text: data.slice(start), mark: false, current: false })
    }
    result.push({ pieces, changed: start > 0 })
    offset = limit
    if (!hit) break
  }
  return result
}

export function applySearchHighlight(el, pattern, activeFrom = null) {
  if (!pattern) return
  const text = el.textContent ?? ''
  pattern.lastIndex = 0
  if (!pattern.test(text)) return
  // 仅为当前渲染的行构造标记。同一个匹配跨 ANSI 样式节点时，各段都保留原样式。
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const nodes = []
  for (let node; (node = walker.nextNode());) nodes.push(node)
  const plan = planTextHighlight(
    nodes.map((node) => node.data),
    pattern,
    activeFrom
  )
  if (!plan) return
  for (let i = 0; i < plan.length; i++) {
    if (!plan[i].changed) continue
    const pieces = document.createDocumentFragment()
    for (const piece of plan[i].pieces) {
      if (!piece.mark) {
        pieces.append(piece.text)
        continue
      }
      const marker = document.createElement('mark')
      if (piece.current) marker.className = 'current'
      marker.textContent = piece.text
      pieces.append(marker)
    }
    nodes[i].replaceWith(pieces)
  }
}
