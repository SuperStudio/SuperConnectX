import { parseAnsiToSegments } from '../../../apps/superconnectx/src/renderer/src/utils/AnsiParser'

export function rowPrefix(row, sendLabel, recvLabel) {
  return row.tx ? sendLabel : recvLabel
}

export function rowDisplayText(row, options) {
  if (row.edited != null) return row.edited
  const label = rowPrefix(row, options.sendLabel, options.recvLabel)
  const text = row.text.includes('\x1b') ? parseAnsiToSegments(row.text).cleanText : row.text
  return (
    (options.timestamp ? '[' + row.time + '] ' : '') +
    (label ? label + ' ' : '') +
    text
  )
}

// 只有打开过滤面板时才生成过滤文本，平时跳过屏外 ANSI 解码。
export function filteredLogLines(rows, options) {
  return rows.map((row) => ({ lineNumber: row.seq, text: rowDisplayText(row, options) }))
}

// 把 ANSI 文本拆成普通片段与带样式的片段，保留段间原文顺序供 render 写入 span。
export function ansiRowParts(text) {
  const { cleanText, segments } = parseAnsiToSegments(text)
  const parts = []
  let last = 0
  for (const part of segments) {
    if (part.start > last) {
      parts.push({ text: cleanText.slice(last, part.start), style: null })
    }
    parts.push({ text: cleanText.slice(part.start, part.end), style: part.style })
    last = part.end
  }
  if (last < cleanText.length) {
    parts.push({ text: cleanText.slice(last), style: null })
  }
  return parts
}

// 一条记录占一个模型行。换行由模型负责，避免设备内嵌换行打乱过滤结果与序号的映射。
export function editorLine(text) {
  return text.replace(/[\r\n]/g, ' ')
}
