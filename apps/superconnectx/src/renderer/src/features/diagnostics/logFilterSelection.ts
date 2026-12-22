import type { LogFilterLine } from './logFilterTypes'

export interface FilterSelectionState {
  selected: Set<number>
  anchor: number | null
}

export interface FilterLineModifiers {
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

export interface FilterKeyInput {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
}

export interface FilterListKeyResult extends FilterSelectionState {
  handled: boolean
  preventDefault: boolean
  stopPropagation: boolean
  closeMenu: boolean
}

export interface FilterCopyEvent {
  clipboardData?: { setData: (format: string, text: string) => void } | null
  preventDefault: () => void
  stopPropagation: () => void
}

export interface FilterSelectionReconcileInput {
  lines: LogFilterLine[]
  selected: Set<number>
  anchor: number | null
  activeLineNumber: number | null
  menuLineNumber: number | null
  menuVisible: boolean
}

export interface FilterSelectionReconcileResult {
  selected: Set<number>
  anchor: number | null
  activeLineNumber: number | null
  closeMenu: boolean
}

export const FILTER_MENU_HEIGHT = 48
export const FILTER_MENU_WIDTH = 188

export function selectSingleLine(id: number): FilterSelectionState {
  return { selected: new Set([id]), anchor: id }
}

export function selectFilterLine(
  state: FilterSelectionState,
  id: number,
  modifiers: FilterLineModifiers,
  matchedLines: LogFilterLine[]
): FilterSelectionState {
  if (modifiers.shiftKey && state.anchor !== null) {
    const [a, b] = [Math.min(state.anchor, id), Math.max(state.anchor, id)]
    return {
      selected: new Set(
        matchedLines
          .filter((line) => line.lineNumber >= a && line.lineNumber <= b)
          .map((line) => line.lineNumber)
      ),
      anchor: state.anchor
    }
  }
  if (modifiers.ctrlKey || modifiers.metaKey) {
    const next = new Set(state.selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { selected: next, anchor: id }
  }
  return selectSingleLine(id)
}

export function handleFilterListKey(
  state: FilterSelectionState,
  event: FilterKeyInput,
  matchedLines: LogFilterLine[]
): FilterListKeyResult | null {
  const key = (event.key || '').toLowerCase()
  if ((event.ctrlKey || event.metaKey) && key === 'a') {
    return {
      selected: new Set(matchedLines.map((line) => line.lineNumber)),
      anchor: state.anchor,
      handled: true,
      preventDefault: true,
      stopPropagation: true,
      closeMenu: false
    }
  }
  if (event.key === 'Escape') {
    return {
      selected: new Set(),
      anchor: null,
      handled: true,
      preventDefault: false,
      stopPropagation: false,
      closeMenu: true
    }
  }
  return null
}

export function filterPlainText(lines: LogFilterLine[], selected: Set<number>): string {
  return lines
    .filter((line) => !selected.size || selected.has(line.lineNumber))
    .map((line) => line.text)
    .join('\n')
}

export function writeFilteredCopyEvent(
  event: FilterCopyEvent,
  lines: LogFilterLine[],
  selected: Set<number>
): boolean {
  if (!event.clipboardData || !lines.length) return false
  event.preventDefault()
  event.stopPropagation()
  event.clipboardData.setData('text/plain', filterPlainText(lines, selected))
  return true
}

export async function writeFilteredClipboard(
  text: string,
  writeText: (value: string) => Promise<unknown>
): Promise<boolean> {
  try {
    await writeText(text)
    return true
  } catch {
    return false
  }
}

// 匹配结果变化时修正已不存在的选区、锚点、当前行和右键菜单，保持仍有效的选择。
export function reconcileFilterSelection(
  input: FilterSelectionReconcileInput
): FilterSelectionReconcileResult {
  let selected = input.selected
  let anchor = input.anchor
  if (selected.size || anchor !== null) {
    const ids = new Set(input.lines.map((line) => line.lineNumber))
    if (anchor !== null && !ids.has(anchor)) anchor = null
    const kept = new Set([...selected].filter((id) => ids.has(id)))
    if (kept.size !== selected.size) selected = kept
  }
  const activeLineNumber =
    input.activeLineNumber !== null &&
    !input.lines.some((line) => line.lineNumber === input.activeLineNumber)
      ? null
      : input.activeLineNumber
  // 仅当右键菜单引用的那一行已不在结果中时才关闭菜单；新增匹配行不关闭。
  const closeMenu = Boolean(
    input.menuVisible &&
      input.menuLineNumber !== null &&
      !input.lines.some((line) => line.lineNumber === input.menuLineNumber)
  )
  return { selected, anchor, activeLineNumber, closeMenu }
}

// direction=-1 向前回绕，1 向后回绕；未选中时分别从末尾前一项/开头开始。
export function stepMatchedLine(
  lines: LogFilterLine[],
  activeLineNumber: number | null,
  direction: -1 | 1
): number | null {
  const len = lines.length
  if (!len) return null
  let idx = lines.findIndex((line) => line.lineNumber === activeLineNumber)
  if (direction < 0) {
    if (idx < 0) idx = 0
    idx = (idx - 1 + len) % len
  } else {
    if (idx < 0) idx = -1
    idx = (idx + 1) % len
  }
  return lines[idx].lineNumber
}

export function placeFilterMenu(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number
): { left: number; top: number } {
  let left = clientX
  let top = clientY
  // 靠近底部时向上翻转，靠近右边界时向左翻转，避免菜单被视口裁剪。
  if (top + FILTER_MENU_HEIGHT > viewportHeight) {
    top = Math.max(0, viewportHeight - FILTER_MENU_HEIGHT - 4)
  }
  if (left + FILTER_MENU_WIDTH > viewportWidth) {
    left = Math.max(0, viewportWidth - FILTER_MENU_WIDTH - 4)
  }
  return { left, top }
}

export interface FilterMenuNode {
  contains: (node: Node | null) => boolean
}

export interface FilterMenuDocument {
  addEventListener: (type: string, listener: (event: unknown) => void) => void
  removeEventListener: (type: string, listener: (event: unknown) => void) => void
}

export interface FilterMenuDismissOptions {
  documentTarget?: FilterMenuDocument
  isVisible: () => boolean
  findMenu: () => FilterMenuNode | null
  close: () => void
}

export function createFilterMenuDismiss(options: FilterMenuDismissOptions) {
  const doc = options.documentTarget ?? (document as unknown as FilterMenuDocument)
  const onClick = (event: unknown) => {
    if (!options.isVisible()) return
    const menu = options.findMenu()
    const target = (event as MouseEvent).target as Node | null
    if (menu && !menu.contains(target)) options.close()
  }
  const onContextMenu = () => options.close()
  const onKeyDown = (event: unknown) => {
    if ((event as KeyboardEvent).key === 'Escape') options.close()
  }
  return {
    attach() {
      doc.addEventListener('click', onClick)
      doc.addEventListener('contextmenu', onContextMenu)
      doc.addEventListener('keydown', onKeyDown)
    },
    detach() {
      doc.removeEventListener('click', onClick)
      doc.removeEventListener('contextmenu', onContextMenu)
      doc.removeEventListener('keydown', onKeyDown)
    }
  }
}
