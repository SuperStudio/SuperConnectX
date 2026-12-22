import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@renderer/locales', () => ({
  i18n: { global: { locale: { value: 'zh-CN' } } }
}))
import {
  DEFAULT_TERMINAL_HISTORY,
  TERMINAL_HISTORY_FIXED_TIERS,
  TERMINAL_HISTORY_POSITIVE_TIERS,
  TERMINAL_HISTORY_TIERS,
  isTerminalHistoryTier
} from '../../apps/superconnectx/src/shared/TerminalHistory'
import {
  loadSettings,
  preferences,
  settingsStore
} from '../../native/desktop/ui/settings.js'

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('新安装默认 3,000 行，并保留自动档和全部固定自定义档位', async () => {
  expect(DEFAULT_TERMINAL_HISTORY).toBe(3000)
  expect(TERMINAL_HISTORY_TIERS).toEqual([-1, 0, 1000, 3000, 10000])
  expect(TERMINAL_HISTORY_FIXED_TIERS).toEqual([0, 1000, 3000, 10000])
  expect(TERMINAL_HISTORY_POSITIVE_TIERS).toEqual([1000, 3000, 10000])
  for (const tier of TERMINAL_HISTORY_TIERS) expect(isTerminalHistoryTier(tier)).toBe(true)
  for (const value of [500, 20000, '3000', null, undefined])
    expect(isTerminalHistoryTier(value)).toBe(false)
  const defaults = await settingsStore.getDefaultSettings()
  expect(defaults.terminalHistoryLines).toBe(3000)
  expect(defaults.maxDisplayText).toBe(30)
})

it('读取已保存设置时保留用户选择的自动档与高行数档位', async () => {
  vi.useFakeTimers()
  const saved = { ...(await settingsStore.getDefaultSettings()), terminalHistoryLines: -1 }
  const invoke = vi.fn(async (command: string) =>
    command === 'desktop_settings' ? saved : null
  )
  vi.stubGlobal('window', {
    __TAURI__: { core: { invoke } },
    dispatchEvent: vi.fn()
  })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  for (const tier of [-1, 0, 1000, 3000, 10000]) {
    saved.terminalHistoryLines = tier
    await loadSettings(true)
    expect(preferences.value.terminalHistoryLines).toBe(tier)
  }
})

// 首次启动且没有 settings.json 时，旧的本地存储只允许迁移固定档位。
// 已保存设置优先，自动档或非法值不能被旧键覆盖默认 3,000 行。
it('仅首次从旧版 scx.history 导入固定档位，不覆盖已保存设置', async () => {
  const load = async (legacy: string | null, saved: Record<string, unknown> | null) => {
    vi.useFakeTimers()
    const invoke = vi.fn(async (command: string) => {
      if (command === 'desktop_settings') return saved
      return null
    })
    vi.stubGlobal('window', {
      __TAURI__: { core: { invoke } },
      dispatchEvent: vi.fn()
    })
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'scx.history' ? legacy : null),
      setItem: () => {}
    })
    preferences.value.terminalHistoryLines = DEFAULT_TERMINAL_HISTORY
    await loadSettings(true)
  }
  for (const tier of [0, 1000, 3000, 10000]) {
    await load(String(tier), null)
    expect(preferences.value.terminalHistoryLines).toBe(tier)
    vi.useRealTimers()
  }
  for (const legacy of ['-1', '500', 'bad']) {
    await load(legacy, null)
    expect(preferences.value.terminalHistoryLines).toBe(DEFAULT_TERMINAL_HISTORY)
    vi.useRealTimers()
  }
  const saved = { ...(await settingsStore.getDefaultSettings()), terminalHistoryLines: 10000 }
  await load('1000', saved)
  expect(preferences.value.terminalHistoryLines).toBe(10000)
})
