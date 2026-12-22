import { expect, it, vi } from 'vitest'
import {
  selectSingleLine,
  selectFilterLine,
  handleFilterListKey,
  filterPlainText,
  writeFilteredCopyEvent,
  writeFilteredClipboard,
  reconcileFilterSelection,
  stepMatchedLine,
  placeFilterMenu,
  createFilterMenuDismiss
} from '../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterSelection'

const lines = [
  { lineNumber: 10, text: 'one' },
  { lineNumber: 11, text: 'two' },
  { lineNumber: 12, text: 'three' },
  { lineNumber: 13, text: 'four' }
]

it('单击、Shift 连选、Ctrl/Command 多选维护选区与锚点', () => {
  const single = selectSingleLine(11)
  expect([...single.selected]).toEqual([11])
  expect(single.anchor).toBe(11)

  const plain = selectFilterLine(
    { selected: new Set([10]), anchor: 10 },
    12,
    {},
    lines
  )
  expect([...plain.selected]).toEqual([12])
  expect(plain.anchor).toBe(12)

  const range = selectFilterLine(
    { selected: new Set([12]), anchor: 12 },
    10,
    { shiftKey: true },
    lines
  )
  expect([...range.selected]).toEqual([10, 11, 12])
  expect(range.anchor).toBe(12)

  const rangeSkipsUnmatched = selectFilterLine(
    { selected: new Set([10]), anchor: 10 },
    13,
    { shiftKey: true },
    [lines[0], lines[2], lines[3], { lineNumber: 15, text: 'x' }]
  )
  expect([...rangeSkipsUnmatched.selected]).toEqual([10, 12, 13])
  expect(rangeSkipsUnmatched.anchor).toBe(10)

  const toggleAdd = selectFilterLine(
    { selected: new Set([10]), anchor: 10 },
    12,
    { ctrlKey: true },
    lines
  )
  expect([...toggleAdd.selected]).toEqual([10, 12])
  expect(toggleAdd.anchor).toBe(12)

  const toggleRemove = selectFilterLine(
    toggleAdd,
    10,
    { metaKey: true },
    lines
  )
  expect([...toggleRemove.selected]).toEqual([12])
  expect(toggleRemove.anchor).toBe(10)

  const shiftWithoutAnchor = selectFilterLine(
    { selected: new Set([10]), anchor: null },
    13,
    { shiftKey: true },
    lines
  )
  expect([...shiftWithoutAnchor.selected]).toEqual([13])
  expect(shiftWithoutAnchor.anchor).toBe(13)
})

it('列表快捷键处理全选、Esc 清空与无关按键', () => {
  const state = { selected: new Set([11]), anchor: 11 }
  const selectAll = handleFilterListKey(state, { key: 'A', ctrlKey: true }, lines)
  expect(selectAll).toEqual({
    selected: new Set([10, 11, 12, 13]),
    anchor: 11,
    handled: true,
    preventDefault: true,
    stopPropagation: true,
    closeMenu: false
  })
  const metaAll = handleFilterListKey(state, { key: 'a', metaKey: true }, lines)
  expect([...(metaAll?.selected ?? [])]).toEqual([10, 11, 12, 13])

  const escape = handleFilterListKey(state, { key: 'Escape' }, lines)
  expect(escape).toEqual({
    selected: new Set(),
    anchor: null,
    handled: true,
    preventDefault: false,
    stopPropagation: false,
    closeMenu: true
  })
  expect(handleFilterListKey(state, { key: 'ArrowDown' }, lines)).toBeNull()
  expect(handleFilterListKey(state, { key: 'a' }, lines)).toBeNull()
})

it('复制文本按匹配顺序拼接，未选择时复制全部，失败返回 false', async () => {
  expect(filterPlainText(lines, new Set())).toBe('one\ntwo\nthree\nfour')
  expect(filterPlainText(lines, new Set([13, 10]))).toBe('one\nfour')
  expect(filterPlainText(lines, new Set([99]))).toBe('')
  expect(filterPlainText([], new Set())).toBe('')

  const writes: Array<[string, string]> = []
  const event = {
    clipboardData: {
      setData: (format: string, text: string) => writes.push([format, text])
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  }
  expect(writeFilteredCopyEvent(event, lines, new Set([12]))).toBe(true)
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  expect(event.stopPropagation).toHaveBeenCalledTimes(1)
  expect(writes).toEqual([['text/plain', 'three']])

  const guarded = {
    clipboardData: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  }
  expect(writeFilteredCopyEvent(guarded, lines, new Set())).toBe(false)
  expect(writeFilteredCopyEvent(event, [], new Set())).toBe(false)
  expect(guarded.preventDefault).not.toHaveBeenCalled()

  await expect(writeFilteredClipboard('ok', async () => true)).resolves.toBe(true)
  await expect(
    writeFilteredClipboard('bad', async () => {
      throw new Error('denied')
    })
  ).resolves.toBe(false)
  await expect(
    writeFilteredClipboard('sync', () => {
      throw new Error('missing')
    })
  ).resolves.toBe(false)
})

it('匹配结果变化时清理失效选区、当前行和菜单，保留仍有效的项', () => {
  const selected = new Set([10, 12])
  const kept = reconcileFilterSelection({
    lines,
    selected,
    anchor: 12,
    activeLineNumber: 11,
    menuLineNumber: 12,
    menuVisible: true
  })
  expect(kept.selected).toBe(selected)
  expect(kept.anchor).toBe(12)
  expect(kept.activeLineNumber).toBe(11)
  expect(kept.closeMenu).toBe(false)

  const trimmed = reconcileFilterSelection({
    lines: lines.slice(0, 2),
    selected,
    anchor: 12,
    activeLineNumber: 12,
    menuLineNumber: 12,
    menuVisible: true
  })
  expect([...trimmed.selected]).toEqual([10])
  expect(trimmed.anchor).toBeNull()
  expect(trimmed.activeLineNumber).toBeNull()
  expect(trimmed.closeMenu).toBe(true)

  const empty = new Set<number>()
  const invalidAnchor = reconcileFilterSelection({
    lines,
    selected: empty,
    anchor: 99,
    activeLineNumber: null,
    menuLineNumber: 10,
    menuVisible: false
  })
  expect(invalidAnchor.selected).toBe(empty)
  expect(invalidAnchor.anchor).toBeNull()
  expect(invalidAnchor.closeMenu).toBe(false)

  const retainedMenu = reconcileFilterSelection({
    lines,
    selected: empty,
    anchor: null,
    activeLineNumber: null,
    menuLineNumber: 10,
    menuVisible: true
  })
  expect(retainedMenu.closeMenu).toBe(false)
  expect(retainedMenu.selected).toBe(empty)
})

it('前后定位在首尾循环，未选中时分别从末尾和开头开始', () => {
  expect(stepMatchedLine(lines, 11, -1)).toBe(10)
  expect(stepMatchedLine(lines, 10, -1)).toBe(13)
  expect(stepMatchedLine(lines, 13, 1)).toBe(10)
  expect(stepMatchedLine(lines, 11, 1)).toBe(12)
  expect(stepMatchedLine(lines, null, 1)).toBe(10)
  expect(stepMatchedLine(lines, null, -1)).toBe(13)
  expect(stepMatchedLine(lines, 99, 1)).toBe(10)
  expect(stepMatchedLine(lines, 99, -1)).toBe(13)
  expect(stepMatchedLine([], null, 1)).toBeNull()
})

it('右键菜单位置在视口边缘翻转并保留安全边距', () => {
  expect(placeFilterMenu(100, 100, 1000, 800)).toEqual({ left: 100, top: 100 })
  expect(placeFilterMenu(900, 790, 1000, 800)).toEqual({ left: 808, top: 748 })
  expect(placeFilterMenu(500, 100, 600, 800)).toEqual({ left: 408, top: 100 })
  expect(placeFilterMenu(10, 10, 60, 30)).toEqual({ left: 0, top: 0 })
})

it('document 浮层关闭器仅在可见时响应外部点击，并在 detach 后移除监听', () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const doc = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.get(type)?.delete(listener)
    }
  }
  const dispatch = (type: string, event: unknown) => {
    for (const listener of listeners.get(type) ?? []) listener(event)
  }
  const close = vi.fn()
  const menu = { contains: (node: unknown) => node === 'inside' }
  let visible = true
  let menuPresent = true
  const dismiss = createFilterMenuDismiss({
    documentTarget: doc,
    isVisible: () => visible,
    findMenu: () => (menuPresent ? menu : null),
    close
  })
  dismiss.attach()
  expect(listeners.get('click')?.size).toBe(1)
  expect(listeners.get('contextmenu')?.size).toBe(1)
  expect(listeners.get('keydown')?.size).toBe(1)

  dispatch('click', { target: 'inside' })
  expect(close).not.toHaveBeenCalled()
  dispatch('click', { target: 'outside' })
  expect(close).toHaveBeenCalledTimes(1)
  menuPresent = false
  dispatch('click', { target: 'outside' })
  expect(close).toHaveBeenCalledTimes(1)
  visible = false
  dispatch('click', { target: 'outside' })
  expect(close).toHaveBeenCalledTimes(1)
  visible = true
  dispatch('contextmenu', {})
  expect(close).toHaveBeenCalledTimes(2)
  dispatch('keydown', { key: 'Enter' })
  expect(close).toHaveBeenCalledTimes(2)
  dispatch('keydown', { key: 'Escape' })
  expect(close).toHaveBeenCalledTimes(3)

  dismiss.detach()
  for (const set of listeners.values()) expect(set.size).toBe(0)
  dispatch('click', { target: 'outside' })
  dispatch('contextmenu', {})
  dispatch('keydown', { key: 'Escape' })
  expect(close).toHaveBeenCalledTimes(3)
})
