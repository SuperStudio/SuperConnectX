import { afterEach, expect, it, vi } from 'vitest'
import { sleep } from '../../native/desktop/ui/wait.js'

const mocks = vi.hoisted(() => ({ syntaxMatches: vi.fn() }))
vi.mock('../../native/desktop/ui/settings.js', () => ({
  syntaxMatches: mocks.syntaxMatches
}))

import { occurrencePainter, rulePainter } from '../../native/desktop/ui/logHighlight.js'
import {
  planTextHighlight,
  applySearchHighlight
} from '../../native/desktop/ui/serialLogHighlight.js'

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.syntaxMatches.mockReset()
})

it('纯函数按文本节点切分命中片段，支持多命中、当前命中与零长度匹配', () => {
  expect(planTextHighlight(['abc'], /z/g)).toBeNull()
  expect(planTextHighlight([], /a/g)).toBeNull()

  const multi = planTextHighlight(['banana'], /a/g, 1)
  expect(multi).toEqual([
    {
      changed: true,
      pieces: [
        { text: 'b', mark: false, current: false },
        { text: 'a', mark: true, current: true },
        { text: 'n', mark: false, current: false },
        { text: 'a', mark: true, current: false },
        { text: 'n', mark: false, current: false },
        { text: 'a', mark: true, current: false },
        { text: '', mark: false, current: false }
      ]
    }
  ])

  const crossNode = planTextHighlight(['ab', 'cd'], /bc/g, 1)
  expect(crossNode).toEqual([
    {
      changed: true,
      pieces: [
        { text: 'a', mark: false, current: false },
        { text: 'b', mark: true, current: true },
        { text: '', mark: false, current: false }
      ]
    },
    {
      changed: true,
      pieces: [
        { text: 'c', mark: true, current: true },
        { text: 'd', mark: false, current: false }
      ]
    }
  ])

  const laterNode = planTextHighlight(['xx', 'ay'], /a/g)
  expect(laterNode?.[0]).toEqual({ changed: false, pieces: [] })
  expect(laterNode?.[1]).toEqual({
    changed: true,
    pieces: [
      { text: 'a', mark: true, current: false },
      { text: 'y', mark: false, current: false }
    ]
  })
  expect(planTextHighlight(['abc'], /a/g, 0)?.[0].pieces[0]).toMatchObject({
    text: 'a',
    mark: true,
    current: true
  })
  expect(planTextHighlight(['abc'], /a/g, 2)?.[0].pieces[0]).toMatchObject({
    mark: true,
    current: false
  })

  const emoji = planTextHighlight(['🚀a'], /a/g, 2)?.[0].pieces ?? []
  expect(emoji.map((piece: { text: string }) => piece.text).join('')).toBe('🚀a')
  expect(emoji.filter((piece: { mark: boolean }) => piece.mark)).toEqual([
    { text: 'a', mark: true, current: true }
  ])

  const zero = planTextHighlight(['ba'], /(?=a)/g)
  expect(zero?.[0].pieces).toEqual([
    { text: 'b', mark: false, current: false },
    { text: '', mark: true, current: false },
    { text: 'a', mark: false, current: false }
  ])
  expect(planTextHighlight(['banana'], /a/g)?.length).toBe(1)
  expect(planTextHighlight(['x'], /a/g, 0)).toBeNull()
})

it('无匹配时高亮适配器不改写节点，空 pattern 直接跳过', () => {
  expect(() => applySearchHighlight({ textContent: 'abc' }, null)).not.toThrow()
  expect(() => applySearchHighlight({ textContent: 'abc' }, /z/g)).not.toThrow()
})

it('规则高亮串行执行并合并同批节点，过滤已卸载节点与后续请求', async () => {
  let resolveFirst: (() => void) | undefined
  mocks.syntaxMatches.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = () => resolve([])
      })
  )
  mocks.syntaxMatches.mockResolvedValueOnce([])
  const report = vi.fn()
  const paint = rulePainter(report)
  const rules = [{ pattern: 'x' }]
  const a = { isConnected: true, textContent: 'row-a' }
  const b = { isConnected: true, textContent: 'row-b' }
  const gone = { isConnected: false, textContent: 'row-gone' }

  paint(a, rules)
  paint(b, rules)
  paint(gone, rules)
  await Promise.resolve()
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(1)
  expect(mocks.syntaxMatches.mock.calls[0][0]).toBe(rules)
  expect(mocks.syntaxMatches.mock.calls[0][1]).toEqual(['row-a', 'row-b'])

  const c = { isConnected: true, textContent: 'row-c' }
  paint(c, rules)
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(1)
  resolveFirst?.()
  await sleep(0)
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(2)
  expect(mocks.syntaxMatches.mock.calls[1][0]).toBe(rules)
  expect(mocks.syntaxMatches.mock.calls[1][1]).toEqual(['row-c'])
  expect(report).not.toHaveBeenCalled()
})

it('规则高亮失败后上报字符串并记住失败规则，不阻塞其他规则', async () => {
  mocks.syntaxMatches.mockRejectedValueOnce(new Error('boom'))
  mocks.syntaxMatches.mockResolvedValueOnce([])
  const report = vi.fn()
  const paint = rulePainter(report)
  const rules = [{ pattern: 'bad' }]
  const other = [{ pattern: 'good' }]
  const node = { isConnected: true, textContent: 'row' }

  paint(node, rules)
  await sleep(0)
  expect(report).toHaveBeenCalledWith('Error: boom')
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(1)

  paint(node, rules)
  await sleep(0)
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(1)

  paint(node, other)
  await sleep(0)
  expect(mocks.syntaxMatches).toHaveBeenCalledTimes(2)
  expect(mocks.syntaxMatches.mock.calls[1][0]).toBe(other)
  expect(report).toHaveBeenCalledTimes(1)
})

it('规则为空时跳过远程语法匹配', async () => {
  const paint = rulePainter(vi.fn())
  const node = { isConnected: true, textContent: 'row' }
  paint(node, [])
  paint(node, null)
  await sleep(0)
  expect(mocks.syntaxMatches).not.toHaveBeenCalled()
})

it('不支持 CSS Highlight 时选区标记返回安全的空清理函数', () => {
  vi.stubGlobal('window', {})
  const cleanup = occurrencePainter({})
  expect(cleanup).toBeTypeOf('function')
  expect(() => cleanup()).not.toThrow()
})
