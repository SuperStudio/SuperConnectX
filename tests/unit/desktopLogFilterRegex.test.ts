import { expect, it } from 'vitest'
import {
  compileFilterRegex,
  filterMatchedLines,
  splitFilterHighlights,
  isSameMatchedLines
} from '../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterRegex'

it('编译正则时裁剪空白，空输入清空状态，非法正则保留错误信息', () => {
  expect(compileFilterRegex('   ')).toEqual({ regex: null, globalRegex: null, error: '' })
  const valid = compileFilterRegex('  error|warn  ')
  expect(valid.error).toBe('')
  expect(valid.regex?.source).toBe('error|warn')
  expect(valid.globalRegex?.flags).toBe('g')
  expect(valid.regex?.test('ERROR')).toBe(false)

  const invalid = compileFilterRegex('[a-', '正则表达式无效')
  expect(invalid.regex).toBeNull()
  expect(invalid.globalRegex).toBeNull()
  expect(invalid.error.length).toBeGreaterThan(0)
  expect(invalid.error).toContain('Invalid regular expression')
})

it('按正则筛选非空日志行，保持原顺序且重复求值不受 lastIndex 影响', () => {
  const lines = [
    { lineNumber: 1, text: 'error one' },
    { lineNumber: 2, text: '   ' },
    { lineNumber: 3, text: 'warn two' },
    { lineNumber: 4, text: 'error three' }
  ]
  const regex = new RegExp('error', 'g')
  expect(filterMatchedLines(lines, null)).toEqual([])
  expect(filterMatchedLines([], new RegExp('x'))).toEqual([])
  const first = filterMatchedLines(lines, regex)
  const second = filterMatchedLines(lines, regex)
  expect(first.map((line) => line.lineNumber)).toEqual([1, 4])
  expect(second).toEqual(first)
})

it('行内高亮拆分普通与匹配片段，并避免零长度匹配死循环', () => {
  expect(splitFilterHighlights('banana', null)).toEqual([{ text: 'banana', matched: false }])
  const regex = /a/g
  const expected = [
    { text: 'b', matched: false },
    { text: 'a', matched: true },
    { text: 'n', matched: false },
    { text: 'a', matched: true },
    { text: 'n', matched: false },
    { text: 'a', matched: true }
  ]
  expect(splitFilterHighlights('banana', regex)).toEqual(expected)
  expect(splitFilterHighlights('banana', regex)).toEqual(expected)

  const zero = splitFilterHighlights('ba', /(?=a)/g)
  expect(zero).toEqual([
    { text: 'b', matched: false },
    { text: '', matched: true },
    { text: 'a', matched: false }
  ])
  expect(splitFilterHighlights('', /a/g)).toEqual([])
})

it('比较匹配结果时同时核对行号与文本', () => {
  const a = [
    { lineNumber: 1, text: 'a' },
    { lineNumber: 2, text: 'b' }
  ]
  expect(isSameMatchedLines(a, [...a])).toBe(true)
  expect(isSameMatchedLines(a, [{ lineNumber: 1, text: 'a' }])).toBe(false)
  expect(isSameMatchedLines(a, [{ lineNumber: 1, text: 'x' }, a[1]])).toBe(false)
  expect(isSameMatchedLines(a, [{ lineNumber: 3, text: 'a' }, a[1]])).toBe(false)
  expect(isSameMatchedLines([], [])).toBe(true)
})
