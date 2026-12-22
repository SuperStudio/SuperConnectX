import { clampLogFilterWidth } from './logFilterSettings'

export interface FilterResizeTarget {
  addEventListener: (type: string, listener: (event: MouseEvent) => void) => void
  removeEventListener: (type: string, listener: (event: MouseEvent) => void) => void
}

export interface FilterResizeBodyStyle {
  cursor: string
  userSelect: string
}

export interface PanelResizerOptions {
  getWidth: () => number
  setWidth: (width: number) => void
  target?: FilterResizeTarget
  bodyStyle?: FilterResizeBodyStyle
}

export function resizedFilterWidth(startWidth: number, startX: number, clientX: number): number {
  // 面板在终端右侧，鼠标向左拖动时增加宽度。
  return clampLogFilterWidth(startWidth + (startX - clientX))
}

export function createPanelResizer(options: PanelResizerOptions) {
  const target = options.target ?? (window as unknown as FilterResizeTarget)
  const bodyStyle = options.bodyStyle ?? document.body.style
  let startX = 0
  let startWidth = 0
  let isResizing = false

  const onMove = (event: MouseEvent): void => {
    if (!isResizing) return
    options.setWidth(resizedFilterWidth(startWidth, startX, event.clientX))
  }

  const end = (): void => {
    isResizing = false
    bodyStyle.cursor = ''
    bodyStyle.userSelect = ''
    target.removeEventListener('mousemove', onMove)
    target.removeEventListener('mouseup', end)
  }

  const start = (event: MouseEvent): void => {
    isResizing = true
    startX = event.clientX
    startWidth = options.getWidth()
    bodyStyle.cursor = 'col-resize'
    bodyStyle.userSelect = 'none'
    target.addEventListener('mousemove', onMove)
    target.addEventListener('mouseup', end)
  }

  return { start, end }
}
