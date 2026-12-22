// 滚动事件只在下一帧处理一次，避免高频滚动重复量布局。
export function createFrameScheduler(requestFrame, cancelFrame, callback) {
  let frame = 0
  return {
    schedule() {
      if (frame) return
      frame = requestFrame(() => {
        frame = 0
        callback()
      })
    },
    cancel() {
      if (!frame) return
      cancelFrame(frame)
      frame = 0
    }
  }
}

// 观察器回调在下一帧以最后一次请求为准，卸载时取消尚未执行的帧。
export function createLatestFrameScheduler(requestFrame, cancelFrame, callback) {
  let frame = 0
  return {
    schedule() {
      if (frame) cancelFrame(frame)
      frame = requestFrame(() => {
        frame = 0
        callback()
      })
    },
    cancel() {
      if (!frame) return
      cancelFrame(frame)
      frame = 0
    }
  }
}
