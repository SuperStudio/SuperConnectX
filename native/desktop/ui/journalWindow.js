// 收到的行号连续递增。保留完整的可回看范围，只给视口与少量前后缓冲区建立 DOM。
export function journalWindow(first, last, center, capacity) {
  const size = Math.min(last - first + 1, capacity)
  const start = Math.min(last - size + 1, Math.max(first, center - Math.floor(size / 2)))
  return { start, end: start + size - 1 }
}

// 只保存当前选择、首尾三个位置。高频关键字无需构造数万条匹配记录。
export function searchPattern(query, sensitive) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), sensitive ? 'gu' : 'giu')
}
export function findText(rows, display, query, sensitive, index) {
  let count = 0,
    hit = null,
    current = 0
  if (query) {
    const pattern = searchPattern(query, sensitive)
    for (const row of rows) {
      const text = display(row)
      pattern.lastIndex = 0
      for (let match; (match = pattern.exec(text)); count++) {
        if (!count || index < 0 || index === count) {
          current = count
          hit = { seq: row.seq, from: match.index, to: pattern.lastIndex }
        }
      }
    }
  }
  return { current, count, hit }
}
