/**
 * TerminalLogNormalizer - 终端模式日志规整器（纯状态机，无外部依赖）
 *
 * 用于主进程（ComClient / SshClient 落盘日志）与渲染层（UnifiedTerminal 终端模式同步到日志视图）：
 * - 跨 chunk 剥离 ANSI 控制序列（CSI / OSC / ESC / 字符集切换 / DCS 等）
 * - 解析行内编辑控制语义（\r 回到行首覆写、\b 退格、CSI K 行擦除、CSI C/D/G 水平光标移动）
 * - 按 \n 产出整洁的完整行，并对无换行的提示符提供 flush() 兜底输出
 */

export const MIN_XTERM_SCROLLBACK = 10_000
export const MAX_XTERM_SCROLLBACK = 200_000
const DEFAULT_MAX_DISPLAY_TEXT_MB = 30
const LINES_PER_MB = 4_000

/**
 * 复用现有「可显示最大文本（MB）」设置计算 xterm 回滚行数（默认 30 MB -> 120,000 行）。
 */
export function computeXtermScrollback(maxDisplayTextMB: number | undefined | null): number {
  const mb =
    typeof maxDisplayTextMB === 'number' && Number.isFinite(maxDisplayTextMB) && maxDisplayTextMB > 0
      ? maxDisplayTextMB
      : DEFAULT_MAX_DISPLAY_TEXT_MB
  const lines = Math.round(mb * LINES_PER_MB)
  return Math.min(Math.max(lines, MIN_XTERM_SCROLLBACK), MAX_XTERM_SCROLLBACK)
}

type ParserState = 'normal' | 'esc' | 'esc_intermediate' | 'csi' | 'osc' | 'osc_esc' | 'charset' | 'st_string' | 'st_esc'

const MAX_CSI_PARAMS_LEN = 64
const MAX_OSC_LEN = 2_048
const MAX_LINE_LENGTH = 65_536

export class TerminalLogNormalizer {
  private state: ParserState = 'normal'
  private csiParams = ''
  private oscLen = 0
  private lineChars: string[] = []
  private cursor = 0
  private pendingCR = false

  /** 喂入一段原始文本流，返回所有已完成（遇到 \n）的规整行 */
  push(chunk: string): string[] {
    if (!chunk) return []
    const lines: string[] = []

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      const code = chunk.charCodeAt(i)

      switch (this.state) {
        case 'normal':
          this.handleNormalChar(ch, code, lines)
          break

        case 'esc':
          if (ch === '[') {
            this.state = 'csi'
            this.csiParams = ''
          } else if (ch === ']') {
            this.state = 'osc'
            this.oscLen = 0
          } else if (ch === '(' || ch === ')' || ch === '*' || ch === '+') {
            this.state = 'charset'
          } else if (ch === 'P' || ch === '_' || ch === '^') {
            this.state = 'st_string'
            this.oscLen = 0
          } else if (code >= 0x20 && code <= 0x2f) {
            this.state = 'esc_intermediate'
          } else {
            this.state = 'normal'
          }
          break

        case 'esc_intermediate':
          if (code >= 0x30 && code <= 0x7e) {
            this.state = 'normal'
          } else if (code < 0x20 || code > 0x7e) {
            this.state = 'normal'
          }
          break

        case 'charset':
          this.state = 'normal'
          break

        case 'csi':
          if (code >= 0x40 && code <= 0x7e) {
            this.applyCsi(ch, this.csiParams)
            this.csiParams = ''
            this.state = 'normal'
          } else if (code >= 0x20 && code <= 0x3f) {
            if (this.csiParams.length < MAX_CSI_PARAMS_LEN) {
              this.csiParams += ch
            }
          } else {
            // 畸形序列中止，防止卡死
            this.csiParams = ''
            this.state = 'normal'
          }
          break

        case 'osc':
          if (code === 0x07) {
            this.state = 'normal'
          } else if (code === 0x1b) {
            this.state = 'osc_esc'
          } else {
            this.oscLen++
            if (this.oscLen > MAX_OSC_LEN) {
              this.state = 'normal'
            }
          }
          break

        case 'osc_esc':
          if (ch === '\\') {
            this.state = 'normal'
          } else {
            this.state = 'osc'
          }
          break

        case 'st_string':
          if (code === 0x07) {
            this.state = 'normal'
          } else if (code === 0x1b) {
            this.state = 'st_esc'
          } else {
            this.oscLen++
            if (this.oscLen > MAX_OSC_LEN) {
              this.state = 'normal'
            }
          }
          break

        case 'st_esc':
          if (ch === '\\') {
            this.state = 'normal'
          } else {
            this.state = 'st_string'
          }
          break
      }
    }

    return lines
  }

  /** 是否存在尚未遇到换行符的半行文本（如交互提示符） */
  hasPending(): boolean {
    return this.lineChars.length > 0
  }

  /** 刷出当前未换行的残余文本（空闲超时或连接关闭时调用）；空行返回 null */
  flush(): string | null {
    if (this.lineChars.length === 0) {
      this.cursor = 0
      this.pendingCR = false
      return null
    }
    const line = this.finalizeLine()
    return line.length > 0 ? line : null
  }

  /** 清空全部内部状态 */
  reset(): void {
    this.state = 'normal'
    this.csiParams = ''
    this.oscLen = 0
    this.lineChars = []
    this.cursor = 0
    this.pendingCR = false
  }

  private handleNormalChar(ch: string, code: number, lines: string[]): void {
    if (code === 0x1b) {
      this.state = 'esc'
      return
    }

    if (ch === '\r') {
      this.pendingCR = true
      return
    }

    if (ch === '\n') {
      lines.push(this.finalizeLine())
      return
    }

    if (this.pendingCR) {
      // 独立 \r（后接非 \n）：回到行首覆盖当前行
      this.cursor = 0
      this.pendingCR = false
    }

    if (code === 0x08) {
      // \b 退格
      if (this.cursor > 0) this.cursor--
      return
    }

    if (ch === '\t' || (code >= 0x20 && code !== 0x7f)) {
      if (this.cursor < MAX_LINE_LENGTH) {
        while (this.lineChars.length < this.cursor) {
          this.lineChars.push(' ')
        }
        this.lineChars[this.cursor] = ch
        this.cursor++
      }
    }
    // 其余 C0/DEL 控制字符（BEL / NUL 等）静默剥离
  }

  private applyCsi(finalByte: string, params: string): void {
    if (this.pendingCR) {
      this.cursor = 0
      this.pendingCR = false
    }

    if (finalByte === 'K') {
      // EL: Erase in Line
      const mode = params === '' ? 0 : Number.parseInt(params, 10)
      if (mode === 0) {
        this.lineChars.length = Math.min(this.lineChars.length, this.cursor)
      } else if (mode === 1) {
        const end = Math.min(this.cursor + 1, this.lineChars.length)
        for (let i = 0; i < end; i++) this.lineChars[i] = ' '
      } else if (mode === 2) {
        this.lineChars = []
        this.cursor = 0
      }
      return
    }

    if (finalByte === 'G') {
      // CHA: Cursor Horizontal Absolute (1-based)
      const col = Number.parseInt(params, 10)
      this.cursor = Math.max(0, (Number.isFinite(col) && col > 0 ? col : 1) - 1)
      return
    }

    if (finalByte === 'D') {
      // CUB: Cursor Back
      const n = Number.parseInt(params, 10)
      this.cursor = Math.max(0, this.cursor - (Number.isFinite(n) && n > 0 ? n : 1))
      return
    }

    if (finalByte === 'C') {
      // CUF: Cursor Forward
      const n = Number.parseInt(params, 10)
      this.cursor = Math.min(MAX_LINE_LENGTH, this.cursor + (Number.isFinite(n) && n > 0 ? n : 1))
    }
  }

  private finalizeLine(): string {
    // 清理退格覆盖留下的尾部空格（例如远端回显 \b \b 后光标停在被删字符处）
    while (this.lineChars.length > this.cursor && this.lineChars[this.lineChars.length - 1] === ' ') {
      this.lineChars.pop()
    }
    const result = this.lineChars.join('')
    this.lineChars = []
    this.cursor = 0
    this.pendingCR = false
    return result
  }
}
