/**
 * useConnectionSidebar - 连接侧边栏纯逻辑测试
 * 测试：串口类型解析、搜索过滤、连接分组
 */
import { describe, it, expect, vi } from 'vitest'
import { isSystemDebugPort, getSerialPortDisplayName, useConnectionSidebar } from '@/renderer/src/features/connections/useConnectionSidebar'
import { parseSerialPortType } from '@/shared/SerialPortType'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

// Extract pure functions from useConnectionSidebar for testing
it('filters hotplug results using the selected types without dropping enumerated ports', () => {
  const sidebar = useConnectionSidebar()
  const ports = [{ path: '/dev/ttyACM0' }, { path: '/dev/tty.Headset', type: 'bluetooth' as const }, { path: 'COM1', friendlyName: 'Cable' }]
  sidebar.handleSerialPortsChanged(ports)
  expect(sidebar.filteredSerialPorts.value).toHaveLength(ports.length)
  sidebar.applySettings({ visiblePortTypes: ['usb'] })
  expect(sidebar.filteredSerialPorts.value.map(port => port.path)).toEqual(['/dev/ttyACM0'])
  sidebar.applySettings({ visiblePortTypes: ['bluetooth'] })
  expect(sidebar.filteredSerialPorts.value.map(port => port.path)).toEqual(['/dev/tty.Headset'])
  sidebar.handleSerialPortsChanged([...ports, { path: '/dev/rfcomm1' }])
  expect(sidebar.filteredSerialPorts.value).toHaveLength(2)
  sidebar.applySettings({ visiblePortTypes: [] })
  expect(sidebar.filteredSerialPorts.value).toHaveLength(0)
  expect(sidebar.serialPorts.value).toHaveLength(4)
  // 未提供 type 的枚举项与连接选择器使用同一兜底分类。
  sidebar.applySettings({ visiblePortTypes: ['usb'] })
  expect(sidebar.filteredSerialPorts.value.map(port => port.path)).toEqual(['/dev/ttyACM0'])
  sidebar.handleSerialPortsChanged([{ path: '/dev/cu.Bluetooth-Incoming-Port', friendlyName: 'Bluetooth-Incoming-Port' }])
  sidebar.applySettings({ visiblePortTypes: ['bluetooth'] })
  expect(sidebar.filteredSerialPorts.value.map(port => port.path)).toEqual(['/dev/cu.Bluetooth-Incoming-Port'])
  sidebar.applySettings({ visiblePortTypes: ['usb'] })
  expect(sidebar.filteredSerialPorts.value).toEqual([])
})

describe('已保存串口连接跟随类型筛选隐藏', () => {
  const names = (groups: Record<string, any[]>) =>
    Object.values(groups).flat().map((item) => item.name)

  it('隐藏枚举到的串口类型时移除对应连接，离线配置和其他协议保留', () => {
    const sidebar = useConnectionSidebar()
    sidebar.handleSerialPortsChanged([
      { path: 'COM1', type: 'usb' },
      { path: 'COM2', type: 'bluetooth' },
      { path: 'COM3', type: 'virtual' }
    ])
    sidebar.connections.value = [
      { id: 1, name: 'USB 连接', connectionType: 'serial', host: 'COM1' },
      { id: 2, name: '蓝牙连接', connectionType: 'serial', host: 'COM2' },
      { id: 3, name: '旧版蓝牙', connectionType: 'com', comName: 'COM2' },
      { id: 4, name: '离线蓝牙', connectionType: 'serial', host: 'COM9' },
      { id: 5, name: '网络连接', connectionType: 'tcp', host: 'COM2', port: 23 }
    ]
    expect(names(sidebar.connectionGroups.value)).toHaveLength(5)
    expect(sidebar.hiddenConnectionCount.value).toBe(0)

    sidebar.applySettings({ visiblePortTypes: ['usb'] })
    expect(names(sidebar.connectionGroups.value)).toEqual(['USB 连接', '离线蓝牙', '网络连接'])
    expect(sidebar.connectionGroups.value.serial).toHaveLength(2)
    expect(sidebar.connectionGroups.value.com).toBeUndefined()
    expect(sidebar.hiddenConnectionCount.value).toBe(2)

    sidebar.handleSearch('蓝牙')
    expect(names(sidebar.connectionGroups.value)).toEqual(['离线蓝牙'])
    sidebar.handleSearch('COM2')
    expect(names(sidebar.connectionGroups.value)).toEqual(['网络连接'])
    sidebar.handleSearch('')

    sidebar.applySettings({ visiblePortTypes: ['usb', 'bluetooth'] })
    expect(names(sidebar.connectionGroups.value)).toHaveLength(5)
    expect(sidebar.hiddenConnectionCount.value).toBe(0)

    sidebar.applySettings({ visiblePortTypes: [] })
    expect(names(sidebar.connectionGroups.value)).toEqual(['离线蓝牙', '网络连接'])
    expect(sidebar.hiddenConnectionCount.value).toBe(3)
  })

  it('离线连接在重新枚举到隐藏类型时隐藏，漏扫后恢复显示', () => {
    const sidebar = useConnectionSidebar()
    sidebar.connections.value = [{ name: '蓝牙连接', connectionType: 'serial', host: 'COM2' }]
    sidebar.applySettings({ visiblePortTypes: ['usb'] })
    expect(names(sidebar.connectionGroups.value)).toEqual(['蓝牙连接'])
    sidebar.handleSerialPortsChanged([{ path: 'COM2', type: 'bluetooth' }])
    expect(names(sidebar.connectionGroups.value)).toEqual([])
    expect(sidebar.hiddenConnectionCount.value).toBe(1)
    sidebar.handleSerialPortsChanged([])
    expect(names(sidebar.connectionGroups.value)).toEqual(['蓝牙连接'])
  })

  it.each([
    [
      'Windows 命名空间 COM 号',
      [{ path: 'COM10', type: 'bluetooth' }],
      { connectionType: 'serial', host: String.raw`\\.\COM10` },
      true
    ],
    [
      '小写保存 COM 号',
      [{ path: String.raw`\\.\COM10`, type: 'bluetooth' }],
      { connectionType: 'serial', host: 'com10' },
      true
    ],
    [
      'macOS 成对 tty 归并到 cu',
      [{ path: '/dev/cu.usb-pair', type: 'bluetooth' }],
      { connectionType: 'serial', host: '/dev/tty.usb-pair' },
      true
    ],
    [
      'macOS 独立 tty 不匹配未枚举 cu',
      [{ path: '/dev/tty.standalone', type: 'bluetooth' }],
      { connectionType: 'serial', host: '/dev/cu.standalone' },
      false
    ],
    [
      '桌面配置 profile 字段',
      [{ path: 'COM2', type: 'bluetooth' }],
      { connectionType: 'serial', profile: { endpoint: { kind: 'serial', name: 'COM2' } } },
      true
    ],
    [
      '旧版 comName 字段',
      [{ path: 'COM2', type: 'bluetooth' }],
      { connectionType: 'com', comName: 'COM2' },
      true
    ]
  ])('%s 按规范化路径匹配', (_, ports, connection, hidden) => {
    const sidebar = useConnectionSidebar()
    sidebar.handleSerialPortsChanged(ports as SerialPortInfo[])
    sidebar.connections.value = [{ id: 1, name: '连接', ...connection }]
    sidebar.applySettings({ visiblePortTypes: ['usb'] })
    expect(
      sidebar.connectionGroups.value.serial ?? sidebar.connectionGroups.value.com ?? []
    ).toHaveLength(hidden ? 0 : 1)
  })
})

function filterConnections(connections: any[], keyword: string): any[] {
  if (!keyword) return connections
  const lower = keyword.toLowerCase()
  return connections.filter(
    (item) =>
      item.name?.toLowerCase().includes(lower) ||
      item.connectionType?.toLowerCase().includes(lower) ||
      item.host?.toLowerCase().includes(lower) ||
      String(item.port).includes(lower)
  )
}

function filterSerialPorts(ports: any[], keyword: string): any[] {
  if (!keyword) return ports
  const lower = keyword.toLowerCase()
  return ports.filter((port) =>
    [
      port.path,
      port.friendlyName,
      port.manufacturer,
      port.vendorId,
      port.productId,
      port.serialNumber,
      port.pnpId,
      port.locationId
    ].some((value) => value?.toLowerCase().includes(lower))
  )
}

function groupConnections(connections: any[]): Record<string, any[]> {
  const groups: Record<string, any[]> = {}
  connections.forEach((conn) => {
    const type = conn.connectionType || 'other'
    if (!groups[type]) groups[type] = []
    groups[type].push(conn)
  })
  return groups
}

describe('getSerialPortDisplayName', () => {
  it.each([
    ['COM3', 'COM3'],
    ['\\\\.\\COM10', 'COM10'],
    ['/dev/ttyUSB0', 'ttyUSB0'],
    ['/dev/ttyACM0', 'ttyACM0'],
    ['/dev/rfcomm0', 'rfcomm0'],
    ['/dev/cu.usbserial-1410', 'cu.usbserial-1410'],
    ['/dev/tty.usbmodem1101', 'tty.usbmodem1101']
  ])('formats %s as %s', (path, expected) => {
    expect(getSerialPortDisplayName(path)).toBe(expected)
  })
})

describe('parseSerialPortType', () => {
  it.each([
    ['BTHENUM\\{service}', 'bluetooth'],
    ['bthledevice\\instance', 'bluetooth'],
    ['USB\\VID_1234&PID_0001', 'usb'],
    ['FTDIBUS\\VID_0403+PID_6001+ABC', 'usb']
  ])('identifies an unbranded Windows port from %s', (pnpId, expected) => {
    expect(parseSerialPortType({ path: 'COM8', friendlyName: 'Instrument', pnpId, vendorId: '1234', productId: '0001' })).toBe(expected)
  })

  it('keeps a USB debug interface on a Bluetooth product in the USB group', () => {
    expect(parseSerialPortType({ path: 'COM9', pnpId: 'USB\\VID_ABCD', friendlyName: 'Bluetooth Debug' })).toBe('usb')
  })
  it('should return virtual for ports with virtual in name', () => {
    expect(parseSerialPortType({ path: 'COM55', friendlyName: 'Virtual Serial Port' })).toBe('virtual')
  })

  it('should return virtual for com0com ports', () => {
    expect(parseSerialPortType({ path: 'COM55', manufacturer: 'com0com - virtual' })).toBe('virtual')
  })

  it('should return usb for USB serial adapters', () => {
    expect(parseSerialPortType({ path: 'COM3', manufacturer: 'USB Serial Converter' })).toBe('usb')
  })

  it('should return bluetooth for BLE ports', () => {
    expect(parseSerialPortType({ path: 'COM7', pnpId: 'BTHENUM\\{...}', friendlyName: 'Bluetooth Low Energy' })).toBe('bluetooth')
  })

  it('should return bluetooth for Chinese bluetooth label', () => {
    expect(parseSerialPortType({ path: 'COM8', friendlyName: '蓝牙串口' })).toBe('bluetooth')
  })

  it('should return bluetooth for BLE acronym', () => {
    expect(parseSerialPortType({ path: 'COM9', manufacturer: 'BLE Device' })).toBe('bluetooth')
  })

  it('should return none for unknown port types', () => {
    expect(parseSerialPortType({ path: 'COM1' })).toBe('none')
  })

  it('should return none for standard COM ports', () => {
    expect(parseSerialPortType({ path: 'COM1', manufacturer: 'Standard Serial Port' })).toBe('none')
  })

  it('should be case-insensitive', () => {
    expect(parseSerialPortType({ path: 'COM10', manufacturer: 'VIRTUAL COM PORT' })).toBe('virtual')
    expect(parseSerialPortType({ path: 'COM11', friendlyName: 'USB DEVICE' })).toBe('usb')
  })

  it('should prioritize virtual over usb', () => {
    expect(parseSerialPortType({ path: 'COM12', manufacturer: 'USB Virtual Port' })).toBe('virtual')
  })
})

describe('filterConnections', () => {
  const connections = [
    { id: 1, name: 'Router Telnet', connectionType: 'telnet', host: '192.168.1.1', port: 23 },
    { id: 2, name: 'Server SSH', connectionType: 'ssh', host: '10.0.0.1', port: 22 },
    { id: 3, name: 'COM1 Serial', connectionType: 'com', host: '', port: 1 },
    { id: 4, name: 'FTP Server', connectionType: 'ftp', host: 'ftp.example.com', port: 21 },
  ]

  it('should return all connections when keyword is empty', () => {
    expect(filterConnections(connections, '')).toHaveLength(4)
  })

  it('should filter by name', () => {
    const result = filterConnections(connections, 'Router')
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Router Telnet')
  })

  it('should filter by connection type', () => {
    const result = filterConnections(connections, 'ssh')
    expect(result).toHaveLength(1)
    expect(result[0].connectionType).toBe('ssh')
  })

  it('should filter by host', () => {
    const result = filterConnections(connections, '192.168')
    expect(result).toHaveLength(1)
    expect(result[0].host).toBe('192.168.1.1')
  })

  it('should filter by port', () => {
    const result = filterConnections(connections, '22')
    expect(result).toHaveLength(1)
    expect(result[0].port).toBe(22)
  })

  it('should be case-insensitive', () => {
    expect(filterConnections(connections, 'ROUTER')).toHaveLength(1)
    expect(filterConnections(connections, 'ftp server')).toHaveLength(1)
  })

  it('should return empty array for no match', () => {
    expect(filterConnections(connections, 'nonexistent')).toHaveLength(0)
  })
})

describe('filterSerialPorts', () => {
  const ports = [
    { path: 'COM1', manufacturer: 'WCH', friendlyName: 'USB-Enhanced-SERIAL-A CH344' },
    { path: 'COM2', manufacturer: 'FTDI', serialNumber: 'FT123', vendorId: '0403', productId: '6001' },
    { path: 'COM55', manufacturer: 'Virtual', pnpId: 'ROOT\\PORTS\\VIRTUAL55' },
  ]

  it('should return all ports when keyword is empty', () => {
    expect(filterSerialPorts(ports, '')).toHaveLength(3)
  })

  it('should filter by path', () => {
    const result = filterSerialPorts(ports, 'COM1')
    expect(result).toHaveLength(1)
    expect(result[0].path).toBe('COM1')
  })

  it('should be case-insensitive', () => {
    expect(filterSerialPorts(ports, 'com55')).toHaveLength(1)
  })

  it('should filter by friendly name and manufacturer', () => {
    expect(filterSerialPorts(ports, 'ch344')).toHaveLength(1)
    expect(filterSerialPorts(ports, 'ftdi')).toHaveLength(1)
  })

  it('should filter by device identifiers', () => {
    expect(filterSerialPorts(ports, 'FT123')).toHaveLength(1)
    expect(filterSerialPorts(ports, '0403')).toHaveLength(1)
    expect(filterSerialPorts(ports, 'virtual55')).toHaveLength(1)
  })

  it('should return empty for no match', () => {
    expect(filterSerialPorts(ports, 'COM99')).toHaveLength(0)
  })
})

describe('groupConnections', () => {
  const connections = [
    { id: 1, name: 'R1', connectionType: 'telnet' },
    { id: 2, name: 'R2', connectionType: 'telnet' },
    { id: 3, name: 'S1', connectionType: 'ssh' },
    { id: 4, name: 'C1', connectionType: 'com' },
    { id: 5, name: 'F1', connectionType: 'ftp' },
    { id: 6, name: 'Unknown', connectionType: '' },
  ]

  it('should group connections by type', () => {
    const groups = groupConnections(connections)
    expect(groups['telnet']).toHaveLength(2)
    expect(groups['ssh']).toHaveLength(1)
    expect(groups['com']).toHaveLength(1)
    expect(groups['ftp']).toHaveLength(1)
    expect(groups['other']).toHaveLength(1)
  })

  it('should group empty connectionType as other', () => {
    const groups = groupConnections([{ id: 1, name: 'X', connectionType: '' }])
    expect(groups['other']).toBeDefined()
    expect(groups['other']).toHaveLength(1)
  })

  it('should return empty object for empty connections', () => {
    expect(groupConnections([])).toEqual({})
  })

  it('should handle missing connectionType field', () => {
    const groups = groupConnections([{ id: 1, name: 'NoType' }])
    expect(groups['other']).toBeDefined()
  })
})

it('仅识别 macOS 系统调试路径，仍使用其他端口筛选', () => {
  for (const path of ['/dev/tty.debug-console', '/dev/cu.debug-console']) {
    expect(isSystemDebugPort(path)).toBe(true)
    expect(parseSerialPortType({ path })).toBe('none')
  }
  expect(isSystemDebugPort('/dev/tty.debug-console2')).toBe(false)
  expect(isSystemDebugPort('COM4')).toBe(false)
})

it('通过注入的宿主恢复侧栏，启动不会自行扫描设备', async () => {
  const storage = {
    getConnections: vi.fn().mockResolvedValue([{name:'A',connectionType:'tcp'}]),
    getAppSettings: vi.fn().mockResolvedValue({sidebar:{connectionSortDir:'desc'}}),
    saveAppSettings: vi.fn().mockResolvedValue(undefined),
    getSettings: vi.fn().mockResolvedValue({})
  }
  const listSerialPorts = vi.fn().mockResolvedValue([{path:'COM3'}])
  const sidebar = useConnectionSidebar({storage,listSerialPorts})
  await sidebar.loadSidebarState()
  await sidebar.loadConnections()
  expect(sidebar.connectionSortDir.value).toBe('desc')
  expect(sidebar.connections.value[0].name).toBe('A')
  expect(listSerialPorts).not.toHaveBeenCalled()
  await sidebar.loadSerialPorts()
  expect(sidebar.filteredSerialPorts.value[0].path).toBe('COM3')
  await sidebar.saveSidebarState()
  expect(storage.saveAppSettings).toHaveBeenCalledWith(expect.objectContaining({sidebar:expect.objectContaining({connectionSortDir:'desc'})}))
})
