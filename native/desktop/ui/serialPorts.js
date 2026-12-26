import { shallowRef } from 'vue'
import { serialLabel } from '../../../apps/superconnectx/src/shared/SerialPortName'

// 全工作区共用一次扫描。自动刷新、手动刷新和多个终端不会并发枚举。
export function createPortMonitor(scan) {
  const devices = shallowRef([])
  const scanned = shallowRef(false)
  const changes = shallowRef([])
  let pending, expiry
  function clearChanges() {
    clearTimeout(expiry)
    changes.value = []
  }
  // 第一次成功扫描只建立基线。按路径比较，避免排序变化或驱动补全描述造成虚假插拔。
  function highlight(rows) {
    const before = new Set(devices.value.map((row) => row.path))
    const after = new Set(rows.map((row) => row.path))
    const diff = [
      ...rows.filter((row) => !before.has(row.path)).map((row) => ({ ...row, added: true })),
      ...devices.value
        .filter((row) => !after.has(row.path))
        .map((row) => ({ ...row, added: false }))
    ]
    if (!diff.length) return
    clearTimeout(expiry)
    changes.value = diff
    expiry = setTimeout(clearChanges, 5000)
  }
  function refresh() {
    if (!pending)
      pending = Promise.resolve()
        .then(scan)
        .then((rows) => {
          if (JSON.stringify(rows) !== JSON.stringify(devices.value)) {
            if (scanned.value) highlight(rows)
            devices.value = rows
          }
          scanned.value = true
          return devices.value
        })
        .finally(() => {
          pending = undefined
        })
    return pending
  }
  function start(doc, report) {
    let timer,
      stopped = false,
      lastError = ''
    async function poll() {
      if (stopped || doc.hidden) return
      try {
        await refresh()
        lastError = ''
      } catch (e) {
        if (!stopped && lastError !== String(e)) report(String(e))
        lastError = String(e)
      }
      if (!stopped && !doc.hidden) schedule(2500)
    }
    function schedule(ms) {
      clearTimeout(timer)
      if (!doc.hidden && !stopped) timer = setTimeout(poll, ms)
    }
    const visibility = () => schedule(100)
    doc.addEventListener('visibilitychange', visibility)
    schedule(500)
    return () => {
      stopped = true
      clearChanges()
      clearTimeout(timer)
      doc.removeEventListener('visibilitychange', visibility)
    }
  }
  return { devices, scanned, changes, refresh, start }
}
// 编号由 Rust 在筛选和排序前分配。离线标签不依赖当前列表位置。
const aliases = shallowRef({})
export function portLabel(path) {
  return serialLabel(path, aliases.value)
}
export const portsMonitor = createPortMonitor(async () => {
  const result = await window.__TAURI__.core.invoke('serial_ports')
  if (JSON.stringify(aliases.value) !== JSON.stringify(result.aliases))
    aliases.value = result.aliases
  return result.devices
})
