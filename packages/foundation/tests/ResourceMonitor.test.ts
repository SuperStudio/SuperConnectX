import { describe, expect, it } from 'vitest'
import {
  RESOURCE_SCOPES,
  cpuCaption,
  cpuShare,
  formatBytes,
  memCaption,
  meterWidth,
  nextScope,
  progressColor,
  resourceMetrics,
  share,
  toPercent
} from '../src/shell/resourceMonitor'

describe('状态栏资源范围与进度条', () => {
  it('应用、其他和全机各自给出 CPU、内存字节与内存占比', () => {
    const metrics = resourceMetrics(
      {
        cpu: 64.5,
        memRate: 50,
        appCpu: 12.5,
        appBytes: 1024 * 1048576,
        usedBytes: 6144 * 1048576,
        totalBytes: 16384 * 1048576
      },
      50
    )
    expect(metrics).toEqual([
      { cpu: 12.5, memory: 1024 * 1048576, mem: share(1024 * 1048576, 16384 * 1048576) },
      { cpu: 52, memory: 5120 * 1048576, mem: share(5120 * 1048576, 16384 * 1048576) },
      { cpu: 64.5, memory: 6144 * 1048576, mem: 50 }
    ])
    // 没有采样时三项都归零，避免渲染前出现 NaN 或负数。
    expect(resourceMetrics(undefined, 0)).toEqual([
      { cpu: 0, memory: 0, mem: 0 },
      { cpu: 0, memory: 0, mem: 0 },
      { cpu: 0, memory: 0, mem: 0 }
    ])
  })

  it('其他进程按差值估算且不会低于零，内存占比按整机容量归一', () => {
    const metrics = resourceMetrics(
      {
        cpu: 30,
        memRate: 40,
        appCpu: 45,
        appBytes: 400,
        usedBytes: 300,
        totalBytes: 1000
      },
      40
    )
    expect(metrics[1].cpu).toBe(0)
    expect(metrics[1].memory).toBe(0)
    expect(metrics[1].mem).toBe(0)
    expect(metrics[2]).toMatchObject({ cpu: 30, memory: 300, mem: 40 })
  })

  it('百分比限制在 0 到 100，比值与空分母不会产生 NaN', () => {
    expect(toPercent('42.5')).toBe(42.5)
    expect(toPercent(130)).toBe(100)
    expect(toPercent(-3)).toBe(0)
    expect(toPercent(NaN)).toBe(0)
    expect(toPercent('x')).toBe(0)
    expect(share(25, 0)).toBe(0)
    expect(share(25, 100)).toBe(25)
    expect(share(250, 100)).toBe(100)
    expect(share(-25, 100)).toBe(0)
  })

  it('进度条按占比开方拉开小占用，100% 仍铺满', () => {
    expect(meterWidth(0)).toBe(0)
    expect(meterWidth(-5)).toBe(0)
    expect(meterWidth(1)).toBe(10)
    expect(meterWidth(25)).toBe(50)
    expect(meterWidth(100)).toBe(100)
    for (const value of [0, 0.5, 5, 25, 50, 99]) {
      expect(meterWidth(value)).toBeLessThanOrEqual(100)
      expect(meterWidth(value)).toBeGreaterThanOrEqual(value)
    }
  })

  it('CPU 进度分母跟随范围，全机分母固定 100%', () => {
    expect(cpuShare(50, 100, false)).toBe(50)
    expect(cpuShare(25, 100, false)).toBe(25)
    expect(cpuShare(25, 100, true)).toBe(25)
    expect(cpuShare(40, 50, true)).toBe(40)
    expect(cpuShare(80, 100, true)).toBe(80)
    expect(cpuShare(25, 0, false)).toBe(0)
    expect(cpuShare(120, 100, false)).toBe(100)
  })

  it('按实际占比变色：60% 以下绿、80% 以下黄、其余红', () => {
    expect(progressColor(0)).toContain('--monitor-low')
    expect(progressColor(59.9)).toContain('--monitor-low')
    expect(progressColor(60)).toContain('--monitor-mid')
    expect(progressColor(79.9)).toContain('--monitor-mid')
    expect(progressColor(80)).toContain('--monitor-high')
    expect(progressColor(100)).toContain('--monitor-high')
  })

  it('范围文案显示当前值 / 全部，缺采样或总容量缺失时显示破折号', () => {
    expect(RESOURCE_SCOPES).toEqual(['应用', '其他', '全机'])
    expect(cpuCaption('CPU', 12.3, 64.5, false, true)).toBe('CPU 12.3% / 64.5%')
    expect(cpuCaption('CPU', 64.5, 64.5, true, true)).toBe('CPU 64.5% / 100%')
    expect(cpuCaption('CPU', 0, 0, false, false)).toBe('CPU —')
    expect(memCaption('Memory', 2048 * 1048576, 8192 * 1048576, true)).toBe(
      'Memory 2.00 GB / 8.00 GB'
    )
    expect(memCaption('Memory', 512, undefined, true)).toBe('Memory 0.0 MB / —')
    expect(memCaption('Memory', 512, 1024, false)).toBe('Memory — / —')
  })

  it('格式化字节在 GB 与 MB 间切换，非法值不抛错', () => {
    expect(formatBytes(undefined)).toBe('—')
    expect(formatBytes(NaN)).toBe('—')
    expect(formatBytes(0)).toBe('0.0 MB')
    expect(formatBytes(1048576)).toBe('1.0 MB')
    expect(formatBytes(1073741824)).toBe('1.00 GB')
    expect(formatBytes(3 * 1073741824)).toBe('3.00 GB')
  })

  it('点击状态栏资源统计在应用、其他和全机间循环', () => {
    let scope = 0
    for (const expected of [1, 2, 0]) {
      scope = nextScope(scope)
      expect(scope).toBe(expected)
    }
  })
})
