import { canonical } from '../../../apps/superconnectx/src/shared/SerialPortName'

export const stateText = {
  selecting: '未选串口',
  scanning: '检测中',
  offline: '设备离线',
  occupied: '使用中',
  connecting: '连接中',
  connected: '已连接',
  disconnecting: '断开中',
  failed: '连接异常',
  disconnected: '未连接'
}

// 枚举结果只决定能否新建连接。已打开的会话以驱动结果为准，短暂漏扫不能中断采集。
export function connectionState({
  closing,
  session,
  busy,
  path,
  scanned,
  present,
  occupied,
  failed
}) {
  if (closing) return 'disconnecting'
  if (session) return 'connected'
  if (busy) return 'connecting'
  if (path != null) {
    if (!path) return 'selecting'
    if (!scanned) return 'scanning'
    if (!present) return 'offline'
    if (occupied) return 'occupied'
  }
  return failed ? 'failed' : 'disconnected'
}

// 恢复的离线页可能也指向该端口。优先定位真正持有端口的标签，打开和断开期间都保留占用。
export function portTab(tabs, path, ports, except) {
  const target = canonical(path, ports)
  if (!target) return
  const matches = tabs.filter(
    (t) => !t.tool && t.key !== except && canonical(t.openingPath || t.comName, ports) === target
  )
  return matches.find((t) => t.session || t.locked || t.openingPath) || matches[0]
}
