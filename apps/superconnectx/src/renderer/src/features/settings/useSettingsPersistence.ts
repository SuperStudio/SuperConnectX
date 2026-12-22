import { notify } from '../../notifications'
import { nextTick, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { useSerializedSettingsSave } from '../../../../../../../packages/foundation/src/settings/useSerializedSettingsSave'
import { cloneJson } from '../../../../shared/json'
import type { SyntaxRuleGroup } from './syntaxHighlightModel'

import type { NoticeOptions } from './noticeEvents'
export interface SettingsDocument extends NoticeOptions {
  [key: string]: unknown
  /** 语法高亮页通过 v-model 事件写回分组，模板按具体数组类型检查。 */
  syntaxRuleGroups?: SyntaxRuleGroup[]
}

export type SettingsTranslator = (key: string, params?: Record<string, unknown>) => string

export interface SettingsPersistenceStorage {
  getDefaultSettings: () => Promise<unknown>
  getSettings: () => Promise<unknown>
  saveSettings: (settings: SettingsDocument) => Promise<boolean>
}

export interface UseSettingsPersistenceOptions {
  storage: SettingsPersistenceStorage
  t: SettingsTranslator
  /** 桌面宿主注入 store 时，加载完成后先让 Vue 刷新一次再允许自动保存。 */
  storeMode: boolean
}

/**
 * 合并持久化设置与默认值。
 * 旧版用 logSplitSize=0 表示“不分片”，新版本拆成 logSplit 开关后需要在这里迁移。
 */
export function mergeLoadedSettings(
  defaults: SettingsDocument,
  data: SettingsDocument
): SettingsDocument {
  const merged = { ...defaults, ...data }
  if (merged.logSplitSize === 0) {
    merged.logSplit = false
    merged.logSplitSize = defaults.logSplitSize || 20
  }
  return merged
}

/**
 * 设置文档的加载、串行保存与恢复默认。
 *
 * 状态所有权：
 * - settings/defaultSettings 是页面的唯一数据源；子组件只通过 v-model 修改 settings。
 * - 所有保存都经过 useSerializedSettingsSave，保证旧快照不会覆盖新快照。
 * - isLoading 在首次加载完成前阻止 deep watch 把初始数据再写回存储。
 */
export function useSettingsPersistence(options: UseSettingsPersistenceOptions) {
  const { storage, t, storeMode } = options

  const defaultSettings = ref<SettingsDocument>({})
  const settings = ref<SettingsDocument>({})
  const isLoading = ref(true)
  const isSavingSettings = ref(0)
  // 历史最大条数滑块拖动期间只改本地显示值，@change 时才写回 settings。
  const commandHistoryMaxCountSelection = ref(10)

  const loadDefaultSettings = async () => {
    try {
      const data = await storage.getDefaultSettings()
      if (data && typeof data === 'object') {
        defaultSettings.value = data as SettingsDocument
      }
    } catch (error) {
      console.error(t('common.loadFailed'), error)
    }
  }

  const loadSettings = async () => {
    try {
      const data = await storage.getSettings()
      if (data && typeof data === 'object') {
        settings.value = mergeLoadedSettings(defaultSettings.value, data as SettingsDocument)
        // 宿主模式下等一次刷新，避免初始化赋值触发自动保存。
        if (storeMode) await nextTick()
        isLoading.value = false
      }
    } catch (error) {
      console.error(t('common.loadFailed'), error)
    }
  }

  const serializedSettingsSave = useSerializedSettingsSave((plainSettings) =>
    storage.saveSettings(plainSettings)
  )

  /** JSON 编辑模式：编辑器解析通过后整体替换，由 deep watch 负责落盘与广播 */
  const applyJsonSettings = (value: SettingsDocument) => {
    settings.value = value
  }

  const saveSettings = async (): Promise<boolean> => {
    isSavingSettings.value++
    try {
      const saved = await serializedSettingsSave.save(settings.value)
      if (!saved) throw new Error('Settings save returned false')
      const plainSettings = cloneJson(settings.value)
      window.dispatchEvent(new CustomEvent('settings-updated', { detail: plainSettings }))
      // 通知主进程设置更新（用于防止屏幕息屏功能）
      window.toolApi?.notifySettingsUpdate(plainSettings)
      return true
    } catch (error) {
      console.error(t('common.saveFailed'), error)
      return false
    } finally {
      isSavingSettings.value--
    }
  }

  // 监听设置变化，自动保存；首次加载完成前不落盘。
  watch(
    settings,
    () => {
      if (!isLoading.value) {
        void saveSettings().then((ok) => {
          if (!ok) notify.error(t('common.saveFailed'))
        })
      }
    },
    { deep: true }
  )

  // 设置加载/重置/外部更新时同步本地显示值
  watch(
    () => settings.value.commandHistoryMaxCount,
    (value) => {
      if (typeof value === 'number') commandHistoryMaxCountSelection.value = value
    },
    { immediate: true }
  )

  const resetSettings = async () => {
    try {
      await ElMessageBox.confirm(t('settings.resetConfirm'), t('settings.reset'), {
        confirmButtonText: t('settings.confirm'),
        cancelButtonText: t('settings.cancel'),
        type: 'warning',
        center: true,
        cancelButtonClass: 'el-button--danger'
      })
      settings.value = cloneJson(defaultSettings.value)
      notify.success(t('settings.resetSuccess'))
    } catch (error: unknown) {
      if (error !== 'cancel') {
        console.error(t('common.operationFailed'), error)
      }
    }
  }

  return {
    defaultSettings,
    settings,
    isLoading,
    isSavingSettings,
    serializedSettingsSave,
    commandHistoryMaxCountSelection,
    loadDefaultSettings,
    loadSettings,
    applyJsonSettings,
    saveSettings,
    resetSettings
  }
}
