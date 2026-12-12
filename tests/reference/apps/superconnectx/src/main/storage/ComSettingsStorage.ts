import Store from 'electron-store'
import fs from 'fs'
import path from 'path'
import { getAppDataDir } from '../utils/AppDir'

const SAVE_DIR_NAME = 'userdata'

interface ComPortSettings {
  baudRate: number
  dataBits: number
  stopBits: number
  parity: string
  encoding: string
  readTimeout: number
  writeTimeout: number
  /** 分包超时（ms）：无换行数据停留超过该时长即强制输出，0 表示禁用 */
  packetTimeout?: number
  rts?: boolean
  dtr?: boolean
  flowControl?: 'none' | 'hardware' | 'software'
  remark?: string
  fontSize?: number
  fontFamily?: string
  hexDisplayMode?: boolean
  showTimestamp?: boolean
  autoNewline?: boolean
  /** 自定义换行符样式：'CRLF'(默认) | 'CR' | 'LF' */
  lineEnding?: 'CRLF' | 'CR' | 'LF'
  hexMode?: boolean
  crcEnabled?: boolean
  crcMethod?: string
  commandInput?: string
  /** 终端模式（per-port 偏好）：true 时输出区为 xterm 真终端 */
  terminalMode?: boolean
}

interface StoredData {
  ports: { [comName: string]: ComPortSettings }
  baudRates: number[]
}

interface UsbPortIdentity {
  path: string
  vendorId?: string
  productId?: string
  serialNumber?: string
  locationId?: string
}

interface UsbAliasRecord {
  locationId?: string
  device: string
  path: string
}

export default class ComSettingsStorage {
  private storageData: Store<any>
  private readonly STORAGE_NAME = 'com-settings'
  private static readonly DEFAULT_BAUD_RATES = [9600, 19200, 115200, 1500000]

  constructor() {
    this.storageData = new Store<any>({
      name: this.STORAGE_NAME,
      cwd: this.getAppUserDataPath(),
      defaults: { ports: {}, baudRates: ComSettingsStorage.DEFAULT_BAUD_RATES }
    })
  }

  private getAppUserDataPath(): string {
    const userDataPath = path.join(getAppDataDir(), SAVE_DIR_NAME)
    if (!fs.existsSync(userDataPath)) {
      fs.mkdirSync(userDataPath, { recursive: true })
    }

    return userDataPath
  }

  getSettings(comName: string): ComPortSettings | null {
    const all = this.storageData.get('ports') as StoredData['ports'] || {}
    return all[comName] || null
  }

  getMacUsbAliases(ports: UsbPortIdentity[]): Map<string, string> {
    const records: UsbAliasRecord[] = this.storageData.get('macUsbAliases', [])
    const aliases = new Map<string, string>()
    const devices = ports.map(port => ({
      path: port.path,
      locationId: port.locationId,
      device: JSON.stringify([port.vendorId, port.productId, port.serialNumber || port.path])
    })).sort((left, right) => left.path.localeCompare(right.path))
    let changed = false
    for (const device of devices) {
      let index = records.findIndex(record => record.device === device.device && record.path === device.path)
      if (index < 0) {
        const previous = records.filter(record => record.device === device.device)
        const current = devices.filter(other => other.device === device.device)
        if (previous.length === 1 && current.length === 1) {
          index = records.indexOf(previous[0])
        } else if (device.locationId) {
          // 多个端口共享序列号时，只在位置能唯一对应时复用别名。
          const matches = previous.filter(record => record.locationId === device.locationId)
          if (matches.length === 1 && current.filter(other => other.locationId === device.locationId).length === 1
            && !current.some(other => other.path === matches[0].path)) {
            index = records.indexOf(matches[0])
          }
        }
        if (index < 0) index = records.length
      }
      if (records[index]?.path !== device.path || records[index]?.locationId !== device.locationId) {
        records[index] = device
        changed = true
      }
      aliases.set(device.path, `COM${index + 1}`)
    }
    if (changed) this.storageData.set('macUsbAliases', records)
    return aliases
  }

  saveSettings(comName: string, settings: ComPortSettings): void {
    const all = this.storageData.get('ports') as StoredData['ports'] || {}
    all[comName] = settings
    this.storageData.set('ports', all)
  }

  getBaudRates(): number[] {
    const rates = this.storageData.get('baudRates') as number[]
    return rates || ComSettingsStorage.DEFAULT_BAUD_RATES
  }

  saveBaudRates(baudRates: number[]): void {
    this.storageData.set('baudRates', baudRates)
  }
}
