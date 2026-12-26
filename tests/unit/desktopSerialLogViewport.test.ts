import { expect, it } from 'vitest'
import {
  MAX_JOURNAL_ROWS,
  viewportRange,
  viewportCapacity,
  planViewportPatch,
  placeholderOffsets,
  clampPlaceSeq,
  centerPlaceSeq,
  placeScrollTop,
  anchorAtLayout,
  scrollNeedsReposition,
  wheelFollowTarget,
  shouldResetAppend,
  planAppend,
  countUnseen,
  isFocusEvicted
} from '../../native/desktop/ui/serialLogViewport.js'

it('暂停滚屏累计新增条数，容量淘汰不漏计，断序和恢复跟随清零', () => {
  expect(countUnseen(7, 4, false, false)).toBe(11)
  expect(countUnseen(7, 4, false, true)).toBe(0)
  expect(countUnseen(7, 4, true, false)).toBe(0)
})

it('视口容量遵循最小行数与真实高度估算，范围计算复用 journalWindow', () => {
  expect(viewportCapacity(210, 14)).toBe(96)
  expect(viewportCapacity(1000, 14)).toBe(112)
  expect(viewportCapacity(0, 10, 20)).toBe(64)
  expect(viewportCapacity(300, 14, 120)).toBe(120)
  expect(viewportRange(2001, 12000, 1, 96)).toEqual({ start: 2001, end: 2096 })
  expect(viewportRange(2001, 12000, 12000, 96)).toEqual({ start: 11905, end: 12000 })
})

it('视口补丁区分整段跳转、裁头尾与两侧补行', () => {
  expect(planViewportPatch(0, -1, { start: 5, end: 10 })).toEqual({
    clear: true,
    removeHead: 0,
    removeTail: 0,
    prepend: null,
    append: { start: 5, end: 10 },
    nextStart: 5,
    nextEnd: 10
  })
  expect(planViewportPatch(3952, 4047, { start: 2001, end: 2096 })).toMatchObject({
    clear: true,
    removeHead: 0,
    removeTail: 0,
    prepend: null,
    append: { start: 2001, end: 2096 },
    nextStart: 2001,
    nextEnd: 2096
  })
  expect(planViewportPatch(1, 96, { start: 65, end: 160 })).toEqual({
    clear: false,
    removeHead: 64,
    removeTail: 0,
    prepend: null,
    append: { start: 97, end: 160 },
    nextStart: 65,
    nextEnd: 160
  })
  expect(planViewportPatch(10, 20, { start: 12, end: 18 })).toEqual({
    clear: false,
    removeHead: 2,
    removeTail: 2,
    prepend: null,
    append: null,
    nextStart: 12,
    nextEnd: 18
  })
  expect(planViewportPatch(10, 20, { start: 8, end: 22 })).toEqual({
    clear: false,
    removeHead: 0,
    removeTail: 0,
    prepend: { start: 8, end: 9 },
    append: { start: 21, end: 22 },
    nextStart: 8,
    nextEnd: 22
  })
  expect(planViewportPatch(1, 96, { start: 96, end: 191 })).toEqual({
    clear: false,
    removeHead: 95,
    removeTail: 0,
    prepend: null,
    append: { start: 97, end: 191 },
    nextStart: 96,
    nextEnd: 191
  })
  expect(planViewportPatch(20, 30, { start: 10, end: 30 })).toEqual({
    clear: false,
    removeHead: 0,
    removeTail: 0,
    prepend: { start: 10, end: 19 },
    append: null,
    nextStart: 10,
    nextEnd: 30
  })
})

it('占位高度、定位序号与滚动偏移保持原公式并限制在可见范围', () => {
  expect(placeholderOffsets(10, 20, 5, 30, 21)).toEqual({ before: 105, after: 210 })
  expect(placeholderOffsets(5, 30, 5, 30, 21)).toEqual({ before: 0, after: 0 })
  expect(clampPlaceSeq(15, 10, 20)).toBe(15)
  expect(clampPlaceSeq(undefined, 10, 20)).toBe(10)
  expect(clampPlaceSeq(null, 10, 20)).toBe(10)
  expect(clampPlaceSeq(0, 10, 20)).toBe(10)
  expect(clampPlaceSeq(99, 10, 20)).toBe(20)
  expect(clampPlaceSeq(-5, 10, 20)).toBe(10)
  expect(centerPlaceSeq(100, 210, 21)).toBe(105)
  expect(centerPlaceSeq(100, 100, 21)).toBe(103)
  expect(placeScrollTop(15, 10, 206, { seq: 15, offset: 7 })).toBe(203)
  expect(placeScrollTop(15, 10, 206, { seq: 14, offset: 7 })).toBe(196)
  expect(placeScrollTop(15, 10, 206, null)).toBe(196)
})

it('锚点计算在屏内用真实子项偏移二分，屏外用单行估高', () => {
  const base = {
    head: 0,
    tail: 105,
    offsets: [0, 21, 42, 63, 84],
    start: 10,
    end: 14,
    lineHeight: 21
  }
  expect(anchorAtLayout({ ...base, y: 32 })).toEqual({ seq: 11, offset: 11 })
  expect(anchorAtLayout({ ...base, y: 0 })).toEqual({ seq: 10, offset: 0 })
  expect(anchorAtLayout({ ...base, y: 84 })).toEqual({ seq: 14, offset: 0 })
  expect(anchorAtLayout({ ...base, y: 105 })).toEqual({ seq: 15, offset: 0 })
  expect(anchorAtLayout({ ...base, y: 200 })).toEqual({ seq: 19, offset: 11 })
  expect(anchorAtLayout({ ...base, head: 10, y: 5 })).toEqual({ seq: 9, offset: 16 })
  expect(anchorAtLayout({ ...base, offsets: [] })).toBeNull()
})

it('滚动到已卸载的头部或尾部附近才触发重新定位，边界使用严格比较', () => {
  const base = {
    scrollTop: 0,
    clientHeight: 100,
    firstChildTop: 20,
    lastChildTop: 1000,
    start: 10,
    first: 5,
    end: 14,
    last: 20,
    lineHeight: 21
  }
  expect(scrollNeedsReposition(base)).toBe(true)
  expect(scrollNeedsReposition({ ...base, start: 5, scrollTop: 50 })).toBe(false)
  expect(
    scrollNeedsReposition({ ...base, start: 5, scrollTop: 500, clientHeight: 300 })
  ).toBe(true)
  expect(
    scrollNeedsReposition({ ...base, start: 5, scrollTop: 100, clientHeight: 100 })
  ).toBe(false)
  expect(
    scrollNeedsReposition({
      ...base,
      end: 20,
      scrollTop: 20 + 21 * 12
    })
  ).toBe(false)
  expect(
    scrollNeedsReposition({
      ...base,
      start: 5,
      scrollTop: 448,
      clientHeight: 300
    })
  ).toBe(false)
})

it('滚轮自动跟随只在允许时生效，上滚关闭，接近底部下滚恢复', () => {
  const base = {
    deltaY: 0,
    autoScrollOnWheel: true,
    scrollHeight: 1000,
    scrollTop: 500,
    clientHeight: 400
  }
  expect(wheelFollowTarget({ ...base, autoScrollOnWheel: false, deltaY: -10 })).toBeNull()
  expect(wheelFollowTarget({ ...base, deltaY: -1 })).toBe(false)
  expect(wheelFollowTarget({ ...base, deltaY: 20 })).toBeNull()
  expect(
    wheelFollowTarget({ ...base, scrollTop: 599, deltaY: 1 })
  ).toBe(true)
  expect(
    wheelFollowTarget({ ...base, scrollTop: 598, deltaY: 1 })
  ).toBe(true)
  expect(
    wheelFollowTarget({ ...base, scrollTop: 597, deltaY: 1 })
  ).toBeNull()
  expect(wheelFollowTarget({ ...base, scrollTop: 600, deltaY: 0 })).toBeNull()
})

it('追加入口合并连续行，序号断裂时重置并裁掉超出上限或淘汰起点的历史行', () => {
  const rows = [
    { seq: 1, text: 'a' },
    { seq: 2, text: 'b' }
  ]
  const emptyPlan = planAppend(rows, [], undefined)
  expect(emptyPlan).toEqual({ rows, reset: false, remove: 0 })
  expect(emptyPlan.rows).toBe(rows)

  const batch = [
    { seq: 3, text: 'c' },
    { seq: 4, text: 'd' }
  ]
  expect(shouldResetAppend(rows, batch)).toBe(false)
  expect(planAppend(rows, batch, undefined)).toEqual({
    rows: [...rows, ...batch],
    reset: false,
    remove: 0
  })
  expect(planAppend([], batch, undefined)).toEqual({
    rows: batch,
    reset: false,
    remove: 0
  })

  const resetPlan = planAppend(rows, [
    { seq: 10, text: 'x' },
    { seq: 11, text: 'y' }
  ], undefined)
  expect(resetPlan.reset).toBe(true)
  expect(resetPlan.rows.map((row: { seq: number }) => row.seq)).toEqual([10, 11])
  expect(resetPlan.remove).toBe(0)

  const trimmedByMax = planAppend(rows, batch, undefined, 3)
  expect(trimmedByMax.remove).toBe(1)
  expect(trimmedByMax.rows.map((row: { seq: number }) => row.seq)).toEqual([2, 3, 4])

  const trimmedByOldest = planAppend(rows, batch, 3)
  expect(trimmedByOldest.remove).toBe(2)
  expect(trimmedByOldest.rows.map((row: { seq: number }) => row.seq)).toEqual([3, 4])

  const oldestBehind = planAppend(rows, batch, 0)
  expect(oldestBehind.remove).toBe(0)
  expect(oldestBehind.rows.map((row: { seq: number }) => row.seq)).toEqual([1, 2, 3, 4])

  expect(MAX_JOURNAL_ROWS).toBe(10000)
  expect(isFocusEvicted(null, 10)).toBe(false)
  expect(isFocusEvicted(undefined, 10)).toBe(false)
  expect(isFocusEvicted(5, 10)).toBe(true)
  expect(isFocusEvicted(10, 10)).toBe(false)
  expect(isFocusEvicted(11, 10)).toBe(false)
})
