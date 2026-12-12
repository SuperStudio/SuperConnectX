export const serialPortTypes = ['usb', 'bluetooth', 'virtual', 'none'] as const
export type SerialPortType = typeof serialPortTypes[number]

export function parseSerialPortType(port: {
  path: string
  pnpId?: string
  friendlyName?: string
  manufacturer?: string
  vendorId?: string
  productId?: string
}): SerialPortType {
  const label = [port.manufacturer, port.friendlyName, port.pnpId].filter(Boolean).join(' ')
  if (/^\/dev\/rfcomm\d+$/.test(port.path) || /^BTH(?:ENUM|MODEM|LEDEVICE|LE)\\/i.test(port.pnpId || '')) return 'bluetooth'
  if (/^\/dev\/(?:ttyUSB|ttyACM|ttyXRUSB|ttyWCH)\d+$|^\/dev\/(?:cu|tty)\.usb/i.test(port.path) || /^(?:USB\\|FTDIBUS\\|usb-)/i.test(port.pnpId || '')) return 'usb'
  if (/bluetooth|蓝牙|\bBLE\b/i.test(label)) return 'bluetooth'
  if (port.vendorId && port.productId) return 'usb'
  if (/virtual|com0com/i.test(label)) return 'virtual'
  if (/\bUSB\b/i.test(label)) return 'usb'
  return 'none'
}
