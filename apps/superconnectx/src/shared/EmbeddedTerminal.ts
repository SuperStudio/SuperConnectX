export interface TerminalInputState {
  reply: string
  appCursor: boolean
  bracketed: boolean
  alternate: boolean
}

export interface TerminalGrid {
  write(data: Uint8Array): TerminalInputState
  writeText(data: string): TerminalInputState
  dispose(): void
  setHistory(lines: number): void
  resize(cols: number, rows: number): void
  scroll(lines: number): void
  renderFrame(): TerminalFrame
  text(start: number, end: number): string
  clear(): void
}

export interface EmbeddedSession extends Omit<TerminalGrid, 'write' | 'writeText'> {
  write(data: string | Uint8Array): TerminalInputState
}

export interface EmbeddedTerminalApi {
  open(): EmbeddedSession | null
}

export interface TerminalFrame {
  x: number
  y: number
  offset: number
  spans: Uint32Array
  text: string
}

// 每个样式段由 Rust 输出七个数值。只在绘制时切片，不为每个片段再创建数组。
export function visitTerminalFrame(
  { spans, text }: TerminalFrame,
  visit: (
    col: number,
    row: number,
    width: number,
    fg: number,
    bg: number,
    style: number,
    text: string
  ) => void
): void {
  let start = 0
  for (let i = 0; i < spans.length; i += 7) {
    const end = spans[i + 6]
    visit(
      spans[i],
      spans[i + 1],
      spans[i + 2],
      spans[i + 3],
      spans[i + 4],
      spans[i + 5],
      text.slice(start, end)
    )
    start = end
  }
}
