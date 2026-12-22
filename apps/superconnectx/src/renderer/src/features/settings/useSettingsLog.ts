import { notify } from '../../notifications'
import { h, ref, watch, type Ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import type { SettingsTranslator } from './useSettingsPersistence'

export interface LogSettingsStore {
  chooseLogDirectory: () => Promise<string | null>
  cleanupLogs: Window['connectApi']['cleanupLogs']
}

export interface UseSettingsLogOptions {
  settings: Ref<Record<string, unknown>>
  t: SettingsTranslator
  store?: LogSettingsStore
  serializedSettingsSave: { waitForLatest: () => Promise<boolean> }
  saveSettings: () => Promise<boolean>
}

/** “立即写入”需要二次确认：说明写盘频率与数据量风险，保持原有提示结构供样式选择器命中。 */
export function buildLogWriteIntervalWarningMessage(t: (key: string) => string) {
  return h('div', { class: 'log-write-interval-warning' }, [
    h('p', { class: 'log-write-interval-warning-intro' }, t('logSettings.logWriteIntervalImmediateIntro')),
    h('ul', { class: 'log-write-interval-warning-points' }, [
      h('li', t('logSettings.logWriteIntervalImmediatePoint1')),
      h('li', t('logSettings.logWriteIntervalImmediatePoint2'))
    ]),
    h('p', { class: 'log-write-interval-warning-tip' }, t('logSettings.logWriteIntervalImmediateTip'))
  ])
}

/**
 * 日志落盘间隔、日志目录选择与立即清理。
 *
 * 清理前先等待串行保存队列完成并主动保存一次，避免正在编辑的规则与清理并发写盘；
 * 非桌面宿主回退到 window.dialogApi/window.connectApi。
 */
export function useSettingsLog(options: UseSettingsLogOptions) {
  const { settings, t, store, serializedSettingsSave, saveSettings } = options

  // 日志落盘间隔下拉的本地值：“立即写入”需要二次确认后才写回 settings
  const logWriteIntervalSelection = ref<number>(10 * 1000)

  watch(
    () => settings.value.logWriteInterval,
    (value) => {
      if (typeof value === 'number') logWriteIntervalSelection.value = value
    },
    { immediate: true }
  )

  // 日志落盘间隔选择：选中“立即写入”时必须二次确认
  const handleLogWriteIntervalChange = async (value: number): Promise<void> => {
    if (value !== 0) {
      settings.value.logWriteInterval = value
      return
    }

    try {
      await ElMessageBox.confirm(
        buildLogWriteIntervalWarningMessage(t),
        t('logSettings.logWriteIntervalImmediateTitle'),
        {
          type: 'warning',
          confirmButtonText: t('logSettings.logWriteIntervalImmediateConfirm'),
          cancelButtonText: t('settings.cancel'),
          customClass: 'log-write-interval-warning-dialog'
        }
      )
    } catch {
      // 取消或关闭弹窗：恢复上一次的选择，不落库“立即写入”
      logWriteIntervalSelection.value =
        typeof settings.value.logWriteInterval === 'number'
          ? settings.value.logWriteInterval
          : 10 * 1000
      return
    }

    settings.value.logWriteInterval = 0
  }

  // 手动清理日志
  const isCleaningUp = ref(false)
  const handleCleanupLogs = async () => {
    if (isCleaningUp.value) return
    isCleaningUp.value = true
    try {
      await ElMessageBox.confirm(
        t('logSettings.cleanupConfirm'),
        t('logSettings.cleanupNow'),
        { type: 'warning' }
      )
    } catch {
      isCleaningUp.value = false
      return
    }

    try {
      if (!(await serializedSettingsSave.waitForLatest())) {
        notify.error(t('common.saveFailed'))
        return
      }
      if (!(await saveSettings())) {
        notify.error(t('common.saveFailed'))
        return
      }
      const result = await (store ?? window.connectApi).cleanupLogs()
      if (result.success) {
        notify.success(t('logSettings.cleanupSuccess', { count: result.deletedCount }))
      } else {
        notify.warning(
          t('logSettings.cleanupPartial', {
            count: result.deletedCount,
            failed: result.failedCount
          })
        )
      }
    } catch {
      notify.error(t('logSettings.cleanupFailed'))
    } finally {
      isCleaningUp.value = false
    }
  }

  // 选择日志保存目录
  const selectLogDir = async () => {
    try {
      if (store) {
        const path = await store.chooseLogDirectory()
        if (path) settings.value.logPath = path
        return
      }
      const result = await window.dialogApi.openFileDialog({
        properties: ['openDirectory']
      })
      if (result && !result.canceled && result.filePaths && result.filePaths.length > 0) {
        settings.value.logPath = result.filePaths[0]
      }
    } catch (error) {
      console.error('Failed to select directory:', error)
    }
  }

  return {
    logWriteIntervalSelection,
    handleLogWriteIntervalChange,
    isCleaningUp,
    handleCleanupLogs,
    selectLogDir
  }
}
