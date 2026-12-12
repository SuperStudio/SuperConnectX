import { getNativeCodec } from '../main/utils/NativeCodec'
import type { EmbeddedTerminalApi, TerminalGrid } from '../../../../../../apps/superconnectx/src/shared/EmbeddedTerminal'

// Node-API 对象留在隔离上下文，页面只能调用自己这一路的终端操作。
export const embeddedTerminal: EmbeddedTerminalApi = {
  open() {
    const Grid = getNativeCodec()?.EmbeddedTerminal
    if (!Grid) return null
    // 插件版本与前端不一致时在初始化阶段报错，避免第一帧才出现空白画布。
    if (typeof Grid.prototype.renderFrame !== 'function' || typeof Grid.prototype.setHistory !== 'function') return null
    let grid: TerminalGrid | null = new Grid()
    function current(): TerminalGrid {
      if (!grid) throw new Error('终端已关闭')
      return grid
    }
    return {
      write: (data) =>
        typeof data === 'string' ? current().writeText(data) : current().write(data),
      setHistory: (lines) => current().setHistory(lines),
      resize: (cols, rows) => current().resize(cols, rows),
      scroll: (lines) => current().scroll(lines),
      text: (start, end) => current().text(start, end),
      clear: () => current().clear(),
      renderFrame: () => current().renderFrame(),
      dispose: () => {
        grid?.dispose()
        grid = null
      }
    }
  }
}
