import { portsMonitor } from './serialPorts'
import { serialDefaults } from '../../../apps/superconnectx/src/renderer/src/features/connections/serialForm'
// 旧版按完整路径保存。优先读取当前端口的明确设置，成对节点共享旧备注及串口参数。
let previous = {},
  stored = {},
  display = {},
  persist = false,
  queue = Promise.resolve()
const invoke = (rows, initial) =>
  globalThis.window?.__TAURI__?.core.invoke('serial_preferences', { rows, initial })
function connection(row) {
  const value = {
    baud: row.baud ?? row.baudRate ?? 9600,
    autoNewline: row.autoNewline ?? true,
    lineEnding: row.lineEnding || 'CRLF',
    crcMethod: row.crcMethod
  }
  for (const [key, fallback] of Object.entries(serialDefaults)) value[key] = row[key] ?? fallback
  return value
}
function warning(reason) {
  window.dispatchEvent(
    new CustomEvent('settings-save-failed', { detail: '共享串口偏好未保存，' + String(reason) })
  )
}
export { serialDefaults }
export { canonical } from '../../../apps/superconnectx/src/shared/SerialPortName'
export function lookup(rows, path) {
  if (Object.hasOwn(rows, path)) return rows[path]
  if (/^(?:\\\\\.\\)?COM\d+$/i.test(path)) {
    const com = path.replace(/^\\\\\.\\/, '').toUpperCase()
    const key = Object.keys(rows).find((key) => key.replace(/^\\\\\.\\/, '').toUpperCase() === com)
    return key === undefined ? undefined : rows[key]
  }
  return rows[path.replace(/^\/dev\/cu\./, '/dev/tty.')]
}
export async function restoreSerial(legacy, defaults) {
  display = defaults ?? {}
  previous = legacy ?? {}
  persist = true
  stored = {}
  try {
    stored = JSON.parse(localStorage.getItem('scx.serial') || '{}') ?? {}
  } catch {
    /* 旧版配置仍可读取 */
  }
  if (!globalThis.window?.__TAURI__) return
  // 仅在首次迁移时填补缺失项。旧数据保留，GUI 外观字段只存本地。
  const rows = Object.create(null)
  for (const key of new Set([...Object.keys(previous), ...Object.keys(stored)])) {
    const row = serialFor(key)
    if (hasSerialPreferences(key)) rows[key] = connection(row)
  }
  try {
    const shared = await invoke(rows, true)
    for (const [key, value] of Object.entries(shared))
      stored[key] = { ...lookup(stored, key), ...value }
  } catch (e) {
    warning(e)
  }
}
function usbKey(path) {
  return portsMonitor.devices.value.find((device) => device.path === path)?.preferenceKey
}
export function hasSerialPreferences(path) {
  const prefs =
    lookup(stored, usbKey(path) || path) ?? lookup(stored, path) ?? lookup(previous, path)
  return !!(prefs?.baud || prefs?.baudRate)
}
export function serialFor(path) {
  // 早期版本只保存了部分字段，缺失的字体等设置仍从旧版同一端口补齐。
  const old = {
    ...lookup(previous, path),
    ...lookup(stored, path),
    ...lookup(stored, usbKey(path) || path)
  }
  return {
    ...serialDefaults,
    wrap: display.wrap ?? true,
    numbered: display.numbered ?? true,
    ...old,
    baud: old.baud ?? old.baudRate ?? 9600,
    name: path,
    kind: 'serial'
  }
}
export function rememberSerial(endpoint, extra) {
  if (!persist || !endpoint.name || endpoint.kind !== 'serial') return
  const saved = JSON.parse(localStorage.getItem('scx.serial') || '{}') ?? {}
  saved[endpoint.name] = { ...endpoint, ...extra }
  const identity = usbKey(endpoint.name)
  // 连接名称始终使用当前操作系统路径。USB 标识仅用于恢复参数，不能作为可写入的目标。
  if (identity) saved[identity] = connection(saved[endpoint.name])
  localStorage.setItem('scx.serial', JSON.stringify(saved))
  stored[endpoint.name] = saved[endpoint.name]
  if (identity) stored[identity] = saved[identity]
  if (globalThis.window?.__TAURI__) {
    const rows = { [endpoint.name]: connection(saved[endpoint.name]) }
    if (identity) rows[identity] = saved[identity]
    queue = queue.then(() => invoke(rows, false)).catch(warning)
    return queue
  }
}
