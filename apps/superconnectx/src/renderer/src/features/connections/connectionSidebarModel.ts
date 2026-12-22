/**
 * 连接侧边栏的纯数据逻辑：串口路径匹配、搜索、分组和排序。
 * 状态持久化与 Vue 响应式留在 useConnectionSidebar，方便单测在 Node 环境覆盖边界。
 */
import { canonical } from '../../../../shared/SerialPortName'
import {
  filterSerialPortsByType,
  parseSerialPortType,
  serialPortType,
  type SerialPortType
} from '../../../../shared/SerialPortType'

export type ConnectionSortBy = 'name' | 'addOrder'
export type ConnectionSortDir = 'asc' | 'desc'

export interface SidebarConnection {
  id?: number | string
  name?: string
  connectionType?: string
  host?: string
  port?: number | string
  comName?: string
  ftpMode?: string
  username?: string
  profile?: {
    endpoint?: {
      name?: string
    }
  }
}

export type { SerialPortType } from '../../../../shared/SerialPortType'

export function getSerialPortDisplayName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() || path
}

/** 系统调试口仍归入“其他”筛选，避免改变已保存的类型偏好。 */
export function isSystemDebugPort(path: string): boolean {
  return /^\/dev\/(?:tty|cu)\.debug-console$/.test(path)
}

const serialConnectionTypes = new Set(['serial', 'com'])

// 桌面端保存为 serial/host，旧版导出保存为 com/comName；优先采用明确的设备路径字段。
function serialConnectionPath(connection: SidebarConnection): string {
  for (const value of [connection.comName, connection.profile?.endpoint?.name, connection.host]) {
    if (typeof value === 'string' && value) return value
  }
  return ''
}

// 枚举项和保存路径使用同一套规范化键：Windows 统一 COM 号大小写和命名空间，
// macOS 成对 tty/cu 只归并到当前实际枚举到的 cu，保留独立 tty 节点。
function serialPathKey(path: string, ports: readonly SerialPortInfo[]): string {
  if (/^(?:\\\\\.\\)?COM\d+$/i.test(path)) return path.replace(/^\\\\\.\\/, '').toUpperCase()
  return canonical(path, [...ports])
}

function findSerialPort(
  path: string,
  ports: readonly SerialPortInfo[]
): SerialPortInfo | undefined {
  const key = serialPathKey(path, ports)
  return key ? ports.find(port => serialPathKey(port.path, ports) === key) : undefined
}

/** 已枚举且类型未勾选的串口连接从侧栏隐藏；离线或未知设备保留，已打开会话不受影响。 */
export function isHiddenSerialConnection(
  connection: SidebarConnection,
  ports: readonly SerialPortInfo[],
  visibleTypes: readonly SerialPortType[]
): boolean {
  if (!connection.connectionType || !serialConnectionTypes.has(connection.connectionType)) return false
  const path = serialConnectionPath(connection)
  if (!path) return false
  const port = findSerialPort(path, ports)
  // 与 filteredSerialPorts 使用同一兜底类型，避免枚举项可见但对应连接被误藏或相反。
  return !!port && !visibleTypes.includes(serialPortType(port))
}

export function filterVisibleConnections(
  connections: readonly SidebarConnection[],
  ports: readonly SerialPortInfo[],
  visibleTypes: readonly SerialPortType[]
): SidebarConnection[] {
  return connections.filter(
    connection => !isHiddenSerialConnection(connection, ports, visibleTypes)
  )
}

/** 搜索匹配名称、协议、主机和端口，保持调用方传入的原始顺序。 */
export function filterConnectionsByKeyword(
  connections: readonly SidebarConnection[],
  keyword: string
): SidebarConnection[] {
  if (!keyword) return [...connections]
  const lower = keyword.toLowerCase()
  return connections.filter(
    item =>
      item.name?.toLowerCase().includes(lower) ||
      item.connectionType?.toLowerCase().includes(lower) ||
      item.host?.toLowerCase().includes(lower) ||
      String(item.port).includes(lower)
  )
}

/** 串口搜索覆盖显示名、路径、友好名、厂商和硬件标识，统一小写匹配。 */
export function filterSerialPortsByKeyword(
  ports: readonly SerialPortInfo[],
  keyword: string
): SerialPortInfo[] {
  if (!keyword) return [...ports]
  const lower = keyword.toLowerCase()
  return ports.filter(port =>
    [
      port.displayName,
      port.path,
      port.friendlyName,
      port.manufacturer,
      port.vendorId,
      port.productId,
      port.serialNumber,
      port.pnpId,
      port.locationId
    ].some(value => value?.toLowerCase().includes(lower))
  )
}

/** 连接按名称排序默认忽略大小写；按添加顺序时调用方不会走到这里。 */
export function sortConnectionsByName(
  connections: readonly SidebarConnection[],
  dir: ConnectionSortDir
): SidebarConnection[] {
  const factor = dir === 'asc' ? 1 : -1
  return connections.slice().sort((a, b) => {
    const cmp = String(a.name || '').localeCompare(String(b.name || ''), undefined, {
      sensitivity: 'base'
    })
    return cmp * factor
  })
}

// 按名称排序时使用自然排序（COM2 < COM10），按添加顺序保持原始顺序。
export function sortSerialPortsByName(
  ports: readonly SerialPortInfo[],
  dir: ConnectionSortDir
): SerialPortInfo[] {
  const factor = dir === 'asc' ? 1 : -1
  return ports.slice().sort((a, b) => {
    const cmp = (a.displayName || a.path).localeCompare(b.displayName || b.path, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
    return cmp * factor
  })
}

/** 列表搜索与串口搜索共用关键词；空关键词保留当前类型筛选后的全部枚举项。 */
export function buildFilteredSerialPorts(input: {
  ports: readonly SerialPortInfo[]
  visibleTypes: readonly SerialPortType[]
  keyword: string
  sortBy: ConnectionSortBy
  sortDir: ConnectionSortDir
}): SerialPortInfo[] {
  let result = filterSerialPortsByType(input.ports, input.visibleTypes)
  result = filterSerialPortsByKeyword(result, input.keyword)
  if (input.sortBy === 'name') result = sortSerialPortsByName(result, input.sortDir)
  return result
}

/** 协议分组先按当前排序策略排好，再按 connectionType 分组；无类型归入 other。 */
export function groupConnectionsByType(
  connections: readonly SidebarConnection[],
  sortBy: ConnectionSortBy,
  sortDir: ConnectionSortDir
): Record<string, SidebarConnection[]> {
  const list =
    sortBy === 'name' ? sortConnectionsByName(connections, sortDir) : connections.slice()
  const groups: Record<string, SidebarConnection[]> = {}
  for (const connection of list) {
    const type = connection.connectionType || 'other'
    ;(groups[type] ??= []).push(connection)
  }
  return groups
}

/** 未提供 type 的枚举项沿用选择器兜底分类，并保留调用方对象不被原地改写。 */
export function applySerialPortTypes(ports: readonly SerialPortInfo[]): SerialPortInfo[] {
  return ports.map(port => ({ ...port, type: port.type ?? parseSerialPortType(port) }))
}
