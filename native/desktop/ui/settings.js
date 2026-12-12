import { ref } from 'vue'
import { i18n } from '@renderer/locales'
const defaults = {
  language: 'zh-CN',
  autoCheckUpdate: true,
  maxDisplayText: 4,
  autoScrollToast: false,
  notificationDuration: 3000,
  logFileName: '%C-%Y%MM%DD-%hh%mm%ss',
  syntaxRuleGroups: [],
  terminalHistoryLines: 10000,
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
  // 仅在第一次升级时接收预览版的回滚设置，已保存的设置优先。
  const history = localStorage.getItem('scx.history')
  if (!saved && history !== null && [0, 1000, 3000, 10000].includes(Number(history)))
    preferences.value.terminalHistoryLines = Number(history)
  const last = localStorage.getItem('scx.settingsCategory')
  category = ['serial', 'history', 'log', 'mcp', 'syntax'].includes(last) ? last : 'basic'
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
export const settingsStore = {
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
