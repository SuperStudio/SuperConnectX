/**
 * 命令编辑器右侧命令表格：加载与选区恢复、行 CRUD、选项联动、滚动定位。
 */
import { nextTick, ref, type Ref } from 'vue'
import { useCommandChanges } from './useCommandChanges'
import { saveProtocolValue, getProtocolValue, CURRENT_COMMAND_ID_KEY } from './commandEditorSettings'
import type {
  CommandConfirm,
  CommandEditorMessages,
  CommandEditorTranslate,
  CommandEmit,
  CommandOptionKey,
  CommandStorage,
  CommandTableRef,
  PresetCommand
} from './commandEditorTypes'

export interface UseCommandRowsOptions {
  storage: CommandStorage
  t: CommandEditorTranslate
  message: Pick<CommandEditorMessages, 'error'>
  confirm: CommandConfirm
  emit: CommandEmit
  connectionType: () => string
  selectedGroupId: Ref<number | null>
  getTableContainer: () => HTMLElement | null
  getTableRef: () => CommandTableRef | null
  /** 可注入以在无 DOM 的 Node 单测中控制 nextTick。 */
  nextTick?: () => Promise<void>
  /** 每次命令列表重新渲染后调用，用于重建 Sortable 实例。 */
  initSortable?: () => void
}

export function useCommandRows(options: UseCommandRowsOptions) {
  const {
    storage,
    t,
    message,
    confirm,
    emit,
    connectionType,
    selectedGroupId,
    getTableContainer,
    getTableRef
  } = options
  const waitNextTick = options.nextTick ?? (() => nextTick())

  const commands = ref<PresetCommand[]>([])
  const currentRow = ref<PresetCommand | null>(null)

  // 加载包含“取命令 + 读设置 + 等 DOM”多段异步；新请求、清空或卸载都会让旧请求失效。
  let disposed = false
  let loadSeq = 0

  const saveCurrentCommandId = () => {
    void saveProtocolValue(
      storage,
      CURRENT_COMMAND_ID_KEY,
      connectionType(),
      currentRow.value?.id ?? null
    )
  }

  const clearCommands = () => {
    loadSeq++
    changes.reset(null, [])
    commands.value = []
    currentRow.value = null
  }

  const loadCommands = async (): Promise<void> => {
    const groupId = selectedGroupId.value
    if (!groupId) return clearCommands()
    // 切组时同步移除旧行。读取失败或尚未返回时，插入按钮不能继续使用旧组的序号。
    if ((commands.value[0] ?? currentRow.value)?.groupId !== groupId) clearCommands()
    const requestId = ++loadSeq
    try {
      const saving = changes.pendingFor(groupId)
      if (saving) await saving
      const allCommands = await storage.getPresetCommands()
      // 晚到的旧分组结果不能覆盖新分组的列表。
      if (disposed || requestId !== loadSeq) return
      commands.value = allCommands
        .filter((cmd) => cmd.groupId === groupId)
        .sort((a, b) => (a.seqNum ?? 999) - (b.seqNum ?? 999))
      changes.reset(groupId, commands.value)
      // 同组重载会生成新对象。按 ID 重新绑定，已删除的选中行不能悬留。
      currentRow.value = commands.value.find((cmd) => cmd.id === currentRow.value?.id) ?? null

      // 尝试恢复上次选中的命令（按协议类型）
      try {
        const appSettings = await storage.getAppSettings()
        if (disposed || requestId !== loadSeq) return
        const savedCmdId = getProtocolValue(appSettings, CURRENT_COMMAND_ID_KEY, connectionType())
        if (!currentRow.value && savedCmdId != null) {
          const found = commands.value.find((cmd) => cmd.id === savedCmdId)
          if (found) currentRow.value = found
        }
      } catch {
        // 忽略设置读取失败；命令列表仍可正常使用。
      }

      // 初始化拖拽排序（等待 DOM 更新）
      await waitNextTick()
      if (disposed || requestId !== loadSeq) return
      getTableRef()?.setCurrentRow(currentRow.value ?? undefined)
      options.initSortable?.()
    } catch (error) {
      if (!disposed) console.error('Failed to load commands:', error)
    }
  }

  const scrollToCommand = async (commandId: number): Promise<void> => {
    await waitNextTick()
    if (disposed) return
    const commandIndex = commands.value.findIndex((command) => command.id === commandId)
    const command = commands.value[commandIndex]
    if (!command) return

    currentRow.value = command
    getTableRef()?.setCurrentRow(command)
    saveCurrentCommandId()

    const table = getTableContainer()
    const scrollContainer =
      table?.querySelector<HTMLElement>('.el-table__body-wrapper .el-scrollbar__wrap') ??
      table?.querySelector<HTMLElement>('.el-table__body-wrapper')
    const row = table?.querySelectorAll<HTMLElement>('.el-table__body-wrapper tbody > tr')[commandIndex]
    if (!scrollContainer || !row) return

    const rowRect = row.getBoundingClientRect()
    const containerRect = scrollContainer.getBoundingClientRect()
    if (rowRect.top < containerRect.top) {
      scrollContainer.scrollTop -= containerRect.top - rowRect.top
    } else if (rowRect.bottom > containerRect.bottom) {
      scrollContainer.scrollTop += rowRect.bottom - containerRect.bottom
    }
  }

  const changes = useCommandChanges(options, commands, currentRow, scrollToCommand)
  const tableRowClassName = ({ rowIndex }: { rowIndex: number }) => {
    return rowIndex % 2 === 1 ? 'stripe-row' : ''
  }

  const handleRowClick = (row: PresetCommand) => {
    currentRow.value = row
    saveCurrentCommandId()
  }

  const updateCommand = async (row: PresetCommand) => {
    if (storage.replaceGroupCommands) {
      // 数字框清空时 Element Plus 会给出 null，保持落盘类型合法。
      row.seqNum ??= commands.value.indexOf(row) + 1
      row.delay ??= 0
      return changes.saveChanges()
    }
    try {
      await storage.updatePresetCommand({ ...row })
      // 通知其他组件刷新命令列表
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      console.error('Failed to update command:', error)
    }
  }

  const changeOption = (row: PresetCommand, key: CommandOptionKey, event: Event) => {
    // 老预设可能没有独立的换行字段。切换格式前记住原复选框状态，否则默认值会跟着新格式反转。
    if (key === 'hexMode') row.appendNewline ??= !row.hexMode
    row[key] = (event.target as HTMLInputElement).checked
    row.hexMode ??= false
    if (!row.hexMode) row.appendCrc = false
    void updateCommand(row)
  }

  // 点击时锁定目标组 → 完成原组写入 → 仍在原组才刷新和定位。
  // 调序需要逐条等待，期间允许切组，不能把空白行追加到后来选中的组。
  const createCommand = async (groupId: number, seqNum: number) => {
    const blank = {
      name: '',
      command: '',
      hexMode: false,
      appendNewline: true,
      appendCrc: false,
      delay: 0,
      seqNum,
      groupId
    }
    if (storage.replaceGroupCommands) return changes.insert([{ ...blank, id: 0 }], seqNum - 1)
    const created = await storage.addPresetCommand(blank)
    if (disposed || selectedGroupId.value !== groupId) return
    await loadCommands()
    if (disposed || selectedGroupId.value !== groupId) return
    if (created?.id != null) await scrollToCommand(created.id)
    emit('presetCommandsChanged', connectionType(), getTableContainer())
  }

  const addCommand = async () => {
    if (!selectedGroupId.value) return
    try {
      await createCommand(selectedGroupId.value, commands.value.length + 1)
    } catch (error) {
      console.error('Failed to add command:', error)
    }
  }

  const insertCommandAbove = async () => {
    const groupId = selectedGroupId.value
    if (!groupId || currentRow.value?.groupId !== groupId) return
    // 排序后表格中的对象和序号可能已经变化，必须在当前列表中找到选中行。
    const target = commands.value.find((cmd) => cmd.id === currentRow.value?.id)
    if (!target) return
    if (storage.replaceGroupCommands) return createCommand(groupId, commands.value.indexOf(target) + 1)

    try {
      const insertSeq = target.seqNum

      // 把被插入位置及之后的命令序号+1
      for (const cmd of commands.value) {
        if ((cmd.seqNum ?? 999) >= insertSeq) {
          await storage.updatePresetCommand({ ...cmd, seqNum: (cmd.seqNum ?? 999) + 1 })
        }
      }

      await createCommand(groupId, insertSeq)
    } catch (error) {
      console.error('Failed to insert command:', error)
    }
  }

  const deleteRows = async (ids: Set<number>, prompt: string) => {
    const group = selectedGroupId.value
    if (!ids.size || !group) return
    try {
      await confirm(prompt, t('common.warning'), {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        cancelButtonClass: 'el-button--danger'
      })
      if (storage.replaceGroupCommands) {
        if (!disposed && selectedGroupId.value === group) await changes.removeRows(ids)
        return
      }
      await storage.deletePresetCommand([...ids][0])
      if (disposed || selectedGroupId.value !== group) return
      await loadCommands()
      // 通知其他组件刷新命令列表
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      // ElMessageBox 取消时 reject('cancel')，不当作失败提示。
      if (error !== 'cancel') {
        message.error(t('commandEditor.commandDeleteFailed'))
      }
    }
  }

  const deleteCommand = (row: PresetCommand) =>
    deleteRows(new Set([row.id]), t('commandEditor.confirmDeleteCommand', { name: row.name }))
  const deleteSelected = () =>
    deleteRows(changes.selectedIds.value, t('commandEditor.confirmBatch', { count: changes.selectedIds.value.size }))

  const dispose = () => {
    changes.reset(null, [])
    disposed = true
    loadSeq++
  }

  return {
    ...changes,
    deleteSelected,
    commands,
    currentRow,
    saveCurrentCommandId,
    clearCommands,
    loadCommands,
    scrollToCommand,
    tableRowClassName,
    handleRowClick,
    updateCommand,
    changeOption,
    addCommand,
    insertCommandAbove,
    deleteCommand,
    dispose
  }
}
