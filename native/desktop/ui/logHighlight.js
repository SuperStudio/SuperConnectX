import { syntaxMatches } from './settings'

// Rust 返回 UTF-16 区间，沿已有节点插入样式。先出现的规则优先，搜索标记优先于规则背景。
function styleRow(row, hits, rules) {
  const tree = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const nodes = []
  for (let node; (node = tree.nextNode());) nodes.push(node)
  hits.sort((a, b) => a[2] - b[2] || a[1] - b[1])
  let offset = 0,
    i = 0,
    used = 0
  for (const node of nodes) {
    const end = offset + node.length
    let cursor = 0
    const fragment = document.createDocumentFragment()
    while (i < hits.length && hits[i][2] < end) {
      const [, index, a, b] = hits[i]
      const from = Math.max(a, offset, used) - offset
      const to = Math.min(end, b) - offset
      if (from < to) {
        if (cursor < from) fragment.append(node.data.slice(cursor, from))
        const r = rules[index]
        const el = document.createElement('span')
        el.className = 'log-rule'
        if (r.foreground) el.style.color = r.foreground
        if (r.background && !node.parentElement.closest('mark'))
          el.style.backgroundColor = r.background
        if (r.bold) el.style.fontWeight = 'bold'
        if (r.italic) el.style.fontStyle = 'italic'
        if (r.underline) el.style.textDecoration = 'underline'
        el.textContent = node.data.slice(from, to)
        fragment.append(el)
        cursor = to
        used = offset + to
      }
      if (b > end) break
      i++
    }
    if (cursor) {
      fragment.append(node.data.slice(cursor))
      node.replaceWith(fragment)
    }
    if (i === hits.length) break
    offset = end
  }
}

// 只处理新增且仍挂载的行。每个面板最多一次在途调用，连续收包时合并后续更新。
export function rulePainter(report) {
  const pending = new Set()
  let running = false,
    failed
  async function flush() {
    if (running) return
    running = true
    try {
      while (pending.size) {
        const entries = [...pending].filter(({ node }) => node.isConnected)
        pending.clear()
        if (!entries.length) continue
        const rules = entries[0].rules
        if (failed === rules) continue
        const rows = entries.filter((e) => e.rules === rules).map((e) => e.node)
        try {
          const matches = await syntaxMatches(
            rules,
            rows.map((el) => el.textContent)
          )
          const byRow = new Map()
          for (const hit of matches) {
            if (!byRow.has(hit[0])) byRow.set(hit[0], [])
            byRow.get(hit[0]).push(hit)
          }
          for (const [i, hits] of byRow) if (rows[i].isConnected) styleRow(rows[i], hits, rules)
        } catch (e) {
          failed = rules
          report(String(e))
        }
      }
    } finally {
      running = false
    }
  }
  return (node, rules) => {
    if (!rules?.length || failed === rules) return
    pending.add({ node, rules })
    if (!running && pending.size === 1) queueMicrotask(flush)
  }
}

// 原生选区保持可复制。CSS Highlight 只给当前日志视口添加标记，选区变化不会改写文本。
export function occurrencePainter(root) {
  if (!window.CSS?.highlights || typeof Highlight !== 'function') return () => {}
  const tag = 'scx-occurrences'
  const marks = new Highlight()
  function update() {
    const selection = window.getSelection()
    if (CSS.highlights.get(tag) === marks) CSS.highlights.delete(tag)
    marks.clear()
    if (
      !selection ||
      selection.isCollapsed ||
      !root.contains(selection.anchorNode) ||
      !root.contains(selection.focusNode)
    )
      return
    const text = selection.toString()
    if (!text.trim() || text.length > 256 || /[\r\n]/.test(text)) return
    for (const row of root.children) {
      const line = row.textContent
      let pos = line.indexOf(text)
      if (pos < 0) continue
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let base = 0,
        range
      for (let node; pos >= 0 && (node = walker.nextNode());) {
        while (pos < base + node.length && pos >= 0) {
          if (!range) {
            range = new Range()
            range.setStart(node, pos - base)
          }
          if (pos + text.length > base + node.length) break
          range.setEnd(node, pos + text.length - base)
          marks.add(range)
          range = null
          if (marks.size >= 8192) break
          pos = line.indexOf(text, pos + text.length)
        }
        if (marks.size >= 8192) break
        base += node.length
      }
      if (marks.size >= 8192) break
    }
    CSS.highlights.set(tag, marks)
  }
  document.addEventListener('selectionchange', update)
  const observer = new MutationObserver(() => {
    if (marks.size) update()
  })
  observer.observe(root, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    document.removeEventListener('selectionchange', update)
    if (CSS.highlights.get(tag) === marks) CSS.highlights.delete(tag)
  }
}
