import { afterEach, expect, it, vi } from 'vitest'
import { createPortMonitor } from '../../native/desktop/ui/serialPorts.js'

afterEach(() => {
  vi.useRealTimers()
})

it('插拔差异忽略首次枚举、同路径元数据更新和失败，提示自动消失', async () => {
  vi.useFakeTimers()
  const scan = vi
    .fn()
    .mockResolvedValueOnce([{ path: 'COM2' }])
    .mockResolvedValueOnce([{ path: 'COM2', info: 1 }])
    .mockRejectedValueOnce(Error('断开'))
    .mockResolvedValue([{ path: 'COM4' }])
  const monitor = createPortMonitor(scan)
  await monitor.refresh()
  expect(monitor.changes.value).toEqual([])
  await monitor.refresh()
  await expect(monitor.refresh()).rejects.toThrow()
  expect(monitor.changes.value).toEqual([])
  await monitor.refresh()
  expect(monitor.changes.value).toMatchObject([
    { path: 'COM4', added: true },
    { path: 'COM2', added: false }
  ])
  await vi.advanceTimersByTimeAsync(5000)
  expect(monitor.changes.value).toEqual([])
})

it('侧栏与多个终端合并扫描，刷新失败时保留端口且恢复后能处理拔出', async () => {
  const scan = vi
    .fn()
    .mockResolvedValueOnce([{ path: 'COM3' }])
    .mockRejectedValueOnce(Error('暂时不可用'))
    .mockResolvedValue([])
  const monitor = createPortMonitor(scan)
  await Promise.all([monitor.refresh(), monitor.refresh()])
  expect(scan).toHaveBeenCalledTimes(1)
  await expect(monitor.refresh()).rejects.toThrow('暂时不可用')
  expect(monitor.devices.value).toEqual([{ path: 'COM3' }])
  await monitor.refresh()
  expect(monitor.devices.value).toEqual([])
})

it('首屏渲染后再枚举，隐藏时暂停，恢复可见时重新发现，销毁后停止', async () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const scan = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ path: 'COM8' }])
  const monitor = createPortMonitor(scan)
  const stop = monitor.start(doc, vi.fn())
  await vi.advanceTimersByTimeAsync(499)
  expect(scan).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(scan).toHaveBeenCalledTimes(1)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(6000)
  expect(scan).toHaveBeenCalledTimes(1)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(100)
  expect(monitor.devices.value).toEqual([{ path: 'COM8' }])
  stop()
  await vi.advanceTimersByTimeAsync(5000)
  expect(scan).toHaveBeenCalledTimes(2)
})
