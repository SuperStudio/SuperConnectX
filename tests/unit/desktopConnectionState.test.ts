import { expect, it } from 'vitest'
import {
  canonical,
  serialOption,
  serialLabel,
  serialName
} from '../../apps/superconnectx/src/shared/SerialPortName'
import {
  filterSerialPortsByType,
  serialPickerPorts
} from '../../apps/superconnectx/src/shared/SerialPortType'
import { portTab, connectionState, stateText } from '../../native/desktop/ui/connectionState.js'
import {
  mergeRates,
  parseBaud,
  serialDefaults,
  portFields,
  serialChoices,
  serialParams
} from '../../apps/superconnectx/src/renderer/src/features/connections/serialForm'

it('串口表单和底栏共用默认值，只传递串口参数', () => {
  expect(serialParams()).toEqual(serialDefaults)
  const values = {
    dataBits: 7,
    stopBits: 2,
    parity: 'even',
    flowControl: 'hardware',
    encoding: 'gbk',
    hexDisplayMode: true
  }
  const other = { ...values, user: 'test', password: 'discard', baud: 230400 }
  expect(serialParams(other)).toEqual({ ...serialDefaults, ...values })
  expect(serialChoices(portFields[3]).map((x) => x.key)).toEqual(['1', '1.5', '2'])
  expect(serialChoices(portFields[2]).map((x) => x.key)).toEqual([
    'none',
    'even',
    'odd',
    'mark',
    'space'
  ])
  const advanced = {
    dataBits: 5,
    stopBits: 1.5,
    parity: 'mark',
    dtr: false,
    rts: true,
    writeTimeout: 200,
    readTimeout: 900,
    packetTimeout: 0
  }
  expect(serialParams(advanced)).toMatchObject(advanced)
})

it.each([
  ['COM3', 'COM3'],
  [String.raw`\\.\COM12`, 'COM12'],
  ['/dev/ttyUSB0', 'ttyUSB0'],
  ['/dev/ttyACM1', 'ttyACM1'],
  ['/dev/cu.usbserial-FT217', 'usbserial-FT217'],
  ['/dev/tty.usbserial-FT217', 'usbserial-FT217'],
  ['/dev/pts/3', '3']
])('直接显示 %s 的标识，不改变设备路径', (path, name) => {
  expect(serialName(path)).toBe(name)
  expect(serialOption({ path })).toBe(name)
  const device = { path, friendlyName: 'UART (' + name + ')' }
  expect(serialOption(device)).toBe(name + ' · UART')
  expect(serialOption(device, false)).toBe(name)
  expect(device.path).toBe(path)
})
it('设备占用优先于同名的离线页，兼容别名并保留独立节点', () => {
  const paths = [{ path: 'COM12' }, { path: '/dev/cu.a' }, { path: '/dev/cu.b' }]
  const tabs = [
    { key: 1, comName: '/dev/tty.a' },
    { key: 2, comName: '/dev/cu.a', session: 3 },
    { key: 3, openingPath: '/dev/cu.b' },
    { key: 4, comName: 'COM12', locked: true },
    { key: 5, tool: true }
  ]
  expect(portTab(tabs, '', paths)).toBeUndefined()
  expect(portTab(tabs, '/dev/cu.a', paths)?.key).toBe(2)
  expect(portTab(tabs, '/dev/tty.a', paths, 2)?.key).toBe(1)
  expect(portTab(tabs, '/dev/cu.b', paths)?.key).toBe(3)
  expect(portTab(tabs, String.raw`\\.\COM12`, paths)?.key).toBe(4)
  expect(portTab(tabs, 'com12', paths)?.key).toBe(4)
  expect(canonical('com12', [])).toBe('com12')
  expect(portTab(tabs, '/dev/cu.c', paths)).toBeUndefined()
})
it('连接中、异常、离线和占用分别呈现，枚举缺失不会误报断线', () => {
  const initial = { session: 0, path: 'COM2', present: true, scanned: true }
  for (const [extra, state] of [
    [{}, 'disconnected'],
    [{ path: null }, 'disconnected'],
    [{ path: '' }, 'selecting'],
    [{ scanned: false }, 'scanning'],
    [{ present: false, failed: true }, 'offline'],
    [{ busy: true }, 'connecting'],
    [{ busy: true, session: 1, closing: true }, 'disconnecting'],
    [{ session: 1, present: false }, 'connected'],
    [{ occupied: true }, 'occupied'],
    [{ failed: true }, 'failed']
  ] as const) {
    expect(connectionState({ ...initial, ...extra })).toBe(state)
    expect(stateText[state]).toBeTruthy()
  }
})

it('macOS 和 Linux 的显示编号与设备路径分离，离线页也沿用原编号', () => {
  const names = { '/dev/cu.usbserial-Test': 'COM1', '/dev/ttyUSB2': 'COM19' }
  for (const [path, displayName] of Object.entries(names)) {
    expect(serialOption({ path, displayName, friendlyName: 'USB UART' })).toBe(displayName + ' · USB UART')
    expect(serialOption({ path, displayName, friendlyName: 'USB UART' }, false)).toBe(displayName)
    expect(serialOption({ path, displayName, friendlyName: displayName })).toBe(displayName)
    expect(serialOption({ path, displayName, friendlyName: `${displayName} (${displayName})` })).toBe(
      displayName
    )
    expect(serialLabel(path, names)).toBe(displayName)
    expect(canonical(displayName, [{ path }])).toBe(displayName)
  }
  expect(serialLabel('/dev/tty.usbserial-Test', names)).toBe('COM1')
  expect(serialLabel('COM5', names)).toBe('COM5')
  expect(serialLabel('/dev/ttyACM1', names)).toBe('ttyACM1')
})

it('串口选择下拉沿用类型筛选，并保留当前已选设备', () => {
  const ports = [
    { path: '/dev/cu.Bluetooth-Incoming-Port', friendlyName: 'Bluetooth-Incoming-Port' },
    { path: 'COM4', type: 'usb' as const, friendlyName: 'USB UART' },
    { path: '/dev/ttyUSB0' },
    { path: 'COM7', type: 'none' as const }
  ]
  expect(filterSerialPortsByType(ports, ['usb']).map((port) => port.path)).toEqual([
    'COM4',
    '/dev/ttyUSB0'
  ])
  expect(filterSerialPortsByType(ports, ['bluetooth', 'none']).map((port) => port.path)).toEqual([
    '/dev/cu.Bluetooth-Incoming-Port',
    'COM7'
  ])
  expect(filterSerialPortsByType(ports, [])).toEqual([])

  const usb = ['COM4', '/dev/ttyUSB0']
  expect(serialPickerPorts(ports, ['usb']).map((port) => port.path)).toEqual(usb)
  // 当前选中的隐藏类型设备只保留一次，编辑旧连接或已打开会话时不会丢值。
  expect(serialPickerPorts(ports, ['usb'], 'COM4').map((port) => port.path)).toEqual(usb)
  expect(serialPickerPorts(ports, ['usb'], 'COM7').map((port) => port.path)).toEqual([
    ...usb,
    'COM7'
  ])
  expect(serialPickerPorts(ports, [], 'COM7').map((port) => port.path)).toEqual(['COM7'])
  // 离线配置不在枚举列表里，由调用方使用离线选项展示。
  expect(serialPickerPorts(ports, ['usb'], 'COM99').map((port) => port.path)).toEqual(usb)
})

it('自定义波特率只接受十进制正整数，去重并按数值排序', () => {
  expect(mergeRates([115200, 9600], ['3000000', 115200, ' 12345 ', -3, 0])).toEqual([
    9600, 12345, 115200, 3000000
  ])
  expect(parseBaud('4294967295')).toBe(4294967295)
  for (const bad of ['3e6', '9.6', '  ', '0xFA', '9600hz', '4294967296', -1, {}, NaN])
    expect(parseBaud(bad)).toBeUndefined()
})
