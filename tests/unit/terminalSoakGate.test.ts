import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SOAK_RSS_BASE_MIB,
  SOAK_RSS_PER_TAB_ENV,
  SOAK_RSS_PER_TAB_MIB,
  assertSoakRss,
  readSoakRssPerTabMiB,
  soakRssBudgetMiB
} from '../../benchmarks/soakGate.mjs'

const emptyEnv = {}

function soakMetrics(overrides: Record<string, unknown> = {}) {
  return {
    tabs: 8,
    lines: 100000,
    retained: 10029,
    peakDeltaMiB: 217.3,
    ...overrides
  }
}

function caughtError(fn: () => unknown): Error {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    return error as Error
  }
  throw new Error('预期抛出错误，但未抛出')
}

describe('soak RSS 预算公式', () => {
  it('1/4/8 tabs 的预算随 tabs 线性增长且高于实测最坏情况', () => {
    const budgets = [1, 4, 8].map((tabs) => soakRssBudgetMiB(tabs, emptyEnv))
    expect(budgets).toEqual([
      SOAK_RSS_BASE_MIB + SOAK_RSS_PER_TAB_MIB,
      SOAK_RSS_BASE_MIB + SOAK_RSS_PER_TAB_MIB * 4,
      SOAK_RSS_BASE_MIB + SOAK_RSS_PER_TAB_MIB * 8
    ])
    expect(budgets[0]).toBeGreaterThan(0)
    expect(budgets[0]).toBeLessThan(budgets[1])
    expect(budgets[1]).toBeLessThan(budgets[2])
    // 固定基线摊薄后，每 tab 增量保持同一常数，8 tabs 不会因固定绝对值被误杀。
    const slope = (budgets[2] - budgets[1]) / 4
    expect(slope).toBe(SOAK_RSS_PER_TAB_MIB)
    expect((budgets[1] - budgets[0]) / 3).toBe(SOAK_RSS_PER_TAB_MIB)
    // 实测 1/4/8 tabs 约 28.8/110/217.3 MiB；默认预算仍能发现单 tab 内存翻倍回归。
    expect(budgets[0]).toBeGreaterThan(28.8 * 1.5)
    expect(budgets[2]).toBeGreaterThan(217.3 * 1.3)
    expect(budgets[0]).toBeLessThan(28.8 * 2)
    expect(budgets[2]).toBeLessThan(217.3 * 2)
  })

  it('拒绝非法 tabs 预算输入', () => {
    for (const tabs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '4']) {
      const error = caughtError(() => soakRssBudgetMiB(tabs as number, emptyEnv))
      expect(error.message).toMatch(/soak RSS 预算无效/)
      expect(error.message).toContain('tabs 必须是正安全整数')
    }
  })
})

describe('assertSoakRss 门禁', () => {
  it('刚好等于阈值通过，并返回本次预算且不改动指标对象', () => {
    for (const tabs of [1, 4, 8]) {
      const budget = soakRssBudgetMiB(tabs, emptyEnv)
      const metrics = Object.freeze(soakMetrics({ tabs, peakDeltaMiB: budget }))
      expect(assertSoakRss(metrics, emptyEnv)).toBe(budget)
      expect(metrics.peakDeltaMiB).toBe(budget)
    }
  })

  it('默认 1/4/8 tabs 实测指标通过且保持原值不变', () => {
    const cases = [
      { tabs: 1, peakDeltaMiB: 28.8 },
      { tabs: 4, peakDeltaMiB: 110 },
      { tabs: 8, peakDeltaMiB: 217.3 }
    ]
    for (const item of cases) {
      const metrics = Object.freeze(soakMetrics(item))
      expect(assertSoakRss(metrics, emptyEnv)).toBe(soakRssBudgetMiB(item.tabs, emptyEnv))
      expect(metrics).toEqual(soakMetrics(item))
    }
  })

  it('超过阈值抛出中文错误，包含实际值、阈值、tabs/lines/retained 和排查提示', () => {
    const budget = soakRssBudgetMiB(8, emptyEnv)
    const error = caughtError(() =>
      assertSoakRss(soakMetrics({ peakDeltaMiB: budget + 0.1 }), emptyEnv)
    )
    expect(error.message).toContain('终端 soak 内存超出预算')
    expect(error.message).toContain('tabs=8')
    expect(error.message).toContain('lines=100000')
    expect(error.message).toContain('retained=10029')
    expect(error.message).toContain(`peakDeltaMiB=${budget + 0.1}`)
    expect(error.message).toContain(`超过阈值 ${budget} MiB`)
    expect(error.message).toContain(SOAK_RSS_PER_TAB_ENV)
    expect(error.message).toContain('不得用于跳过门禁')
    // 每次检查都独立使用对应 tabs 的阈值：4 tabs 超一点也要拦截。
    const budget4 = soakRssBudgetMiB(4, emptyEnv)
    const error4 = caughtError(() =>
      assertSoakRss(soakMetrics({ tabs: 4, peakDeltaMiB: budget4 + 0.1 }), emptyEnv)
    )
    expect(error4.message).toContain('tabs=4')
    expect(error4.message).toContain(`超过阈值 ${budget4} MiB`)
  })

  it.each([
    ['缺少 metrics', null],
    ['tabs 为 0', soakMetrics({ tabs: 0 })],
    ['tabs 为负数', soakMetrics({ tabs: -1 })],
    ['tabs 为非整数', soakMetrics({ tabs: 1.5 })],
    ['tabs 为字符串', soakMetrics({ tabs: '4' })],
    ['lines 为负数', soakMetrics({ lines: -1 })],
    ['lines 为非整数', soakMetrics({ lines: 10.5 })],
    ['retained 为负数', soakMetrics({ retained: -1 })],
    ['retained 为 NaN', soakMetrics({ retained: Number.NaN })],
    ['retained 大于 lines', soakMetrics({ retained: 100001 })],
    ['peakDeltaMiB 为负数', soakMetrics({ peakDeltaMiB: -0.1 })],
    ['peakDeltaMiB 为 NaN', soakMetrics({ peakDeltaMiB: Number.NaN })],
    ['peakDeltaMiB 为 Infinity', soakMetrics({ peakDeltaMiB: Number.POSITIVE_INFINITY })],
    ['peakDeltaMiB 为字符串', soakMetrics({ peakDeltaMiB: '217.3' })]
  ])('非法指标（%s）抛出中文错误', (_name, metrics) => {
    const error = caughtError(() => assertSoakRss(metrics as never, emptyEnv))
    expect(error.message).toMatch(/soak RSS 指标无效/)
  })
})

describe('每个 tab 预算 override', () => {
  it('有效 override 改变阈值并继续拦截超限', () => {
    const env = { [SOAK_RSS_PER_TAB_ENV]: '12.5' }
    expect(readSoakRssPerTabMiB(env)).toBe(12.5)
    expect(soakRssBudgetMiB(4, env)).toBe(SOAK_RSS_BASE_MIB + 50)
    const budget = soakRssBudgetMiB(4, env)
    expect(() => assertSoakRss(soakMetrics({ tabs: 4, peakDeltaMiB: budget }), env)).not.toThrow()
    const error = caughtError(() =>
      assertSoakRss(soakMetrics({ tabs: 4, peakDeltaMiB: budget + 0.1 }), env)
    )
    expect(error.message).toContain(`超过阈值 ${budget} MiB`)
    expect(error.message).toContain(`${SOAK_RSS_BASE_MIB} + 12.5×4 MiB`)
  })

  it('未设置或空白的 override 回退到默认每 tab 预算', () => {
    expect(readSoakRssPerTabMiB({})).toBe(SOAK_RSS_PER_TAB_MIB)
    expect(readSoakRssPerTabMiB({ [SOAK_RSS_PER_TAB_ENV]: '' })).toBe(SOAK_RSS_PER_TAB_MIB)
    expect(readSoakRssPerTabMiB({ [SOAK_RSS_PER_TAB_ENV]: '   ' })).toBe(SOAK_RSS_PER_TAB_MIB)
  })

  it.each(['0', '-1', 'abc', 'Infinity', 'NaN', '1e309'])(
    '非法 override（%s）明确报中文错误',
    (raw) => {
      const error = caughtError(() => soakRssBudgetMiB(4, { [SOAK_RSS_PER_TAB_ENV]: raw }))
      expect(error.message).toContain(SOAK_RSS_PER_TAB_ENV)
      expect(error.message).toContain('必须是大于 0 的有限数值')
    }
  )
})

describe('soak worker 输出契约', () => {
  it('先执行 RSS 门禁再打印原有顺序的成功 JSON 字段，并保留内容校验', () => {
    const source = readFileSync(resolve('benchmarks/terminal-soak.mjs'), 'utf8')
    const gateIndex = source.indexOf('assertSoakRss(metrics)')
    const printIndex = source.indexOf('console.log(JSON.stringify(metrics))')
    expect(gateIndex).toBeGreaterThan(0)
    expect(printIndex).toBeGreaterThan(gateIndex)
    const fields = [
      "engine: 'rust'",
      'tabs,',
      'lines,',
      'retained,',
      'elapsedMs:',
      'cpuMs:',
      'baseMiB:',
      'peakDeltaMiB:',
      'samplesMiB:'
    ]
    let previous = source.indexOf('const metrics = {')
    expect(previous).toBeGreaterThan(0)
    for (const field of fields) {
      const index = source.indexOf(field, previous + 1)
      expect(index, field).toBeGreaterThan(previous)
      previous = index
    }
    expect(source).toContain("const content = term.text(-1, -1).trimEnd().split('\\n')")
    expect(source).toContain('assert.equal(content.length, retained)')
    expect(source).toContain('content.forEach((value, i) =>')
  })
})
