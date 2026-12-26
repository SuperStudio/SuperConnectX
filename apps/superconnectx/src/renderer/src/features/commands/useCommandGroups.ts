/**
 * 命令编辑器左侧分组：搜索过滤、分组选择恢复、分组增改删对话框流程。
 */
import { computed, reactive, ref, type Ref } from 'vue'
import {
  getProtocolValue,
  saveProtocolValue,
  SELECTED_GROUP_ID_KEY
} from './commandEditorSettings'
import type {
  CommandConfirm,
  CommandEditorMessages,
  CommandEditorTranslate,
  CommandEmit,
  CommandGroup,
  CommandStorage
} from './commandEditorTypes'

export interface UseCommandGroupsOptions {
  storage: CommandStorage
  t: CommandEditorTranslate
  message: Pick<CommandEditorMessages, 'warning' | 'error'>
  confirm: CommandConfirm
  emit: CommandEmit
  connectionType: () => string
  /** 当前选中分组由编辑器统一持有，分组切换时命令列表模块据此加载。 */
  selectedGroupId: Ref<number | null>
  loadCommands: () => Promise<void>
  clearCommands: () => void
}

export function useCommandGroups(options: UseCommandGroupsOptions) {
  const { storage, t, message, confirm, emit, connectionType, selectedGroupId, loadCommands, clearCommands } =
    options

  const searchKeyword = ref('')
  const groups = ref<CommandGroup[]>([])
  const showGroupDialog = ref(false)
  const isEditingGroup = ref(false)
  const editingGroupId = ref<number | null>(null)
  const groupNameInputRef = ref<HTMLInputElement | null>(null)

  const groupForm = reactive({
    name: '',
    connectionType: 'telnet'
  })

  // 两个异步数据源（分组、设置）都可能晚到；卸载或新请求开始后丢弃旧结果。
  let disposed = false
  let loadGroupsSeq = 0

  const filteredGroups = computed(() => {
    // 先按协议类型过滤
    const filtered = groups.value.filter((g) => g.connectionType === connectionType())
    // 再按搜索关键词过滤
    if (!searchKeyword.value) return filtered
    const keyword = searchKeyword.value.toLowerCase()
    return filtered.filter((g) => g.name.toLowerCase().includes(keyword))
  })

  const resetGroupForm = () => {
    groupForm.name = ''
    groupForm.connectionType = connectionType()
    isEditingGroup.value = false
    editingGroupId.value = null
  }

  const openGroupDialog = () => {
    resetGroupForm()
    showGroupDialog.value = true
  }

  const editGroup = (group: CommandGroup) => {
    isEditingGroup.value = true
    editingGroupId.value = group.groupId
    groupForm.name = group.name
    groupForm.connectionType = group.connectionType
    showGroupDialog.value = true
  }

  const saveSelectedGroupId = () => {
    void saveProtocolValue(
      storage,
      SELECTED_GROUP_ID_KEY,
      connectionType(),
      selectedGroupId.value
    )
  }

  /**
   * 加载分组并尝试恢复当前协议上次选中的分组。
   * 恢复成功或自动选中首项后加载命令；失败时仅保留空列表并记录错误。
   */
  const loadGroups = async (): Promise<void> => {
    const requestId = ++loadGroupsSeq
    try {
      const loadedGroups = await storage.getCommandGroups()
      if (disposed || requestId !== loadGroupsSeq) return
      groups.value = loadedGroups
      // 导入只合并命令库。已有选区只需刷新命令，不能被旧偏好或左栏搜索词改变。
      if (selectedGroupId.value != null) {
        const exists = loadedGroups.some(
          (g) => g.connectionType === connectionType() && g.groupId === selectedGroupId.value
        )
        if (exists) return await loadCommands()
        selectedGroupId.value = null
        clearCommands()
      }
      // 尝试恢复上次选中的分组（按协议类型）
      let restored = false
      try {
        const appSettings = await storage.getAppSettings()
        if (disposed || requestId !== loadGroupsSeq) return
        const savedId = getProtocolValue(appSettings, SELECTED_GROUP_ID_KEY, connectionType())
        if (savedId != null && filteredGroups.value.some((g) => g.groupId === savedId)) {
          selectedGroupId.value = savedId
          restored = true
          await loadCommands()
        }
      } catch {
        // 读取设置失败按“没有保存项”处理，继续走默认首项分支。
      }
      if (disposed || requestId !== loadGroupsSeq) return
      // 如果没有恢复成功，选中第一个分组
      if (!restored && !selectedGroupId.value && filteredGroups.value.length > 0) {
        selectedGroupId.value = filteredGroups.value[0].groupId
        await loadCommands()
        if (disposed || requestId !== loadGroupsSeq) return
        saveSelectedGroupId()
      }
    } catch (error) {
      console.error('Failed to load groups:', error)
    }
  }

  const selectGroup = (groupId: number) => {
    selectedGroupId.value = groupId
    void loadCommands()
    saveSelectedGroupId()
  }

  const saveGroup = async () => {
    if (!groupForm.name) {
      message.warning(t('commandEditor.pleaseFillGroupName'))
      return
    }
    try {
      if (isEditingGroup.value && editingGroupId.value) {
        await storage.updateCommandGroup({
          groupId: editingGroupId.value,
          name: groupForm.name,
          connectionType: groupForm.connectionType
        })
      } else {
        await storage.addCommandGroup({
          name: groupForm.name,
          connectionType: groupForm.connectionType
        })
      }
      showGroupDialog.value = false
      resetGroupForm()
      await loadGroups()
      // 通知其他组件刷新分组列表
      emit('commandGroupsChanged', connectionType())
    } catch {
      message.error(t('commandEditor.groupSaveFailed'))
    }
  }

  const deleteGroup = async (group: CommandGroup) => {
    try {
      await confirm(t('commandEditor.confirmDeleteGroup', { name: group.name }), t('common.warning'), {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        cancelButtonClass: 'el-button--danger'
      })
      await storage.deleteCommandGroup(group.groupId)
      if (selectedGroupId.value === group.groupId) {
        // 删除当前分组：先清空选区与命令，再由 loadGroups 决定下一个可用分组。
        selectedGroupId.value = null
        clearCommands()
      }
      await loadGroups()
      // 通知其他组件刷新分组列表
      emit('commandGroupsChanged', connectionType())
    } catch (error) {
      // ElMessageBox 取消时 reject('cancel')，不当作失败提示。
      if (error !== 'cancel') {
        message.error(t('commandEditor.groupDeleteFailed'))
      }
    }
  }

  const dispose = () => {
    disposed = true
    loadGroupsSeq++
  }

  return {
    searchKeyword,
    groups,
    selectedGroupId,
    filteredGroups,
    showGroupDialog,
    isEditingGroup,
    editingGroupId,
    groupNameInputRef,
    groupForm,
    resetGroupForm,
    openGroupDialog,
    editGroup,
    saveSelectedGroupId,
    loadGroups,
    selectGroup,
    saveGroup,
    deleteGroup,
    dispose
  }
}
