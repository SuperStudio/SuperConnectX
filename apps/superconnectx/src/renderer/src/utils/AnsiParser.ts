// ===== ANSI SGR 颜色解析 =====

// 只匹配 CSI SGR 序列 (\e[...m)
export const ANSI_SGR_REGEX = /\u001b\[([\d;]*)m/g

/** ANSI 3-bit 标准色映射 */
export const ANSI_FG_COLORS: Record<number, string> = {
  30: '#0C0C0C', 31: '#C50F1F', 32: '#13A10E', 33: '#C19C00',
  34: '#0037DA', 35: '#881798', 36: '#3A96DD', 37: '#CCCCCC'
}

/** ANSI 亮色映射 (90-97) */
export const ANSI_FG_BRIGHT: Record<number, string> = {
  90: '#767676', 91: '#E74856', 92: '#16C60C', 93: '#F9F1A5',
  94: '#3B78FF', 95: '#B4009E', 96: '#61D6D6', 97: '#F2F2F2'
}

/** ANSI 背景色映射 */
export const ANSI_BG_COLORS: Record<number, string> = {
  40: '#0C0C0C', 41: '#C50F1F', 42: '#13A10E', 43: '#C19C00',
  44: '#0037DA', 45: '#881798', 46: '#3A96DD', 47: '#CCCCCC'
}

export const ANSI_BG_BRIGHT: Record<number, string> = {
  100: '#767676', 101: '#E74856', 102: '#16C60C', 103: '#F9F1A5',
  104: '#3B78FF', 105: '#B4009E', 106: '#61D6D6', 107: '#F2F2F2'
}

export interface AnsiStyleState {
  fg: string | null
  bg: string | null
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
}

export function makeDefaultState(): AnsiStyleState {
  return { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false }
}

export function cloneState(s: AnsiStyleState): AnsiStyleState {
  return { fg: s.fg, bg: s.bg, bold: s.bold, dim: s.dim, italic: s.italic, underline: s.underline }
}

export function isDefaultState(s: AnsiStyleState): boolean {
  return !s.fg && !s.bg && !s.bold && !s.dim && !s.italic && !s.underline
}

/** 获取 256 色 */
function get256Color(code: number): string {
  if (code < 16) {
    return ANSI_FG_COLORS[code + 30] ?? ANSI_FG_BRIGHT[code + 90] ?? '#CCCCCC'
  }
  if (code < 232) {
    const idx = code - 16
    const r = Math.floor(idx / 36) * 51
    const g = Math.floor((idx % 36) / 6) * 51
    const b = (idx % 6) * 51
    return `rgb(${r},${g},${b})`
  }
  const gray = (code - 232) * 10 + 8
  return `rgb(${gray},${gray},${gray})`
}

/** 应用 SGR 参数到状态对象 */
function applySgr(params: number[], state: AnsiStyleState): void {
  for (let i = 0; i < params.length; i++) {
    const p = params[i]
    if (p === 0) { Object.assign(state, makeDefaultState()) }
    else if (p === 1) { state.bold = true; state.dim = false }
    else if (p === 2) { state.dim = true; state.bold = false }
    else if (p === 3) { state.italic = true }
    else if (p === 4) { state.underline = true }
    else if (p === 22) { state.bold = false; state.dim = false }
    else if (p === 23) { state.italic = false }
    else if (p === 24) { state.underline = false }
    else if (p >= 30 && p <= 37) { state.fg = ANSI_FG_COLORS[p] }
    else if (p === 38) {
      if (params[i + 1] === 5 && i + 2 < params.length) {
        state.fg = get256Color(params[i + 2]); i += 2
      } else if (params[i + 1] === 2 && i + 4 < params.length) {
        state.fg = `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`; i += 4
      }
    }
    else if (p === 39) { state.fg = null }
    else if (p >= 40 && p <= 47) { state.bg = ANSI_BG_COLORS[p] }
    else if (p === 48) {
      if (params[i + 1] === 5 && i + 2 < params.length) {
        state.bg = get256Color(params[i + 2]); i += 2
      } else if (params[i + 1] === 2 && i + 4 < params.length) {
        state.bg = `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`; i += 4
      }
    }
    else if (p === 49) { state.bg = null }
    else if (p >= 90 && p <= 97) { state.fg = ANSI_FG_BRIGHT[p] }
    else if (p >= 100 && p <= 107) { state.bg = ANSI_BG_BRIGHT[p] }
  }
}

export interface AnsiSegment {
  start: number
  end: number
  style: AnsiStyleState
}

export interface AnsiParseResult {
  cleanText: string
  segments: AnsiSegment[]
}

// Monaco 按 UTF-16 码元定位，直接使用字符串长度。每段只保存一次样式快照。
export function parseAnsiToSegments(text: string): AnsiParseResult {
  text = text.replace(/\r/g, '')
  if (!text.includes('\u001b[')) return { cleanText: text, segments: [] }

  const segments: AnsiSegment[] = []
  const state = makeDefaultState()
  let cleanText = ''
  const append = (plain: string): void => {
    if (!plain) return
    const start = cleanText.length
    cleanText += plain
    if (isDefaultState(state)) return
    const prev = segments[segments.length - 1]
    if (prev?.end === start && prev.style.fg === state.fg && prev.style.bg === state.bg &&
        prev.style.bold === state.bold && prev.style.dim === state.dim &&
        prev.style.italic === state.italic && prev.style.underline === state.underline) {
      prev.end = cleanText.length
    } else {
      segments.push({ start, end: cleanText.length, style: cloneState(state) })
    }
  }

  const regex = new RegExp(ANSI_SGR_REGEX.source, 'g')
  let last = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    append(text.slice(last, match.index))
    applySgr(match[1] ? match[1].split(';').map(Number) : [0], state)
    last = regex.lastIndex
  }
  append(text.slice(last))
  return { cleanText, segments }
}
