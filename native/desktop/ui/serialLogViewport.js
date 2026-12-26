import { journalWindow } from './journalWindow.js'

export const MAX_JOURNAL_ROWS = 10000

export function viewportRange(first, last, center, capacity) {
  return journalWindow(first, last, center, capacity)
}

export function viewportCapacity(clientHeight, fontSize, minimum = 96) {
  return Math.max(minimum, Math.ceil(clientHeight / (fontSize * 1.5)) + 64)
}

// 在连续收包时复用重合的行，整段跳转时才重建视口。
export function planViewportPatch(currentStart, currentEnd, range) {
  let start = currentStart
  let end = currentEnd
  let clear = false
  if (range.start > end || range.end < start) {
    clear = true
    start = range.start
    end = start - 1
  }
  let removeHead = 0
  let removeTail = 0
  while (start < range.start) {
    removeHead++
    start++
  }
  while (end > range.end) {
    removeTail++
    end--
  }
  const prepend = start > range.start ? { start: range.start, end: start - 1 } : null
  const append = end < range.end ? { start: end + 1, end: range.end } : null
  return { clear, removeHead, removeTail, prepend, append, nextStart: range.start, nextEnd: range.end }
}

export function placeholderOffsets(start, end, first, last, lineHeight) {
  return {
    before: (start - first) * lineHeight,
    after: (last - end) * lineHeight
  }
}

export function clampPlaceSeq(savedSeq, first, last) {
  const seq = savedSeq ?? first
  return Math.max(first, Math.min(last, seq))
}

export function centerPlaceSeq(seq, clientHeight, lineHeight) {
  return seq + Math.ceil(clientHeight / lineHeight / 2)
}

export function placeScrollTop(seq, start, targetTop, saved) {
  return targetTop - 10 + (saved && seq === saved.seq ? saved.offset : 0)
}

// 屏外按单行估高，屏内以真实换行高度锚定。滚动条大跨度跳转也能直接定位。
export function anchorAtLayout({ y, head, tail, offsets, start, end, lineHeight }) {
  if (!offsets.length) return null
  if (y < head || y >= tail) {
    const base = y < head ? start : end + 1
    const delta = y - (y < head ? head : tail)
    const steps = Math.floor(delta / lineHeight)
    return { seq: base + steps, offset: delta - steps * lineHeight }
  }
  let a = 0
  let b = offsets.length
  while (b - a > 1) {
    const mid = (a + b) >> 1
    if (offsets[mid] <= y) a = mid
    else b = mid
  }
  return { seq: start + a, offset: y - offsets[a] }
}

export function scrollNeedsReposition({
  scrollTop,
  clientHeight,
  firstChildTop,
  lastChildTop,
  start,
  first,
  end,
  last,
  lineHeight
}) {
  const nearHead = start > first && scrollTop < firstChildTop + lineHeight * 12
  const nearTail =
    end < last && scrollTop + clientHeight > lastChildTop - lineHeight * 12
  return nearHead || nearTail
}

export function wheelFollowTarget({
  deltaY,
  autoScrollOnWheel,
  scrollHeight,
  scrollTop,
  clientHeight
}) {
  if (!autoScrollOnWheel) return null
  if (deltaY < 0) return false
  if (deltaY > 0 && scrollHeight - scrollTop - clientHeight <= deltaY + 1) return true
  return null
}

export function shouldResetAppend(rows, batch) {
  return rows.length > 0 && batch.length > 0 && batch[0].seq !== rows[rows.length - 1].seq + 1
}

// 合并新批次并裁掉超出上限或旧起始序号之前的历史行，保持行号连续顺序。
export function planAppend(rows, batch, oldest, maxRows = MAX_JOURNAL_ROWS) {
  if (!batch.length) return { rows, reset: false, remove: 0 }
  const reset = shouldResetAppend(rows, batch)
  const merged = (reset ? [] : rows).concat(batch)
  const first = merged[0]?.seq
  const remove = Math.max(0, merged.length - maxRows, (oldest ?? first) - first)
  return {
    rows: remove > 0 ? merged.slice(remove) : merged,
    reset,
    remove
  }
}

// 用收到的条数计数，环形缓冲淘汰旧行不应抵消新增记录。断序表示已切换数据源。
export function countUnseen(previous, appended, following, reset) {
  return following || reset ? 0 : previous + appended
}

export function isFocusEvicted(focusedSeq, firstSeq) {
  return focusedSeq !== null && focusedSeq !== undefined && focusedSeq < firstSeq
}
