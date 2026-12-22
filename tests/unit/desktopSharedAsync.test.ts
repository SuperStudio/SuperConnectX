import { describe, expect, it } from 'vitest'
import { createSerialQueue } from '../../apps/superconnectx/src/shared/async'

describe('shared/async', () => {
  it('按调用顺序串行执行任务并返回各自结果', async () => {
    const queue = createSerialQueue()
    const order: string[] = []
    const first = queue.run(async () => {
      order.push('first-start')
      await Promise.resolve()
      order.push('first-end')
      return 1
    })
    const second = queue.run(async () => {
      order.push('second')
      return 2
    })
    await expect(first).resolves.toBe(1)
    await expect(second).resolves.toBe(2)
    expect(order).toEqual(['first-start', 'first-end', 'second'])
    await queue.wait()
  })

  it('任务失败时保留异常但继续执行后续任务', async () => {
    const queue = createSerialQueue()
    const events: string[] = []
    const failed = queue.run(async () => {
      events.push('failed')
      throw new Error('boom')
    })
    const next = queue.run(async () => {
      events.push('next')
      return 'ok'
    })
    await expect(failed).rejects.toThrow('boom')
    await expect(next).resolves.toBe('ok')
    await queue.wait()
    expect(events).toEqual(['failed', 'next'])
  })

  it('wait 在前置任务失败后仍会完成', async () => {
    const queue = createSerialQueue()
    void queue.run(async () => {
      throw new Error('ignored by wait')
    })
    await expect(queue.wait()).resolves.toBeUndefined()
  })

  it('同步抛错的任务也转为拒绝 Promise，且不阻塞后续任务', async () => {
    const queue = createSerialQueue()
    const events: string[] = []
    const failed = queue.run(() => {
      events.push('sync-throw')
      throw new Error('sync boom')
    })
    const next = queue.run(async () => {
      events.push('next')
      return 'ok'
    })
    await expect(failed).rejects.toThrow('sync boom')
    await expect(next).resolves.toBe('ok')
    expect(events).toEqual(['sync-throw', 'next'])
  })

  it('wait 会等待尚未完成的任务，而不是立即返回', async () => {
    const queue = createSerialQueue()
    let finish: ((value: string) => void) | undefined
    const task = queue.run(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve
        })
    )
    let waited = false
    const waiting = queue.wait().then(() => {
      waited = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(finish).toBeTypeOf('function')
    expect(waited).toBe(false)
    finish?.('done')
    await expect(task).resolves.toBe('done')
    await waiting
    expect(waited).toBe(true)
  })
})
