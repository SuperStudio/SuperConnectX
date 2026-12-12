import { describe, it, expect, beforeEach } from 'vitest'
import ComSettingsStorage from '@/main/storage/ComSettingsStorage'

describe('ComSettingsStorage', () => {
  let storage: ComSettingsStorage

  beforeEach(() => {
    storage = new ComSettingsStorage()
  })

  describe('getBaudRates', () => {
    it('返回默认波特率', () => {
      const rates = storage.getBaudRates()
      expect(rates).toEqual([9600, 19200, 115200, 1500000])
    })
  })

  describe('macOS USB aliases', () => {
    it('retains numbers through unplug, reorder, path change and another device taking the old path', () => {
      const first = { path: '/dev/tty.usb-1', vendorId: '0403', productId: '6001', serialNumber: 'first' }
      const second = { ...first, path: '/dev/tty.usb-2', serialNumber: 'second' }
      expect(storage.getMacUsbAliases([second, first]).get(first.path)).toBe('COM1')
      expect(storage.getMacUsbAliases([second]).get(second.path)).toBe('COM2')
      const moved = { ...first, path: '/dev/tty.usb-3' }
      const replacement = { ...first, serialNumber: 'third' }
      expect(storage.getMacUsbAliases([moved, replacement])).toEqual(new Map([[moved.path, 'COM1'], [replacement.path, 'COM3']]))
    })

    it('uses unique locations to recover aliases for shared serial numbers after renaming', () => {
      const ports = ['1', '2'].map(locationId => ({ locationId, serialNumber: 'shared', path: '/dev/tty.usb' + locationId }))
      const aliases = storage.getMacUsbAliases(ports)
      const renamed = ports.map(port => ({ ...port, path: port.path + '-new' }))
      const updated = storage.getMacUsbAliases(renamed)
      expect(updated.get(renamed[0].path)).toBe(aliases.get(ports[0].path))
      expect(updated.get(renamed[1].path)).toBe(aliases.get(ports[1].path))
    })

    it('keeps separate interfaces and unidentified adapters distinct by path', () => {
      for (const serialNumber of ['shared', '']) {
        const ports = ['A', 'B'].map(suffix => ({ serialNumber, path: '/dev/tty.usb' + suffix }))
        const aliases = storage.getMacUsbAliases(ports)
        expect(new Set(aliases.values()).size).toBe(2)
        expect(storage.getMacUsbAliases([ports[1]]).get(ports[1].path)).toBe(aliases.get(ports[1].path))
        expect(storage.getMacUsbAliases(ports.reverse())).toEqual(aliases)
      }
    })
  })

  describe('saveBaudRates', () => {
    it('保存自定义波特率', () => {
      storage.saveBaudRates([4800, 9600, 38400])
      expect(storage.getBaudRates()).toEqual([4800, 9600, 38400])
    })

    it('保存空数组', () => {
      storage.saveBaudRates([])
      expect(storage.getBaudRates()).toEqual([])
    })
  })

  describe('getSettings / saveSettings', () => {
    it('初始返回 null', () => {
      expect(storage.getSettings('COM1')).toBeNull()
    })

    it('保存并读取串口设置', () => {
      const settings = {
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        encoding: 'utf8',
        readTimeout: 0,
        writeTimeout: 0,
        rts: false,
        dtr: false,
        flowControl: 'none' as const,
        remark: 'Test COM',
        fontSize: 14,
        fontFamily: 'Consolas',
        hexDisplayMode: false,
        showTimestamp: true,
        autoNewline: true,
        hexMode: false,
        crcEnabled: false,
        crcMethod: '',
        commandInput: ''
      }
      storage.saveSettings('COM3', settings)
      const saved = storage.getSettings('COM3')
      expect(saved).not.toBeNull()
      expect(saved!.baudRate).toBe(115200)
      expect(saved!.remark).toBe('Test COM')
      expect(saved!.fontSize).toBe(14)
      expect(saved!.flowControl).toBe('none')
    })

    it('多个串口独立存储', () => {
      storage.saveSettings('COM1', {
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        encoding: 'utf8',
        readTimeout: 0,
        writeTimeout: 0
      } as any)
      storage.saveSettings('COM2', {
        baudRate: 115200,
        dataBits: 7,
        stopBits: 2,
        parity: 'even',
        encoding: 'ascii',
        readTimeout: 100,
        writeTimeout: 200
      } as any)
      expect(storage.getSettings('COM1')!.baudRate).toBe(9600)
      expect(storage.getSettings('COM2')!.baudRate).toBe(115200)
      expect(storage.getSettings('COM2')!.parity).toBe('even')
    })

    it('更新已有设置', () => {
      storage.saveSettings('COM1', {
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        encoding: 'utf8',
        readTimeout: 0,
        writeTimeout: 0
      } as any)
      storage.saveSettings('COM1', {
        baudRate: 38400,
        dataBits: 8,
        stopBits: 1,
        parity: 'odd',
        encoding: 'utf8',
        readTimeout: 0,
        writeTimeout: 0
      } as any)
      const saved = storage.getSettings('COM1')
      expect(saved!.baudRate).toBe(38400)
      expect(saved!.parity).toBe('odd')
    })
  })
})
