import { afterEach, expect, it, vi } from 'vitest'
import { createPortMonitor } from '../../native/desktop/ui/serialPorts.js'

afterEach(() => {
  vi.useRealTimers()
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
