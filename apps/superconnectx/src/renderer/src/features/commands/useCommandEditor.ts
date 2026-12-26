/**
 * 命令编辑器编排层：组合分组、命令行、拖拽排序与事件总线/激活态同步。
 * 组件本身只负责注入存储、读取 i18n 与绑定模板，纯逻辑可在 Node 单测中直接驱动。
 */
import { ref, watch } from 'vue'
import { useCommandGroups } from './useCommandGroups'
import { useCommandRows } from './useCommandRows'
import { useCommandSortable } from './useCommandSortable'
import type {
  CommandConfirm,
  CommandEditorMessages,
  CommandEditorTranslate,
  CommandEmit,
  CommandEventBus,
  CommandStorage,
  CommandTableRef
} from './commandEditorTypes'
import type { CommandSortableFactory } from './useCommandSortable'

export interface UseCommandEditorOptions {
  connectionType: () => string
  isActive: () => boolean
  storage: CommandStorage
  t: CommandEditorTranslate
  message: CommandEditorMessages
  confirm: CommandConfirm
  eventBus: CommandEventBus
  getTableContainer: () => HTMLElement | null
  getTableRef: () => CommandTableRef | null
  nextTick?: () => Promise<void>
  SortableImpl?: CommandSortableFactory
}

export function useCommandEditor(options: UseCommandEditorOptions) {
  const { storage, t, message, confirm, eventBus } = options
  const emit: CommandEmit = (event, ...args) => eventBus.emit(event, ...args)

  const selectedGroupId = ref<number | null>(null)

  // rows 的回调在 loadCommands 末尾才执行；此时 sortable 已完成初始化。
  const rowsController = useCommandRows({
    storage,
    t,
    message,
    confirm,
    emit,
    connectionType: options.connectionType,
    selectedGroupId,
    getTableContainer: options.getTableContainer,
    getTableRef: options.getTableRef,
    nextTick: options.nextTick,
    initSortable: () => sortable.initSortable()
  })
  const sortable = useCommandSortable({
    commands: rowsController.commands,
    storage,
    emit,
    connectionType: options.connectionType,
    getTableContainer: options.getTableContainer,
    reloadCommands: rowsController.loadCommands,
    saveOrder: storage.replaceGroupCommands ? rowsController.saveOrder : undefined,
    SortableImpl: options.SortableImpl
  })
  const groupsController = useCommandGroups({
    storage,
    t,
    message,
    confirm,
    emit,
    connectionType: options.connectionType,
    selectedGroupId,
    loadCommands: rowsController.loadCommands,
    clearCommands: rowsController.clearCommands
  })

  const { dispose: disposeGroups, ...groups } = groupsController
  const { dispose: disposeRows, ...rows } = rowsController

  // 组件自身保存后也会 emit，同一来源需忽略；其他页面或协议的变更才重新加载。
  const handlePresetCommandsChanged = (kind?: string, source?: HTMLElement | null) => {
    if (source && source === options.getTableContainer()) return
    if (!kind || kind === options.connectionType()) void rowsController.loadCommands()
  }

  // 仅在激活时刷新；由 dispose 停止监听，避免卸载后激活态变化仍触发加载。
  const stopActiveWatch = watch(
    () => options.isActive(),
    (isActive) => {
      if (isActive) void rowsController.loadCommands()
    }
  )

  const mount = () => {
    void groupsController.loadGroups()
    eventBus.on('presetCommandsChanged', handlePresetCommandsChanged)
  }

  const dispose = () => {
    eventBus.off('presetCommandsChanged', handlePresetCommandsChanged)
    // 无组件 effect scope 时需手动停止 watch，并让晚到的加载/拖拽结果失效。
    stopActiveWatch()
    sortable.dispose()
    disposeRows()
    disposeGroups()
  }

  return {
    ...groups,
    ...rows,
    mount,
    dispose
  }
}
