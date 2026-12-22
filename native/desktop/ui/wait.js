// 隐藏窗口会限流计时器，等待循环由调用方决定截止时间。跨阶段共用的截止点只计算一次，
// 单个阶段的截止点在每次开始等待时重新计算。
export function deadlineAfter(timeoutMs, now = () => performance.now()) {
  return now() + timeoutMs
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// 条件先检查再判定超时并等待，保持原有 smoke 的判定顺序。
export async function waitUntil(
  test,
  deadline,
  { interval = 15, message = '等待超时', now = () => performance.now(), delay = sleep } = {}
) {
  while (!test()) {
    if (now() > deadline) throw Error(typeof message === 'function' ? message() : message)
    await delay(interval)
  }
}
