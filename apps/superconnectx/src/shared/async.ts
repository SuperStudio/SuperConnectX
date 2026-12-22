/**
 * 通用串行异步队列：前后任务按调用顺序执行，前一个失败不阻塞后续任务。
 * 返回值保留原任务结果/异常，由调用方决定是否上报；内部等待链始终恢复为已完成状态。
 */
export interface SerialTaskQueue {
  run<T>(task: () => Promise<T>): Promise<T>
  wait(): Promise<void>
}

export function createSerialQueue(): SerialTaskQueue {
  let tail: Promise<void> = Promise.resolve()
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task)
      tail = result.then(
        () => undefined,
        () => undefined
      )
      return result
    },
    wait(): Promise<void> {
      return tail
    }
  }
}
