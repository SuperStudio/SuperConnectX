import { expect, it, vi } from 'vitest'
import {
  createFrameScheduler,
  createLatestFrameScheduler
} from '../../native/desktop/ui/serialLogResources.js'

function fakeFrames() {
  let nextId = 1
  const active = new Map<number, () => void>()
  const cancelled: number[] = []
  return {
    active,
    cancelled,
    request(callback: () => void) {
      const id = nextId++
      active.set(id, callback)
      return id
    },
    cancel(id: number) {
      cancelled.push(id)
      active.delete(id)
    },
    run(id: number) {
      const callback = active.get(id)
      expect(callback).toBeTypeOf('function')
      active.delete(id)
      callback?.()
    }
  }
}

it('滚动帧调度合并同帧多次请求，回调后可再次调度，取消释放待执行帧', () => {
  const frames = fakeFrames()
  const callback = vi.fn()
  const schedule = createFrameScheduler(frames.request, frames.cancel, callback)
  schedule.schedule()
  schedule.schedule()
  expect(frames.active.size).toBe(1)
  expect(callback).not.toHaveBeenCalled()

  frames.run(1)
  expect(callback).toHaveBeenCalledTimes(1)
  expect(frames.active.size).toBe(0)

  schedule.schedule()
  expect(frames.active.size).toBe(1)
  schedule.cancel()
  expect(frames.cancelled).toEqual([2])
  expect(frames.active.size).toBe(0)
  schedule.cancel()
  expect(frames.cancelled).toEqual([2])

  schedule.schedule()
  frames.run(3)
  expect(callback).toHaveBeenCalledTimes(2)
})

it('尺寸观察帧只保留最后一次请求，卸载取消后不再执行', () => {
  const frames = fakeFrames()
  const callback = vi.fn()
  const schedule = createLatestFrameScheduler(frames.request, frames.cancel, callback)
  schedule.schedule()
  schedule.schedule()
  expect(frames.cancelled).toEqual([1])
  expect(frames.active.size).toBe(1)
  frames.run(2)
  expect(callback).toHaveBeenCalledTimes(1)

  schedule.schedule()
  schedule.cancel()
  expect(frames.cancelled).toEqual([1, 3])
  expect(frames.active.size).toBe(0)
  schedule.cancel()
  expect(frames.cancelled).toEqual([1, 3])
})
