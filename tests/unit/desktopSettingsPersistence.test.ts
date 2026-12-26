import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'

const elMessage = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}))
const elMessageBox = vi.hoisted(() => ({
  confirm: vi.fn(),
  prompt: vi.fn()
}))

vi.mock('element-plus', () => ({ ElMessage: elMessage, ElMessageBox: elMessageBox }))

import {
  mergeLoadedSettings,
  useSettingsPersistence,
  type SettingsDocument,
  type SettingsTranslator
} from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsPersistence'
import { useSettingsNavigation } from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsNavigation'
import type { SettingsFilterContext } from '../../apps/superconnectx/src/renderer/src/features/settings/settingsFilterContext'

const t: SettingsTranslator = (key) => key

async function flushAsync(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
  await nextTick()
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

function createWindowStub(toolApi?: { notifySettingsUpdate: (settings: unknown) => void }) {
  const dispatchEvent = vi.fn()
  vi.stubGlobal('window', toolApi ? { dispatchEvent, toolApi } : { dispatchEvent })
  return { dispatchEvent, toolApi }
}

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  elMessageBox.confirm.mockReset()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('mergeLoadedSettings', () => {
  it('merges defaults with loaded values and keeps untouched default keys', () => {
    const defaults: SettingsDocument = {
      language: 'zh-CN',
      logSplit: true,
      logSplitSize: 20,
      nested: { enabled: true }
    }
    const loaded: SettingsDocument = { language: 'en-US', maxDisplayText: 50 }
    const merged = mergeLoadedSettings(defaults, loaded)
    expect(merged).toEqual({
      language: 'en-US',
      logSplit: true,
      logSplitSize: 20,
      nested: { enabled: true },
      maxDisplayText: 50
    })
  })

  it('migrates legacy logSplitSize=0 to logSplit off with the default split size', () => {
    expect(
      mergeLoadedSettings({ logSplit: true, logSplitSize: 20 }, { logSplitSize: 0 })
    ).toMatchObject({ logSplit: false, logSplitSize: 20 })
    expect(
      mergeLoadedSettings({ logSplit: true, logSplitSize: 30 }, { logSplitSize: 0 })
    ).toMatchObject({ logSplit: false, logSplitSize: 30 })
    expect(mergeLoadedSettings({ logSplit: true }, { logSplitSize: 0 })).toMatchObject({
      logSplit: false,
      logSplitSize: 20
    })
  })

  it('leaves non-legacy configurations untouched', () => {
    expect(
      mergeLoadedSettings({ logSplit: true, logSplitSize: 20 }, { logSplitSize: 10 })
    ).toMatchObject({ logSplit: true, logSplitSize: 10 })
  })
})

describe('useSettingsPersistence', () => {
  function createStorage(
    overrides: Partial<{
      getDefaultSettings: () => Promise<unknown>
      getSettings: () => Promise<unknown>
      saveSettings: (settings: SettingsDocument) => Promise<boolean>
    }> = {}
  ) {
    return {
      getDefaultSettings: vi.fn().mockResolvedValue({
        language: 'zh-CN',
        logSplit: true,
        logSplitSize: 20,
        commandHistoryMaxCount: 10
      }),
      getSettings: vi.fn().mockResolvedValue({ language: 'en-US', maxDisplayText: 30 }),
      saveSettings: vi.fn().mockResolvedValue(true),
      ...overrides
    }
  }

  it('loads defaults and settings, migrates legacy fields, and syncs slider selection', async () => {
    const storage = createStorage({
      getSettings: vi.fn().mockResolvedValue({ logSplitSize: 0 }),
      getDefaultSettings: vi.fn().mockResolvedValue({
        language: 'zh-CN',
        logSplit: true,
        logSplitSize: 20,
        commandHistoryMaxCount: 5
      })
    })
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })

    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()

    expect(page.defaultSettings.value.language).toBe('zh-CN')
    expect(page.settings.value).toEqual({
      language: 'zh-CN',
      logSplit: false,
      logSplitSize: 20,
      commandHistoryMaxCount: 5
    })
    expect(page.isLoading.value).toBe(false)
    expect(page.commandHistoryMaxCountSelection.value).toBe(5)
  })

  it('logs load failures and keeps defaults untouched when the storage fails or returns non-objects', async () => {
    const failing = createStorage({
      getDefaultSettings: vi.fn().mockRejectedValue(new Error('defaults failed')),
      getSettings: vi.fn().mockRejectedValue(new Error('settings failed'))
    })
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage: failing, t, storeMode: false })

    await page.loadDefaultSettings()
    await page.loadSettings()

    expect(consoleError).toHaveBeenCalledWith('common.loadFailed', expect.any(Error))
    expect(consoleError).toHaveBeenCalledTimes(2)
    expect(page.defaultSettings.value).toEqual({})
    expect(page.settings.value).toEqual({})
    expect(page.isLoading.value).toBe(true)

    const invalid = createStorage({
      getDefaultSettings: vi.fn().mockResolvedValue(null),
      getSettings: vi.fn().mockResolvedValue('not an object')
    })
    const second = useSettingsPersistence({ storage: invalid, t, storeMode: false })
    await second.loadDefaultSettings()
    await second.loadSettings()
    expect(second.defaultSettings.value).toEqual({})
    expect(second.settings.value).toEqual({})
    expect(second.isLoading.value).toBe(true)
  })

  it('does not auto-save during store-mode loading, then saves and broadcasts later edits', async () => {
    const storage = createStorage()
    const { dispatchEvent, toolApi } = createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })

    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()
    expect(storage.saveSettings).not.toHaveBeenCalled()

    page.settings.value.maxDisplayText = 64
    await flushAsync()

    expect(storage.saveSettings).toHaveBeenCalledTimes(1)
    expect(storage.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ maxDisplayText: 64, language: 'en-US' })
    )
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    const event = dispatchEvent.mock.calls[0][0] as CustomEvent
    expect(event.type).toBe('settings-updated')
    expect(event.detail).toEqual(page.settings.value)
    expect(toolApi?.notifySettingsUpdate).toHaveBeenCalledWith(event.detail)
  })

  it('still dispatches when the optional desktop toolApi is unavailable', async () => {
    const storage = createStorage()
    const { dispatchEvent } = createWindowStub()
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()

    page.settings.value.maxDisplayText = 44
    await flushAsync()

    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'settings-updated' })
    )
  })

  it('serializes overlapping saves so an older snapshot cannot overtake a newer one', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const storage = createStorage({
      saveSettings: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolvers.push(resolve)
          })
      )
    })
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()

    // 暂存加载态，避免测试中的两次赋值触发自动保存；这里只测手动调用的排队。
    page.isLoading.value = true
    page.settings.value = { language: 'zh-CN', maxDisplayText: 1 }
    const first = page.saveSettings()
    expect(page.isSavingSettings.value).toBe(1)
    page.settings.value = { language: 'zh-CN', maxDisplayText: 2 }
    const second = page.saveSettings()
    expect(page.isSavingSettings.value).toBe(2)

    // useSerializedSettingsSave 通过微任务接到队尾，先让首个请求出队再断言快照。
    await flushAsync()
    expect(storage.saveSettings).toHaveBeenCalledTimes(1)
    expect(storage.saveSettings.mock.calls[0][0]).toEqual({ language: 'zh-CN', maxDisplayText: 1 })

    resolvers[0](true)
    await flushAsync()
    expect(storage.saveSettings).toHaveBeenCalledTimes(2)
    expect(storage.saveSettings.mock.calls[1][0]).toEqual({ language: 'zh-CN', maxDisplayText: 2 })

    resolvers[1](true)
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    await flushAsync()
    page.isLoading.value = false
    expect(page.isSavingSettings.value).toBe(0)
  })

  it('returns false and reports errors when save returns false or rejects', async () => {
    const storage = createStorage({ saveSettings: vi.fn().mockResolvedValue(false) })
    const { dispatchEvent } = createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()

    await expect(page.saveSettings()).resolves.toBe(false)
    expect(consoleError).toHaveBeenCalledWith('common.saveFailed', expect.any(Error))
    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(page.isSavingSettings.value).toBe(0)

    storage.saveSettings.mockRejectedValueOnce(new Error('disk full'))
    await expect(page.saveSettings()).resolves.toBe(false)
    expect(consoleError).toHaveBeenCalledWith('common.saveFailed', expect.any(Error))
    expect(page.isSavingSettings.value).toBe(0)
  })

  it('shows an error toast when an auto-save triggered by a watch fails', async () => {
    const storage = createStorage({ saveSettings: vi.fn().mockResolvedValue(false) })
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()
    elMessage.error.mockClear()

    page.settings.value.maxDisplayText = 70
    await flushAsync()

    expect(elMessage.error).toHaveBeenCalledWith('common.saveFailed')
  })

  it('applies JSON-mode settings as a whole and triggers the deep watch save', async () => {
    const storage = createStorage()
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()
    storage.saveSettings.mockClear()

    page.applyJsonSettings({ language: 'zh-CN', maxDisplayText: 88 })
    await flushAsync()

    expect(page.settings.value).toEqual({ language: 'zh-CN', maxDisplayText: 88 })
    expect(storage.saveSettings).toHaveBeenCalledWith({ language: 'zh-CN', maxDisplayText: 88 })
  })

  it('resets settings to a deep clone of defaults after confirmation', async () => {
    const storage = createStorage({
      getDefaultSettings: vi.fn().mockResolvedValue({
        language: 'zh-CN',
        nested: { enabled: true }
      })
    })
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    elMessageBox.confirm.mockResolvedValue('confirm')
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()
    page.settings.value.nested = { enabled: false }

    await page.resetSettings()

    expect(elMessageBox.confirm).toHaveBeenCalledWith(
      'settings.resetConfirm',
      'settings.reset',
      expect.objectContaining({
        confirmButtonText: 'settings.confirm',
        cancelButtonText: 'settings.cancel'
      })
    )
    expect(page.settings.value).toEqual({ language: 'zh-CN', nested: { enabled: true } })
    expect(page.settings.value).not.toBe(page.defaultSettings.value)
    expect(page.settings.value.nested).not.toBe(page.defaultSettings.value.nested)
    ;(page.settings.value.nested as { enabled: boolean }).enabled = false
    expect((page.defaultSettings.value.nested as { enabled: boolean }).enabled).toBe(true)
    expect(elMessage.success).toHaveBeenCalledWith('settings.resetSuccess')
    // 深层赋值会触发自动保存，等队列落完再结束用例，避免卸载 window stub 后遗留回调。
    await flushAsync()
  })

  it('keeps settings unchanged when reset is cancelled and only logs non-cancel errors', async () => {
    const storage = createStorage()
    createWindowStub({ notifySettingsUpdate: vi.fn() })
    const page = useSettingsPersistence({ storage, t, storeMode: true })
    await page.loadDefaultSettings()
    await page.loadSettings()
    await flushAsync()
    const before = { ...page.settings.value }

    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await page.resetSettings()
    expect(page.settings.value).toEqual(before)
    expect(elMessage.success).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()

    elMessageBox.confirm.mockRejectedValueOnce(new Error('blocked'))
    await page.resetSettings()
    expect(consoleError).toHaveBeenCalledWith('common.operationFailed', expect.any(Error))
    expect(page.settings.value).toEqual(before)
  })
})

describe('useSettingsNavigation', () => {
  const tTranslate = (key: string) => key

  function createFilter() {
    const query = ref('')
    const counts = ref<Record<string, number>>({})
    const filter: SettingsFilterContext = {
      query,
      isFiltering: computed(() => query.value.trim().length > 0),
      hits: computed(() => []),
      visibleIds: computed(() => new Set<string>()),
      resultCount: computed(() => 0),
      isVisible: () => true,
      countByCategory: (category) => counts.value[category] ?? 0,
      setQuery: vi.fn((value: string) => {
        query.value = value
      }),
      clear: vi.fn(() => {
        query.value = ''
      })
    }
    return { filter, counts }
  }

  it('loads the persisted category and falls back to basic on missing/failed reads', async () => {
    const { filter } = createFilter()
    const storage = {
      getAppSettings: vi.fn().mockResolvedValue({ settingsActiveCategory: 'log' }),
      saveAppSettings: vi.fn().mockResolvedValue(true)
    }
    const nav = useSettingsNavigation({ filter, storage, t: tTranslate })
    expect(nav.activeCategory.value).toBe('basic')

    await nav.loadActiveCategory()
    expect(nav.activeCategory.value).toBe('log')

    storage.getAppSettings.mockRejectedValue(new Error('offline'))
    const fallback = useSettingsNavigation({ filter, storage, t: tTranslate })
    await fallback.loadActiveCategory()
    expect(fallback.activeCategory.value).toBe('basic')
  })

  it('registers ordered categories, respects enabled, and filters during search', async () => {
    const { filter, counts } = createFilter()
    const storage = {
      getAppSettings: vi.fn().mockResolvedValue({}),
      saveAppSettings: vi.fn().mockResolvedValue(true)
    }
    const nav = useSettingsNavigation({
      filter,
      storage,
      t: tTranslate,
      enabled: (id) => id !== 'backup'
    })
    expect(nav.visibleCategories.value.map((c) => c.key)).toEqual([
      'basic',
      'serial',
      'notifications',
      'log',
      'syntax',
      'history'
    ])
    expect(nav.visibleCategories.value[0].label).toBe('settingsNav.basic')

    counts.value = { serial: 2, log: 1 }
    nav.onSettingsSearch('baud')
    expect(filter.setQuery).toHaveBeenCalledWith('baud')
    expect(nav.visibleCategories.value.map((c) => c.key)).toEqual(['serial', 'log'])
    expect(nav.activeCategory.value).toBe('serial')

    nav.clearSettingsSearch()
    expect(filter.clear).toHaveBeenCalled()
  })

  it('keeps the current category when it has hits and clears search state via the provided filter', () => {
    const { filter, counts } = createFilter()
    const storage = {
      getAppSettings: vi.fn().mockResolvedValue({}),
      saveAppSettings: vi.fn().mockResolvedValue(true)
    }
    const nav = useSettingsNavigation({ filter, storage, t: tTranslate })
    counts.value = { basic: 1, log: 2 }
    nav.onSettingsSearch('log')
    expect(nav.activeCategory.value).toBe('basic')
    nav.clearSettingsSearch()
    expect(filter.clear).toHaveBeenCalledTimes(1)
    expect(filter.query.value).toBe('')
  })

  it('switches to syntax immediately and lets a pending switch win over a slow category load', async () => {
    const { filter } = createFilter()
    let resolveLoad: ((value: Record<string, unknown>) => void) | undefined
    const getAppSettings = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            resolveLoad = resolve
          })
      )
      .mockResolvedValueOnce({ theme: 'dark' })
      .mockResolvedValueOnce({ settingsActiveCategory: 'basic' })
    const storage = {
      getAppSettings,
      saveAppSettings: vi.fn().mockResolvedValue(true)
    }
    const nav = useSettingsNavigation({ filter, storage, t: tTranslate })

    const load = nav.loadActiveCategory()
    nav.switchToSyntaxCategory()
    expect(nav.activeCategory.value).toBe('syntax')
    await flushAsync()
    expect(storage.saveAppSettings).toHaveBeenCalledWith({
      theme: 'dark',
      settingsActiveCategory: 'syntax'
    })

    resolveLoad?.({ settingsActiveCategory: 'basic' })
    await load
    expect(nav.activeCategory.value).toBe('syntax')

    // pending 标记已消费，下一次加载重新服从持久化的分类
    await nav.loadActiveCategory()
    expect(nav.activeCategory.value).toBe('basic')
  })

  it('swallows category persistence/read failures without blocking editing', async () => {
    const { filter } = createFilter()
    const storage = {
      getAppSettings: vi.fn().mockRejectedValue(new Error('read failed')),
      saveAppSettings: vi.fn().mockRejectedValue(new Error('write failed'))
    }
    const nav = useSettingsNavigation({ filter, storage, t: tTranslate })
    await expect(nav.loadActiveCategory()).resolves.toBeUndefined()
    await expect(nav.saveActiveCategory()).resolves.toBeUndefined()
    expect(nav.activeCategory.value).toBe('basic')
  })
})
