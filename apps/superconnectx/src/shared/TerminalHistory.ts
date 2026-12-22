// 全局设置、单连接配置和工作区恢复共用同一份回滚档位。
// -1 表示按显示容量与列宽自动计算，其余固定档位按行数保留。
export const TERMINAL_HISTORY_TIERS = [-1, 0, 1000, 3000, 10000] as const
export const TERMINAL_HISTORY_FIXED_TIERS = [0, 1000, 3000, 10000] as const
export const TERMINAL_HISTORY_POSITIVE_TIERS = [1000, 3000, 10000] as const
export const DEFAULT_TERMINAL_HISTORY = 3000
export type TerminalHistoryTier = (typeof TERMINAL_HISTORY_TIERS)[number]

export function isTerminalHistoryTier(value: unknown): value is TerminalHistoryTier {
  return typeof value === 'number' && (TERMINAL_HISTORY_TIERS as readonly number[]).includes(value)
}

export function isFixedTerminalHistoryTier(value: unknown): value is TerminalHistoryTier {
  return (
    typeof value === 'number' && (TERMINAL_HISTORY_FIXED_TIERS as readonly number[]).includes(value)
  )
}
