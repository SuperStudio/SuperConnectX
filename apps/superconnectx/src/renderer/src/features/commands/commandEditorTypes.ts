/**
 * 命令编辑器共享类型与最小依赖接口。
 * 组件通过可选依赖注入这些接口，单元测试无需挂载 Vue 组件或 Tauri 运行时。
 */

export interface CommandGroup {
  groupId: number
  name: string
  connectionType: string
}

export interface PresetCommand {
  id: number
  groupId: number
  name: string
  command: string
  delay: number
  seqNum: number
  hexMode?: boolean
  appendNewline?: boolean
  appendCrc?: boolean
}

/** 新建命令时由存储层分配 id，其余字段与既有命令一致。 */
export type PresetCommandInput = Omit<PresetCommand, 'id'>

export type CommandOptionKey = 'hexMode' | 'appendNewline' | 'appendCrc'

/** 只声明命令编辑器实际使用的存储能力，便于注入假实现。 */
export interface CommandStorage {
  getCommandGroups(): Promise<CommandGroup[]>
  addCommandGroup(group: { name: string; connectionType: string }): Promise<unknown>
  updateCommandGroup(group: CommandGroup): Promise<unknown>
  deleteCommandGroup(groupId: number): Promise<unknown>
  getPresetCommands(): Promise<PresetCommand[]>
  replaceGroupCommands?(groupId: number, expected: PresetCommand[], rows: PresetCommand[]): Promise<PresetCommand[]>
  addPresetCommand(command: PresetCommandInput): Promise<PresetCommand | null | undefined>
  updatePresetCommand(command: PresetCommand): Promise<unknown>
  deletePresetCommand(id: number): Promise<unknown>
  getAppSettings(): Promise<Record<string, unknown> | null | undefined>
  saveAppSettings(settings: Record<string, unknown>): Promise<unknown>
}

export type PresetCommandsChangedHandler = (kind?: string, source?: HTMLElement | null) => void

export type CommandEmit = (event: string, ...args: unknown[]) => void

export interface CommandEventBus {
  on(event: string, handler: PresetCommandsChangedHandler): void
  off(event: string, handler: PresetCommandsChangedHandler): void
  emit: CommandEmit
}

export type CommandEditorTranslate = (key: string, params?: Record<string, unknown>) => string

export interface CommandConfirmOptions {
  confirmButtonText: string
  cancelButtonText: string
  type: 'warning'
  cancelButtonClass: string
}

export type CommandConfirm = (
  message: string,
  title: string,
  options: CommandConfirmOptions
) => Promise<unknown>

export interface CommandEditorMessages {
  warning(message: string): void
  error(message: string): void
}

export interface CommandTableRef {
  setCurrentRow: (row?: PresetCommand) => void
}
