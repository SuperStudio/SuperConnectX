import { notify } from '../../notifications'
import { ref, type Ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import type { SettingsTranslator } from './useSettingsPersistence'

export interface SettingsBackupStorage {
  getBackupList: () => Promise<{ date: string; size: number }[]>
  getNextBackupDate: (backupInterval: number) => Promise<string | null>
  restoreBackup: (dateStr: string) => Promise<{ success: boolean; message?: string }>
  performBackup: () => Promise<{ success: boolean; message?: string }>
}

export interface UseSettingsBackupOptions {
  settings: Ref<Record<string, unknown>>
  storage: SettingsBackupStorage
  t: SettingsTranslator
}

export function formatBackupSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 备份与恢复操作。
 *
 * 刷新失败只记录日志并保留已有列表/日期，避免错误弹窗打断设置编辑；
 * 确认弹窗取消（'cancel'）不提示失败，其他异常才显示对应错误消息。
 */
export function useSettingsBackup(options: UseSettingsBackupOptions) {
  const { settings, storage, t } = options

  const backupList = ref<{ date: string; size: number }[]>([])
  const selectedBackup = ref<string | null>(null)
  const nextBackupDate = ref<string | null>(null)

  // 今天日期字符串
  const todayStr = formatLocalDate(new Date())

  const refreshNextBackupDate = async () => {
    if (!settings.value.autoBackup) {
      nextBackupDate.value = null
      return
    }
    try {
      nextBackupDate.value = await storage.getNextBackupDate(settings.value.backupInterval as number)
    } catch (error) {
      console.error('Failed to get next backup date:', error)
    }
  }

  const refreshBackupList = async () => {
    try {
      backupList.value = await storage.getBackupList()
      selectedBackup.value = null
    } catch (error) {
      console.error('Failed to get backup list:', error)
    }
  }

  const handleRestoreBackup = async () => {
    if (!selectedBackup.value) return
    try {
      await ElMessageBox.confirm(
        t('basicSettings.restoreConfirm', { date: selectedBackup.value }),
        t('basicSettings.restoreBtn'),
        {
          confirmButtonText: t('settings.confirm'),
          cancelButtonText: t('settings.cancel'),
          type: 'warning',
          center: true,
          cancelButtonClass: 'el-button--danger'
        }
      )
      const result = await storage.restoreBackup(selectedBackup.value)
      if (result.success) {
        notify.success(t('basicSettings.restoreSuccess', { date: selectedBackup.value }))
        selectedBackup.value = null
      } else {
        notify.error(result.message || t('basicSettings.restoreFailed'))
      }
    } catch (error: unknown) {
      if (error !== 'cancel') {
        notify.error(t('basicSettings.restoreFailed'))
      }
    }
  }

  // 立即备份：弹出备份数据类型提示，确认后执行备份
  const handleManualBackup = async () => {
    try {
      await ElMessageBox.confirm(
        t('basicSettings.manualBackupTip'),
        t('basicSettings.manualBackupTitle'),
        {
          confirmButtonText: t('basicSettings.manualBackup'),
          cancelButtonText: t('settings.cancel'),
          type: 'info',
          center: true,
          customClass: 'backup-manual-dialog'
        }
      )
      const result = await storage.performBackup()
      if (result.success) {
        notify.success(t('basicSettings.manualBackupSuccess'))
        await refreshBackupList()
      } else {
        notify.error(result.message || t('basicSettings.manualBackupFailed'))
      }
    } catch (error: unknown) {
      if (error !== 'cancel') {
        notify.error(t('basicSettings.manualBackupFailed'))
      }
    }
  }

  return {
    backupList,
    selectedBackup,
    nextBackupDate,
    todayStr,
    refreshNextBackupDate,
    refreshBackupList,
    formatSize: formatBackupSize,
    handleRestoreBackup,
    handleManualBackup
  }
}
