import { isRecord } from '../../../../shared/json'
import type { LogFilterSettings } from './logFilterTypes'

export const LOG_FILTER_STORAGE_KEY = 'scx.logFilter'
export const DEFAULT_LOG_FILTER_WIDTH = 300
export const MIN_LOG_FILTER_WIDTH = 240
export const MAX_LOG_FILTER_WIDTH = 800

export function clampLogFilterWidth(width: number): number {
  return Math.min(MAX_LOG_FILTER_WIDTH, Math.max(MIN_LOG_FILTER_WIDTH, width))
}

// 旧数据可能缺字段、类型错误或不是对象：只保留有效的字符串正则和有限宽度。
export function normalizeLogFilterSettings(value: unknown): LogFilterSettings {
  if (!isRecord(value)) return {}
  const record = value
  const result: LogFilterSettings = {}
  if (typeof record.pattern === 'string') result.pattern = record.pattern
  const width = record.panelWidth
  if (typeof width === 'number' && Number.isFinite(width) && width !== 0) {
    result.panelWidth = clampLogFilterWidth(width)
  }
  return result
}

// 损坏的本地 JSON 回退为空设置，交由面板默认宽度和空筛选恢复，避免启动报错后无法保存。
export function parseStoredLogFilter(raw: string | null | undefined): LogFilterSettings {
  if (!raw) return {}
  try {
    return normalizeLogFilterSettings(JSON.parse(raw))
  } catch {
    return {}
  }
}
