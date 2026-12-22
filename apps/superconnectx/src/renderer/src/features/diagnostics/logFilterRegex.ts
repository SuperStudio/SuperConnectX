import type { LogFilterLine } from './logFilterTypes'

export interface CompiledFilterRegex {
  regex: RegExp | null
  globalRegex: RegExp | null
  error: string
}

export interface FilterHighlightSegment {
  text: string
  matched: boolean
}

export function compileFilterRegex(pattern: string, fallbackError = ''): CompiledFilterRegex {
  const raw = pattern.trim()
  if (!raw) return { regex: null, globalRegex: null, error: '' }
  try {
    // 遵循当前 WebView 的 JavaScript 正则语法。
    return { regex: new RegExp(raw), globalRegex: new RegExp(raw, 'g'), error: '' }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return { regex: null, globalRegex: null, error: message || fallbackError }
  }
}

export function filterMatchedLines(
  lines: LogFilterLine[],
  regex: RegExp | null
): LogFilterLine[] {
  if (!regex || !lines.length) return []
  const result: LogFilterLine[] = []
  for (const line of lines) {
    if (!line.text.trim()) continue
    regex.lastIndex = 0
    if (regex.test(line.text)) result.push(line)
  }
  return result
}

// 将一行文本拆分为「普通文本」与「匹配文本」片段数组，匹配片段用于黄色背景高亮。
export function splitFilterHighlights(
  text: string,
  globalRegex: RegExp | null
): FilterHighlightSegment[] {
  if (!globalRegex) return [{ text, matched: false }]
  const segments: FilterHighlightSegment[] = []
  let lastIndex = 0
  globalRegex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = globalRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), matched: false })
    }
    segments.push({ text: match[0], matched: true })
    lastIndex = match.index + match[0].length
    // 避免空匹配导致无限循环
    if (match[0].length === 0) globalRegex.lastIndex++
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), matched: false })
  }
  return segments
}

export function isSameMatchedLines(a: LogFilterLine[], b: LogFilterLine[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].lineNumber !== b[i].lineNumber || a[i].text !== b[i].text) return false
  }
  return true
}
