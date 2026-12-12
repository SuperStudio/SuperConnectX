import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock child_process.execFile so registry queries don't affect test counts
// execFile 为回调式异步接口：cb(error, stdout)
vi.mock('child_process', () => ({
  execFile: vi.fn(
    (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
      cb(null, '')
  )
}))

// Mock serialport
vi.mock('serialport', () => ({
  SerialPort: {
    list: vi.fn().mockResolvedValue([
      {
        path: '/dev/ttyUSB0',
        manufacturer: 'Test Mfr',
        serialNumber: 'SN123',
        pnpId: 'PNP001',
        locationId: 'LOC1',
        friendlyName: 'Test Serial Port',
        vendorId: 'VID1',
        productId: 'PID1'
      },
      {
        path: '/dev/ttyS0',
        manufacturer: undefined,
        serialNumber: undefined,
        pnpId: undefined,
        locationId: undefined,
        friendlyName: undefined,
        vendorId: undefined,
        productId: undefined
      },
      {
        path: '/dev/ttyprintk',
        manufacturer: undefined,
        serialNumber: undefined,
        pnpId: undefined,
        locationId: undefined,
        friendlyName: 'Linux kernel console port',
        vendorId: undefined,
        productId: undefined
      },
      {
        path: '/dev/ttyVirtual0',
        manufacturer: undefined,
        serialNumber: undefined,
        pnpId: undefined,
        locationId: undefined,
        friendlyName: 'Virtual serial port',
        vendorId: undefined,
        productId: undefined
      },
      {
        path: 'COM1',
        manufacturer: 'Windows Mfr',
        serialNumber: 'W123',
        pnpId: undefined,
        locationId: undefined,
        friendlyName: 'Windows COM',
        vendorId: undefined,
        productId: undefined
      },
      {
        path: 'COM99',
        manufacturer: undefined,
        serialNumber: undefined,
        pnpId: undefined,
        locationId: undefined,
        friendlyName: 'Virtual COM Port',
        vendorId: undefined,
        productId: undefined
      },
      {
        path: '/dev/cu.Bluetooth-Incoming-Port',
        manufacturer: undefined,
        serialNumber: undefined,
        pnpId: undefined,
        locationId: undefined,
        friendlyName: 'Bluetooth Incoming Port',
        vendorId: undefined,
        productId: undefined
      }
    ])
  }
}))

describe('IpcSerialPort', () => {
  let IpcSerialPort: any

  beforeEach(async () => {
    vi.clearAllMocks()
    const mod = await import('@/main/ipc/IpcSerialPort')
    IpcSerialPort = mod.default
  })

  describe('singleton', () => {
    it('should return same instance', () => {
      const i1 = IpcSerialPort.getInstance()
      const i2 = IpcSerialPort.getInstance()
      expect(i1).toBe(i2)
    })
  })

  describe('listSerialPorts', () => {
    it('detects same-path device replacement and alias changes independent of order', () => {
      const ipc = new IpcSerialPort()
      const a = { path: '/dev/tty.usb1', serialNumber: 'A', displayName: 'COM1' }
      const b = { path: '/dev/tty.usb2' }
      const baseline = ipc.buildPortSignature([a, b])
      expect(ipc.buildPortSignature([b, a])).toBe(baseline)
      for (const change of [{ serialNumber: 'B' }, { displayName: 'COM3' }, { locationId: '2' }]) {
        expect(ipc.buildPortSignature([{ ...a, ...change }, b])).not.toBe(baseline)
      }
    })

    it('classifies anonymous macOS ports by their Bluetooth ancestor and refreshes after hotplug', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      try {
        const { SerialPort } = await import('serialport')
        const { execFile } = await import('child_process')
        const instance = new IpcSerialPort()
        for (const model of ['FieldProbe', 'Station42']) {
          const path = '/dev/tty.' + model
          vi.mocked(SerialPort.list).mockResolvedValueOnce([{ path }, { path: path + 'X' }] as any)
          vi.mocked(execFile).mockImplementationOnce(((_command, args, _options, callback) => {
            expect(args).toContain('IOBluetoothDevice')
            callback(null, `"IOCalloutDevice" = "/dev/cu.${model}"\n"IODialinDevice" = "${path}"`)
          }) as typeof execFile)
          expect(await instance.listSerialPorts(false)).toMatchObject([
            { path, type: 'bluetooth' }, { path: path + 'X', type: 'none' }
          ])
        }
      } finally {
        platform.mockRestore()
      }
    })

    it('uses Linux device nodes even when the product description suggests a different transport', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      try {
        const { SerialPort } = await import('serialport')
        vi.mocked(SerialPort.list).mockResolvedValueOnce([
          { path: '/dev/rfcomm2', manufacturer: 'Instrument' },
          { path: '/dev/ttyACM0', friendlyName: 'Bluetooth development kit' },
          { path: '/dev/ttyXRUSB1' }, { path: '/dev/ttyWCH0' }, { path: '/dev/ttyAMA0' }
        ] as any)
        expect((await new IpcSerialPort().listSerialPorts()).map((port: any) => port.type))
          .toEqual(['bluetooth', 'usb', 'usb', 'usb', 'none'])
      } finally {
        platform.mockRestore()
      }
    })

    it('should return mapped port list', async () => {
      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // The platform-specific filter keeps physical devices and removes virtual ports.
      expect(ports.length).toBeGreaterThanOrEqual(1)
      // ttyUSB0 should always be present (USB device)
      expect(ports[0].path).toBe('/dev/ttyUSB0')
      expect(ports[0].manufacturer).toBe('Test Mfr')
    })

    it('should filter Linux virtual ports without device info', async () => {
      const { SerialPort } = await import('serialport')
      const mockPorts =
        process.platform === 'win32'
          ? [
              { path: 'COM1', manufacturer: 'USB', serialNumber: 'SN1', pnpId: undefined },
              { path: 'COM99', manufacturer: 'Virtual COM Port', serialNumber: undefined, pnpId: undefined }
            ]
          : [
              { path: '/dev/ttyS0', manufacturer: undefined, serialNumber: undefined, pnpId: undefined },
              { path: '/dev/ttyS1', manufacturer: undefined, serialNumber: undefined, pnpId: undefined },
              { path: '/dev/ttyUSB0', manufacturer: 'USB', serialNumber: 'SN1', pnpId: undefined }
            ]
      ;(SerialPort.list as any).mockResolvedValueOnce(mockPorts)

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // Only ttyUSB0 should pass (ttyS without device info is filtered)
      if (process.platform === 'linux') {
        expect(ports).toHaveLength(1)
        expect(ports[0].path).toBe('/dev/ttyUSB0')
      } else if (process.platform === 'win32') {
        // Windows keeps all COM ports, including software-virtualised ones
        expect(ports).toHaveLength(2)
      } else {
        expect(ports).toHaveLength(3)
      }
    })

    it('should return empty array on error', async () => {
      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockRejectedValueOnce(new Error('No ports'))

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()
      expect(ports).toEqual([])
    })
  })

  describe('getWindowsRegistryPorts (via listSerialPorts on win32)', () => {
    it('should supplement ports from registry when execFile returns valid data', async () => {
      // Simulate Windows platform
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

      const { SerialPort } = await import('serialport')
      // serialport returns COM1 only
      ;(SerialPort.list as any).mockResolvedValueOnce([
        { path: 'COM1', manufacturer: 'USB', serialNumber: 'SN1' }
      ])

      const { execFile } = await import('child_process')
      // registry returns COM55 and COM56
      ;(execFile as any).mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
          cb(null, '    \\Device\\com0com10    REG_SZ    COM55\r\n    \\Device\\com0com20    REG_SZ    COM56\r\n')
      )

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // COM1 from serialport + COM55, COM56 from registry
      expect(ports).toHaveLength(3)
      expect(ports.find((port: any) => port.path === 'COM55').type).toBe('virtual')
      expect(ports.map((p: any) => p.path).sort()).toEqual(['COM1', 'COM55', 'COM56'])

      platformStub.mockRestore()
    })

    it('should deduplicate registry ports already in serialport list', async () => {
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockResolvedValueOnce([
        { path: 'COM1', manufacturer: 'USB' },
        { path: 'COM55', friendlyName: 'Field instrument' }
      ])

      const { execFile } = await import('child_process')
      // registry returns COM55 (duplicate) and COM56 (new)
      ;(execFile as any).mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
          cb(null, '    \\Device\\BthModem0    REG_SZ    COM55\r\n    \\Device\\com0com20    REG_SZ    COM56\r\n')
      )

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // COM1 + COM55 (from serialport) + COM56 (from registry, not duplicate)
      expect(ports.find((port: any) => port.path === 'COM55')).toMatchObject({ type: 'bluetooth', friendlyName: 'Field instrument' })
      expect(ports).toHaveLength(3)
      expect(ports.map((p: any) => p.path).sort()).toEqual(['COM1', 'COM55', 'COM56'])

      platformStub.mockRestore()
    })

    it('should handle empty registry output', async () => {
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockResolvedValueOnce([
        { path: 'COM1' }
      ])

      const { execFile } = await import('child_process')
      ;(execFile as any).mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
          cb(null, '')
      )

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      expect(ports).toHaveLength(1)
      expect(ports[0].path).toBe('COM1')

      platformStub.mockRestore()
    })

    it('should handle execFile error gracefully', async () => {
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockResolvedValueOnce([
        { path: 'COM1' }
      ])

      const { execFile } = await import('child_process')
      ;(execFile as any).mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
          cb(new Error('registry access denied'), '')
      )

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // Should still return serialport ports despite registry error
      expect(ports).toHaveLength(1)
      expect(ports[0].path).toBe('COM1')

      platformStub.mockRestore()
    })

    it('should parse COM ports with various registry line formats', async () => {
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockResolvedValueOnce([])

      const { execFile } = await import('child_process')
      // Mix of different device names and COM port numbers
      ;(execFile as any).mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) =>
          cb(
            null,
            '    \\Device\\VSerial_0    REG_SZ    COM20\r\n' +
            '    \\Device\\BthModem0    REG_SZ    COM7\r\n' +
            '    \\Device\\com0com11    REG_SZ    COM66\r\n'
          )
      )

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      expect(ports).toHaveLength(3)
      const paths = ports.map((p: any) => p.path).sort()
      expect(paths).toEqual(['COM20', 'COM66', 'COM7'])
      expect(ports.find((port: any) => port.path === 'COM7').type).toBe('bluetooth')

      platformStub.mockRestore()
    })

    it('should NOT supplement registry ports on non-Windows platforms', async () => {
      // On Linux, registry logic is skipped entirely
      const platformStub = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')

      const { SerialPort } = await import('serialport')
      ;(SerialPort.list as any).mockResolvedValueOnce([
        { path: '/dev/ttyUSB0', manufacturer: 'USB', serialNumber: 'SN1' },
        { path: '/dev/ttyS0' },
        { path: '/dev/ttyprintk' }
      ])

      const { execFile } = await import('child_process')
      const execFileSpy = vi.mocked(execFile)
      execFileSpy.mockClear()

      const instance = IpcSerialPort.getInstance()
      const ports = await instance.listSerialPorts()

      // Only ttyUSB0 passes Linux filter
      expect(ports).toHaveLength(1)
      expect(ports[0].path).toBe('/dev/ttyUSB0')
      expect(execFileSpy).not.toHaveBeenCalled()

      platformStub.mockRestore()
    })
  })

  describe('init', () => {
    it('should have init method', () => {
      const instance = IpcSerialPort.getInstance()
      expect(typeof instance.init).toBe('function')
    })

    it('init should not throw', () => {
      const instance = IpcSerialPort.getInstance()
      expect(() => instance.init(null, {})).not.toThrow()
    })
  })

  describe('hotplug watch', () => {
    beforeEach(async () => {
      vi.useFakeTimers()
      IpcSerialPort.getInstance().stopHotplugWatch()
      // 显式重置基线列表（mockResolvedValue 的实现会跨测试残留）
      const { SerialPort } = await import('serialport')
      vi.mocked(SerialPort.list).mockResolvedValue([
        { path: '/dev/ttyUSB0', manufacturer: 'Test Mfr', friendlyName: 'Test Serial Port' }
      ])
    })

    afterEach(() => {
      IpcSerialPort.getInstance().stopHotplugWatch()
      vi.useRealTimers()
    })

    it('退出等待当前枚举，禁止新请求和退出后的热插拔通知', async () => {
      const { SerialPort } = await import('serialport')
      const instance = new IpcSerialPort()
      const send = vi.fn()
      instance.windows = { mainWindow: { webContents: { send } } }
      let finish!: () => void
      vi.mocked(SerialPort.list).mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve([])
      }))
      const poll = instance.checkPortChanges()
      const refresh = instance.listSerialPorts()
      const done = vi.fn()
      const shutdown = instance.shutdown().then(done)
      await vi.advanceTimersByTimeAsync(2000)
      expect(done).not.toHaveBeenCalled()
      expect(await instance.listSerialPorts()).toEqual([])
      expect(SerialPort.list).toHaveBeenCalledTimes(1)
      finish()
      await Promise.all([poll, refresh, shutdown])
      expect(done).toHaveBeenCalledOnce()
      expect(send).not.toHaveBeenCalled()
    })

    it('should notify renderer when ports change', async () => {
      const { SerialPort } = await import('serialport')
      const instance = IpcSerialPort.getInstance()
      const send = vi.fn()
      instance.windows = { mainWindow: { webContents: { send } } }

      instance.startHotplugWatch()
      // 让基线 Promise 落定
      await vi.advanceTimersByTimeAsync(0)
      expect(send).not.toHaveBeenCalled()

      // 模拟插入新串口
      vi.mocked(SerialPort.list).mockResolvedValue([
        { path: '/dev/ttyUSB0', manufacturer: 'Test Mfr', friendlyName: 'Test Serial Port' },
        { path: '/dev/ttyUSB1', manufacturer: 'Test Mfr', friendlyName: 'Test Serial Port 2' }
      ])

      await vi.advanceTimersByTimeAsync(2000)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(
        'on-serial-ports-changed',
        expect.arrayContaining([expect.objectContaining({ path: '/dev/ttyUSB1' })])
      )
    })

    it('should not notify when ports are unchanged', async () => {
      const instance = IpcSerialPort.getInstance()
      const send = vi.fn()
      instance.windows = { mainWindow: { webContents: { send } } }

      instance.startHotplugWatch()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(6000)
      expect(send).not.toHaveBeenCalled()
    })

    it('should not throw when window is unavailable', async () => {
      const { SerialPort } = await import('serialport')
      const instance = IpcSerialPort.getInstance()
      instance.windows = {}

      instance.startHotplugWatch()
      await vi.advanceTimersByTimeAsync(0)

      vi.mocked(SerialPort.list).mockResolvedValue([
        { path: '/dev/ttyUSB9', manufacturer: 'Test Mfr', friendlyName: 'Late Port' }
      ])
      // 窗口不存在时不抛错
      await expect(vi.advanceTimersByTimeAsync(2000)).resolves.not.toThrow()
    })
  })
})
