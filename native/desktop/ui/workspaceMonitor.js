import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
// 后台只查分卷与线程退出标记，不拉取画布或日志内容。轮询由活动标签的会话数量驱动：
// 没有连接时不安排定时器，窗口隐藏期间仍检查后台设备是否断开。
export function createFailureMonitor({
  invoke,
  terminals,
  panels,
  setMessage,
  interval = 500
}) {
  let checking = false
  let timer
  async function check() {
    if (checking || !terminals.value.some((t) => t.session)) return
    checking = true
    try {
      for (const event of await invoke('session_events')) {
        const tab = terminals.value.find((t) => t.session === event.id)
        if (!tab) continue
        const pane = panels.get(tab.key)
        if (event.type === 'rotated') void notify.event('rotated', pane?.address ?? '')
        else await pane?.handleFailure(event.id, event.reason, !!event.log_failed)
      }
    } catch (e) {
      setMessage(String(e))
    } finally {
      checking = false
    }
  }
  function sync(connected) {
    clearInterval(timer)
    timer = undefined
    if (connected) timer = setInterval(check, interval)
  }
  function dispose() {
    clearInterval(timer)
    timer = undefined
  }
  return { check, sync, dispose }
}
