import {
  LOG_FILTER_STORAGE_KEY,
  parseStoredLogFilter
} from '../../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterSettings'

// 串口日志筛选设置沿用旧 localStorage 键；损坏 JSON 回退为空设置，测试模式读写均不触碰存储。
export function createLogFilterStore(storage, testing = false) {
  const isTesting = () => (typeof testing === 'function' ? testing() : testing)
  const resolveStorage = () => (typeof storage === 'function' ? storage() : storage)
  return {
    getLogFilter: async () => {
      if (isTesting()) return {}
      return parseStoredLogFilter(resolveStorage().getItem(LOG_FILTER_STORAGE_KEY))
    },
    saveLogFilter: async (value) => {
      if (isTesting()) return
      resolveStorage().setItem(LOG_FILTER_STORAGE_KEY, JSON.stringify(value))
    }
  }
}
