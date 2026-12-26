/**
 * 命令表格拖拽排序：SortableJS 实例生命周期与排序结果持久化。
 */
import { ref, type Ref } from 'vue'
import Sortable from 'sortablejs'
import { createSerialQueue } from '../../../../shared/async'
import type { CommandEmit, CommandStorage, PresetCommand } from './commandEditorTypes'

export interface CommandSortableEvent {
  item?: HTMLElement
  from?: HTMLElement
  oldIndex?: number
  newIndex?: number
}

export interface CommandSortableOptions {
  handle: string
  animation: number
  easing: string
  ghostClass: string
  dragClass: string
  onEnd: (event: CommandSortableEvent) => void | Promise<void>
}

export interface CommandSortableHandle {
  destroy(): void
}

export interface CommandSortableFactory {
  create(element: HTMLElement, options: CommandSortableOptions): CommandSortableHandle
}

export interface UseCommandSortableOptions {
  commands: Ref<PresetCommand[]>
  storage: CommandStorage
  emit: CommandEmit
  connectionType: () => string
  getTableContainer: () => HTMLElement | null
  /** 持久化失败后按存储回读，使界面回退到已落库顺序。 */
  reloadCommands?: () => Promise<void>
  saveOrder?: (rows: PresetCommand[]) => Promise<void>
  /** 单测注入假 Sortable；运行时使用真实 sortablejs。 */
  SortableImpl?: CommandSortableFactory
}

/** 计算拖拽后的新顺序；索引缺失、相等或越界视为无效拖拽，交由调用方忽略。 */
export function reorderCommandList<T>(
  list: readonly T[],
  oldIndex: number | undefined,
  newIndex: number | undefined
): T[] | null {
  if (oldIndex === undefined || newIndex === undefined || oldIndex === newIndex) return null
  if (!Number.isInteger(oldIndex) || !Number.isInteger(newIndex)) return null
  if (oldIndex < 0 || oldIndex >= list.length || newIndex < 0 || newIndex >= list.length) return null
  const next = list.slice()
  const [movedItem] = next.splice(oldIndex, 1)
  next.splice(newIndex, 0, movedItem)
  return next
}

export function useCommandSortable(options: UseCommandSortableOptions) {
  const { commands, storage, emit, connectionType, getTableContainer, reloadCommands } = options
  const SortableImpl = options.SortableImpl ?? (Sortable as unknown as CommandSortableFactory)

  const sortableInstance = ref<CommandSortableHandle | null>(null)
  let disposed = false
  // 多次拖拽可能重叠；仅最后一次拖拽结果的持久化和回写允许生效。
  let reorderSeq = 0
  const writes = createSerialQueue()

  const handleDragEnd = async (event: CommandSortableEvent): Promise<void> => {
    if (disposed) return
    const source = commands.value
    const list = reorderCommandList(source, event.oldIndex, event.newIndex)
    if (!list) return

    // Sortable 已移动真实节点，先复位再交给 Vue 按 row-key 更新，避免二次移动。
    if (event.item && event.from && event.oldIndex !== undefined) {
      event.item.remove()
      event.from.insertBefore(event.item, event.from.children[event.oldIndex] ?? null)
    }
    if (options.saveOrder) return options.saveOrder(list)
    // 重新分配 seqNum
    const updates = list.map((cmd, index) => ({ ...cmd, seqNum: index + 1 }))
    const requestId = ++reorderSeq
    // 切组和重载会替换整张列表。旧组的排序仍要写完，但成功回写和失败回读都不能动新表。
    const replace = storage.replaceGroupCommands
    // 独立使用控制器时也要先反映拖动结果，让后续手势以屏幕上的顺序为准。
    if (replace) commands.value = updates
    const displayed = replace ? commands.value : source
    const isCurrent = () => !disposed && requestId === reorderSeq && commands.value === displayed
    try {
      if (replace) {
        const expected = source.map(row => ({ ...row }))
        await writes.run(() => replace(updates[0].groupId, expected, updates))
      } else {
        for (const update of updates) await storage.updatePresetCommand(update)
      }
      if (!isCurrent()) return
      commands.value = updates
      emit('presetCommandsChanged', connectionType(), getTableContainer())
    } catch (error) {
      console.error('Failed to reorder commands:', error)
      if (!isCurrent()) return
      // 旧存储可能已写入部分序号，新存储也可能检测到外部更新；均以回读为准。
      if (replace) commands.value = source
      try {
        await reloadCommands?.()
      } catch (reloadError) {
        console.error('Failed to reload commands after reorder failure:', reloadError)
      }
    }
  }

  const initSortable = () => {
    // 卸载后才完成的异步加载不得再创建实例。
    if (disposed) return
    const tableEl = getTableContainer()?.querySelector<HTMLElement>('.el-table__body-wrapper tbody')
    if (!tableEl) return

    // 销毁旧实例
    if (sortableInstance.value) {
      sortableInstance.value.destroy()
    }

    sortableInstance.value = SortableImpl.create(tableEl, {
      handle: '.drag-handle',
      animation: 200,
      easing: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
      ghostClass: 'sortable-ghost',
      dragClass: 'sortable-drag',
      onEnd: (event) => handleDragEnd(event)
    })
  }

  const dispose = () => {
    disposed = true
    reorderSeq++
    if (sortableInstance.value) {
      sortableInstance.value.destroy()
      sortableInstance.value = null
    }
  }

  return {
    sortableInstance,
    initSortable,
    handleDragEnd,
    dispose
  }
}
