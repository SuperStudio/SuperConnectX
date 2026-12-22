import { notify } from '../../notifications'
import { computed, getCurrentInstance, nextTick, onMounted, ref, watch, type Ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  clearConflictingShortcuts,
  filterShortcutItems,
  isSystemReservedShortcut,
  normalizeShortcutKey,
  resolveShortcutKeyInput,
  validateShortcutKeys,
  type ShortcutItem,
  type ShortcutTranslator,
  type ShortcutValidationStatus
} from './shortcutKeys'

export interface ShortcutsStorage {
  getShortcutActions: () => Promise<unknown>
  getShortcuts: () => Promise<unknown>
  getDefaultShortcuts: () => Promise<unknown>
  saveShortcuts: (shortcuts: unknown[]) => Promise<unknown>
}

export interface UseShortcutsPageOptions {
  storage: ShortcutsStorage
  t: ShortcutTranslator
  keyInputRef?: Ref<HTMLInputElement | null>
}

/**
 * 快捷键页状态与操作。
 *
 * 状态所有权：
 * - shortcuts 是表格与对话框共享的唯一列表；确认编辑时会清空其他冲突行。
 * - currentEditIndex 标记正在编辑的行，冲突校验始终跳过该行，避免改键时与自己冲突。
 * - 保存成功后广播 shortcuts-updated，供其他组件刷新快捷键显示。
 * - 组件内自动挂载时注册 onMounted 加载数据；单测直接调用 init 即可。
 */
export function useShortcutsPage(options: UseShortcutsPageOptions) {
  const { storage, t } = options

  // 快捷键命令映射（从后端加载）
  const shortcutActions = ref<Record<string, string>>({})

  // 获取操作名称
  const getActionName = (action: string): string => {
    return shortcutActions.value[action] || action
  }

  // 加载快捷键命令映射
  const loadShortcutActions = async () => {
    try {
      const actions = await storage.getShortcutActions()
      if (actions && typeof actions === 'object') {
        shortcutActions.value = actions as unknown as Record<string, string>
      }
    } catch (error) {
      console.error('Failed to load shortcut command mappings:', error)
    }
  }

  const searchKeyword = ref('')

  // 快捷键列表数据（从后端加载）
  const shortcuts = ref<ShortcutItem[]>([])

  // 对话框相关状态
  const dialogVisible = ref(false)
  const currentEditIndex = ref(-1)
  const currentAction = ref('')
  const inputKeys = ref('')
  const previewKeys = ref<string[]>([])
  const validationMessage = ref('')
  const validationStatus = ref<ShortcutValidationStatus>('')
  const keyInputRef = options.keyInputRef ?? ref<HTMLInputElement | null>(null)

  const dialogTitle = computed(() => {
    return currentAction.value
      ? `${t('shortcutsPage.editShortcut')} : ${getActionName(currentAction.value)}`
      : t('shortcutsPage.editShortcut')
  })

  // 验证快捷键是否有效：纯修饰键、单键白名单、系统保留与列表冲突
  const validateShortcut = (keys: string[]) => {
    return validateShortcutKeys(keys, {
      shortcuts: shortcuts.value,
      currentEditIndex: currentEditIndex.value,
      t,
      getActionName
    })
  }

  // 预览是否有效；空按键列表不能确认
  const isValidShortcut = computed(() => {
    return validationStatus.value === 'valid' && previewKeys.value.length > 0
  })

  // 是否为系统保留快捷键
  const isSystemReserved = computed(() => isSystemReservedShortcut(previewKeys.value))

  // 是否可以确认
  const canConfirm = computed(() => {
    return isValidShortcut.value && !isSystemReserved.value
  })

  // 加载快捷键列表；后端返回空数组时保留当前列表
  const loadShortcuts = async () => {
    try {
      const data = await storage.getShortcuts()
      if (Array.isArray(data) && data.length > 0) {
        shortcuts.value = data as ShortcutItem[]
      }
    } catch (error) {
      console.error('Failed to load shortcuts:', error)
    }
  }

  const init = () => {
    loadShortcutActions()
    loadShortcuts()
  }

  // 对话框打开 100ms 后聚焦输入框，覆盖弹窗打开动画抢焦点
  watch(dialogVisible, (val) => {
    if (val) {
      setTimeout(() => {
        keyInputRef.value?.focus()
        keyInputRef.value?.select()
      }, 100)
    }
  })

  // 处理键盘按下
  const handleKeyDown = (e: KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()

    const input = resolveShortcutKeyInput(e)

    // ESC、Backspace 清空输入；Enter 仅在可确认时提交
    if (input.type === 'clear') {
      previewKeys.value = []
      inputKeys.value = ''
      validationMessage.value = ''
      validationStatus.value = ''
      return
    }
    if (input.type === 'confirm') {
      if (canConfirm.value) void confirmShortcut()
      return
    }
    if (input.type !== 'preview') return

    previewKeys.value = input.keys
    inputKeys.value = input.keys.join(' + ')
    if (!input.validate) {
      // 只按了修饰键：仅展示，不提示错误
      validationMessage.value = ''
      validationStatus.value = ''
      return
    }
    const result = validateShortcut(input.keys)
    validationMessage.value = result.message
    validationStatus.value = result.status
  }

  // 双击表格行进入编辑
  const handleRowDblClick = (row: ShortcutItem) => {
    currentEditIndex.value = shortcuts.value.findIndex((s) => s.action === row.action)
    currentAction.value = row.action
    previewKeys.value = [...row.keys]
    inputKeys.value = row.keys.join(' + ')
    validationMessage.value = ''
    validationStatus.value = ''
    dialogVisible.value = true

    nextTick(() => {
      keyInputRef.value?.focus()
    })
  }

  // 确认修改：清空其他冲突行并保存
  const confirmShortcut = async () => {
    if (!canConfirm.value) return

    const currentKeys = [...previewKeys.value]
    clearConflictingShortcuts(shortcuts.value, currentKeys, currentEditIndex.value)
    shortcuts.value[currentEditIndex.value].keys = currentKeys

    try {
      const dataToSave = shortcuts.value.map((item) => ({
        action: item.action,
        keys: [...item.keys]
      }))
      await storage.saveShortcuts(dataToSave)
      // 通知其他组件快捷键已更新
      window.dispatchEvent(new CustomEvent('shortcuts-updated'))
    } catch (error) {
      console.error('Failed to save shortcuts:', error)
    }

    dialogVisible.value = false
  }

  // 恢复默认设置；用户取消确认时不提示错误
  const restoreDefaults = async () => {
    try {
      await ElMessageBox.confirm(
        t('shortcutsPage.resetConfirm'),
        t('shortcutsPage.resetConfirmTitle'),
        {
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
          center: true,
          cancelButtonClass: 'el-button--danger'
        }
      )

      // 获取默认快捷键并保存
      const defaultShortcuts = await storage.getDefaultShortcuts()
      if (Array.isArray(defaultShortcuts) && defaultShortcuts.length > 0) {
        await storage.saveShortcuts(defaultShortcuts)
        await loadShortcuts()
        // 通知其他组件快捷键已更新
        window.dispatchEvent(new CustomEvent('shortcuts-updated'))
        notify.success(t('shortcutsPage.resetSuccess'))
      }
    } catch (error: unknown) {
      // 用户取消操作时不显示错误
      if (error !== 'cancel') {
        console.error('Failed to restore default settings:', error)
        notify.error(t('shortcutsPage.resetFailed'))
      }
    }
  }

  // 过滤后的快捷键列表
  const filteredShortcuts = computed(() => {
    return filterShortcutItems(shortcuts.value, searchKeyword.value, getActionName)
  })

  const clearSearch = () => {
    searchKeyword.value = ''
  }

  if (getCurrentInstance()) onMounted(init)

  return {
    shortcutActions,
    searchKeyword,
    shortcuts,
    dialogVisible,
    currentEditIndex,
    currentAction,
    inputKeys,
    previewKeys,
    validationMessage,
    validationStatus,
    keyInputRef,
    dialogTitle,
    isValidShortcut,
    isSystemReserved,
    canConfirm,
    filteredShortcuts,
    getActionName,
    loadShortcutActions,
    loadShortcuts,
    init,
    handleKeyDown,
    handleRowDblClick,
    confirmShortcut,
    restoreDefaults,
    clearSearch,
    validateShortcut,
    normalizeKey: normalizeShortcutKey
  }
}
