import { computed, ref } from 'vue'
import { SettingsRegistry } from '../../../../../../../packages/foundation/src/settings/SettingsRegistry'
import type { SettingsFilterContext } from './settingsFilterContext'
import type { TranslateFn } from './settingsIndex'

export interface SettingsCategoryStorage {
  getAppSettings: () => Promise<Record<string, unknown>>
  saveAppSettings: (settings: Record<string, unknown>) => Promise<unknown>
}

export interface UseSettingsNavigationOptions {
  filter: SettingsFilterContext
  storage: SettingsCategoryStorage
  t: TranslateFn
  enabled?: (id: string) => boolean
}

/**
 * 设置分类导航与搜索联动。
 *
 * 状态所有权：
 * - activeCategory 只在这里维护，切换后由页面 watch 持久化并刷新分类数据。
 * - pendingCategorySwitch 记录“加载中发现已切换到语法高亮”，避免异步加载旧分类覆盖用户操作。
 */
export function useSettingsNavigation(options: UseSettingsNavigationOptions) {
  const { filter, storage, t, enabled } = options

  const activeCategory = ref('basic')
  // 标记：是否已通过事件切换到指定分类（避免 loadActiveCategory 覆盖）
  let pendingCategorySwitch: string | null = null

  const loadActiveCategory = async () => {
    try {
      const appSettings = await storage.getAppSettings()
      // 如果有 pending 切换，优先使用 pending 值
      if (pendingCategorySwitch) {
        activeCategory.value = pendingCategorySwitch
        pendingCategorySwitch = null
      } else if (appSettings?.settingsActiveCategory) {
        activeCategory.value = appSettings.settingsActiveCategory as string
      }
    } catch {
      // 读取失败保持默认分类，不阻断设置页使用
    }
  }

  const saveActiveCategory = async () => {
    try {
      const currentSettings = await storage.getAppSettings()
      await storage.saveAppSettings({
        ...currentSettings,
        settingsActiveCategory: activeCategory.value
      })
    } catch {
      // 分类记忆失败不影响设置编辑
    }
  }

  const settingsRegistry = new SettingsRegistry()
  settingsRegistry.register({ key: 'basic', getLabel: () => t('settingsNav.basic'), order: 0 })
  settingsRegistry.register({ key: 'serial', getLabel: () => t('settingsNav.serial'), order: 10 })
  settingsRegistry.register({ key: 'notifications', getLabel: () => t('basicSettings.notifications'), order: 15 })
  settingsRegistry.register({ key: 'log', getLabel: () => t('settingsNav.log'), order: 20 })
  settingsRegistry.register({ key: 'syntax', getLabel: () => t('settingsNav.syntax'), order: 30 })
  settingsRegistry.register({ key: 'history', getLabel: () => t('settingsNav.history'), order: 40 })
  settingsRegistry.register({ key: 'backup', getLabel: () => t('settingsNav.backup'), order: 50 })
  settingsRegistry.register({ key: 'mcp', getLabel: () => t('settingsNav.mcp'), order: 60 })

  /** 搜索时左侧导航只保留有命中的分类 */
  const visibleCategories = computed(() => {
    const all = settingsRegistry.getCategories().filter((c) => !enabled || enabled(c.key))
    if (!filter.isFiltering.value) return all
    return all.filter((c) => filter.countByCategory(c.key) > 0)
  })

  const onSettingsSearch = (value: string) => {
    filter.setQuery(value)
    // 当前分类无命中时自动切到第一个有命中的分类，避免右侧空白
    if (
      filter.isFiltering.value &&
      filter.countByCategory(activeCategory.value) === 0
    ) {
      const first = visibleCategories.value[0]
      if (first) activeCategory.value = first.key
    }
  }

  const clearSettingsSearch = () => {
    filter.clear()
  }

  // 切换到语法高亮分类
  const switchToSyntaxCategory = () => {
    activeCategory.value = 'syntax'
    pendingCategorySwitch = 'syntax'
    void saveActiveCategory()
  }

  return {
    activeCategory,
    visibleCategories,
    onSettingsSearch,
    clearSettingsSearch,
    switchToSyntaxCategory,
    loadActiveCategory,
    saveActiveCategory
  }
}
