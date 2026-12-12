import { visitTerminalFrame, type TerminalFrame } from '../../../../shared/EmbeddedTerminal'

export function palette(theme: {
  palette: string[]
  foreground: string
  background: string
}): string[] {
  const colors = [...theme.palette]
  for (const r of [0, 95, 135, 175, 215, 255]) {
    for (const g of [0, 95, 135, 175, 215, 255]) {
      for (const b of [0, 95, 135, 175, 215, 255]) colors.push(`rgb(${r},${g},${b})`)
    }
  }
  for (let v = 8; v <= 238; v += 10) colors.push(`rgb(${v},${v},${v})`)
  return [...colors, theme.foreground, theme.background]
}

// 两个桌面端共用字体和色彩绘制规则，选区及输入焦点仍由各自窗口管理。
export function paintFrame(
  ctx: CanvasRenderingContext2D,
  frame: TerminalFrame,
  colors: string[],
  padding: number,
  cell: number,
  height: number,
  font: (style: number) => string
): void {
  const color = (code: number): string => colors[code] ?? '#' + code.toString(16).slice(1)
  ctx.fillStyle = colors[257]
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  ctx.textBaseline = 'middle'
  let lastStyle = -1
  visitTerminalFrame(frame, (col, row, width, fg, bg, style, text) => {
    const x = padding + col * cell
    const y = padding + row * height
    const w = width * cell
    if (bg !== 257) {
      ctx.fillStyle = color(bg)
      ctx.fillRect(x, y, w, height)
    }
    if (lastStyle !== style) {
      ctx.font = font(style)
      lastStyle = style
    }
    ctx.fillStyle = color(fg)
    if (style & 8) ctx.globalAlpha = 0.65
    ctx.fillText(text, x, y + height / 2, w)
    if (style & 4) ctx.fillRect(x, y + height - 2, w, 1)
    if (style & 16) ctx.fillRect(x, y + height / 2, w, 1)
    ctx.globalAlpha = 1
  })
}
