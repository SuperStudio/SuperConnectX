import { expect, it } from 'vitest'
import { findText, journalWindow } from '../../native/desktop/ui/journalWindow.js'

it('保留真实行号，跳到顶部、底部或滚动中间都只取一页', () => {
  expect(journalWindow(3001, 3002, 3001, 96)).toEqual({ start: 3001, end: 3002 })
  expect(journalWindow(2001, 12000, 1, 96)).toEqual({ start: 2001, end: 2096 })
  expect(journalWindow(2001, 12000, 8000, 96)).toEqual({ start: 7952, end: 8047 })
  expect(journalWindow(2001, 12000, 12000, 96)).toEqual({ start: 11905, end: 12000 })
})
it('字面搜索转义正则符号，重复命中、中文和代理对采用 DOM 文本偏移量', () => {
  const rows = [
    { seq: 42, text: '🚀中文A[.*] a[.*]' },
    { seq: 43, text: 'a[.*]' }
  ]
  const find = (index: number, sensitive = false, query = 'A[.*]') =>
    findText(rows, (row: (typeof rows)[number]) => row.text, query, sensitive, index)
  expect(find(0)).toEqual({ current: 0, count: 3, hit: { seq: 42, from: 4, to: 9 } })
  expect(find(1).hit).toEqual({ seq: 42, from: 10, to: 15 })
  expect(find(-1)).toEqual({ current: 2, count: 3, hit: { seq: 43, from: 0, to: 5 } })
  expect(find(3)).toEqual(find(0))
  expect(find(0, true).count).toBe(1)
  expect(find(0, false, '中文').hit).toEqual({ seq: 42, from: 2, to: 4 })
  expect(find(0, true, '')).toEqual({ current: 0, count: 0, hit: null })
  expect(find(0, true, '?')).toEqual({ current: 0, count: 0, hit: null })
})
