export const serialPortTypes = ['usb', 'bluetooth', 'virtual', 'none'] as const
export type SerialPortType = typeof serialPortTypes[number]

export interface SerialPortLike {
  path: string
  type?: SerialPortType
  pnpId?: string
  friendlyName?: string
  manufacturer?: string
  vendorId?: string
  productId?: string
}

export function parseSerialPortType(port: SerialPortLike): SerialPortType {
  const label = [port.manufacturer, port.friendlyName, port.pnpId].filter(Boolean).join(' ')
  if (/^\/dev\/rfcomm\d+$/.test(port.path) || /^BTH(?:ENUM|MODEM|LEDEVICE|LE)\\/i.test(port.pnpId || '')) return 'bluetooth'
  if (/^\/dev\/(?:ttyUSB|ttyACM|ttyXRUSB|ttyWCH)\d+$|^\/dev\/(?:cu|tty)\.usb/i.test(port.path) || /^(?:USB\\|FTDIBUS\\|usb-)/i.test(port.pnpId || '')) return 'usb'
  if (/bluetooth|蓝牙|\bBLE\b/i.test(label)) return 'bluetooth'
  if (port.vendorId && port.productId) return 'usb'
  if (/virtual|com0com/i.test(label)) return 'virtual'
  if (/\bUSB\b/i.test(label)) return 'usb'
  return 'none'
}

/** 枚举项和筛选使用同一兜底类型：Rust 未给出 type 时按路径和名称识别。 */
export function serialPortType(port: SerialPortLike): SerialPortType {
  return port.type ?? parseSerialPortType(port)
}

export function filterSerialPortsByType<T extends SerialPortLike>(
  ports: readonly T[],
  visibleTypes: readonly SerialPortType[]
): T[] {
  const visible = new Set(visibleTypes)
  return ports.filter(port => visible.has(serialPortType(port)))
}

/**
 * 连接选择器沿用串口类型筛选；当前已选设备即使类型被隐藏也保留为唯一选中项，
 * 避免编辑旧配置或已打开会话时下拉框丢值。离线设备由调用方单独展示。
 */
export function serialPickerPorts<T extends SerialPortLike>(
  ports: readonly T[],
  visibleTypes: readonly SerialPortType[],
  selectedPath?: string
): T[] {
  const visible = filterSerialPortsByType(ports, visibleTypes)
  if (!selectedPath || visible.some(port => port.path === selectedPath)) return visible
  const selected = ports.find(port => port.path === selectedPath)
  return selected ? [...visible, selected] : visible
}
