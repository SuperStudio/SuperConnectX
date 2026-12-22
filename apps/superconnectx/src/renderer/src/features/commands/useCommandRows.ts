/**
 * 命令编辑器右侧命令表格：加载与选区恢复、行 CRUD、选项联动、滚动定位。
 */
import { nextTick, ref, type Ref } from 'vue'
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
    // 保持原删除分组路径的行为：只清空列表，选区由后续 loadCommands 恢复或保留。
    commands.value = []
  }

  const loadCommands = async (): Promise<void> => {
    const requestId = ++loadSeq
    const groupId = selectedGroupId.value
    if (!groupId) {
      commands.value = []
      currentRow.value = null
      return
    }
    try {
      const allCommands = await storage.getPresetCommands()
      // 晚到的旧分组结果不能覆盖新分组的列表。
      if (disposed || requestId !== loadSeq) return
      commands.value = allCommands
        .filter((cmd) => cmd.groupId === groupId)
        .sort((a, b) => (a.seqNum ?? 999) - (b.seqNum ?? 999))

      // 尝试恢复上次选中的命令（按协议类型）
      try {
        const appSettings = await storage.getAppSettings()
        if (disposed || requestId !== loadSeq) return
        const savedCmdId = getProtocolValue(appSettings, CURRENT_COMMAND_ID_KEY, connectionType())
        if (savedCmdId != null) {
          const found = commands.value.find((cmd) => cmd.id === savedCmdId)
          if (found) currentRow.value = found
        }
      } catch {
        // 忽略设置读取失败；命令列表仍可正常使用。
      }

      // 初始化拖拽排序（等待 DOM 更新）
      await waitNextTick()
      if (disposed || requestId !== loadSeq) return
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

  const tableRowClassName = ({ rowIndex }: { rowIndex: number }) => {
    return rowIndex % 2 === 1 ? 'stripe-row' : ''
  }

  const handleRowClick = (row: PresetCommand) => {
    currentRow.value = row
    saveCurrentCommandId()
  }

  const updateCommand = async (row: PresetCommand) => {
    try {
      await storage.updatePresetCommand({ ...row })
      // 通知其他组件刷新命令列表
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      console.error('Failed to update command:', error)
    }
  }

  const changeOption = (row: PresetCommand, key: CommandOptionKey, event: Event) => {
    row[key] = (event.target as HTMLInputElement).checked
    row.hexMode ??= false
    if (key === 'hexMode') row.appendNewline = !row.hexMode
    if (!row.hexMode) row.appendCrc = false
    void updateCommand(row)
  }

  const addCommand = async () => {
    if (!selectedGroupId.value) return

    try {
      const seqNum = commands.value.length + 1
      const newCommand = await storage.addPresetCommand({
        name: '',
        command: '',
        hexMode: false,
        appendNewline: true,
        appendCrc: false,
        delay: 0,
        seqNum: seqNum,
        groupId: selectedGroupId.value
      })
      // 立即刷新表格，获取数据库中的真实数据
      await loadCommands()
      if (newCommand?.id != null) await scrollToCommand(newCommand.id)
      // 通知其他组件刷新命令列表
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      console.error('Failed to add command:', error)
    }
  }

  const insertCommandAbove = async () => {
    if (!currentRow.value || !selectedGroupId.value) return

    try {
      const insertSeq = currentRow.value.seqNum

      // 把被插入位置及之后的命令序号+1
      for (const cmd of commands.value) {
        if ((cmd.seqNum ?? 999) >= insertSeq) {
          await storage.updatePresetCommand({ ...cmd, seqNum: (cmd.seqNum ?? 999) + 1 })
        }
      }

      const newCommand = await storage.addPresetCommand({
        name: '',
        command: '',
        hexMode: false,
        appendNewline: true,
        appendCrc: false,
        delay: 0,
        seqNum: insertSeq,
        groupId: selectedGroupId.value
      })

      // 重新加载命令列表
      await loadCommands()
      if (newCommand?.id != null) await scrollToCommand(newCommand.id)
      // 通知其他组件刷新命令列表
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      console.error('Failed to insert command:', error)
    }
  }

  const deleteCommand = async (command: PresetCommand) => {
    try {
      await confirm(t('commandEditor.confirmDeleteCommand', { name: command.name }), t('common.warning'), {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        cancelButtonClass: 'el-button--danger'
      })
      await storage.deletePresetCommand(command.id)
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

  const dispose = () => {
    disposed = true
    loadSeq++
  }

  return {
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
