/**
 * 命令编辑器拆分模块单测（Node 环境，不依赖 jsdom / @vue/test-utils）。
 * 覆盖设置兼容、分组搜索与恢复、核准入取消/失败、命令 CRUD、拖拽边界与失败回退、
 * 事件总线同步、激活刷新、卸载清理及异步晚到结果。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import {
  CURRENT_COMMAND_ID_KEY,
  SELECTED_GROUP_ID_KEY,
  getProtocolValue,
  saveProtocolValue
} from '../../apps/superconnectx/src/renderer/src/features/commands/commandEditorSettings'
import { useCommandGroups } from '../../apps/superconnectx/src/renderer/src/features/commands/useCommandGroups'
import { useCommandRows } from '../../apps/superconnectx/src/renderer/src/features/commands/useCommandRows'
import {
  reorderCommandList,
  useCommandSortable,
  type CommandSortableOptions
} from '../../apps/superconnectx/src/renderer/src/features/commands/useCommandSortable'
import { useCommandEditor } from '../../apps/superconnectx/src/renderer/src/features/commands/useCommandEditor'
import type {
  CommandConfirm,
  CommandEditorMessages,
  CommandEventBus,
  CommandGroup,
  CommandStorage,
  PresetCommand,
  PresetCommandsChangedHandler
} from '../../apps/superconnectx/src/renderer/src/features/commands/commandEditorTypes'

afterEach(() => {
  vi.restoreAllMocks()
})

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await nextTick()
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface StorageSeed {
  groups?: CommandGroup[]
  commands?: PresetCommand[]
  settings?: Record<string, unknown>
  nextGroupId?: number
  nextCommandId?: number
}

function createFakeStorage(seed: StorageSeed = {}) {
  const state = {
    groups: (seed.groups ?? []).map((group) => ({ ...group })),
    commands: (seed.commands ?? []).map((command) => ({ ...command })),
    settings: { ...(seed.settings ?? {}) },
    nextGroupId: seed.nextGroupId ?? 100,
    nextCommandId: seed.nextCommandId ?? 1000
  }

  const getCommandGroups = vi.fn(async (): Promise<CommandGroup[]> =>
    state.groups.map((group) => ({ ...group }))
  )
  const addCommandGroup = vi.fn(async (group: { name: string; connectionType: string }) => {
    const created: CommandGroup = { groupId: state.nextGroupId++, ...group }
    state.groups.push(created)
    return { ...created }
  })
  const updateCommandGroup = vi.fn(async (group: CommandGroup) => {
    const index = state.groups.findIndex((item) => item.groupId === group.groupId)
    if (index < 0) return ''
    state.groups[index] = { ...group }
    return { ...group }
  })
  const deleteCommandGroup = vi.fn(async (groupId: number) => {
    state.groups = state.groups.filter((group) => group.groupId !== groupId)
    state.commands = state.commands.filter((command) => command.groupId !== groupId)
  })
  const getPresetCommands = vi.fn(async (): Promise<PresetCommand[]> =>
    state.commands.map((command) => ({ ...command }))
  )
  const addPresetCommand = vi.fn(async (command: Omit<PresetCommand, 'id'>) => {
    const created: PresetCommand = { id: state.nextCommandId++, ...command }
    state.commands.push(created)
    return { ...created }
  })
  const updatePresetCommand = vi.fn(async (command: PresetCommand) => {
    const index = state.commands.findIndex((item) => item.id === command.id)
    if (index < 0) return ''
    state.commands[index] = { ...command }
    return { ...command }
  })
  const deletePresetCommand = vi.fn(async (id: number) => {
    state.commands = state.commands.filter((command) => command.id !== id)
    return true
  })
  const getAppSettings = vi.fn(async (): Promise<Record<string, unknown>> => ({
    ...state.settings
  }))
  const saveAppSettings = vi.fn(async (settings: Record<string, unknown>) => {
    state.settings = settings
    return true
  })

  const storage: CommandStorage = {
    getCommandGroups,
    addCommandGroup,
    updateCommandGroup,
    deleteCommandGroup,
    getPresetCommands,
    addPresetCommand,
    updatePresetCommand,
    deletePresetCommand,
    getAppSettings,
    saveAppSettings
  }

  return {
    state,
    storage,
    mocks: {
      getCommandGroups,
      addCommandGroup,
      updateCommandGroup,
      deleteCommandGroup,
      getPresetCommands,
      addPresetCommand,
      updatePresetCommand,
      deletePresetCommand,
      getAppSettings,
      saveAppSettings
    }
  }
}

function createFakeEventBus() {
  const handlers = new Map<string, Set<PresetCommandsChangedHandler>>()
  const emitted: Array<{ event: string; args: unknown[] }> = []
  const on = vi.fn((event: string, handler: PresetCommandsChangedHandler) => {
    let set = handlers.get(event)
    if (!set) {
      set = new Set()
      handlers.set(event, set)
    }
    set.add(handler)
  })
  const off = vi.fn((event: string, handler: PresetCommandsChangedHandler) => {
    handlers.get(event)?.delete(handler)
  })
  const emit = vi.fn((event: string, ...args: unknown[]) => {
    emitted.push({ event, args })
    handlers.get(event)?.forEach((handler) => {
      handler(args[0] as string | undefined, args[1] as HTMLElement | null | undefined)
    })
  })
  const bus: CommandEventBus = { on, off, emit }
  return { bus, on, off, emit, emitted, handlers }
}

function createMessages(): CommandEditorMessages & {
  warning: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
} {
  return { warning: vi.fn(), error: vi.fn() }
}

function createConfirm() {
  return vi.fn<CommandConfirm>(async () => undefined)
}

function createSortableFactory() {
  const instances: Array<{ destroy: ReturnType<typeof vi.fn> }> = []
  const callOptions: CommandSortableOptions[] = []
  const elements: HTMLElement[] = []
  const create = vi.fn((element: HTMLElement, options: CommandSortableOptions) => {
    elements.push(element)
    callOptions.push(options)
    const instance = { destroy: vi.fn() }
    instances.push(instance)
    return instance
  })
  return { factory: { create }, create, instances, callOptions, elements }
}

function checkboxEvent(checked: boolean): Event {
  return { target: { checked } } as unknown as Event
}

const group1: CommandGroup = { groupId: 1, name: 'G1', connectionType: 'telnet' }
const group2: CommandGroup = { groupId: 2, name: 'G2', connectionType: 'telnet' }
const groupSsh: CommandGroup = { groupId: 3, name: 'S1', connectionType: 'ssh' }

function setupGroups(seed: StorageSeed = {}) {
  const protocol = ref('telnet')
  const { state, storage, mocks } = createFakeStorage(seed)
  const selectedGroupId = ref<number | null>(null)
  const loadCommands = vi.fn(async () => undefined)
  const clearCommands = vi.fn()
  const message = createMessages()
  const confirm = createConfirm()
  const emit = vi.fn()
  const t = vi.fn((key: string) => key)
  const groups = useCommandGroups({
    storage,
    t,
    message,
    confirm,
    emit,
    connectionType: () => protocol.value,
    selectedGroupId,
    loadCommands,
    clearCommands
  })
  return {
    protocol,
    state,
    storage,
    mocks,
    selectedGroupId,
    loadCommands,
    clearCommands,
    message,
    confirm,
    emit,
    t,
    groups
  }
}

function setupRows(seed: StorageSeed = {}) {
  const protocol = ref('telnet')
  const { state, storage, mocks } = createFakeStorage(seed)
  const selectedGroupId = ref<number | null>(10)
  const message = { error: vi.fn() }
  const confirm = createConfirm()
  const emit = vi.fn()
  const t = vi.fn((key: string) => key)
  const tableRef = { setCurrentRow: vi.fn() }
  const containerRef: { value: HTMLElement | null } = { value: null }
  const nextTickMock = vi.fn(async () => undefined)
  const initSortable = vi.fn()
  const rows = useCommandRows({
    storage,
    t,
    message,
    confirm,
    emit,
    connectionType: () => protocol.value,
    selectedGroupId,
    getTableContainer: () => containerRef.value,
    getTableRef: () => tableRef,
    nextTick: nextTickMock,
    initSortable
  })
  return {
    protocol,
    state,
    storage,
    mocks,
    selectedGroupId,
    message,
    confirm,
    emit,
    t,
    tableRef,
    containerRef,
    nextTickMock,
    initSortable,
    rows
  }
}

const baseCommands: PresetCommand[] = [
  { id: 1, groupId: 10, name: 'A', command: 'AT+1', delay: 10, seqNum: 2 },
  { id: 2, groupId: 10, name: 'B', command: 'AT+2', delay: 20, seqNum: 1 },
  { id: 3, groupId: 20, name: 'C', command: 'AT+3', delay: 30, seqNum: 1, hexMode: true }
]

describe('commandEditorSettings 按协议偏好', () => {
  it('读取新格式 map、旧格式数字并忽略无效结构', () => {
    expect(getProtocolValue(null, 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue('x', 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue({}, 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue({ k: { telnet: 3, ssh: null } }, 'k', 'telnet')).toBe(3)
    expect(getProtocolValue({ k: { telnet: 0 } }, 'k', 'telnet')).toBe(0)
    expect(getProtocolValue({ k: { telnet: null } }, 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue({ k: { ssh: 2 } }, 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue({ k: 7 }, 'k', 'telnet')).toBe(7)
    expect(getProtocolValue({ k: 0 }, 'k', 'ssh')).toBe(0)
    expect(getProtocolValue({ k: [1, 2] }, 'k', 'telnet')).toBeUndefined()
    expect(getProtocolValue({ k: '3' }, 'k', 'telnet')).toBeUndefined()
  })

  it('保存时合并当前协议，不丢失其他协议和其他设置项', async () => {
    const { storage, mocks, state } = createFakeStorage({
      settings: {
        other: 'keep',
        [SELECTED_GROUP_ID_KEY]: { telnet: 3, ssh: null } as Record<string, unknown>
      }
    })
    await saveProtocolValue(storage, SELECTED_GROUP_ID_KEY, 'ssh', 5)
    expect(state.settings).toEqual({
      other: 'keep',
      [SELECTED_GROUP_ID_KEY]: { telnet: 3, ssh: 5 }
    })
    expect(mocks.getAppSettings).toHaveBeenCalledTimes(1)
    expect(mocks.saveAppSettings).toHaveBeenCalledTimes(1)
  })

  it('两栏并发保存分组和选中行不会互相覆盖，写入失败后仍可继续保存', async () => {
    const { storage, mocks, state } = createFakeStorage()
    const pending = deferred<boolean>()
    mocks.saveAppSettings.mockImplementationOnce(async (settings) => {
      await pending.promise
      state.settings = settings
      return true
    })
    const writes = [
      saveProtocolValue(storage, SELECTED_GROUP_ID_KEY, 'ssh', 3),
      saveProtocolValue(storage, SELECTED_GROUP_ID_KEY, 'tcp', 4),
      saveProtocolValue(storage, CURRENT_COMMAND_ID_KEY, 'tcp', 9)
    ]
    await flushPromises()
    pending.resolve(true)
    await Promise.all(writes)
    expect(state.settings).toEqual({
      [SELECTED_GROUP_ID_KEY]: { ssh: 3, tcp: 4 },
      [CURRENT_COMMAND_ID_KEY]: { tcp: 9 }
    })
    mocks.saveAppSettings.mockRejectedValueOnce(new Error('write'))
    await Promise.all([
      saveProtocolValue(storage, SELECTED_GROUP_ID_KEY, 'ssh', 17),
      saveProtocolValue(storage, SELECTED_GROUP_ID_KEY, 'tcp', 8)
    ])
    expect(state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ ssh: 3, tcp: 8 })
  })

  it('旧格式数字或数组以及空设置都会转换为按协议 map', async () => {
    const legacy = createFakeStorage({ settings: { [SELECTED_GROUP_ID_KEY]: 9 } })
    await saveProtocolValue(legacy.storage, SELECTED_GROUP_ID_KEY, 'telnet', null)
    expect(legacy.state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ telnet: null })

    const arrayValue = createFakeStorage({ settings: { [SELECTED_GROUP_ID_KEY]: [1] } })
    await saveProtocolValue(arrayValue.storage, SELECTED_GROUP_ID_KEY, 'ssh', 4)
    expect(arrayValue.state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ ssh: 4 })

    const empty = createFakeStorage()
    await saveProtocolValue(empty.storage, SELECTED_GROUP_ID_KEY, 'com', 1)
    expect(empty.state.settings).toEqual({ [SELECTED_GROUP_ID_KEY]: { com: 1 } })
  })

  it('读写设置失败被吞掉，不影响编辑主流程', async () => {
    const readFail = createFakeStorage()
    readFail.mocks.getAppSettings.mockRejectedValueOnce(new Error('read'))
    await expect(
      saveProtocolValue(readFail.storage, SELECTED_GROUP_ID_KEY, 'telnet', 1)
    ).resolves.toBeUndefined()
    expect(readFail.mocks.saveAppSettings).not.toHaveBeenCalled()

    const writeFail = createFakeStorage()
    writeFail.mocks.saveAppSettings.mockRejectedValueOnce(new Error('write'))
    await expect(
      saveProtocolValue(writeFail.storage, SELECTED_GROUP_ID_KEY, 'telnet', 1)
    ).resolves.toBeUndefined()
  })
})

describe('useCommandGroups 分组管理与对话框', () => {
  it('按连接类型和搜索词过滤分组', () => {
    const setup = setupGroups({ groups: [group1, group2, groupSsh] })
    setup.groups.groups.value = [group1, group2, groupSsh]
    expect(setup.groups.filteredGroups.value.map((g) => g.groupId)).toEqual([1, 2])
    setup.groups.searchKeyword.value = 'g2'
    expect(setup.groups.filteredGroups.value.map((g) => g.groupId)).toEqual([2])
    setup.groups.searchKeyword.value = 'S1'
    expect(setup.groups.filteredGroups.value).toEqual([])
    setup.protocol.value = 'ssh'
    expect(setup.groups.filteredGroups.value.map((g) => g.groupId)).toEqual([3])
  })

  it('加载分组时恢复当前协议已保存的选中项', async () => {
    const setup = setupGroups({
      groups: [group1, group2, groupSsh],
      settings: { [SELECTED_GROUP_ID_KEY]: { telnet: 2, ssh: 3 } }
    })
    await setup.groups.loadGroups()
    await flushPromises()
    expect(setup.groups.groups.value.map((g) => g.groupId)).toEqual([1, 2, 3])
    expect(setup.selectedGroupId.value).toBe(2)
    expect(setup.loadCommands).toHaveBeenCalledTimes(1)
    expect(setup.mocks.saveAppSettings).not.toHaveBeenCalled()
  })

  it('导入后保留当前分组和搜索词，已选分组被筛掉时仍刷新其命令', async () => {
    const setup = setupGroups({
      groups: [group1, group2],
      settings: { [SELECTED_GROUP_ID_KEY]: { telnet: 1 } }
    })
    setup.selectedGroupId.value = 2
    setup.groups.searchKeyword.value = 'G1'
    await setup.groups.loadGroups()
    expect(setup.groups.filteredGroups.value).toEqual([group1])
    expect(setup.selectedGroupId.value).toBe(2)
    expect(setup.loadCommands).toHaveBeenCalledOnce()
    expect(setup.mocks.saveAppSettings).not.toHaveBeenCalled()
  })

  it('保存项无效或读设置失败时选中首项并保存', async () => {
    const setup = setupGroups({
      groups: [group1, group2, groupSsh],
      settings: { other: 1, [SELECTED_GROUP_ID_KEY]: { telnet: 99, ssh: 3 } }
    })
    await setup.groups.loadGroups()
    await flushPromises()
    expect(setup.selectedGroupId.value).toBe(1)
    expect(setup.loadCommands).toHaveBeenCalledTimes(1)
    expect(setup.state.settings).toEqual({
      other: 1,
      [SELECTED_GROUP_ID_KEY]: { telnet: 1, ssh: 3 }
    })

    const readFail = setupGroups({ groups: [group1, group2] })
    readFail.mocks.getAppSettings.mockRejectedValueOnce(new Error('settings'))
    await readFail.groups.loadGroups()
    await flushPromises()
    expect(readFail.selectedGroupId.value).toBe(1)
    expect(readFail.loadCommands).toHaveBeenCalledTimes(1)
  })

  it('无当前协议分组时不选中且不加载命令', async () => {
    const setup = setupGroups({ groups: [groupSsh] })
    await setup.groups.loadGroups()
    await flushPromises()
    expect(setup.selectedGroupId.value).toBeNull()
    expect(setup.loadCommands).not.toHaveBeenCalled()
  })

  it('加载分组失败记录错误并保持空列表', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const setup = setupGroups({ groups: [group1] })
    setup.mocks.getCommandGroups.mockRejectedValueOnce(new Error('db'))
    await setup.groups.loadGroups()
    expect(errorSpy).toHaveBeenCalledWith('Failed to load groups:', expect.any(Error))
    expect(setup.groups.groups.value).toEqual([])
    expect(setup.selectedGroupId.value).toBeNull()
  })

  it('卸载或新加载开始后丢弃晚到的分组结果', async () => {
    const first = deferred<CommandGroup[]>()
    const second = deferred<CommandGroup[]>()
    const setup = setupGroups()
    setup.mocks.getCommandGroups
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const p1 = setup.groups.loadGroups()
    const p2 = setup.groups.loadGroups()
    second.resolve([group2])
    await p2
    await flushPromises()
    expect(setup.groups.groups.value).toEqual([group2])

    first.resolve([group1])
    await p1
    await flushPromises()
    expect(setup.groups.groups.value).toEqual([group2])
    expect(setup.selectedGroupId.value).toBe(2)
    expect(setup.loadCommands).toHaveBeenCalledTimes(1)
    expect(setup.state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ telnet: 2 })
  })

  it('dispose 后晚到分组不再写入状态', async () => {
    const pending = deferred<CommandGroup[]>()
    const setup = setupGroups()
    setup.mocks.getCommandGroups.mockImplementationOnce(() => pending.promise)
    const load = setup.groups.loadGroups()
    setup.groups.dispose()
    pending.resolve([group1])
    await load
    await flushPromises()
    expect(setup.groups.groups.value).toEqual([])
    expect(setup.loadCommands).not.toHaveBeenCalled()
  })

  it('选择分组会加载命令并异步保存按协议选区', async () => {
    const setup = setupGroups({
      groups: [group1, group2],
      settings: { [SELECTED_GROUP_ID_KEY]: { ssh: 3 } }
    })
    setup.groups.selectGroup(2)
    expect(setup.selectedGroupId.value).toBe(2)
    expect(setup.loadCommands).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(setup.state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ ssh: 3, telnet: 2 })
  })

  it('打开、编辑、重置分组表单并校验空名称', async () => {
    const setup = setupGroups({ groups: [group2] })
    setup.protocol.value = 'ssh'
    setup.groups.openGroupDialog()
    expect(setup.groups.showGroupDialog.value).toBe(true)
    expect(setup.groups.isEditingGroup.value).toBe(false)
    expect(setup.groups.groupForm).toEqual({ name: '', connectionType: 'ssh' })

    setup.groups.editGroup({ groupId: 8, name: 'Old', connectionType: 'telnet' })
    expect(setup.groups.isEditingGroup.value).toBe(true)
    expect(setup.groups.editingGroupId.value).toBe(8)
    expect(setup.groups.groupForm).toEqual({ name: 'Old', connectionType: 'telnet' })

    setup.groups.groupForm.name = ''
    await setup.groups.saveGroup()
    expect(setup.message.warning).toHaveBeenCalledWith('commandEditor.pleaseFillGroupName')
    expect(setup.mocks.addCommandGroup).not.toHaveBeenCalled()
    expect(setup.mocks.updateCommandGroup).not.toHaveBeenCalled()
  })

  it('新建分组成功后关闭重置、重载并广播，失败时保留弹窗并提示', async () => {
    const setup = setupGroups({ groups: [group1] })
    setup.groups.openGroupDialog()
    setup.groups.groupForm.name = 'New Group'
    await setup.groups.saveGroup()
    await flushPromises()
    expect(setup.mocks.addCommandGroup).toHaveBeenCalledWith({
      name: 'New Group',
      connectionType: 'telnet'
    })
    expect(setup.groups.showGroupDialog.value).toBe(false)
    expect(setup.groups.groupForm.name).toBe('')
    expect(setup.groups.groups.value.map((g) => g.name)).toContain('New Group')
    expect(setup.emit).toHaveBeenCalledWith('commandGroupsChanged', 'telnet')

    const fail = setupGroups({ groups: [group1] })
    fail.mocks.addCommandGroup.mockRejectedValueOnce(new Error('db'))
    fail.groups.openGroupDialog()
    fail.groups.groupForm.name = 'Bad'
    await fail.groups.saveGroup()
    expect(fail.message.error).toHaveBeenCalledWith('commandEditor.groupSaveFailed')
    expect(fail.groups.showGroupDialog.value).toBe(true)
    expect(fail.groups.groupForm.name).toBe('Bad')
    expect(fail.emit).not.toHaveBeenCalled()
  })

  it('编辑分组保存时调用更新而非新增', async () => {
    const setup = setupGroups({ groups: [group1, group2] })
    setup.groups.editGroup(group2)
    setup.groups.groupForm.name = 'Renamed'
    await setup.groups.saveGroup()
    await flushPromises()
    expect(setup.mocks.updateCommandGroup).toHaveBeenCalledWith({
      groupId: 2,
      name: 'Renamed',
      connectionType: 'telnet'
    })
    expect(setup.mocks.addCommandGroup).not.toHaveBeenCalled()
    expect(setup.emit).toHaveBeenCalledWith('commandGroupsChanged', 'telnet')
  })

  it('删除分组确认取消或失败时不删除，并区分取消与真实错误', async () => {
    const setup = setupGroups({ groups: [group1, group2] })
    setup.selectedGroupId.value = 1

    setup.confirm.mockRejectedValueOnce('cancel')
    await setup.groups.deleteGroup(group1)
    expect(setup.mocks.deleteCommandGroup).not.toHaveBeenCalled()
    expect(setup.message.error).not.toHaveBeenCalled()
    expect(setup.clearCommands).not.toHaveBeenCalled()
    expect(setup.emit).not.toHaveBeenCalled()

    setup.confirm.mockRejectedValueOnce(new Error('confirm failed'))
    await setup.groups.deleteGroup(group1)
    expect(setup.mocks.deleteCommandGroup).not.toHaveBeenCalled()
    expect(setup.message.error).toHaveBeenCalledWith('commandEditor.groupDeleteFailed')

    setup.message.error.mockClear()
    setup.confirm.mockResolvedValueOnce(undefined)
    setup.mocks.deleteCommandGroup.mockRejectedValueOnce(new Error('db'))
    await setup.groups.deleteGroup(group1)
    expect(setup.message.error).toHaveBeenCalledWith('commandEditor.groupDeleteFailed')
    expect(setup.selectedGroupId.value).toBe(1)
    expect(setup.clearCommands).not.toHaveBeenCalled()
    expect(setup.emit).not.toHaveBeenCalled()
  })

  it('删除当前分组清空命令并自动选中下一个分组；删除最后一个分组保持空选区', async () => {
    const setup = setupGroups({ groups: [group1, group2] })
    setup.selectedGroupId.value = 1
    await setup.groups.deleteGroup(group1)
    await flushPromises()
    expect(setup.confirm).toHaveBeenCalledWith('commandEditor.confirmDeleteGroup', 'common.warning', {
      confirmButtonText: 'common.confirm',
      cancelButtonText: 'common.cancel',
      type: 'warning',
      cancelButtonClass: 'el-button--danger'
    })
    expect(setup.mocks.deleteCommandGroup).toHaveBeenCalledWith(1)
    expect(setup.clearCommands).toHaveBeenCalledTimes(1)
    expect(setup.selectedGroupId.value).toBe(2)
    expect(setup.loadCommands).toHaveBeenCalledTimes(1)
    expect(setup.emit).toHaveBeenCalledWith('commandGroupsChanged', 'telnet')

    const last = setupGroups({ groups: [group1, groupSsh] })
    last.selectedGroupId.value = 1
    await last.groups.deleteGroup(group1)
    await flushPromises()
    expect(last.clearCommands).toHaveBeenCalledTimes(1)
    expect(last.selectedGroupId.value).toBeNull()
    expect(last.loadCommands).not.toHaveBeenCalled()
    expect(last.mocks.deleteCommandGroup).toHaveBeenCalledWith(1)
  })
})

describe('整组保存、批量操作与失败恢复', () => {
  async function atomicRows() {
    const setup = setupRows({ commands: baseCommands })
    const write = vi.fn(async (id: number, expected: PresetCommand[], rows: PresetCommand[]) => {
      const saved = setup.state.commands
        .filter((row) => row.groupId === id)
        .sort((a, b) => a.seqNum - b.seqNum)
      expect(saved).toEqual(expected)
      const next = rows
        .map((row) => ({ ...row, id: row.id || setup.state.nextCommandId++ }))
        .sort((a, b) => a.seqNum - b.seqNum)
      setup.state.commands = [...setup.state.commands.filter((row) => row.groupId !== id), ...next]
      return next.map((row) => ({ ...row }))
    })
    setup.storage.replaceGroupCommands = write
    await setup.rows.loadCommands()
    return { ...setup, write }
  }

  it('无变化不写，单次编辑只写一次，失败恢复发送值并可重试', async () => {
    const { rows, write, emit } = await atomicRows()
    await rows.updateCommand(rows.commands.value[0])
    expect(write).not.toHaveBeenCalled()
    write.mockRejectedValueOnce(Error('只读'))
    rows.commands.value[0].command = 'retry'
    await rows.updateCommand(rows.commands.value[0])
    expect(rows.commands.value[0].command).toBe('AT+2')
    expect(rows.saveStatus.value).toBe('failed')
    expect(emit).not.toHaveBeenCalled()
    await rows.retrySave()
    expect(rows.commands.value[0].command).toBe('retry')
    expect(rows.saveStatus.value).toBe('saved')
    await rows.updateCommand(rows.commands.value[0])
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('连续拖动按最新顺序提交整组，失败不让后续写入覆盖旧数据', async () => {
    const { rows, write, state } = await atomicRows()
    const first = rows.saveOrder([...rows.commands.value].reverse())
    const second = rows.saveOrder([...rows.commands.value].reverse())
    await Promise.all([first, second])
    expect(write).toHaveBeenCalledTimes(2)
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A'])
    expect(state.commands.filter((row) => row.groupId === 10)).toEqual(rows.commands.value)
    write.mockRejectedValueOnce(Error('旧快照'))
    await rows.saveOrder([...rows.commands.value].reverse())
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A'])
    expect(rows.saveStatus.value).toBe('failed')
  })

  it('首笔写入失败取消依赖它的后续提交，重试保留最后一次输入', async () => {
    const { rows, write } = await atomicRows()
    write.mockRejectedValueOnce(Error('只读'))
    const first = rows.saveOrder([...rows.commands.value].reverse())
    rows.commands.value[0].name = 'last'
    const second = rows.updateCommand(rows.commands.value[0])
    await Promise.all([first, second])
    expect(write).toHaveBeenCalledTimes(1)
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A'])
    await rows.retrySave()
    expect(rows.commands.value.map((row) => row.name)).toEqual(['last', 'B'])
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('连续拖动后立即切组，两次已接受的顺序都写回原组，不改新组', async () => {
    const { rows, write, state, selectedGroupId } = await atomicRows()
    const first = rows.saveOrder([...rows.commands.value].reverse())
    const second = rows.saveOrder([...rows.commands.value].reverse())
    selectedGroupId.value = 20
    await rows.loadCommands()
    await Promise.all([first, second])
    expect(write).toHaveBeenCalledTimes(2)
    expect(state.commands.filter((row) => row.groupId === 10).map((row) => row.name)).toEqual([
      'B',
      'A'
    ])
    expect(rows.commands.value.map((row) => row.name)).toEqual(['C'])
    expect(rows.canUndo.value).toBe(false)
  })

  it('旧快照冲突重新显示已落盘内容，禁止盲目重试或撤销覆盖外部更新', async () => {
    const { rows, write, state } = await atomicRows()
    rows.commands.value[0].command = 'old'
    await rows.updateCommand(rows.commands.value[0])
    state.commands.find((row) => row.id === 2)!.command = 'newer'
    write.mockRejectedValueOnce(Error('版本冲突'))
    rows.commands.value[0].command = 'stale'
    await rows.updateCommand(rows.commands.value[0])
    await rows.retrySave()
    expect(write).toHaveBeenCalledTimes(2)
    expect(rows.commands.value[0].command).toBe('newer')
    expect(rows.canUndo.value).toBe(false)
  })

  it('勾选复制保留延迟与选项，取消不删除，批量删除和撤销只改本组', async () => {
    const { rows, write, confirm, selectedGroupId } = await atomicRows()
    rows.selectRows([...rows.commands.value].reverse())
    rows.copyRows()
    await rows.pasteRows()
    expect(rows.commands.value.map((row) => row.delay)).toEqual([20, 10, 20, 10])
    expect(rows.commands.value[2].id).not.toEqual(2)
    rows.selectRows(rows.commands.value.slice(0, 2))
    confirm.mockRejectedValueOnce('cancel')
    await rows.deleteSelected()
    expect(write).toHaveBeenCalledTimes(1)
    await rows.deleteSelected()
    expect(rows.commands.value).toHaveLength(2)
    await rows.undoRows()
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A', 'B', 'A'])
    await rows.undoRows()
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A'])
    rows.handleRowClick(rows.commands.value[1])
    await rows.insertCommandAbove()
    await rows.addCommand()
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', '', 'A', ''])
    await rows.deleteCommand(rows.commands.value[1])
    expect(rows.commands.value.map((row) => row.name)).toEqual(['B', 'A', ''])
    selectedGroupId.value = 20
    await rows.loadCommands()
    expect(rows.canUndo.value).toBe(false)
    expect(rows.commands.value[0].hexMode).toBe(true)
  })

  it('等待写盘期间切组，迟到回执不能污染新组选区或撤销记录', async () => {
    const { rows, write, selectedGroupId } = await atomicRows()
    const pending = deferred<PresetCommand[]>()
    write.mockReturnValueOnce(pending.promise)
    const task = rows.addCommand()
    expect(rows.saveStatus.value).toBe('saving')
    selectedGroupId.value = 20
    await rows.loadCommands()
    pending.resolve([])
    await task
    expect(rows.commands.value.map((row) => row.name)).toEqual(['C'])
    expect(rows.canUndo.value).toBe(false)
  })
})

describe('useCommandRows 命令加载、CRUD 与选项', () => {
  it('按分组过滤排序并恢复当前协议选中命令，随后初始化拖拽', async () => {
    const setup = setupRows({
      commands: baseCommands,
      settings: { [CURRENT_COMMAND_ID_KEY]: { telnet: 1 } }
    })
    await setup.rows.loadCommands()
    expect(setup.rows.commands.value.map((c) => c.id)).toEqual([2, 1])
    expect(setup.rows.currentRow.value?.id).toBe(1)
    expect(setup.tableRef.setCurrentRow).toHaveBeenCalledWith(setup.rows.commands.value[1])
    expect(setup.initSortable).toHaveBeenCalledTimes(1)
    expect(setup.nextTickMock).toHaveBeenCalledTimes(1)
  })

  it('未选中分组时清空列表且不访问存储', async () => {
    const setup = setupRows()
    setup.selectedGroupId.value = null
    setup.rows.commands.value = [{ ...baseCommands[0] }]
    setup.rows.currentRow.value = { ...baseCommands[0] }
    await setup.rows.loadCommands()
    expect(setup.rows.commands.value).toEqual([])
    expect(setup.rows.currentRow.value).toBeNull()
    expect(setup.mocks.getPresetCommands).not.toHaveBeenCalled()
    expect(setup.initSortable).not.toHaveBeenCalled()
  })

  it('读取命令或设置失败时记录错误或继续渲染', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failCommands = setupRows({ commands: baseCommands })
    failCommands.mocks.getPresetCommands.mockRejectedValueOnce(new Error('db'))
    await failCommands.rows.loadCommands()
    expect(errorSpy).toHaveBeenCalledWith('Failed to load commands:', expect.any(Error))
    expect(failCommands.rows.commands.value).toEqual([])
    expect(failCommands.initSortable).not.toHaveBeenCalled()

    const failSettings = setupRows({ commands: baseCommands })
    failSettings.mocks.getAppSettings.mockRejectedValueOnce(new Error('settings'))
    await failSettings.rows.loadCommands()
    expect(failSettings.rows.commands.value.map((c) => c.id)).toEqual([2, 1])
    expect(failSettings.rows.currentRow.value).toBeNull()
    expect(failSettings.initSortable).toHaveBeenCalledTimes(1)
  })

  it('切组或删除所选行后立即取消旧选区，不会按旧序号插入新命令', async () => {
    const setup = setupRows({
      commands: baseCommands,
      settings: { [CURRENT_COMMAND_ID_KEY]: { telnet: 1 } }
    })
    await setup.rows.loadCommands()
    setup.selectedGroupId.value = 20
    const load = setup.rows.loadCommands()
    expect(setup.rows.currentRow.value).toBeNull()
    expect(setup.rows.commands.value).toEqual([])
    await load
    expect(setup.rows.currentRow.value).toBeNull()
    await setup.rows.insertCommandAbove()
    expect(setup.mocks.addPresetCommand).not.toHaveBeenCalled()
    const row = setup.rows.commands.value[0]
    setup.rows.handleRowClick(row)
    await setup.rows.deleteCommand(row)
    expect(setup.rows.currentRow.value).toBeNull()
    await setup.rows.insertCommandAbove()
    expect(setup.mocks.updatePresetCommand).not.toHaveBeenCalled()
    expect(setup.mocks.addPresetCommand).not.toHaveBeenCalled()
  })

  it('切分组时晚到的旧命令结果不会覆盖新分组', async () => {
    const first = deferred<PresetCommand[]>()
    const second = deferred<PresetCommand[]>()
    const setup = setupRows()
    setup.mocks.getPresetCommands
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    setup.selectedGroupId.value = 10
    const p1 = setup.rows.loadCommands()
    setup.selectedGroupId.value = 20
    const p2 = setup.rows.loadCommands()

    second.resolve([{ ...baseCommands[2] }])
    await p2
    await flushPromises()
    expect(setup.rows.commands.value.map((c) => c.id)).toEqual([3])
    expect(setup.initSortable).toHaveBeenCalledTimes(1)

    first.resolve(baseCommands)
    await p1
    await flushPromises()
    expect(setup.rows.commands.value.map((c) => c.id)).toEqual([3])
    expect(setup.initSortable).toHaveBeenCalledTimes(1)
  })

  it('清空或 dispose 会使挂起加载失效', async () => {
    const pending = deferred<PresetCommand[]>()
    const setup = setupRows()
    setup.mocks.getPresetCommands.mockImplementationOnce(() => pending.promise)
    const load = setup.rows.loadCommands()
    setup.rows.clearCommands()
    pending.resolve(baseCommands)
    await load
    await flushPromises()
    expect(setup.rows.commands.value).toEqual([])
    expect(setup.initSortable).not.toHaveBeenCalled()
    expect(setup.mocks.getAppSettings).not.toHaveBeenCalled()

    const pendingDispose = deferred<PresetCommand[]>()
    const disposed = setupRows()
    disposed.mocks.getPresetCommands.mockImplementationOnce(() => pendingDispose.promise)
    const loadDisposed = disposed.rows.loadCommands()
    disposed.rows.dispose()
    pendingDispose.resolve(baseCommands)
    await loadDisposed
    await flushPromises()
    expect(disposed.rows.commands.value).toEqual([])
    expect(disposed.initSortable).not.toHaveBeenCalled()
    expect(disposed.mocks.getAppSettings).not.toHaveBeenCalled()
  })

  it('点击行保存当前命令，按协议合并且不影响其他协议', async () => {
    const setup = setupRows({
      commands: baseCommands,
      settings: { [CURRENT_COMMAND_ID_KEY]: { ssh: 2 } }
    })
    setup.protocol.value = 'telnet'
    setup.rows.handleRowClick({ ...baseCommands[0] })
    expect(setup.rows.currentRow.value?.id).toBe(1)
    await flushPromises()
    expect(setup.state.settings[CURRENT_COMMAND_ID_KEY]).toEqual({ ssh: 2, telnet: 1 })
  })

  it('行分隔样式与滚动定位使用原有 DOM 选择器', async () => {
    expect(setupRows().rows.tableRowClassName({ rowIndex: 0 })).toBe('')
    expect(setupRows().rows.tableRowClassName({ rowIndex: 1 })).toBe('stripe-row')

    const setup = setupRows({ commands: baseCommands })
    await setup.rows.loadCommands()
    const scrollContainer = {
      scrollTop: 0,
      getBoundingClientRect: () => ({ top: 100, bottom: 200 })
    }
    const rows = [
      { getBoundingClientRect: () => ({ top: 250, bottom: 270 }) },
      { getBoundingClientRect: () => ({ top: 50, bottom: 70 }) }
    ]
    const querySelector = vi.fn((selector: string) =>
      selector === '.el-table__body-wrapper .el-scrollbar__wrap' ? scrollContainer : null
    )
    const querySelectorAll = vi.fn(() => rows)
    setup.containerRef.value = {
      querySelector,
      querySelectorAll
    } as unknown as HTMLElement

    await setup.rows.scrollToCommand(2)
    expect(querySelector).toHaveBeenCalledWith('.el-table__body-wrapper .el-scrollbar__wrap')
    expect(querySelectorAll).toHaveBeenCalledWith('.el-table__body-wrapper tbody > tr')
    expect(setup.rows.currentRow.value?.id).toBe(2)
    expect(setup.tableRef.setCurrentRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: 2 })
    )
    expect(scrollContainer.scrollTop).toBe(70)

    await setup.rows.scrollToCommand(1)
    expect(scrollContainer.scrollTop).toBe(20)

    setup.tableRef.setCurrentRow.mockClear()
    await setup.rows.scrollToCommand(999)
    expect(setup.tableRef.setCurrentRow).not.toHaveBeenCalled()
  })

  it('更新命令成功广播、失败只记录错误', async () => {
    const setup = setupRows({ commands: baseCommands })
    const container = {} as HTMLElement
    setup.containerRef.value = container
    const row = { ...baseCommands[0], name: 'Changed' }
    await setup.rows.updateCommand(row)
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledWith(row)
    expect(setup.emit).toHaveBeenCalledWith('presetCommandsChanged', 'telnet', container)

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fail = setupRows({ commands: baseCommands })
    fail.mocks.updatePresetCommand.mockRejectedValueOnce(new Error('db'))
    await fail.rows.updateCommand({ ...baseCommands[0] })
    expect(errorSpy).toHaveBeenCalledWith('Failed to update command:', expect.any(Error))
    expect(fail.emit).not.toHaveBeenCalled()
  })

  it('切换 HEX 保留换行，仅文本模式关闭 CRC 并持久化', async () => {
    const setup = setupRows({ commands: baseCommands })
    const row: PresetCommand = {
      id: 10,
      groupId: 10,
      name: 'Opt',
      command: 'AT',
      delay: 0,
      seqNum: 1,
      appendNewline: true,
      appendCrc: false
    }
    setup.rows.changeOption(row, 'hexMode', checkboxEvent(true))
    await flushPromises()
    expect(row).toMatchObject({ hexMode: true, appendNewline: true, appendCrc: false })
    expect(setup.mocks.updatePresetCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ hexMode: true, appendNewline: true })
    )
    setup.rows.changeOption(row, 'appendNewline', checkboxEvent(false))
    await flushPromises()
    setup.rows.changeOption(row, 'appendCrc', checkboxEvent(true))
    await flushPromises()
    expect(row).toMatchObject({ hexMode: true, appendNewline: false, appendCrc: true })

    setup.rows.changeOption(row, 'appendNewline', checkboxEvent(true))
    await flushPromises()
    expect(row).toMatchObject({ hexMode: true, appendNewline: true, appendCrc: true })

    setup.rows.changeOption(row, 'hexMode', checkboxEvent(false))
    await flushPromises()
    expect(row).toMatchObject({ hexMode: false, appendNewline: true, appendCrc: false })
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledTimes(5)
    expect(setup.emit).toHaveBeenCalledTimes(5)
    for (const hexMode of [false, true]) {
      const legacy = { ...row, hexMode, appendNewline: undefined }
      setup.rows.changeOption(legacy, 'hexMode', checkboxEvent(!hexMode))
      await flushPromises()
      // 旧记录没有行尾字段，切换前复选框显示文本开、HEX 关，点击后保持原样。
      expect(legacy.appendNewline).toBe(!hexMode)
      setup.rows.changeOption(legacy, 'hexMode', checkboxEvent(hexMode))
      await flushPromises()
      expect(legacy.appendNewline).toBe(!hexMode)
    }

    const boundary: PresetCommand = {
      id: 11,
      groupId: 10,
      name: 'Opt2',
      command: 'AT2',
      delay: 0,
      seqNum: 2
    }
    setup.rows.changeOption(boundary, 'appendCrc', checkboxEvent(true))
    await flushPromises()
    expect(boundary.hexMode).toBe(false)
    expect(boundary.appendCrc).toBe(false)
  })

  it('添加命令按现有数量追加并在成功后滚动到新行', async () => {
    const setup = setupRows({
      commands: baseCommands,
      settings: { [CURRENT_COMMAND_ID_KEY]: { telnet: 1 } }
    })
    await setup.rows.loadCommands()
    await setup.rows.addCommand()
    await flushPromises()
    expect(setup.mocks.addPresetCommand).toHaveBeenCalledWith({
      name: '',
      command: '',
      hexMode: false,
      appendNewline: true,
      appendCrc: false,
      delay: 0,
      seqNum: 3,
      groupId: 10
    })
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(2)
    expect(setup.rows.currentRow.value?.id).toBe(1000)
    expect(setup.rows.currentRow.value?.seqNum).toBe(3)
    expect(setup.tableRef.setCurrentRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1000 })
    )
    expect(setup.emit).toHaveBeenCalledWith('presetCommandsChanged', 'telnet', null)
    expect(setup.state.settings[CURRENT_COMMAND_ID_KEY]).toEqual({ telnet: 1000 })
  })

  it('添加命令缺少选区不执行，失败时记录错误不广播', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const noGroup = setupRows({ commands: baseCommands })
    noGroup.selectedGroupId.value = null
    await noGroup.rows.addCommand()
    expect(noGroup.mocks.addPresetCommand).not.toHaveBeenCalled()
    expect(noGroup.emit).not.toHaveBeenCalled()

    const fail = setupRows({ commands: baseCommands })
    fail.mocks.addPresetCommand.mockRejectedValueOnce(new Error('db'))
    await fail.rows.addCommand()
    expect(errorSpy).toHaveBeenCalledWith('Failed to add command:', expect.any(Error))
    expect(fail.emit).not.toHaveBeenCalled()
  })

  it('在当前行上方插入命令：后续序号递增、新命令占用原序号', async () => {
    const setup = setupRows({ commands: baseCommands })
    await setup.rows.loadCommands()
    setup.rows.currentRow.value = setup.rows.commands.value.find((c) => c.id === 1) ?? null
    await setup.rows.insertCommandAbove()
    await flushPromises()
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledTimes(1)
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, seqNum: 3 })
    )
    expect(setup.mocks.addPresetCommand).toHaveBeenCalledWith({
      name: '',
      command: '',
      hexMode: false,
      appendNewline: true,
      appendCrc: false,
      delay: 0,
      seqNum: 2,
      groupId: 10
    })
    expect(setup.rows.commands.value.map((c) => ({ id: c.id, seqNum: c.seqNum }))).toEqual([
      { id: 2, seqNum: 1 },
      { id: 1000, seqNum: 2 },
      { id: 1, seqNum: 3 }
    ])
    expect(setup.rows.currentRow.value?.id).toBe(1000)
    expect(setup.emit).toHaveBeenCalledWith('presetCommandsChanged', 'telnet', null)
  })

  it('插入命令等待调序期间切组，新增仍落在原组且不重载新组', async () => {
    const setup = setupRows({ commands: baseCommands })
    await setup.rows.loadCommands()
    setup.rows.handleRowClick(setup.rows.commands.value[1])
    const shifted = deferred<PresetCommand>()
    setup.mocks.updatePresetCommand.mockReturnValueOnce(shifted.promise)
    const insert = setup.rows.insertCommandAbove()
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledTimes(1)
    setup.selectedGroupId.value = 20
    await setup.rows.loadCommands()
    const nextRows = setup.rows.commands.value
    shifted.resolve({ ...baseCommands[0], seqNum: 3 })
    await insert
    expect(setup.mocks.addPresetCommand).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 10, seqNum: 2 })
    )
    expect(setup.rows.commands.value).toBe(nextRows)
    expect(nextRows.map((row) => row.id)).toEqual([3])
    expect(setup.rows.currentRow.value).toBeNull()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(2)
  })

  it('插入命令缺少当前行不执行，序号更新失败时不再新增', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const noCurrent = setupRows({ commands: baseCommands })
    await noCurrent.rows.insertCommandAbove()
    expect(noCurrent.mocks.updatePresetCommand).not.toHaveBeenCalled()
    expect(noCurrent.mocks.addPresetCommand).not.toHaveBeenCalled()

    const fail = setupRows({ commands: baseCommands })
    await fail.rows.loadCommands()
    fail.rows.currentRow.value = fail.rows.commands.value.find((c) => c.id === 1) ?? null
    fail.mocks.updatePresetCommand.mockRejectedValueOnce(new Error('db'))
    await fail.rows.insertCommandAbove()
    expect(errorSpy).toHaveBeenCalledWith('Failed to insert command:', expect.any(Error))
    expect(fail.mocks.addPresetCommand).not.toHaveBeenCalled()
    expect(fail.emit).not.toHaveBeenCalled()
  })

  it('删除命令需确认，取消或失败不删除，成功后重载并广播', async () => {
    const setup = setupRows({ commands: baseCommands })
    await setup.rows.loadCommands()
    const target = setup.rows.commands.value.find((c) => c.id === 2)
    expect(target).toBeDefined()

    setup.confirm.mockRejectedValueOnce('cancel')
    await setup.rows.deleteCommand(target!)
    expect(setup.mocks.deletePresetCommand).not.toHaveBeenCalled()
    expect(setup.message.error).not.toHaveBeenCalled()
    expect(setup.emit).not.toHaveBeenCalled()

    setup.confirm.mockRejectedValueOnce(new Error('confirm'))
    await setup.rows.deleteCommand(target!)
    expect(setup.mocks.deletePresetCommand).not.toHaveBeenCalled()
    expect(setup.message.error).toHaveBeenCalledWith('commandEditor.commandDeleteFailed')

    setup.message.error.mockClear()
    setup.confirm.mockResolvedValueOnce(undefined)
    await setup.rows.deleteCommand(target!)
    await flushPromises()
    expect(setup.confirm).toHaveBeenCalledWith('commandEditor.confirmDeleteCommand', 'common.warning', {
      confirmButtonText: 'common.confirm',
      cancelButtonText: 'common.cancel',
      type: 'warning',
      cancelButtonClass: 'el-button--danger'
    })
    expect(setup.mocks.deletePresetCommand).toHaveBeenCalledWith(2)
    expect(setup.rows.commands.value.map((c) => c.id)).toEqual([1])
    expect(setup.emit).toHaveBeenCalledWith('presetCommandsChanged', 'telnet', null)

    const fail = setupRows({ commands: baseCommands })
    fail.confirm.mockResolvedValueOnce(undefined)
    fail.mocks.deletePresetCommand.mockRejectedValueOnce(new Error('db'))
    await fail.rows.deleteCommand(baseCommands[0])
    expect(fail.message.error).toHaveBeenCalledWith('commandEditor.commandDeleteFailed')
    expect(fail.emit).not.toHaveBeenCalled()
  })
})

describe('useCommandSortable 拖拽排序生命周期与回退', () => {
  const sortableCommands: PresetCommand[] = [
    { id: 1, groupId: 10, name: 'A', command: 'A', delay: 0, seqNum: 1 },
    { id: 2, groupId: 10, name: 'B', command: 'B', delay: 0, seqNum: 2 },
    { id: 3, groupId: 10, name: 'C', command: 'C', delay: 0, seqNum: 3 }
  ]

  function setupSortable(initial: PresetCommand[] = sortableCommands) {
    const { state, storage, mocks } = createFakeStorage({ commands: initial })
    const commands = ref<PresetCommand[]>(initial.map((command) => ({ ...command })))
    const emit = vi.fn()
    const tableEl = {} as HTMLElement
    const queryResult: { value: HTMLElement | null } = { value: tableEl }
    const container = {
      querySelector: vi.fn(() => queryResult.value)
    } as unknown as HTMLElement
    const sortable = createSortableFactory()
    const reloadCommands = vi.fn(async () => undefined)
    const controller = useCommandSortable({
      commands,
      storage,
      emit,
      connectionType: () => 'telnet',
      getTableContainer: () => container,
      reloadCommands,
      SortableImpl: sortable.factory
    })
    return {
      state,
      storage,
      mocks,
      commands,
      emit,
      tableEl,
      queryResult,
      container,
      sortable,
      reloadCommands,
      controller
    }
  }

  it('独立拖动控制器按展示顺序提交整组，不会交错写单行', async () => {
    const { storage, commands, controller, mocks } = setupSortable()
    let disk = sortableCommands
    storage.replaceGroupCommands = vi.fn(async (_id, expected, rows) => {
      expect(expected).toEqual(disk)
      disk = rows
      return rows
    })
    await Promise.all([
      controller.handleDragEnd({ oldIndex: 0, newIndex: 1 }),
      controller.handleDragEnd({ oldIndex: 2, newIndex: 0 })
    ])
    expect(mocks.updatePresetCommand).not.toHaveBeenCalled()
    expect(disk.map((row) => row.name)).toEqual(['C', 'B', 'A'])
    expect(commands.value).toEqual(disk)
  })

  it('reorderCommandList 处理正常移动与索引缺失、相等、越界、空列表', () => {
    const source = ['a', 'b', 'c']
    expect(reorderCommandList(source, 0, 2)).toEqual(['b', 'c', 'a'])
    expect(reorderCommandList(source, 2, 0)).toEqual(['c', 'a', 'b'])
    expect(source).toEqual(['a', 'b', 'c'])

    const invalid: Array<[number | undefined, number | undefined]> = [
      [undefined, 1],
      [0, undefined],
      [1, 1],
      [-1, 0],
      [0, 3],
      [3, 0],
      [0.5, 1],
      [Number.NaN, 1]
    ]
    for (const [oldIndex, newIndex] of invalid) {
      expect(reorderCommandList(source, oldIndex, newIndex)).toBeNull()
    }
    expect(reorderCommandList([], 0, 1)).toBeNull()
    expect(reorderCommandList([], 0, 0)).toBeNull()
  })

  it('初始化创建实例、重复初始化销毁旧实例并在 dispose 清理', () => {
    const setup = setupSortable()
    expect(setup.controller.sortableInstance.value).toBeNull()
    setup.controller.initSortable()
    expect(setup.container.querySelector).toHaveBeenCalledWith('.el-table__body-wrapper tbody')
    expect(setup.sortable.create).toHaveBeenCalledTimes(1)
    expect(setup.sortable.create).toHaveBeenCalledWith(
      setup.tableEl,
      expect.objectContaining({
        handle: '.drag-handle',
        animation: 200,
        easing: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
        ghostClass: 'sortable-ghost',
        dragClass: 'sortable-drag',
        onEnd: expect.any(Function)
      })
    )
    expect(typeof setup.sortable.callOptions[0].onEnd).toBe('function')

    setup.controller.initSortable()
    expect(setup.sortable.create).toHaveBeenCalledTimes(2)
    expect(setup.sortable.instances[0].destroy).toHaveBeenCalledTimes(1)

    setup.controller.dispose()
    expect(setup.sortable.instances[1].destroy).toHaveBeenCalledTimes(1)
    expect(setup.controller.sortableInstance.value).toBeNull()

    setup.controller.initSortable()
    expect(setup.sortable.create).toHaveBeenCalledTimes(2)
  })

  it('找不到表格容器时不创建也不销毁旧实例', () => {
    const setup = setupSortable()
    setup.queryResult.value = null
    setup.controller.initSortable()
    expect(setup.sortable.create).not.toHaveBeenCalled()

    setup.queryResult.value = setup.tableEl
    setup.controller.initSortable()
    expect(setup.sortable.create).toHaveBeenCalledTimes(1)
    setup.queryResult.value = null
    setup.controller.initSortable()
    expect(setup.sortable.create).toHaveBeenCalledTimes(1)
    expect(setup.sortable.instances[0].destroy).not.toHaveBeenCalled()
  })

  it('拖拽完成后重排 seqNum、写库并广播，无效拖拽不写库', async () => {
    const setup = setupSortable()
    setup.controller.initSortable()
    const { onEnd } = setup.sortable.callOptions[0]

    await onEnd({ oldIndex: 0, newIndex: 2 })
    expect(setup.mocks.updatePresetCommand).toHaveBeenCalledTimes(3)
    expect(setup.mocks.updatePresetCommand.mock.calls.map((call) => call[0].id)).toEqual([
      2, 3, 1
    ])
    expect(setup.mocks.updatePresetCommand.mock.calls.map((call) => call[0].seqNum)).toEqual([
      1, 2, 3
    ])
    expect(setup.commands.value.map((c) => ({ id: c.id, seqNum: c.seqNum }))).toEqual([
      { id: 2, seqNum: 1 },
      { id: 3, seqNum: 2 },
      { id: 1, seqNum: 3 }
    ])
    expect(setup.emit).toHaveBeenCalledTimes(1)
    expect(setup.emit).toHaveBeenCalledWith('presetCommandsChanged', 'telnet', setup.container)

    setup.mocks.updatePresetCommand.mockClear()
    setup.emit.mockClear()
    await onEnd({ oldIndex: 1, newIndex: 1 })
    await onEnd({})
    await onEnd({ oldIndex: 0, newIndex: 9 })
    expect(setup.mocks.updatePresetCommand).not.toHaveBeenCalled()
    expect(setup.emit).not.toHaveBeenCalled()
    expect(setup.commands.value.map((c) => c.id)).toEqual([2, 3, 1])
  })

  it('空列表拖拽无副作用', async () => {
    const setup = setupSortable([])
    setup.controller.initSortable()
    const { onEnd } = setup.sortable.callOptions[0]
    await onEnd({ oldIndex: 0, newIndex: 1 })
    await onEnd({ oldIndex: 0, newIndex: 0 })
    expect(setup.mocks.updatePresetCommand).not.toHaveBeenCalled()
    expect(setup.emit).not.toHaveBeenCalled()
    expect(setup.commands.value).toEqual([])
  })

  it('拖拽写库中途失败时回读存储且不广播；回读失败也保持本地旧顺序', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const setup = setupSortable()
    setup.controller.initSortable()
    const { onEnd } = setup.sortable.callOptions[0]
    setup.reloadCommands.mockImplementation(async () => {
      const persisted = await setup.storage.getPresetCommands()
      setup.commands.value = persisted
        .filter((command) => command.groupId === 10)
        .sort((a, b) => (a.seqNum ?? 999) - (b.seqNum ?? 999))
    })
    setup.mocks.updatePresetCommand
      .mockImplementationOnce(async (command: PresetCommand) => command)
      .mockRejectedValueOnce(new Error('db'))
    await onEnd({ oldIndex: 0, newIndex: 2 })
    expect(errorSpy).toHaveBeenCalledWith('Failed to reorder commands:', expect.any(Error))
    expect(setup.reloadCommands).toHaveBeenCalledTimes(1)
    expect(setup.emit).not.toHaveBeenCalled()
    expect(setup.commands.value.map((c) => c.id)).toEqual([1, 2, 3])

    errorSpy.mockClear()
    const reloadFail = setupSortable()
    reloadFail.controller.initSortable()
    reloadFail.reloadCommands.mockRejectedValueOnce(new Error('reload'))
    reloadFail.mocks.updatePresetCommand.mockRejectedValueOnce(new Error('db'))
    await reloadFail.sortable.callOptions[0].onEnd({ oldIndex: 0, newIndex: 2 })
    expect(reloadFail.reloadCommands).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to reload commands after reorder failure:',
      expect.any(Error)
    )
    expect(reloadFail.commands.value.map((c) => c.id)).toEqual([1, 2, 3])
    expect(reloadFail.emit).not.toHaveBeenCalled()
  })

  it('切组后旧拖拽成功或失败都不覆盖新分组', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const fails of [false, true]) {
      const setup = setupSortable()
      const pending = deferred<unknown>()
      setup.mocks.updatePresetCommand.mockReturnValueOnce(pending.promise)
      const drag = setup.controller.handleDragEnd({ oldIndex: 0, newIndex: 2 })
      setup.commands.value = [{ ...baseCommands[2] }]
      if (fails) pending.reject(new Error('db'))
      else pending.resolve(undefined)
      await drag
      expect(setup.commands.value).toEqual([baseCommands[2]])
      expect(setup.reloadCommands).not.toHaveBeenCalled()
      expect(setup.emit).not.toHaveBeenCalled()
    }
    expect(errorSpy).toHaveBeenCalledOnce()
  })

  it('卸载后晚到拖拽结果不再回写命令或广播', async () => {
    const setup = setupSortable()
    const pending = deferred<unknown>()
    setup.mocks.updatePresetCommand.mockReturnValue(pending.promise)
    setup.controller.initSortable()
    const run = setup.sortable.callOptions[0].onEnd({ oldIndex: 0, newIndex: 2 })
    setup.controller.dispose()
    pending.resolve(undefined)
    await run
    expect(setup.commands.value.map((c) => c.id)).toEqual([1, 2, 3])
    expect(setup.emit).not.toHaveBeenCalled()
  })

  it('重叠拖拽仅最后一次结果生效并广播一次', async () => {
    const setup = setupSortable()
    const pendingUpdates: Array<ReturnType<typeof deferred<unknown>>> = []
    setup.mocks.updatePresetCommand.mockImplementation(() => {
      const pending = deferred<unknown>()
      pendingUpdates.push(pending)
      return pending.promise
    })
    setup.controller.initSortable()
    const { onEnd } = setup.sortable.callOptions[0]
    const firstDrag = onEnd({ oldIndex: 0, newIndex: 2 })
    const secondDrag = onEnd({ oldIndex: 0, newIndex: 1 })
    expect(pendingUpdates).toHaveLength(2)

    for (const index of [1, 2, 3]) {
      await flushPromises()
      expect(pendingUpdates[index]).toBeDefined()
      pendingUpdates[index].resolve(undefined)
    }
    await secondDrag
    await flushPromises()
    expect(setup.commands.value.map((c) => c.id)).toEqual([2, 1, 3])
    expect(setup.emit).toHaveBeenCalledTimes(1)

    for (const index of [0, 4, 5]) {
      await flushPromises()
      pendingUpdates[index].resolve(undefined)
    }
    await firstDrag
    await flushPromises()
    expect(setup.commands.value.map((c) => c.id)).toEqual([2, 1, 3])
    expect(setup.emit).toHaveBeenCalledTimes(1)
  })
})

describe('useCommandEditor 编排、同步与清理', () => {
  function setupEditor(seed: StorageSeed, initialProtocol = 'telnet') {
    const protocol = ref(initialProtocol)
    const active = ref(false)
    const { state, storage, mocks } = createFakeStorage(seed)
    const bus = createFakeEventBus()
    const t = vi.fn((key: string) => key)
    const message = createMessages()
    const confirm = createConfirm()
    const tableEl = {} as HTMLElement
    const container = {
      querySelector: vi.fn(() => tableEl)
    } as unknown as HTMLElement
    const containerRef: { value: HTMLElement | null } = { value: container }
    const tableRef = { setCurrentRow: vi.fn() }
    const sortable = createSortableFactory()
    const nextTickMock = vi.fn(async () => undefined)
    const editor = useCommandEditor({
      connectionType: () => protocol.value,
      isActive: () => active.value,
      storage,
      t,
      message,
      confirm,
      eventBus: bus.bus,
      getTableContainer: () => containerRef.value,
      getTableRef: () => tableRef,
      nextTick: nextTickMock,
      SortableImpl: sortable.factory
    })
    return {
      protocol,
      active,
      state,
      storage,
      mocks,
      bus,
      t,
      message,
      confirm,
      tableEl,
      container,
      containerRef,
      tableRef,
      sortable,
      nextTickMock,
      editor
    }
  }

  const editorGroups: CommandGroup[] = [group1, group2, groupSsh]
  const editorCommands: PresetCommand[] = [
    { id: 11, groupId: 1, name: 'T11', command: '11', delay: 0, seqNum: 1 },
    { id: 21, groupId: 2, name: 'T21', command: '21', delay: 0, seqNum: 2 },
    { id: 22, groupId: 2, name: 'T22', command: '22', delay: 0, seqNum: 1 },
    { id: 31, groupId: 3, name: 'S31', command: '31', delay: 0, seqNum: 1 }
  ]

  it('mount 恢复协议选区与当前命令并初始化拖拽，事件总线过滤自身与其他协议', async () => {
    const setup = setupEditor({
      groups: editorGroups,
      commands: editorCommands,
      settings: {
        [SELECTED_GROUP_ID_KEY]: { telnet: 2 },
        [CURRENT_COMMAND_ID_KEY]: { telnet: 21 }
      }
    })
    setup.editor.mount()
    await flushPromises()
    expect(setup.editor.selectedGroupId.value).toBe(2)
    expect(setup.editor.commands.value.map((c) => c.id)).toEqual([22, 21])
    expect(setup.editor.currentRow.value?.id).toBe(21)
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(1)
    expect(setup.sortable.create).toHaveBeenCalledTimes(1)
    expect(setup.sortable.elements[0]).toBe(setup.tableEl)
    expect(setup.bus.on).toHaveBeenCalledWith('presetCommandsChanged', expect.any(Function))

    // 自身表格作为来源的广播不重复加载。
    setup.bus.bus.emit('presetCommandsChanged', 'telnet', setup.container)
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(1)

    // 其他协议的广播不影响当前协议。
    setup.bus.bus.emit('presetCommandsChanged', 'ssh', undefined)
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(1)

    // 其他来源的同协议广播触发刷新。
    setup.bus.bus.emit('presetCommandsChanged', 'telnet', {} as HTMLElement)
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(2)

    // 无 kind 的广播也刷新。
    setup.bus.bus.emit('presetCommandsChanged', undefined, undefined)
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(3)
  })

  it('激活时刷新命令，失活不刷新，dispose 后停止监听与拖拽实例', async () => {
    const setup = setupEditor(
      {
        groups: [group1],
        commands: editorCommands
      },
      'telnet'
    )
    setup.editor.mount()
    await flushPromises()
    expect(setup.editor.selectedGroupId.value).toBe(1)
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(1)

    setup.active.value = true
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(2)

    setup.active.value = false
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(2)

    setup.active.value = true
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(3)

    setup.editor.dispose()
    expect(setup.bus.off).toHaveBeenCalledWith('presetCommandsChanged', expect.any(Function))
    expect(setup.sortable.instances[0].destroy).toHaveBeenCalledTimes(1)

    setup.active.value = false
    await flushPromises()
    setup.active.value = true
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(3)

    const callsBefore = setup.mocks.getPresetCommands.mock.calls.length
    setup.bus.bus.emit('presetCommandsChanged', 'telnet', {} as HTMLElement)
    await flushPromises()
    expect(setup.mocks.getPresetCommands).toHaveBeenCalledTimes(callsBefore)
  })

  it('切换连接协议后按新协议恢复分组、当前命令并独立保存设置', async () => {
    const setup = setupEditor({
      groups: editorGroups,
      commands: editorCommands,
      settings: {
        [SELECTED_GROUP_ID_KEY]: { telnet: 1, ssh: 3 },
        [CURRENT_COMMAND_ID_KEY]: { telnet: 11, ssh: 31 }
      }
    })
    setup.editor.mount()
    await flushPromises()
    expect(setup.editor.selectedGroupId.value).toBe(1)
    expect(setup.editor.commands.value.map((c) => c.id)).toEqual([11])
    expect(setup.editor.currentRow.value?.id).toBe(11)

    setup.protocol.value = 'ssh'
    await setup.editor.loadGroups()
    await flushPromises()
    expect(setup.editor.selectedGroupId.value).toBe(3)
    expect(setup.editor.commands.value.map((c) => c.id)).toEqual([31])
    expect(setup.editor.currentRow.value?.id).toBe(31)

    setup.editor.handleRowClick({ ...editorCommands[3] })
    await flushPromises()
    expect(setup.state.settings[CURRENT_COMMAND_ID_KEY]).toEqual({ telnet: 11, ssh: 31 })
    expect(setup.state.settings[SELECTED_GROUP_ID_KEY]).toEqual({ telnet: 1, ssh: 3 })
  })

  it('集成流程：删除当前分组后清空命令、选中下一分组并广播', async () => {
    const setup = setupEditor({
      groups: [group1, group2],
      commands: editorCommands
    })
    setup.editor.mount()
    await flushPromises()
    expect(setup.editor.selectedGroupId.value).toBe(1)
    expect(setup.editor.commands.value.map((c) => c.id)).toEqual([11])

    await setup.editor.deleteGroup(group1)
    await flushPromises()
    expect(setup.mocks.deleteCommandGroup).toHaveBeenCalledWith(1)
    expect(setup.editor.selectedGroupId.value).toBe(2)
    expect(setup.editor.commands.value.map((c) => c.id)).toEqual([22, 21])
    expect(setup.bus.emitted).toContainEqual({
      event: 'commandGroupsChanged',
      args: ['telnet']
    })
  })
})
