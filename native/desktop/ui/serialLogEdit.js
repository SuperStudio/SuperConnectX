import { editRow } from './journalEdit.js'

export function resolveEditedRow(rows, firstSeq, seqAttr) {
  const seq = Number(seqAttr)
  const index = seq - firstSeq
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return null
  return rows[index] ?? null
}

// 只把可编辑文本写回内存副本，行号按 seq 稳定定位，避免滚动淘汰后编辑错位。
export function commitRowEdit(target, editable, rows, firstSeq, applyEdit = editRow) {
  const node = target?.closest?.('[data-seq]')
  if (!node || !editable) return null
  const row = resolveEditedRow(rows, firstSeq, node.dataset.seq)
  if (!row) return null
  applyEdit(row, node.textContent ?? '')
  return row
}
