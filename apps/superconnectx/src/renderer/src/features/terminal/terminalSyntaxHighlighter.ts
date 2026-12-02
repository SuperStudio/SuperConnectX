/**
 * 终端模式流式语法高亮器（渲染层专用，零 DOM 依赖）。
 *
 * 复用现有语法高亮规则组，在喂给 xterm.write() 前对无远端自带 ANSI 颜色的纯文本片段
 * 注入 24-bit TrueColor SGR 样式；透传所有 ANSI 控制序列，不修改落盘日志与日志视图。
 */

export interface TerminalSyntaxRuleInput {
  pattern: string
  matchType: 'keyword' | 'regex' | string
  caseSensitive?: boolean
  foreground?: string
  background?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
}

interface CompiledTerminalRule {
  regex: RegExp
  openSeq: string
  closeSeq: string
}

interface MatchSpan {
  start: number
  end: number
  ruleIndex: number
  openSeq: string
  closeSeq: string
}

/** 将 #RGB / #RRGGBB / #RRGGBBAA / rgb(r,g,b) 解析为 0..255 RGB 三元组 */
export function parseCssColorToRgb(color: string | undefined): [number, number, number] | null {
  if (!color) return null
  const trimmed = color.trim()
  if (!trimmed) return null

  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(trimmed)
  if (hexMatch) {
    const hex = hexMatch[1]
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16)
      ]
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16)
    ]
  }

  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(trimmed)
  if (rgbMatch) {
    const clamp = (n: number) => Math.max(0, Math.min(255, n))
    return [clamp(Number(rgbMatch[1])), clamp(Number(rgbMatch[2])), clamp(Number(rgbMatch[3]))]
  }

  return null
}

function buildRuleRegex(rule: TerminalSyntaxRuleInput): RegExp | null {
  try {
    const flags = rule.caseSensitive ? 'g' : 'gi'
    if (rule.matchType === 'keyword') {
      const keywords = rule.pattern
        .split(',')
        .map((k) => k.trim())
        .filter((k) => k.length > 0)
      if (keywords.length === 0) return null
      const escaped = keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      return new RegExp(escaped.join('|'), flags)
    }
    if (!rule.pattern) return null
    const trimmed = rule.pattern.trim()
    if (/^\||\|$/.test(trimmed) || /\|\|/.test(trimmed)) {
      return null
    }
    return new RegExp(rule.pattern, flags)
  } catch {
    return null
  }
}

function buildRuleAnsiSequences(rule: TerminalSyntaxRuleInput): { openSeq: string; closeSeq: string } | null {
  const openCodes: string[] = []
  const closeCodes: string[] = []

  const fg = parseCssColorToRgb(rule.foreground)
  if (fg) {
    openCodes.push(`38;2;${fg[0]};${fg[1]};${fg[2]}`)
    closeCodes.push('39')
  }

  const bg = parseCssColorToRgb(rule.background)
  if (bg) {
    openCodes.push(`48;2;${bg[0]};${bg[1]};${bg[2]}`)
    closeCodes.push('49')
  }

  if (rule.bold) {
    openCodes.push('1')
    closeCodes.push('22')
  }
  if (rule.italic) {
    openCodes.push('3')
    closeCodes.push('23')
  }
  if (rule.underline) {
    openCodes.push('4')
    closeCodes.push('24')
  }

  if (openCodes.length === 0) return null
  return {
    openSeq: `\x1b[${openCodes.join(';')}m`,
    closeSeq: `\x1b[${closeCodes.join(';')}m`
  }
}

export function compileTerminalHighlightRules(
  subRules: TerminalSyntaxRuleInput[] | undefined | null
): CompiledTerminalRule[] {
  if (!Array.isArray(subRules) || subRules.length === 0) return []
  const compiled: CompiledTerminalRule[] = []
  for (const rule of subRules) {
    const regex = buildRuleRegex(rule)
    if (!regex) continue
    const ansi = buildRuleAnsiSequences(rule)
    if (!ansi) continue
    compiled.push({ regex, openSeq: ansi.openSeq, closeSeq: ansi.closeSeq })
  }
  return compiled
}

type EscState = 'normal' | 'esc' | 'csi' | 'osc' | 'osc_esc'

const MAX_ESC_SEQ_LEN = 2048

export class TerminalSyntaxHighlighter {
  private rules: CompiledTerminalRule[] = []
  private escState: EscState = 'normal'
  private csiParams = ''
  private escLen = 0
  private remoteFgActive = false
  private remoteBgActive = false

  setRules(subRules: TerminalSyntaxRuleInput[] | undefined | null): void {
    this.rules = compileTerminalHighlightRules(subRules)
  }

  hasRules(): boolean {
    return this.rules.length > 0
  }

  reset(): void {
    this.escState = 'normal'
    this.csiParams = ''
    this.escLen = 0
    this.remoteFgActive = false
    this.remoteBgActive = false
  }

  /**
   * 仅追踪远端控制序列与颜色状态、不做规则注入（用于 Alternate Screen 等全屏 TUI 透传场景，
   * 保证退出全屏后颜色状态与控制序列解析器保持同步）。
   */
  observeOnly(chunk: string): string {
    if (!chunk) return chunk
    this.scanChunk(chunk, false)
    return chunk
  }

  /** 流式转换远端输出，仅对无远端自带颜色的纯文本片段按规则注入 24-bit ANSI SGR */
  transform(chunk: string): string {
    if (!chunk) return chunk
    if (this.rules.length === 0) {
      this.scanChunk(chunk, false)
      return chunk
    }
    return this.scanChunk(chunk, true)
  }

  private scanChunk(chunk: string, applyHighlight: boolean): string {
    let out = ''
    let plainStart = -1

    const flushPlain = (endIdx: number) => {
      if (plainStart < 0 || endIdx <= plainStart) {
        plainStart = -1
        return
      }
      const segment = chunk.slice(plainStart, endIdx)
      plainStart = -1
      if (!applyHighlight) return
      out += this.remoteFgActive || this.remoteBgActive ? segment : this.highlightPlainSegment(segment)
    }

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      const code = chunk.charCodeAt(i)

      switch (this.escState) {
        case 'normal':
          if (code === 0x1b) {
            flushPlain(i)
            this.escState = 'esc'
            this.csiParams = ''
            this.escLen = 1
            if (applyHighlight) out += ch
          } else if (applyHighlight && plainStart < 0) {
            plainStart = i
          }
          break

        case 'esc':
          if (applyHighlight) out += ch
          this.escLen++
          if (ch === '[') {
            this.escState = 'csi'
            this.csiParams = ''
          } else if (ch === ']') {
            this.escState = 'osc'
          } else {
            this.escState = 'normal'
            this.escLen = 0
          }
          break

        case 'csi':
          if (applyHighlight) out += ch
          this.escLen++
          if ((code >= 0x40 && code <= 0x7e) || this.escLen >= MAX_ESC_SEQ_LEN) {
            if (ch === 'm') {
              this.updateRemoteSgrState(this.csiParams)
            }
            this.csiParams = ''
            this.escLen = 0
            this.escState = 'normal'
          } else {
            this.csiParams += ch
          }
          break

        case 'osc':
          if (applyHighlight) out += ch
          this.escLen++
          if (code === 0x07 || this.escLen >= MAX_ESC_SEQ_LEN) {
            this.escLen = 0
            this.escState = 'normal'
          } else if (code === 0x1b) {
            this.escState = 'osc_esc'
          }
          break

        case 'osc_esc':
          if (applyHighlight) out += ch
          this.escLen = 0
          this.escState = 'normal'
          break
      }
    }

    flushPlain(chunk.length)
    return applyHighlight ? out : chunk
  }

  private updateRemoteSgrState(paramsStr: string): void {
    if (!paramsStr) {
      this.remoteFgActive = false
      this.remoteBgActive = false
      return
    }
    const parts = paramsStr.split(';').map((p) => (p === '' ? 0 : Number.parseInt(p, 10)))
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      if (!Number.isFinite(p)) continue
      if (p === 0) {
        this.remoteFgActive = false
        this.remoteBgActive = false
      } else if ((p >= 30 && p <= 37) || (p >= 90 && p <= 97)) {
        this.remoteFgActive = true
      } else if (p === 39) {
        this.remoteFgActive = false
      } else if (p === 38) {
        this.remoteFgActive = true
        const mode = parts[i + 1]
        if (mode === 5) i += 2
        else if (mode === 2) i += 4
      } else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) {
        this.remoteBgActive = true
      } else if (p === 49) {
        this.remoteBgActive = false
      } else if (p === 48) {
        this.remoteBgActive = true
        const mode = parts[i + 1]
        if (mode === 5) i += 2
        else if (mode === 2) i += 4
      }
    }
  }

  private highlightPlainSegment(segment: string): string {
    const matches: MatchSpan[] = []
    for (let rIdx = 0; rIdx < this.rules.length; rIdx++) {
      const rule = this.rules[rIdx]
      rule.regex.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = rule.regex.exec(segment)) !== null) {
        const text = m[0]
        if (!text) {
          rule.regex.lastIndex++
          if (rule.regex.lastIndex > segment.length) break
          continue
        }
        matches.push({
          start: m.index,
          end: m.index + text.length,
          ruleIndex: rIdx,
          openSeq: rule.openSeq,
          closeSeq: rule.closeSeq
        })
      }
    }

    if (matches.length === 0) return segment

    matches.sort((a, b) => a.start - b.start || a.ruleIndex - b.ruleIndex || b.end - a.end)

    let out = ''
    let cursor = 0
    for (const span of matches) {
      if (span.start < cursor) continue
      if (span.start > cursor) {
        out += segment.slice(cursor, span.start)
      }
      out += span.openSeq + segment.slice(span.start, span.end) + span.closeSeq
      cursor = span.end
    }
    if (cursor < segment.length) {
      out += segment.slice(cursor)
    }
    return out
  }
}
