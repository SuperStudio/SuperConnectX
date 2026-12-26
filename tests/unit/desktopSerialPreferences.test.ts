import { afterEach, expect, it, vi } from 'vitest'
import {
  canonical,
  lookup,
  restoreSerial,
  rememberSerial,
  serialFor
} from '../../native/desktop/ui/serialPreferences.js'
import {
  restoreShortcuts,
  shortcutStore,
  lookupShortcut
} from '../../native/desktop/ui/shortcuts.js'

afterEach(() => vi.unstubAllGlobals())

it('新安装没有旧版数据时，Rust 的空值不会阻止选择串口', () => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  restoreSerial(null, null)
  expect(serialFor('COM1')).toMatchObject({ baud: 9600, wrap: true, numbered: true })
})

it('仅将有对应主动端口的 macOS 旧路径映射到 cu', () => {
  const ports = [{ path: '/dev/cu.a' }]
  expect(canonical('/dev/tty.a', ports)).toBe('/dev/cu.a')
  for (const path of ['/dev/tty.b', '/dev/ttyUSB0', '/dev/ttyACM1', 'COM17'])
    expect(canonical(path, ports)).toBe(path)
})
it('合并后保留串口参数和备注，优先使用当前路径', () => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const old = { '/dev/tty.a': { baudRate: 3000000, encoding: 'gb2312', remark: 'USB' } }
  restoreSerial(old)
  expect(serialFor('/dev/cu.a')).toMatchObject({
    baud: 3000000,
    encoding: 'gb2312',
    remark: 'USB',
    name: '/dev/cu.a'
  })
  expect(lookup({ ...old, '/dev/cu.a': { remark: '新' } }, '/dev/cu.a').remark).toBe('新')
})
it('旧版快捷键补缺且不覆盖新版自定义键，兼容 Option+Z', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify([{ action: 'Tab:close', keys: ['Alt', 'Q'] }])
  })
  restoreShortcuts([
    { action: 'Tab:close', keys: ['Ctrl', 'X'] },
    { action: 'Tab:newConnection', keys: ['Ctrl', 'R'] }
  ])
  const bindings = await shortcutStore.getShortcuts()
  expect(bindings).toHaveLength(27)
  expect(bindings.map((row) => row.action)).toEqual(
    expect.arrayContaining(['Tab:reopen', 'Tab:focusOther'])
  )
  expect(bindings).toEqual(
    expect.arrayContaining([
      { action: 'Tab:close', keys: ['Alt', 'Q'] },
      { action: 'Tab:newConnection', keys: ['Ctrl', 'R'] }
    ])
  )
  expect(
    lookupShortcut({
      key: 'Ω',
      code: 'KeyZ',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: true
    })
  ).toBe('Terminal:toggleWordWrap')
})

it('新设备使用 9600 8N1，用户自定义参数优先', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{"COM1":{"baud":230400}}' })
  restoreSerial({ COM1: { baudRate: 115200 } })
  expect(serialFor('COM2')).toMatchObject({ baud: 9600, dataBits: 8, parity: 'none', stopBits: 1 })
  expect(serialFor('COM1').baud).toBe(230400)
})

it('当前端口只存了部分参数时，从旧别名补齐字体和编码', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{"/dev/cu.x":{"baud":3000000,"wrap":false}}' })
  restoreSerial({
    '/dev/tty.x': { baudRate: 9600, fontFamily: 'Menlo', encoding: 'gbk', wrap: true }
  })
  expect(serialFor('/dev/cu.x')).toMatchObject({
    baud: 3000000,
    encoding: 'gbk',
    fontFamily: 'Menlo',
    wrap: false
  })
})

it('参数保存后再次启动仍可读取，其他协议不写入串口偏好', () => {
  let saved = '{}'
  const setItem = vi.fn((_key, value) => {
    saved = value
  })
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem })
  restoreSerial({})
  rememberSerial({ kind: 'telnet', name: 'COM1' }, {})
  expect(setItem).not.toHaveBeenCalled()
  rememberSerial(
    { ...serialFor('COM1'), baud: 115200 },
    { showTimestamp: false, packetTimeout: 120 }
  )
  restoreSerial({ COM1: { baudRate: 9600 } })
  expect(serialFor('COM1')).toMatchObject({
    baud: 115200,
    showTimestamp: false,
    packetTimeout: 120
  })
})

it('旧版全局行号和换行偏好按端口补缺，尊重新版串口保存值', async () => {
  const { hasSerialPreferences } = await import('../../native/desktop/ui/serialPreferences.js')
  vi.stubGlobal('localStorage', { getItem: () => '{"COM1":{"baud":230400,"numbered":true}}' })
  restoreSerial(
    { '/dev/tty.x': { baudRate: 9600, fontFamily: 'Menlo' } },
    { wrap: false, numbered: false }
  )
  expect(hasSerialPreferences('COM1')).toBe(true)
  expect(hasSerialPreferences('COM2')).toBe(false)
  expect(hasSerialPreferences('/dev/cu.x')).toBe(true)
  expect(serialFor('COM1')).toMatchObject({ numbered: true, wrap: false })
  expect(serialFor('/dev/cu.x')).toMatchObject({
    numbered: false,
    wrap: false,
    fontFamily: 'Menlo'
  })
})

it('共享配置优先于本地旧值，迁移与写回均排除字体及凭据', async () => {
  const invoke = vi.fn().mockResolvedValue({ COM2: { baud: 460800 } })
  vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ COM2: { baud: 115200, fontSize: 18, password: 'secret' } }),
    setItem: vi.fn()
  })
  await restoreSerial({})
  expect(serialFor('COM2')).toMatchObject({ baud: 460800, fontSize: 18 })
  await rememberSerial(serialFor('COM2'), { lineEnding: 'CR' })
  expect(invoke.mock.calls.map(([, p]) => p.initial)).toEqual([true, false])
  expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/secret|fontSize/)
  expect(invoke.mock.calls[1][1].rows.COM2.lineEnding).toBe('CR')
})

it('日志备注按端口名查找，兼容 Windows 命名空间和 macOS 旧节点，允许清空', () => {
  const remarks = { com5: '小核', '\\\\.\\COM7': 'KERNEL', '/dev/tty.a': '旧', '/dev/cu.a': '' }
  expect(lookup(remarks, '\\\\.\\COM5')).toBe('小核')
  expect(lookup(remarks, 'COM7')).toBe('KERNEL')
  expect(lookup(remarks, 'COM9')).toBeUndefined()
  expect(lookup(remarks, '/dev/cu.a')).toBe('')
  expect(lookup({ '/dev/tty.a': '备注' }, '/dev/cu.a')).toBe('备注')
})

it('同一 USB 设备更换串口路径恢复参数，但连接目标使用新路径', async () => {
  const { portsMonitor } = await import('../../native/desktop/ui/serialPorts.js')
  let raw = '{}'
  const key = '@usb/1A86/7523/X'
  vi.stubGlobal('localStorage', {
    getItem: () => raw,
    setItem: (_k, value) => {
      raw = value
    }
  })
  const before = portsMonitor.devices.value
  try {
    await restoreSerial({})
    portsMonitor.devices.value = [{ path: 'COM3', preferenceKey: key }]
    await rememberSerial({ ...serialFor('COM3'), baud: 460800 }, {})
    portsMonitor.devices.value = [{ path: 'COM8', preferenceKey: key }]
    expect(serialFor('COM8')).toMatchObject({ name: 'COM8', baud: 460800 })
    portsMonitor.devices.value = [{ path: 'COM8' }]
    expect(serialFor('COM8').baud).toBe(9600)
    expect(JSON.parse(raw)[key]).not.toHaveProperty('name')
  } finally {
    portsMonitor.devices.value = before
  }
})
