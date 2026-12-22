import { expect, it, vi } from 'vitest'
import {
  editorLine,
  rowPrefix,
  rowDisplayText,
  filteredLogLines,
  ansiRowParts
} from '../../native/desktop/ui/serialLogRows.js'
import {
  resolveEditedRow,
  commitRowEdit
} from '../../native/desktop/ui/serialLogEdit.js'
import {
  isSelectAllShortcut,
  applySelectAll,
  copySelectedText
} from '../../native/desktop/ui/serialLogSelection.js'

it('单条记录只占一个编辑器模型行，保留表情和空行', () => {
  expect(editorLine('a\r\n🚀\nb')).toBe('a  🚀 b')
  expect(editorLine('')).toBe('')
})

const options = {
  timestamp: false,
  sendLabel: 'SEND',
  recvLabel: 'RECV'
}

it('根据收发方向选择标签，时间戳、编辑文本与 ANSI 文本按原规则显示', () => {
  expect(rowPrefix({ tx: true }, 'SEND', 'RECV')).toBe('SEND')
  expect(rowPrefix({ tx: false }, 'SEND', 'RECV')).toBe('RECV')
  expect(rowDisplayText({ seq: 1, time: '10:00', tx: true, text: 'hello' }, options)).toBe(
    'SEND hello'
  )
  expect(rowDisplayText({ seq: 2, time: '10:01', tx: false, text: 'world' }, options)).toBe(
    'RECV world'
  )
  expect(
    rowDisplayText(
      { seq: 3, time: '10:02', tx: false, text: 'world' },
      { timestamp: true, sendLabel: '', recvLabel: '' }
    )
  ).toBe('[10:02] world')
  expect(
    rowDisplayText(
      { seq: 4, time: '10:03', tx: false, text: 'raw' },
      { timestamp: true, sendLabel: 'S', recvLabel: '' }
    )
  ).toBe('[10:03] raw')
  expect(
    rowDisplayText(
      { seq: 5, time: '10:04', tx: false, text: 'a\x1b[31mred\x1b[0mc' },
      { timestamp: true, sendLabel: 'S', recvLabel: 'R' }
    )
  ).toBe('[10:04] R aredc')
  expect(
    rowDisplayText(
      { seq: 6, time: '10:05', tx: true, text: '\x1b[32mignored\x1b[0m', edited: 'fixed' },
      { timestamp: true, sendLabel: 'S', recvLabel: 'R' }
    )
  ).toBe('fixed')
  expect(
    rowDisplayText(
      { seq: 7, time: '10:06', tx: false, text: 'has\rcr' },
      { timestamp: false, sendLabel: '', recvLabel: '' }
    )
  ).toBe('has\rcr')
})

it('过滤面板按完整显示文本生成稳定行号列表', () => {
  const rows = [
    { seq: 10, time: 't1', tx: false, text: 'one' },
    { seq: 11, time: 't2', tx: true, text: '\x1b[31mtwo\x1b[0m' },
    { seq: 12, time: 't3', tx: false, text: 'three', edited: 'edited' }
  ]
  expect(filteredLogLines(rows, { timestamp: true, sendLabel: 'S', recvLabel: 'R' })).toEqual([
    { lineNumber: 10, text: '[t1] R one' },
    { lineNumber: 11, text: '[t2] S two' },
    { lineNumber: 12, text: 'edited' }
  ])
  expect(filteredLogLines([], options)).toEqual([])
})

it('ANSI 文本拆分为带样式和普通片段，保持段间顺序', () => {
  expect(ansiRowParts('hello')).toEqual([{ text: 'hello', style: null }])
  expect(ansiRowParts('')).toEqual([])
  const parts = ansiRowParts('a\x1b[31mb\x1b[0mc')
  expect(parts.map((part: { text: string }) => part.text)).toEqual(['a', 'b', 'c'])
  expect(parts[0].style).toBeNull()
  expect(parts[1].style).toMatchObject({ fg: '#C50F1F' })
  expect(parts[2].style).toBeNull()

  const multi = ansiRowParts('\x1b[1;32mX\x1b[0mY')
  expect(multi.map((part: { text: string }) => part.text)).toEqual(['X', 'Y'])
  expect(multi[0].style).toMatchObject({ fg: '#13A10E', bold: true })
  expect(multi[1].style).toBeNull()
})

it('编辑回写按 seq 查找行，忽略非可编辑状态和越界节点', () => {
  const rows = [
    { seq: 10, text: 'a' },
    { seq: 11, text: 'b' },
    { seq: 12, text: 'c' }
  ]
  expect(resolveEditedRow(rows, 10, '10')).toBe(rows[0])
  expect(resolveEditedRow(rows, 10, '12')).toBe(rows[2])
  expect(resolveEditedRow(rows, 10, '9')).toBeNull()
  expect(resolveEditedRow(rows, 10, '13')).toBeNull()
  expect(resolveEditedRow(rows, 10, '11.5')).toBeNull()
  expect(resolveEditedRow(rows, 10, 'abc')).toBeNull()
  expect(resolveEditedRow(rows, undefined, '10')).toBeNull()
  expect(resolveEditedRow([], 10, '10')).toBeNull()

  const apply = vi.fn()
  const node = { dataset: { seq: '11' }, textContent: 'updated\nline' }
  const target = { closest: vi.fn(() => node) }
  expect(commitRowEdit(target, false, rows, 10, apply)).toBeNull()
  expect(apply).not.toHaveBeenCalled()
  expect(commitRowEdit({ closest: () => null }, true, rows, 10, apply)).toBeNull()
  expect(commitRowEdit(target, true, rows, 10, apply)).toBe(rows[1])
  expect(target.closest).toHaveBeenCalledWith('[data-seq]')
  expect(apply).toHaveBeenCalledWith(rows[1], 'updated\nline')

  const missingText = { dataset: { seq: '12' }, textContent: null }
  expect(
    commitRowEdit({ closest: () => missingText }, true, rows, 10, apply)
  ).toBe(rows[2])
  expect(apply).toHaveBeenLastCalledWith(rows[2], '')

  const realRows = [{ seq: 20, text: 'orig' }]
  const realNode = { dataset: { seq: '20' }, textContent: 'line1\r\nline2' }
  expect(commitRowEdit({ closest: () => realNode }, true, realRows, 20)).toBe(realRows[0])
  expect(realRows[0]).toMatchObject({ seq: 20, text: 'orig', edited: 'line1 line2' })
})

it('全选快捷键和复制事件仅处理满足条件的事件', () => {
  expect(isSelectAllShortcut({ key: 'a', ctrlKey: true })).toBe(true)
  expect(isSelectAllShortcut({ key: 'A', metaKey: true })).toBe(true)
  expect(isSelectAllShortcut({ key: 'a' })).toBe(false)
  expect(isSelectAllShortcut({ key: 'b', ctrlKey: true })).toBe(false)
  expect(isSelectAllShortcut({ key: undefined, ctrlKey: true })).toBe(false)
  expect(isSelectAllShortcut(undefined)).toBe(false)

  const prevent = vi.fn()
  const selectAllChildren = vi.fn()
  const event = { key: 'a', ctrlKey: true, preventDefault: prevent }
  const output = { id: 'output' }
  expect(applySelectAll({ key: 'b' }, output, () => ({ selectAllChildren }))).toBe(false)
  expect(prevent).not.toHaveBeenCalled()
  expect(selectAllChildren).not.toHaveBeenCalled()
  expect(
    applySelectAll(event, output, () => ({ selectAllChildren }))
  ).toBe(true)
  expect(prevent).toHaveBeenCalledTimes(1)
  expect(selectAllChildren).toHaveBeenCalledWith(output)

  const setData = vi.fn()
  const copyPrevent = vi.fn()
  const provider = vi.fn(() => 'all lines')
  const copyEvent = { clipboardData: { setData }, preventDefault: copyPrevent }
  expect(copySelectedText(copyEvent, false, provider)).toBe(false)
  expect(provider).not.toHaveBeenCalled()
  expect(copyPrevent).not.toHaveBeenCalled()
  expect(copySelectedText({ preventDefault: copyPrevent }, true, provider)).toBe(false)
  expect(provider).not.toHaveBeenCalled()
  expect(copySelectedText(copyEvent, true, provider)).toBe(true)
  expect(provider).toHaveBeenCalledTimes(1)
  expect(copyPrevent).toHaveBeenCalledTimes(1)
  expect(setData).toHaveBeenCalledWith('text/plain', 'all lines')

  const directSetData = vi.fn()
  expect(
    copySelectedText(
      { clipboardData: { setData: directSetData }, preventDefault: vi.fn() },
      true,
      'static text'
    )
  ).toBe(true)
  expect(directSetData).toHaveBeenCalledWith('text/plain', 'static text')
})
