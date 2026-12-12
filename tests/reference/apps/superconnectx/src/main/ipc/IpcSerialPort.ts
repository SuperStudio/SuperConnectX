import { app, ipcMain } from 'electron'
import { SerialPort } from 'serialport'
import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import logger from './IpcAppLogger'
import ComSettingsStorage from '../storage/ComSettingsStorage'
import { parseSerialPortType } from '../../../../../../../apps/superconnectx/src/shared/SerialPortType'

/** 主进程窗口集合（仅需 mainWindow.webContents.send 能力） */
interface WindowsRef {
  mainWindow?: { webContents?: { send: (channel: string, ...args: unknown[]) => void } } | null
}

export default class IpcSerialPort {
  private static sInstance: IpcSerialPort
  private windows: WindowsRef | null = null
  private hotplugTimer: NodeJS.Timeout | null = null
  private closing = false
  private pendingList?: ReturnType<typeof SerialPort.list>
  private lastPortSignature = ''
  private macPortPaths: string | null = null
  private macBluetoothRefreshAt = 0
  private aliasStorage?: ComSettingsStorage
  private macBluetoothPaths = new Set<string>()
  private readonly HOTPLUG_INTERVAL_MS = 2000

  constructor() {}

  static getInstance(): IpcSerialPort {
    if (IpcSerialPort.sInstance == null) {
      IpcSerialPort.sInstance = new IpcSerialPort()
    }
    return IpcSerialPort.sInstance
  }

  async listSerialPorts(logResult: boolean = true): Promise<object[]> {
    if (this.closing) return []
    try {
      // 热插拔、侧栏和 MCP 同时刷新时共用一次原生枚举，退出时等待回调完成。
      this.pendingList ??= SerialPort.list().finally(() => { this.pendingList = undefined })
      const ports = await this.pendingList
      if (this.closing) return []
      if (logResult) logger.info(`serialport.list() returned ${ports.length} ports`)

      const platform = process.platform

      const filtered = ports.filter((port) => {
        const path = port.path || ''

        // Linux: keep physical serial adapters and explicitly supported GPIO/Bluetooth devices.
        if (platform === 'linux') {
          if (path.startsWith('/dev/ttyS')) {
            return !!(port.manufacturer || port.serialNumber || port.pnpId)
          }
          if (
            path.startsWith('/dev/ttyUSB') ||
            path.startsWith('/dev/ttyACM') ||
            /^\/dev\/tty(?:XRUSB|WCH)\d+$/.test(path) ||
            path.startsWith('/dev/ttyAMA') ||
            path.startsWith('/dev/rfcomm')
          ) {
            return true
          }
          return false
        }

        // Windows: keep all COM ports. Software-virtualised serial ports (com0com,
        // Eltima, VSPD, etc.) are also valid ports users may want to connect to.
        if (platform === 'win32') {
          return true
        }

        // macOS: exclude Apple's virtual Bluetooth-incoming port.
        if (platform === 'darwin') {
          return !path.endsWith('.Bluetooth-Incoming-Port')
        }

        return false
      })

      // Windows: supplement with ports from registry that serialport may miss.
      // Some virtual serial port drivers (e.g. com0com) only register in
      // HKLM\HARDWARE\DEVICEMAP\SERIALCOMM but have no SetupAPI device node,
      // so SerialPort.list() won't pick them up.
      if (platform === 'win32') {
        const registryPorts = await this.getWindowsRegistryPorts(logResult)
        const existingPaths = new Map(filtered.map((port, index) => [port.path.toUpperCase(), index]))
        for (const regPort of registryPorts) {
          const key = regPort.path.toUpperCase()
          const index = existingPaths.get(key)
          if (index === undefined) {
            existingPaths.set(key, filtered.length)
            filtered.push(regPort)
          } else if (regPort.type !== 'none') {
            filtered[index] = { ...filtered[index], type: regPort.type }
          }
        }
      }

      const uniquePorts = filtered.filter(
        (port, index, allPorts) => allPorts.findIndex((candidate) => candidate.path === port.path) === index
      )

      if (logResult) logger.info(`filtered to ${uniquePorts.length} serial ports`)
      const bluetoothPaths = platform === 'darwin'
        ? await this.getMacBluetoothPaths(this.buildPortSignature(uniquePorts), logResult)
        : null
      const classified = uniquePorts.map((port) => ({
        type: bluetoothPaths?.has(port.path) ? 'bluetooth' : port.type ?? parseSerialPortType(port),
        path: port.path,
        manufacturer: port.manufacturer,
        serialNumber: port.serialNumber,
        pnpId: port.pnpId,
        locationId: port.locationId,
        friendlyName: port.friendlyName,
        vendorId: port.vendorId,
        productId: port.productId
      }))
      const usbPorts = classified.filter(port => port.type === 'usb')
      if (platform === 'darwin' && usbPorts.length) {
        try {
          this.aliasStorage ??= new ComSettingsStorage()
          const aliases = this.aliasStorage.getMacUsbAliases(usbPorts)
          return classified.map(port => ({ ...port, displayName: aliases.get(port.path) }))
        } catch (error) {
          logger.error(`Could not load USB port aliases: ${error}`)
        }
      }
      return classified
    } catch (error) {
      logger.error(`list serial ports failed: ${error}`)
      return []
    }
  }

  private async getMacBluetoothPaths(signature: string, refresh: boolean): Promise<Set<string>> {
    if (!refresh && signature === this.macPortPaths && Date.now() < this.macBluetoothRefreshAt) return this.macBluetoothPaths
    return new Promise(resolve => {
      execFile('/usr/sbin/ioreg', ['-r', '-c', 'IOBluetoothDevice', '-l', '-w0'], { timeout: 2000 }, (error, stdout) => {
        const paths = new Set<string>()
        if (error && signature === this.macPortPaths) {
          resolve(this.macBluetoothPaths)
          return
        }
        if (!error) {
          for (const match of stdout.matchAll(/"(?:IOCalloutDevice|IODialinDevice)"\s*=\s*"([^"]+)"/g)) paths.add(match[1])
          this.macPortPaths = signature
          this.macBluetoothRefreshAt = Date.now() + 30_000
          this.macBluetoothPaths = paths
        }
        resolve(paths)
      })
    })
  }

  /**
   * Windows: read COM port mappings from the registry.
   * Returns ports that serialport's SetupAPI enumeration might miss
   * (e.g. com0com virtual ports that only have a registry entry).
   * 异步执行（execFile）：热插拔轮询每 2s 触发一次，同步 execSync 会阻塞主进程
   */
  private getWindowsRegistryPorts(logResult: boolean = true): Promise<{ path: string; type: string }[]> {
    return new Promise((resolve) => {
      execFile(
        'reg',
        ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'],
        { encoding: 'utf-8', timeout: 3000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            if (logResult) logger.info('registry supplement: failed to read SERIALCOMM')
            resolve([])
            return
          }
          const ports: { path: string; type: string }[] = []
          // Each line looks like: "    \\Device\\com0com10    REG_SZ    COM55"
          const re = /(\S+)\s+REG_SZ\s+(COM\d+)/gi
          let match: RegExpExecArray | null
          while ((match = re.exec(stdout)) !== null) {
            const type = /^\\Device\\BthModem\d+$/i.test(match[1]) ? 'bluetooth'
              : /com0com/i.test(match[1]) ? 'virtual' : 'none'
            ports.push({ path: match[2], type })
          }
          if (logResult) logger.info(`registry supplement: found ${ports.length} ports from SERIALCOMM`)
          resolve(ports)
        }
      )
    })
  }

  /**
   * Linux 运行时串口权限修复，面向 AppImage 等无安装钩子的包格式。
   * 通过 pkexec 弹系统授权框，以 root 执行 linux-fix-serial-permissions.sh 写入 udev 规则。
   * pkexec 返回值约定：126 = 用户取消授权对话框，127 = 未授权/pkexec 自身错误。
   */
  private fixSerialPermissions(): Promise<{ success: boolean; message?: string }> {
    if (process.platform !== 'linux') {
      return Promise.resolve({ success: false, message: '仅 Linux 支持修复串口权限' })
    }

    const scriptName = path.join('installer', 'linux-fix-serial-permissions.sh')
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, scriptName) : '',
      // 开发环境回退到源码目录
      path.join(app.getAppPath(), 'build', scriptName)
    ].filter(Boolean)
    const scriptPath = candidates.find((p) => fs.existsSync(p))
    if (!scriptPath) {
      logger.error('fix-serial-permissions: script not found')
      return Promise.resolve({ success: false, message: '修复脚本不存在，请手动将用户加入 dialout 用户组后注销重登' })
    }

    logger.info(`fix-serial-permissions: launching pkexec for ${scriptPath}`)
    return new Promise((resolve) => {
      execFile('pkexec', ['/bin/sh', scriptPath], { timeout: 60000 }, (error) => {
        if (!error) {
          logger.info('fix-serial-permissions: udev rules installed')
          resolve({ success: true })
          return
        }
        // spawn ENOENT 时 code 为字符串；子进程非零退出时 code 为退出码数字
        const exitCode = (error as { code?: string | number }).code
        logger.error(`fix-serial-permissions: pkexec failed: ${error.message} (code=${exitCode})`)
        if (exitCode === 'ENOENT') {
          resolve({ success: false, message: '系统缺少 pkexec，请手动执行 sudo usermod -aG dialout $USER 后注销重登' })
        } else if (exitCode === 126 || exitCode === 127) {
          resolve({ success: false, message: '授权被取消' })
        } else {
          resolve({ success: false, message: `权限修复失败：${error.message}` })
        }
      })
    })
  }

  /**
   * 启动串口热插拔监听：轮询串口列表，仅在列表变化时通知渲染进程刷新。
   * 采用轮询而非原生事件（WM_DEVICECHANGE / udev / IOKit），无需额外原生依赖，跨平台行为一致。
   */
  startHotplugWatch(): void {
    if (this.hotplugTimer) return

    // 先记录基线：渲染进程启动时会自行加载一次列表，避免启动后立即触发一次无谓刷新
    this.listSerialPorts(false)
      .then((ports) => {
        this.lastPortSignature = this.buildPortSignature(ports)
      })
      .catch(() => {})

    this.hotplugTimer = setInterval(() => {
      this.checkPortChanges().catch(() => {})
    }, this.HOTPLUG_INTERVAL_MS)
    this.hotplugTimer.unref?.() // 不阻止进程退出
    logger.info('serial port hotplug watch started')
  }

  stopHotplugWatch(): void {
    if (this.hotplugTimer) {
      clearInterval(this.hotplugTimer)
      this.hotplugTimer = null
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.stopHotplugWatch()
    // 枚举错误由 listSerialPorts 记录。不要在原生回调仍挂起时销毁 Node 环境。
    await this.pendingList?.catch(() => {})
  }

  private buildPortSignature(ports: object[]): string {
    return ports.map(port => {
      const p = port as Record<string, unknown>
      return JSON.stringify([p.path, p.type, p.displayName, p.vendorId, p.productId,
        p.serialNumber, p.locationId, p.pnpId, p.friendlyName, p.manufacturer])
    }).sort().join('\n')
  }

  private async checkPortChanges(): Promise<void> {
    const ports = await this.listSerialPorts(false)
    if (this.closing) return
    const signature = this.buildPortSignature(ports)
    if (signature === this.lastPortSignature) return

    this.lastPortSignature = signature
    logger.info(`serial ports changed: ${ports.length} available`)
    this.windows?.mainWindow?.webContents?.send('on-serial-ports-changed', ports)
  }

  init(_logger: unknown, windows: WindowsRef): void {
    this.windows = windows

    ipcMain.handle('list-serial-ports', async () => {
      return await this.listSerialPorts()
    })

    ipcMain.handle('fix-serial-permissions', async () => {
      return await this.fixSerialPermissions()
    })

    this.startHotplugWatch()

    logger.info(`init IpcSerialPort done`)
  }
}
