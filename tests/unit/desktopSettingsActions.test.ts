import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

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

import { useSerialBaudRates, type FocusableInput } from '../../apps/superconnectx/src/renderer/src/features/settings/useSerialBaudRates'
import { useSettingsLog } from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsLog'
import {
  formatBackupSize,
  formatLocalDate,
  useSettingsBackup
} from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsBackup'
import type { SettingsTranslator } from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsPersistence'

const t: SettingsTranslator = (key) => key

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  elMessageBox.confirm.mockReset()
  elMessageBox.prompt.mockReset()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function createWindowStub(extra: Record<string, unknown> = {}) {
  const dispatchEvent = vi.fn()
  const stub = { dispatchEvent, ...extra }
  vi.stubGlobal('window', stub)
  return stub
}

describe('useSerialBaudRates', () => {
  function setup(initialRates: number[] = [9600, 115200]) {
    const settings = ref<Record<string, unknown>>({ supportedBaudRates: [...initialRates] })
    const isLoading = ref(false)
    createWindowStub()
    const input = { focus: vi.fn() }
    const baudRateInputRef = ref<FocusableInput | null>(input)
    const baud = useSerialBaudRates({ settings, isLoading, t, baudRateInputRef })
    return { settings, isLoading, input, baudRateInputRef, baud }
  }

  it('removes a selected baud rate and refuses to remove the last one', () => {
    const { settings, baud } = setup()
    baud.removeBaudRate(9600)
    expect(settings.value.supportedBaudRates).toEqual([115200])
    expect(elMessage.warning).not.toHaveBeenCalled()

    baud.removeBaudRate(115200)
    expect(elMessage.warning).toHaveBeenCalledWith('serialSettings.atLeastOneRate')
    expect(settings.value.supportedBaudRates).toEqual([115200])
  })

  it('focuses the new input on next tick when adding starts', async () => {
    const { baud, input } = setup()
    baud.startAddBaudRate()
    expect(baud.addingBaudRate.value).toBe(true)
    expect(input.focus).not.toHaveBeenCalled()
    await nextTick()
    expect(input.focus).toHaveBeenCalledTimes(1)
  })

  it('validates, rejects duplicates, sorts and clears the add input', () => {
    const { settings, baud } = setup([9600, 115200])

    baud.confirmAddBaudRate()
    expect(settings.value.supportedBaudRates).toEqual([9600, 115200])

    baud.startAddBaudRate()
    baud.newBaudRate.value = 'not-a-number'
    baud.confirmAddBaudRate()
    expect(elMessage.warning).toHaveBeenLastCalledWith('serialSettings.invalidBaudRate')
    expect(baud.addingBaudRate.value).toBe(false)
    expect(baud.newBaudRate.value).toBe('')

    baud.startAddBaudRate()
    baud.newBaudRate.value = '9600'
    baud.confirmAddBaudRate()
    expect(elMessage.warning).toHaveBeenLastCalledWith('serialSettings.rateExists')
    expect(settings.value.supportedBaudRates).toEqual([9600, 115200])

    baud.startAddBaudRate()
    baud.newBaudRate.value = '57600'
    baud.confirmAddBaudRate()
    expect(settings.value.supportedBaudRates).toEqual([9600, 57600, 115200])
    expect(baud.addingBaudRate.value).toBe(false)
    expect(baud.newBaudRate.value).toBe('')
  })

  it('refreshes baud rates from settings-updated while suppressing the auto-save flag until next tick', async () => {
    const { settings, isLoading, baud } = setup([9600])
    isLoading.value = false

    baud.handleSettingsUpdated(
      new CustomEvent('settings-updated', { detail: { language: 'zh-CN' } })
    )
    expect(settings.value.supportedBaudRates).toEqual([9600])
    expect(isLoading.value).toBe(false)

    baud.handleSettingsUpdated(
      new CustomEvent('settings-updated', { detail: { supportedBaudRates: [1200, 4800] } })
    )
    expect(settings.value.supportedBaudRates).toEqual([1200, 4800])
    expect(isLoading.value).toBe(true)
    await nextTick()
    expect(isLoading.value).toBe(false)

    isLoading.value = true
    baud.handleSettingsUpdated(
      new CustomEvent('settings-updated', { detail: { supportedBaudRates: [300] } })
    )
    expect(isLoading.value).toBe(true)
    await nextTick()
    expect(isLoading.value).toBe(true)
  })

  it('ignores unsupported settings-updated payloads when the current rates are malformed', () => {
    const settings = ref<Record<string, unknown>>({ supportedBaudRates: null })
    const isLoading = ref(false)
    createWindowStub()
    const baud = useSerialBaudRates({ settings, isLoading, t })
    baud.handleSettingsUpdated(
      new CustomEvent('settings-updated', { detail: { supportedBaudRates: [9600] } })
    )
    expect(settings.value.supportedBaudRates).toBeNull()
    expect(isLoading.value).toBe(false)
  })
})

describe('useSettingsLog', () => {
  function setup(store?: {
    chooseLogDirectory: () => Promise<string | null>
    cleanupLogs: () => Promise<{
      success: boolean
      deletedCount: number
      deletedSize: number
      failedCount: number
      failedFiles: string[]
    }>
  }) {
    const settings = ref<Record<string, unknown>>({
      logWriteInterval: 5000,
      logPath: '/old'
    })
    const waitForLatest = vi.fn().mockResolvedValue(true)
    const saveSettings = vi.fn().mockResolvedValue(true)
    createWindowStub()
    const log = useSettingsLog({
      settings,
      t,
      store,
      serializedSettingsSave: { waitForLatest },
      saveSettings
    })
    return { settings, waitForLatest, saveSettings, log }
  }

  it('syncs the local select with settings and writes non-zero intervals directly', async () => {
    const { settings, log } = setup()
    expect(log.logWriteIntervalSelection.value).toBe(5000)

    settings.value.logWriteInterval = 2000
    await nextTick()
    expect(log.logWriteIntervalSelection.value).toBe(2000)

    await log.handleLogWriteIntervalChange(3000)
    expect(settings.value.logWriteInterval).toBe(3000)
    expect(elMessageBox.confirm).not.toHaveBeenCalled()
  })

  it('asks for confirmation before persisting immediate writes and writes 0 after confirming', async () => {
    const { settings, log } = setup()
    elMessageBox.confirm.mockResolvedValue('confirm')

    await log.handleLogWriteIntervalChange(0)

    const [message, title, options] = elMessageBox.confirm.mock.calls[0]
    expect((message as { props: { class: string } }).props.class).toBe('log-write-interval-warning')
    expect(title).toBe('logSettings.logWriteIntervalImmediateTitle')
    expect(options).toMatchObject({
      type: 'warning',
      confirmButtonText: 'logSettings.logWriteIntervalImmediateConfirm',
      cancelButtonText: 'settings.cancel',
      customClass: 'log-write-interval-warning-dialog'
    })
    expect(settings.value.logWriteInterval).toBe(0)
  })

  it('restores the previous selection when immediate-write confirmation is cancelled', async () => {
    const { settings, log } = setup()
    log.logWriteIntervalSelection.value = 0
    elMessageBox.confirm.mockRejectedValueOnce('cancel')

    await log.handleLogWriteIntervalChange(0)
    expect(log.logWriteIntervalSelection.value).toBe(5000)
    expect(settings.value.logWriteInterval).toBe(5000)

    settings.value.logWriteInterval = undefined
    log.logWriteIntervalSelection.value = 0
    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await log.handleLogWriteIntervalChange(0)
    expect(log.logWriteIntervalSelection.value).toBe(10000)
  })

  it('serializes cleanup: confirm, wait for queued saves, save, then cleanup logs', async () => {
    const calls: string[] = []
    const cleanupLogs = vi.fn().mockImplementation(async () => {
      calls.push('cleanup')
      return { success: true, deletedCount: 3, deletedSize: 30, failedCount: 0, failedFiles: [] }
    })
    const { log, waitForLatest, saveSettings } = setup({
      chooseLogDirectory: vi.fn(),
      cleanupLogs
    })
    waitForLatest.mockImplementation(async () => {
      calls.push('wait')
      return true
    })
    saveSettings.mockImplementation(async () => {
      calls.push('save')
      return true
    })
    elMessageBox.confirm.mockImplementation(async () => {
      calls.push('confirm')
      return 'confirm'
    })

    await log.handleCleanupLogs()

    expect(calls).toEqual(['confirm', 'wait', 'save', 'cleanup'])
    expect(elMessage.success).toHaveBeenCalledWith('logSettings.cleanupSuccess')
    expect(log.isCleaningUp.value).toBe(false)
  })

  it('reports partial cleanup and handles cleanup failures', async () => {
    const cleanupLogs = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        deletedCount: 2,
        deletedSize: 20,
        failedCount: 1,
        failedFiles: ['locked.log']
      })
      .mockRejectedValueOnce(new Error('disk busy'))
    const { log } = setup({ chooseLogDirectory: vi.fn(), cleanupLogs })
    elMessageBox.confirm.mockResolvedValue('confirm')

    await log.handleCleanupLogs()
    expect(elMessage.warning).toHaveBeenCalledWith('logSettings.cleanupPartial')
    expect(log.isCleaningUp.value).toBe(false)

    elMessage.error.mockClear()
    await log.handleCleanupLogs()
    expect(elMessage.error).toHaveBeenCalledWith('logSettings.cleanupFailed')
    expect(log.isCleaningUp.value).toBe(false)
  })

  it('stops cleanup when confirmation is cancelled, queued save fails, or saving fails', async () => {
    const cleanupLogs = vi.fn()
    const store = { chooseLogDirectory: vi.fn(), cleanupLogs }
    const { log, waitForLatest, saveSettings } = setup(store)

    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await log.handleCleanupLogs()
    expect(waitForLatest).not.toHaveBeenCalled()
    expect(log.isCleaningUp.value).toBe(false)

    elMessageBox.confirm.mockResolvedValue('confirm')
    waitForLatest.mockResolvedValueOnce(false)
    await log.handleCleanupLogs()
    expect(elMessage.error).toHaveBeenCalledWith('common.saveFailed')
    expect(saveSettings).not.toHaveBeenCalled()
    expect(cleanupLogs).not.toHaveBeenCalled()
    expect(log.isCleaningUp.value).toBe(false)

    elMessage.error.mockClear()
    waitForLatest.mockResolvedValueOnce(true)
    saveSettings.mockResolvedValueOnce(false)
    await log.handleCleanupLogs()
    expect(elMessage.error).toHaveBeenCalledWith('common.saveFailed')
    expect(cleanupLogs).not.toHaveBeenCalled()
    expect(log.isCleaningUp.value).toBe(false)
  })

  it('ignores re-entrant cleanup requests while a confirmation is pending', async () => {
    let resolveConfirm: ((value: unknown) => void) | undefined
    elMessageBox.confirm.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        })
    )
    const cleanupLogs = vi.fn().mockResolvedValue({
      success: true,
      deletedCount: 0,
      deletedSize: 0,
      failedCount: 0,
      failedFiles: []
    })
    const { log } = setup({ chooseLogDirectory: vi.fn(), cleanupLogs })

    const first = log.handleCleanupLogs()
    expect(log.isCleaningUp.value).toBe(true)
    await log.handleCleanupLogs()
    expect(elMessageBox.confirm).toHaveBeenCalledTimes(1)

    resolveConfirm?.('confirm')
    await first
    expect(cleanupLogs).toHaveBeenCalledTimes(1)
    expect(log.isCleaningUp.value).toBe(false)
  })

  it('uses the desktop store for cleanup fallback and directory selection', async () => {
    const cleanupLogs = vi.fn().mockResolvedValue({
      success: true,
      deletedCount: 1,
      deletedSize: 10,
      failedCount: 0,
      failedFiles: []
    })
    const chooseLogDirectory = vi.fn().mockResolvedValue('/new/path')
    const { settings, log } = setup({ chooseLogDirectory, cleanupLogs })
    elMessageBox.confirm.mockResolvedValue('confirm')

    await log.selectLogDir()
    expect(chooseLogDirectory).toHaveBeenCalledTimes(1)
    expect(settings.value.logPath).toBe('/new/path')

    chooseLogDirectory.mockResolvedValueOnce(null)
    await log.selectLogDir()
    expect(settings.value.logPath).toBe('/new/path')

    await log.handleCleanupLogs()
    expect(cleanupLogs).toHaveBeenCalledTimes(1)
  })

  it('falls back to window dialog/connect APIs and logs directory selection errors', async () => {
    const cleanupLogs = vi.fn().mockResolvedValue({
      success: true,
      deletedCount: 0,
      deletedSize: 0,
      failedCount: 0,
      failedFiles: []
    })
    const openFileDialog = vi.fn().mockResolvedValue({
      canceled: false,
      filePaths: ['/picked/path']
    })
    const settings = ref<Record<string, unknown>>({ logPath: '/old' })
    const log = useSettingsLog({
      settings,
      t,
      serializedSettingsSave: { waitForLatest: vi.fn().mockResolvedValue(true) },
      saveSettings: vi.fn().mockResolvedValue(true)
    })
    vi.stubGlobal('window', {
      dialogApi: { openFileDialog },
      connectApi: { cleanupLogs }
    })
    elMessageBox.confirm.mockResolvedValue('confirm')

    await log.selectLogDir()
    expect(openFileDialog).toHaveBeenCalledWith({ properties: ['openDirectory'] })
    expect(settings.value.logPath).toBe('/picked/path')

    openFileDialog.mockResolvedValueOnce({ canceled: true, filePaths: ['/ignored'] })
    await log.selectLogDir()
    expect(settings.value.logPath).toBe('/picked/path')

    await log.handleCleanupLogs()
    expect(cleanupLogs).toHaveBeenCalledTimes(1)

    openFileDialog.mockRejectedValueOnce(new Error('dialog unavailable'))
    await log.selectLogDir()
    expect(consoleError).toHaveBeenCalledWith('Failed to select directory:', expect.any(Error))
  })
})

describe('useSettingsBackup', () => {
  function setup() {
    const settings = ref<Record<string, unknown>>({ autoBackup: true, backupInterval: 3 })
    const storage = {
      getBackupList: vi.fn().mockResolvedValue([{ date: '2026-01-01', size: 2048 }]),
      getNextBackupDate: vi.fn().mockResolvedValue('2026-01-04'),
      restoreBackup: vi.fn().mockResolvedValue({ success: true, message: '' }),
      performBackup: vi.fn().mockResolvedValue({ success: true, message: '' })
    }
    createWindowStub()
    const backup = useSettingsBackup({ settings, storage, t })
    return { settings, storage, backup }
  }

  it('formats byte sizes and local dates without locale ambiguity', () => {
    expect(formatBackupSize(0)).toBe('0 B')
    expect(formatBackupSize(1023)).toBe('1023 B')
    expect(formatBackupSize(1024)).toBe('1.0 KB')
    expect(formatBackupSize(1024 * 1024 - 1)).toBe('1024.0 KB')
    expect(formatBackupSize(1024 * 1024)).toBe('1.0 MB')
    expect(formatBackupSize(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(formatBackupSize(-1)).toBe('-1 B')

    expect(formatLocalDate(new Date(2024, 0, 5))).toBe('2024-01-05')
    expect(formatLocalDate(new Date(2024, 11, 31))).toBe('2024-12-31')
    expect(formatLocalDate(new Date(2025, 9, 9))).toBe('2025-10-09')
  })

  it('refreshes the next backup date only while auto backup is enabled', async () => {
    const { settings, storage, backup } = setup()
    expect(backup.todayStr).toBe(formatLocalDate(new Date()))

    await backup.refreshNextBackupDate()
    expect(storage.getNextBackupDate).toHaveBeenCalledWith(3)
    expect(backup.nextBackupDate.value).toBe('2026-01-04')

    settings.value.autoBackup = false
    await backup.refreshNextBackupDate()
    expect(backup.nextBackupDate.value).toBeNull()

    settings.value.autoBackup = true
    storage.getNextBackupDate.mockRejectedValueOnce(new Error('date failed'))
    await backup.refreshNextBackupDate()
    expect(consoleError).toHaveBeenCalledWith('Failed to get next backup date:', expect.any(Error))
  })

  it('refreshes the backup list and clears selection only on success', async () => {
    const { storage, backup } = setup()
    backup.selectedBackup.value = '2025-12-01'
    await backup.refreshBackupList()
    expect(backup.backupList.value).toEqual([{ date: '2026-01-01', size: 2048 }])
    expect(backup.selectedBackup.value).toBeNull()

    backup.selectedBackup.value = '2025-12-01'
    storage.getBackupList.mockRejectedValueOnce(new Error('list failed'))
    await backup.refreshBackupList()
    expect(backup.backupList.value).toEqual([{ date: '2026-01-01', size: 2048 }])
    expect(backup.selectedBackup.value).toBe('2025-12-01')
    expect(consoleError).toHaveBeenCalledWith('Failed to get backup list:', expect.any(Error))
  })

  it('restores the selected backup after confirmation and clears selection on success', async () => {
    const { storage, backup } = setup()
    backup.selectedBackup.value = '2026-01-01'
    elMessageBox.confirm.mockResolvedValue('confirm')

    await backup.handleRestoreBackup()

    expect(elMessageBox.confirm).toHaveBeenCalledWith(
      'basicSettings.restoreConfirm',
      'basicSettings.restoreBtn',
      expect.objectContaining({ type: 'warning', center: true })
    )
    expect(storage.restoreBackup).toHaveBeenCalledWith('2026-01-01')
    expect(elMessage.success).toHaveBeenCalledWith('basicSettings.restoreSuccess')
    expect(backup.selectedBackup.value).toBeNull()
  })

  it('uses the backup result message and keeps selection on restore failure or cancellation', async () => {
    const { storage, backup } = setup()
    backup.selectedBackup.value = '2026-01-01'
    elMessageBox.confirm.mockResolvedValue('confirm')
    storage.restoreBackup.mockResolvedValueOnce({ success: false, message: 'backup corrupted' })

    await backup.handleRestoreBackup()
    expect(elMessage.error).toHaveBeenCalledWith('backup corrupted')
    expect(backup.selectedBackup.value).toBe('2026-01-01')

    elMessage.error.mockClear()
    storage.restoreBackup.mockResolvedValueOnce({ success: false, message: '' })
    await backup.handleRestoreBackup()
    expect(elMessage.error).toHaveBeenCalledWith('basicSettings.restoreFailed')

    elMessage.error.mockClear()
    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await backup.handleRestoreBackup()
    expect(storage.restoreBackup).toHaveBeenCalledTimes(2)
    expect(elMessage.error).not.toHaveBeenCalled()

    elMessageBox.confirm.mockResolvedValue('confirm')
    storage.restoreBackup.mockRejectedValueOnce(new Error('io error'))
    await backup.handleRestoreBackup()
    expect(elMessage.error).toHaveBeenCalledWith('basicSettings.restoreFailed')
    expect(backup.selectedBackup.value).toBe('2026-01-01')

    storage.restoreBackup.mockClear()
    backup.selectedBackup.value = null
    elMessageBox.confirm.mockClear()
    await backup.handleRestoreBackup()
    expect(elMessageBox.confirm).not.toHaveBeenCalled()
    expect(storage.restoreBackup).not.toHaveBeenCalled()
  })

  it('performs manual backup after confirmation and refreshes the list on success', async () => {
    const { storage, backup } = setup()
    elMessageBox.confirm.mockResolvedValue('confirm')
    storage.getBackupList.mockResolvedValueOnce([{ date: '2026-02-01', size: 1024 }])

    await backup.handleManualBackup()

    expect(elMessageBox.confirm).toHaveBeenCalledWith(
      'basicSettings.manualBackupTip',
      'basicSettings.manualBackupTitle',
      expect.objectContaining({ type: 'info', customClass: 'backup-manual-dialog' })
    )
    expect(storage.performBackup).toHaveBeenCalledTimes(1)
    expect(elMessage.success).toHaveBeenCalledWith('basicSettings.manualBackupSuccess')
    expect(backup.backupList.value).toEqual([{ date: '2026-02-01', size: 1024 }])
  })

  it('handles manual backup result failures, cancellation and thrown errors', async () => {
    const { storage, backup } = setup()
    elMessageBox.confirm.mockResolvedValue('confirm')
    storage.performBackup.mockResolvedValueOnce({ success: false, message: 'disk full' })
    await backup.handleManualBackup()
    expect(elMessage.error).toHaveBeenCalledWith('disk full')

    storage.performBackup.mockResolvedValueOnce({ success: false, message: '' })
    await backup.handleManualBackup()
    expect(elMessage.error).toHaveBeenLastCalledWith('basicSettings.manualBackupFailed')

    elMessage.error.mockClear()
    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await backup.handleManualBackup()
    expect(elMessage.error).not.toHaveBeenCalled()

    elMessageBox.confirm.mockResolvedValue('confirm')
    storage.performBackup.mockRejectedValueOnce(new Error('io error'))
    await backup.handleManualBackup()
    expect(elMessage.error).toHaveBeenCalledWith('basicSettings.manualBackupFailed')
  })
})
