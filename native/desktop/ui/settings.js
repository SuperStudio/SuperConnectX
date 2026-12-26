import { ref } from 'vue'
import { i18n } from '@renderer/locales'
import {
  DEFAULT_TERMINAL_HISTORY,
  TERMINAL_HISTORY_FIXED_TIERS
} from '../../../apps/superconnectx/src/shared/TerminalHistory'
const defaults = {
  language: 'zh-CN',
  minimizeToTray: false,
  preventSleep: false,
  logPath: '',
  maxLogAgeDays: 0,
  maxLogCount: 0,
  exportTimeRange: 0,
  autoBackup: true,
  backupInterval: 30,
  autoCheckUpdate: true,
  maxDisplayText: 30,
  autoScrollToast: false,
  notificationDuration: 3000,
  notificationPosition: 'corner',
  systemNotifications: 'off',
  noticeChannels: {},
  notifyClear: true,
  notifyDisconnect: true,
  notifyReconnect: true,
  logFileName: '%C-%Y%MM%DD-%hh%mm%ss',
  syntaxRuleGroups: [],
  // 新安装默认固定 3,000 行，显著低于自动档位常见的 10,000 行；仍保留自动档和全部固定档位供用户覆盖。
  terminalHistoryLines: DEFAULT_TERMINAL_HISTORY,
  autoScrollOnFocus: true,
  autoScrollAfterSend: false,
  clearInputAfterSend: false,
  confirmCloseWithActiveConnections: true,
  autoScrollOnWheel: true,
  showCommandHistory: true,
  commandHistoryMaxCount: 10,
  enableLogStorage: true,
  logSplit: true,
  logSplitSize: 20,
  logWriteInterval: 10000,
  sendDisplayText: 'SEND>>>>>>>>>>>>>',
  recvDisplayText: '',
  supportedBaudRates: [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1500000],
  visiblePortTypes: ['usb', 'bluetooth', 'virtual', 'none'],
  showPortType: true,
  showSerialPortFriendlyName: true,
  showSerialPortDetails: false
}
export const preferences = ref(structuredClone(defaults))
let category = 'basic',
  desktop = false
const request = (value) =>
  window.__TAURI__.core.invoke('desktop_settings', {
    value,
    defaults: desktop && !value ? defaults : null
  })
function apply(value) {
  preferences.value = value
  i18n.global.locale.value = value.language
}
export async function loadSettings(persist) {
  desktop = persist
  // 读取失败时保持保守状态，避免损坏的配置意外重新打开本地记录。
  let saved
  try {
    saved = await request(null)
  } catch (error) {
    preferences.value.enableLogStorage = preferences.value.showCommandHistory = false
    throw error
  }
  if (saved) apply(saved)
  if (!desktop) return
  const maintain = () =>
    maintenance('auto').catch((e) =>
      window.dispatchEvent(new CustomEvent('settings-save-failed', { detail: String(e) }))
    )
  maintain()
  setInterval(maintain, 3600000)
  // 仅在第一次升级时接收预览版的回滚设置，已保存的设置优先。
  const history = localStorage.getItem('scx.history')
  if (!saved && history !== null && TERMINAL_HISTORY_FIXED_TIERS.includes(Number(history)))
    preferences.value.terminalHistoryLines = Number(history)
  const last = localStorage.getItem('scx.settingsCategory')
  category = ['notifications', 'serial', 'history', 'log', 'mcp', 'syntax', 'backup'].includes(last) ? last : 'basic'
}
export async function saveBaudRates(rates) {
  const value = await settingsStore.getSettings()
  value.supportedBaudRates = rates
  await settingsStore.saveSettings(value)
  window.dispatchEvent(
    new CustomEvent('settings-updated', { detail: { supportedBaudRates: rates } })
  )
}
export const syntaxMatches = (rules, lines) =>
  window.__TAURI__.core.invoke('syntax_matches', { rules, lines })
const backupKeys = [
  'scx.serial',
  'scx.logFilter',
  'scx.shortcuts',
  'scx.workspaces.v1',
  'scx.frequent.v1',
  'scx.stars.loop',
  'scx.stars.serial',
  'scx.stars.tcp',
  'scx.stars.udp',
  'scx.sent.loop',
  'scx.sent.serial',
  'scx.sent.tcp',
  'scx.sent.udp'
]
export async function maintenance(action, options = {}) {
  if (
    desktop &&
    ['backup', 'auto', 'restore', 'importZip', 'exportZip', 'legacyBackup', 'supercom'].includes(
      action
    )
  ) {
    options.defaults = preferences.value
    if (action !== 'exportZip')
      options.ui = Object.fromEntries(
        backupKeys.map((key) => [
          key,
          JSON.parse(
            localStorage.getItem(key) ||
              (['scx.serial', 'scx.logFilter'].includes(key) ? '{}' : '[]')
          )
        ])
      )
  }
  return window.__TAURI__.core.invoke('maintenance', { action, ...options })
}
export const settingsStore = {
  cleanupLogs: () => maintenance('cleanup'),
  chooseLogDirectory: () => maintenance('folder'),
  getBackupList: () => maintenance('list'),
  getNextBackupDate: (interval) => maintenance('next', { interval }),
  performBackup: () => maintenance('backup'),
  async restoreBackup(date) {
    const result = await maintenance('restore', { date })
    if (result.success) {
      for (const key of backupKeys) {
        if (result.ui?.[key]) localStorage.setItem(key, JSON.stringify(result.ui[key]))
        // 旧快照没有收藏索引时清除对应位置，不能指向恢复后的另一条命令。
        else if (key.startsWith('scx.stars.') && result.ui?.[key.replace('.stars.', '.sent.')])
          localStorage.removeItem(key)
      }
      window.location.reload()
    }
    return result
  },
  syntaxMatches,
  getDefaultSettings: async () => structuredClone(defaults),
  getSettings: async () => JSON.parse(JSON.stringify(preferences.value)),
  saveSettings: async (value) => {
    try {
      apply(await request(value))
    } catch (e) {
      window.dispatchEvent(new CustomEvent('settings-save-failed', { detail: String(e) }))
      throw e
    }
    return true
  },
  getAppSettings: async () => ({ settingsActiveCategory: category }),
  saveAppSettings: async (state) => {
    category = state.settingsActiveCategory
    if (desktop) localStorage.setItem('scx.settingsCategory', category)
  }
}
