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
    const all = (this.storageData.get('ports') as StoredData['ports']) || {}
    if (all[comName]) return all[comName]
    if (/^com\d+$/i.test(comName)) {
      const upper = comName.toUpperCase()
      const matched = Object.entries(all).find(([key]) => key.toUpperCase() === upper)
      if (matched) return matched[1]
    }
    return null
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
