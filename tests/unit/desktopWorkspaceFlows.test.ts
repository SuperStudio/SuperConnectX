import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createToolLabels, createWorkspaceTools } from '../../native/desktop/ui/workspaceTools.js'
import {
  buildTabMenuItems,
  buildTabMenuKeys,
  closeRangeTabs,
  createLoopTab,
  displayTabs,
  groupFixedFirst,
  markVisitedTool,
  moveTabOrder,
  renameTabs,
  selectWorkspaceTab
} from '../../native/desktop/ui/workspaceTabs.js'
import { createTabMenuController } from '../../native/desktop/ui/workspaceMenu.js'
import {
  adjustedSplitRatio,
  alignedSplitBottomHeight,
  clampSplitBottomHeight,
  createSplitController,
  paneDropTarget,
  pointerSplitRatio,
  visibleBottomMetrics
} from '../../native/desktop/ui/workspaceSplit.js'
import {
  resolveWorkspaceShortcut,
  runShortcutCommand
} from '../../native/desktop/ui/workspaceShortcuts.js'
import { restoreShortcuts, setShortcutPlatform } from '../../native/desktop/ui/shortcuts.js'
import { stateText } from '../../native/desktop/ui/connectionState.js'
import { portLabel } from '../../native/desktop/ui/serialPorts.js'

afterEach(() => {
  vi.useRealTimers()
  setShortcutPlatform(undefined)
  restoreShortcuts()
})

function useLinuxShortcuts() {
  setShortcutPlatform('linux')
  restoreShortcuts()
}

describe('工作区工具标签', () => {
  it('只给 Windows 增加虚拟串口工具入口', () => {
    expect(createToolLabels('MacIntel')).toEqual({
      doc: '使用说明',
      settings: '设置',
      shortcuts: '快捷键',
      ascii: 'ASCII 码表',
      commands: '预设命令',
      logs: '日志检索',
      ftp: 'FTP 客户端',
      ftpServer: 'FTP 服务端'
    })
    expect(createToolLabels('Win32').virtualPorts).toBe('虚拟串口')
  })

  it('创建工具标签、复用已存在标签并切换选中项', () => {
    const tools = createToolLabels('Linux')
    const tabs = ref([])
    const selected = ref(0)
    const select = vi.fn((key) => (selected.value = key))
    const { toolTab, showTool, switchTab } = createWorkspaceTools({
      tools,
      tabs,
      selected,
      select,
      translate: (key, fallback) => `${key}:${fallback}`
    })

    const tab = toolTab('commands')
    expect(tab).toMatchObject({ id: 'commands', key: 'commands', tool: true })
    expect(tab.connectionType).toBe('commandEditor')
    expect(tab.title).toBe('desktop.editCommands:编辑命令-COM')
    expect(toolTab('doc').connectionType).toBe('doc')

    // 打开命令编辑器前记住当前连接协议，新命令默认沿用该协议。
    tabs.value.push({ key: 1, id: '1', connectionType: 'ssh' })
    selected.value = 1
    showTool('commands')
    expect(tabs.value[1].protocol).toBe('ssh')
    expect(tabs.value).toHaveLength(2)
    expect(tabs.value[1].id).toBe('commands-ssh')
    expect(select).toHaveBeenLastCalledWith('commands-ssh')
    const size = tabs.value.length
    selected.value = 1
    showTool('commands')
    expect(tabs.value).toHaveLength(size)
    expect(tabs.value[1].protocol).toBe('ssh')

    // 从编辑器再次执行快捷键应留在本协议。
    showTool('commands')
    expect(selected.value).toBe('commands-ssh')
    const before = tabs.value.length
    showTool('missing')
    expect(tabs.value).toHaveLength(before)
    expect(select).toHaveBeenCalledTimes(3)

    switchTab('doc')
    expect(select).not.toHaveBeenLastCalledWith(undefined)
    tabs.value.push(toolTab('doc'))
    switchTab('doc')
    expect(select).toHaveBeenLastCalledWith('doc')
    switchTab('missing')
    expect(select).toHaveBeenCalledTimes(4)
    expect(tabs.value.at(-1).title).toBe('desktop.doc:使用说明')
    showTool('commands')
    expect(selected.value).toBe('commands-ssh')
    showTool('ascii')
    showTool('ascii')
    expect(tabs.value.filter((t) => t.id === 'ascii')).toHaveLength(1)
    expect(selected.value).toBe('ascii')
  })

  it('不同协议分别打开编辑器，下拉沿用所在栏，重复打开复用原页', () => {
    const tabs = ref([{ key: 1, id: '1', connectionType: 'ssh' }])
    const selected = ref(1)
    const select = vi.fn((key) => (selected.value = key))
    const { showTool, openCommands } = createWorkspaceTools({
      tools: createToolLabels(), tabs, selected, select, translate: (_, fallback) => fallback
    })
    showTool('commands')
    const ssh = tabs.value[1]
    expect(ssh.title).toBe('编辑命令-SSH')
    ssh.secondary = true
    openCommands('tcp', ssh)
    expect(tabs.value[2]).toMatchObject({ protocol: 'tcp', secondary: true })
    expect(selected.value).toBe('commands-tcp')
    openCommands('com')
    expect(selected.value).toBe('commands')
    expect(tabs.value[3].secondary).toBeFalsy()
    openCommands('ssh', tabs.value[3])
    expect(tabs.value.filter((t) => t.protocol === 'ssh')).toEqual([ssh])
    expect(tabs.value[1]).toBe(ssh)
    expect(ssh.secondary).toBe(true)
    expect(selected.value).toBe(ssh.key)
    for (const kind of ['ftp', 'constructor', 'toString', '', ['com']]) openCommands(kind)
    expect(tabs.value).toHaveLength(4)
    expect(select).toHaveBeenCalledTimes(4)
  })
})

describe('标签纯逻辑', () => {
  it('回环标签字段、展示派生和访问标记不修改原状态', () => {
    const loop = createLoopTab(3, 500)
    expect(loop).toEqual({
      key: 3,
      id: '3',
      title: '回环',
      connectionType: 'loop',
      locked: false,
      phase: 'disconnected',
      history: 500
    })

    const path = '/dev/cu.usbserial-1'
    const rows = [
      { id: 't1', tool: true, key: 'doc', title: '使用说明', phase: 'connected' },
      { id: 't2', key: 2, title: '回环', label: '回环 2', phase: 'scanning' },
      { id: 't3', key: 3, title: '串口', comName: path, label: '我的备注', phase: 'offline' },
      { id: 't4', key: 4, title: '串口', comName: path, label: 'usbserial-1', phase: 'connecting' },
      {
        id: 't5',
        key: 5,
        title: '串口',
        comName: path,
        label: '/dev/tty.usbserial-1',
        phase: 'connected'
      },
      { id: 't6', key: 6, title: '网络', phase: 'disconnected' }
    ]
    const tabs = ref(rows)
    const displayed = displayTabs(rows, [{ path }])
    expect(displayed[0].name).toBe('使用说明')
    expect(displayed[0].detail).toBe('')
    expect(displayed[0].statusText).toBe(stateText.connected)
    expect(displayed[1].name).toBe('回环 2')
    expect(displayed[2].name).toBe(portLabel(path))
    expect(displayed[2].detail).toBe('我的备注')
    expect(displayed[3].detail).toBe('')
    expect(displayed[4].detail).toBe('')
    expect(displayed[5].name).toBe('网络 6')
    expect(displayed[5].statusText).toBe(stateText.disconnected)
    // 展示结果不能回写原始标签。
    expect(rows[2].name).toBeUndefined()

    markVisitedTool(rows, 'doc')
    expect(rows[0].visited).toBe(true)
    markVisitedTool(rows, 2)
    markVisitedTool(rows, 'missing')
    expect(rows[1].visited).toBeUndefined()
    expect(rows[5].visited).toBeUndefined()
    expect(tabs.value).toEqual(rows)
  })

  it('固定优先分组保持相对顺序并同步重命名', () => {
    const tabs = [
      { id: 'a', label: '原' },
      { id: 'b', label: '原' },
      { id: 'c', label: '保留' },
      { id: 'd', label: '原' }
    ]
    const fixed = new Set(['b', 'd'])
    expect(groupFixedFirst(tabs, fixed)).toBe(tabs)
    expect(tabs.map((t) => t.id)).toEqual(['b', 'd', 'a', 'c'])
    renameTabs(tabs, '原', '新')
    expect(tabs.map((t) => t.label)).toEqual(['新', '新', '新', '保留'])
  })

  it('构建标签菜单项并计算范围关闭与移动顺序', () => {
    const toolKeys = buildTabMenuKeys(
      { tool: true },
      { hasLocked: false, isFixed: false }
    )
    expect(toolKeys).toEqual([
      'connectAll',
      null,
      'close',
      'closeOther',
      'closeLeft',
      'closeRight',
      'closeAll',
      null,
      'moveToFirst',
      'moveToLast',
      null,
      'pin'
    ])
    const serialKeys = buildTabMenuKeys(
      { tool: false, comName: '/dev/cu.a' },
      { hasLocked: true, isFixed: true }
    )
    expect(serialKeys).toContain('disconnectAll')
    expect(serialKeys).toContain('splitToNewPanel')
    expect(serialKeys).toContain('unpin')
    expect(serialKeys.slice(-2)).toEqual([null, 'editRemark'])
    expect(buildTabMenuItems(['close', null, 'pin'], (key) => key)).toEqual([
      ['close', 'tabs.close'],
      null,
      ['pin', 'tabs.pin']
    ])

    const tabs = [
      { id: '1' },
      { id: '2' },
      { id: '3' },
      { id: '4' }
    ]
    const target = tabs[1]
    const fixed = new Set(['3'])
    expect(closeRangeTabs(tabs, fixed, target, 'all')).toEqual([tabs[0], tabs[1], tabs[3]])
    expect(closeRangeTabs(tabs, fixed, target, 'other')).toEqual([tabs[0], tabs[3]])
    expect(closeRangeTabs(tabs, fixed, target, 'left')).toEqual([tabs[0]])
    expect(closeRangeTabs(tabs, fixed, target, 'right')).toEqual([tabs[3]])
    expect(closeRangeTabs(tabs, fixed, { id: 'missing' }, 'all')).toEqual([])

    expect(moveTabOrder(tabs, target, true)).toEqual([tabs[1], tabs[0], tabs[2], tabs[3]])
    expect(moveTabOrder(tabs, target, false)).toEqual([tabs[0], tabs[2], tabs[3], tabs[1]])
    expect(moveTabOrder(tabs, null, true)).toBe(tabs)
    // 顺序函数不能修改入参数组。
    expect(tabs.map((t) => t.id)).toEqual(['1', '2', '3', '4'])
  })
})

function menuSetup(overrides = {}) {
  const tabs = ref([
    { id: '1', key: 1, title: '终端一', locked: true },
    { id: '2', key: 2, title: '终端二', locked: false },
    { id: '3', key: 3, title: '工具', tool: true },
    { id: '4', key: 4, title: '串口', locked: false, comName: '/dev/cu.a' }
  ])
  const fixed = ref(new Set())
  const selected = ref(1)
  const pinned = ref(null)
  const panels = new Map()
  const remove = vi.fn()
  const select = vi.fn((key) => (selected.value = key))
  const split = vi.fn()
  const sidebar = { value: { editRemark: vi.fn() } }
  const message = ref('')
  const openMenu = vi.fn(() => Promise.resolve())
  const controller = createTabMenuController({
    tabs,
    fixed,
    selected,
    pinned,
    terminals: computed(() => tabs.value.filter((t) => !t.tool)),
    panels,
    sidebar,
    message,
    translate: (key) => '译:' + key,
    remove,
    splitToNewPanel: split,
    openMenu,
    ...overrides
  })
  return { tabs, fixed, selected, pinned, panels, remove, select, split, sidebar, message, openMenu, controller }
}

describe('标签菜单控制器', () => {
  it('固定、取消固定、操作按钮、移动与菜单动作保持目标标签', () => {
    const ctx = menuSetup()
    const tab2 = () => ctx.tabs.value.find((t) => t.id === '2')
    ctx.controller.pin(null)
    ctx.controller.pin(tab2())
    expect([...ctx.fixed.value]).toContain('2')
    expect(ctx.tabs.value[0].id).toBe('2')
    ctx.controller.pin(tab2())
    expect(ctx.fixed.value.has('2')).toBe(false)
    expect(ctx.tabs.value.map((t) => t.id)).toEqual(['2', '1', '3', '4'])

    ctx.controller.action('2')
    expect(ctx.remove).toHaveBeenCalledWith(tab2())
    ctx.controller.pin(tab2())
    ctx.remove.mockClear()
    ctx.controller.action('2')
    expect(ctx.remove).not.toHaveBeenCalled()
    expect(ctx.fixed.value.has('2')).toBe(false)

    ctx.controller.move(null, true)
    ctx.controller.move(tab2(), true)
    expect(ctx.tabs.value[0].id).toBe('2')
    ctx.controller.move(tab2(), false)
    expect(ctx.tabs.value.at(-1).id).toBe('2')

    const tab4 = ctx.tabs.value.find((t) => t.id === '4')
    ctx.controller.menuAction(null, 'close')
    ctx.controller.menuAction(tab4, 'editRemark')
    expect(ctx.sidebar.value.editRemark).toHaveBeenCalledWith({ port: { path: '/dev/cu.a' } })
    ctx.controller.menuAction(tab4, 'close')
    expect(ctx.remove).toHaveBeenCalledWith(tab4)

    ctx.pinned.value = tab4.key
    ctx.controller.menuAction(tab4, 'splitToNewPanel')
    expect(ctx.pinned.value).toBe(tab4.key)
    expect(ctx.split).not.toHaveBeenCalled()
    ctx.pinned.value = null
    ctx.controller.menuAction(tab4, 'splitToNewPanel')
    expect(ctx.split).toHaveBeenCalledWith(tab4)
    const tool = ctx.tabs.value.find((t) => t.tool)
    ctx.controller.menuAction(tool, 'splitToNewPanel')
    expect(ctx.split).toHaveBeenLastCalledWith(tool)
    expect(ctx.select).not.toHaveBeenCalled()
  })

  it('分屏右键的关闭范围和连接状态只取命中侧，菜单晚到不能跨侧执行', async () => {
    const ctx = menuSetup()
    const [left, right, tool, serial] = ctx.tabs.value
    ctx.pinned.value = right.key
    right.secondary = true
    serial.secondary = true
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 3, clientY: 6 }
    ctx.controller.showMenu(event, right)
    const [items, handle] = ctx.openMenu.mock.calls[0]
    expect(items[0][0]).toBe('connectAll')
    expect(items.flat()).not.toContain('splitToNewPanel')
    for (const tab of [left, right, serial]) ctx.panels.set(tab.key, { toggle: vi.fn() })
    await handle('connectAll')
    expect(ctx.panels.get(left.key).toggle).not.toHaveBeenCalled()
    expect(ctx.panels.get(right.key).toggle).toHaveBeenCalledOnce()
    expect(ctx.panels.get(serial.key).toggle).toHaveBeenCalledOnce()
    handle('closeOther')
    expect(ctx.remove.mock.calls).toEqual([[serial]])
    ctx.remove.mockClear()
    ctx.controller.closeRange(left, 'all')
    expect(ctx.remove.mock.calls).toEqual([[left], [tool]])
    ctx.remove.mockClear()
    right.secondary = false
    handle('closeAll')
    expect(ctx.remove).not.toHaveBeenCalled()
  })

  it('右键批量连接等待期间移出该栏的标签不再连接，全局快捷键仍跨栏', async () => {
    const ctx = menuSetup()
    const [left, right, , moved] = ctx.tabs.value
    ctx.pinned.value = right.key
    right.secondary = moved.secondary = true
    let finish
    const pending = new Promise((resolve) => (finish = resolve))
    ctx.panels.set(right.key, { toggle: vi.fn(() => pending) })
    ctx.panels.set(moved.key, { toggle: vi.fn() })
    ctx.panels.set(left.key, { toggle: vi.fn() })
    const task = ctx.controller.toggleAll(true, 'panel-1')
    moved.secondary = false
    finish()
    await task
    expect(ctx.panels.get(moved.key).toggle).not.toHaveBeenCalled()
    expect(ctx.panels.get(left.key).toggle).not.toHaveBeenCalled()
    await ctx.controller.toggleAll(true)
    expect(ctx.panels.get(moved.key).toggle).toHaveBeenCalledOnce()
    expect(ctx.panels.get(right.key).toggle).toHaveBeenCalledTimes(2)
  })

  it('范围关闭排除固定标签，跨范围不修改列表', () => {
    const ctx = menuSetup()
    ctx.fixed.value.add('3')
    const target = ctx.tabs.value[1]
    ctx.controller.closeRange(target, 'all')
    expect(ctx.remove.mock.calls.map(([t]) => t.id)).toEqual(['1', '2', '4'])
    ctx.remove.mockClear()
    ctx.controller.closeRange(target, 'other')
    expect(ctx.remove.mock.calls.map(([t]) => t.id)).toEqual(['1', '4'])
    ctx.remove.mockClear()
    ctx.controller.closeRange(target, 'left')
    expect(ctx.remove.mock.calls.map(([t]) => t.id)).toEqual(['1'])
    ctx.remove.mockClear()
    ctx.controller.closeRange(target, 'right')
    expect(ctx.remove.mock.calls.map(([t]) => t.id)).toEqual(['4'])
    ctx.remove.mockClear()
    ctx.controller.closeRange({ id: 'none', key: 99 }, 'all')
    expect(ctx.remove).not.toHaveBeenCalled()
  })

  it('全部连接按目标状态串行处理，跳过忙碌和已达状态的会话', async () => {
    const ctx = menuSetup()
    const calls = []
    let release
    const pending = new Promise((resolve) => (release = resolve))
    const toggle1 = vi.fn(async () => {
      calls.push('1')
      await pending
    })
    const toggle2 = vi.fn(async () => {
      calls.push('2')
    })
    ctx.panels.set(1, { toggle: toggle1 })
    ctx.panels.set(2, { toggle: toggle2 })
    ctx.panels.set(4, { toggle: vi.fn() })
    ctx.tabs.value[0].locked = false
    ctx.tabs.value[1].locked = true
    ctx.tabs.value[3].busy = true

    const task = ctx.controller.toggleAll(true)
    await Promise.resolve()
    expect(calls).toEqual(['1'])
    expect(toggle2).not.toHaveBeenCalled()
    release()
    await task
    expect(calls).toEqual(['1'])
    // 已连接标签、忙碌标签和缺失面板都跳过。
    expect(ctx.panels.get(4).toggle).not.toHaveBeenCalled()

    toggle1.mockClear()
    toggle2.mockClear()
    ctx.tabs.value[0].locked = true
    ctx.tabs.value[1].locked = false
    await ctx.controller.toggleAll(false)
    expect(toggle1).toHaveBeenCalledTimes(1)
    expect(toggle2).not.toHaveBeenCalled()
    expect(ctx.panels.get(4).toggle).not.toHaveBeenCalled()
  })

  it('按命中的标签弹出菜单，回调绑定原标签并处理关闭/固定/移动/备注', () => {
    const ctx = menuSetup()
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 12,
      clientY: 34
    }
    ctx.controller.showMenu(event, { id: '2' })
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
    expect(ctx.openMenu).toHaveBeenCalledTimes(1)
    const [items, handler, anchor] = ctx.openMenu.mock.calls[0]
    expect(anchor).toEqual({ left: 12, bottom: 34 })
    expect(items).toEqual([
      ['disconnectAll', '译:tabs.disconnectAll'],
      null,
      ['close', '译:tabs.close'],
      ['closeOther', '译:tabs.closeOther'],
      ['closeLeft', '译:tabs.closeLeft'],
      ['closeRight', '译:tabs.closeRight'],
      ['closeAll', '译:tabs.closeAll'],
      null,
      ['moveToFirst', '译:tabs.moveToFirst'],
      ['moveToLast', '译:tabs.moveToLast'],
      null,
      ['splitToNewPanel', '译:tabs.splitToNewPanel'],
      null,
      ['pin', '译:tabs.pin']
    ])

    // 焦点切到其他标签后，菜单动作仍作用于打开菜单时的标签。
    ctx.selected.value = 3
    handler('close')
    expect(ctx.remove).toHaveBeenCalledWith(ctx.tabs.value[1])
    handler('moveToLast')
    expect(ctx.tabs.value.at(-1).id).toBe('2')
    handler('pin')
    expect(ctx.fixed.value.has('2')).toBe(true)
    expect(ctx.tabs.value[0].id).toBe('2')
    ctx.remove.mockClear()
    handler('closeOther')
    expect(ctx.remove.mock.calls.map(([t]) => t.id)).toEqual(['1', '3', '4'])
    handler('pin')
    expect(ctx.fixed.value.has('2')).toBe(false)

    // 带备注的串口末尾提供修改备注。
    ctx.openMenu.mockClear()
    ctx.controller.showMenu(event, { id: '4' })
    const [serialItems, serialHandler] = ctx.openMenu.mock.calls[0]
    expect(serialItems.slice(-2)).toEqual([
      null,
      ['editRemark', '译:tabs.editRemark']
    ])
    serialHandler('editRemark')
    expect(ctx.sidebar.value.editRemark).toHaveBeenCalledWith({ port: { path: '/dev/cu.a' } })
  })

  it('菜单等待期间原标签失效时忽略迟到动作，全部连接按菜单键分发', async () => {
    const ctx = menuSetup()
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1, clientY: 2 }
    ctx.controller.showMenu(event, { id: '2' })
    const late = ctx.openMenu.mock.calls[0][1]
    const tab = ctx.tabs.value[1]
    ctx.tabs.value = ctx.tabs.value.filter((item) => item !== tab)
    ctx.remove.mockClear()
    late('close')
    expect(ctx.remove).not.toHaveBeenCalled()

    const toggles = new Map()
    for (const key of [1, 2, 4]) toggles.set(key, vi.fn())
    const live = menuSetup()
    for (const [key, toggle] of toggles) live.panels.set(key, { toggle })
    live.tabs.value[0].locked = true
    live.tabs.value[1].locked = false
    live.tabs.value[2].tool = true
    live.controller.showMenu(event, { id: '2' })
    const [items, handler] = live.openMenu.mock.calls[0]
    expect(items[0][0]).toBe('disconnectAll')
    await handler('disconnectAll')
    expect(toggles.get(1)).toHaveBeenCalledTimes(1)
    expect(toggles.get(2)).not.toHaveBeenCalled()
    expect(toggles.get(4)).not.toHaveBeenCalled()
  })

  it('命中标签固定时提供取消固定且未命中不弹菜单', () => {
    const ctx = menuSetup()
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1, clientY: 2 }
    ctx.tabs.value[0].locked = false
    ctx.fixed.value.add('2')
    ctx.controller.showMenu(event, { id: '2' })
    const [items] = ctx.openMenu.mock.calls[0]
    expect(items[0][0]).toBe('connectAll')
    expect(items).toContainEqual(['unpin', '译:tabs.unpin'])
    expect(ctx.openMenu).toHaveBeenCalledTimes(1)

    ctx.selected.value = 99
    ctx.controller.showMenu(event, null)
    expect(ctx.openMenu).toHaveBeenCalledTimes(1)
  })

  it('菜单失败写入提示', async () => {
    const ctx = menuSetup()
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1, clientY: 2 }
    ctx.selected.value = 99
    ctx.controller.showMenu(event, null)
    expect(ctx.openMenu).not.toHaveBeenCalled()

    const rejected = menuSetup({
      openMenu: vi.fn(() => Promise.reject(Error('菜单不可用')))
    })
    rejected.controller.showMenu(event, { id: '2' })
    await Promise.resolve()
    await Promise.resolve()
    expect(rejected.message.value).toBe('Error: 菜单不可用')
  })

  it('拖拽排序按前后位置插入并同步固定分组', () => {
    const ctx = menuSetup()
    ctx.controller.reorder('1', '1', 'before', true)
    expect(ctx.tabs.value.map((t) => t.id)).toEqual(['1', '2', '3', '4'])
    ctx.controller.reorder('missing', '2', 'before', true)
    ctx.controller.reorder('1', 'missing', 'before', true)
    expect(ctx.tabs.value.map((t) => t.id)).toEqual(['1', '2', '3', '4'])

    ctx.fixed.value.add('3')
    ctx.controller.reorder('1', '4', 'after', true)
    expect(ctx.fixed.value.has('1')).toBe(true)
    expect(ctx.tabs.value.map((t) => t.id)).toEqual(['3', '1', '2', '4'])
    ctx.controller.reorder('1', '2', 'before', false)
    expect(ctx.fixed.value.has('1')).toBe(false)
    expect(ctx.tabs.value.map((t) => t.id)).toEqual(['3', '1', '2', '4'])
  })
})

describe('分屏与底栏指标', () => {
  it('可见底栏指标过滤不可见面板和缺失记录，并对齐两侧高度', () => {
    const terminals = ref([{ key: 1 }, { key: 2 }, { key: 3 }])
    const metrics = { 1: { desired: 10, max: 100 }, 2: { desired: 60, max: 50 } }
    const visible = (tab) => tab.key === 1 || tab.key === 2
    expect(visibleBottomMetrics(terminals.value, visible, metrics)).toEqual([
      { desired: 10, max: 100 },
      { desired: 60, max: 50 }
    ])
    expect(visibleBottomMetrics([{ key: 9 }], () => true, metrics)).toEqual([])
    expect(alignedSplitBottomHeight([{ desired: 48.2, max: 90.8 }, { desired: 49, max: 60.1 }])).toBe(49)
    expect(alignedSplitBottomHeight([])).toBeNull()
    expect(alignedSplitBottomHeight([{ desired: 10, max: 20 }])).toBeNull()
    expect(alignedSplitBottomHeight([{ desired: 10, max: 20 }, { desired: 0, max: 20 }])).toBeNull()
    expect(clampSplitBottomHeight([{ max: 200 }, { max: 300.9 }], 250.4)).toBe(200)
    expect(clampSplitBottomHeight([{ max: 200 }, { max: 300 }], 10)).toBe(80)
    expect(clampSplitBottomHeight([{ max: 200 }, { max: 300 }], 150.6)).toBe(151)
    expect(pointerSplitRatio('row', { left: 10, top: 0, width: 200, height: 50 }, 110, 999)).toBe(0.5)
    expect(pointerSplitRatio('column', { left: 0, top: 20, width: 50, height: 100 }, 999, 70)).toBe(0.5)
    expect(adjustedSplitRatio('row', 'ArrowLeft', 0.5)).toBe(0.45)
    expect(adjustedSplitRatio('row', 'ArrowRight', 0.78)).toBe(0.8)
    expect(adjustedSplitRatio('column', 'ArrowUp', 0.22)).toBe(0.2)
    expect(adjustedSplitRatio('column', 'ArrowDown', 0.5)).toBe(0.55)
    expect(adjustedSplitRatio('row', 'ArrowUp', 0.5)).toBeNull()
  })

  it('底栏指标去重、对齐高度与拖动/重置调用可见面板', () => {
    const tabs = ref([
      { key: 1, id: '1' },
      { key: 2, id: '2' },
      { key: 3, id: '3' }
    ])
    const selected = ref(1)
    const pinned = ref(2)
    const panels = new Map()
    const setOne = vi.fn()
    const setTwo = vi.fn()
    panels.set(1, { setBottomHeight: setOne })
    panels.set(2, { setBottomHeight: setTwo })
    const currentTool = ref('')
    const splitter = createSplitController({
      tabs,
      terminals: computed(() => tabs.value),
      selected,
      pinned,
      direction: ref('row'),
      ratio: ref(0.5),
      currentTool,
      panels,
      defaultHistory: ref(1000),
      visible: (tab) => tab.key === selected.value || tab.key === pinned.value,
      add: vi.fn(),
      nextTick: vi.fn(() => Promise.resolve()),
      setMessage: vi.fn()
    })

    splitter.updateBottomMetrics(1, { desired: 30, max: 120 })
    const first = splitter.bottomMetrics.value
    splitter.updateBottomMetrics(1, { desired: 30, max: 120 })
    expect(splitter.bottomMetrics.value).toBe(first)
    splitter.updateBottomMetrics(1, { desired: 31, max: 120 })
    expect(splitter.bottomMetrics.value).not.toBe(first)
    expect(splitter.alignedBottomHeight.value).toBeNull()
    splitter.updateBottomMetrics(2, { desired: 50, max: 100 })
    expect(splitter.alignedBottomHeight.value).toBe(50)
    splitter.updateBottomMetrics(3, { desired: 999, max: 999 })
    expect(splitter.alignedBottomHeight.value).toBe(50)
    currentTool.value = 'logs'
    expect(splitter.alignedBottomHeight.value).toBeNull()
    currentTool.value = ''
    pinned.value = null
    expect(splitter.alignedBottomHeight.value).toBeNull()

    pinned.value = 2
    splitter.resizeSplitBottom(150)
    expect(setOne).toHaveBeenLastCalledWith(100)
    expect(setTwo).toHaveBeenLastCalledWith(100)
    splitter.resizeSplitBottom(10)
    expect(setOne).toHaveBeenLastCalledWith(80)
    expect(setTwo).toHaveBeenLastCalledWith(80)
    pinned.value = null
    setOne.mockClear()
    setTwo.mockClear()
    splitter.resizeSplitBottom(90)
    expect(setOne).not.toHaveBeenCalled()
    pinned.value = 2
    setOne.mockClear()
    setTwo.mockClear()
    splitter.resetSplitBottom()
    expect(setOne).toHaveBeenCalledWith(0)
    expect(setTwo).toHaveBeenCalledWith(0)
    // 不可见面板不改高度。
    expect(panels.get(3)).toBeUndefined()
  })

  it('旧版右键分屏、跨侧切换和移动标签保留两侧独立选中项，空侧自动合并', () => {
    const tabs = ref([{ key: 1 }, { key: 2 }, { key: 'doc', tool: true }])
    const selected = ref(1)
    const pinned = ref(null)
    const previousTerminal = ref(null)
    const direction = ref('column')
    const ctx = { tabs, selected, pinned, previousTerminal }
    const splitter = createSplitController({ ...ctx, direction })
    const [a, b, doc] = tabs.value
    splitter.splitToNewPanel(b)
    expect(direction.value).toBe('row')
    expect([selected.value, pinned.value]).toEqual([1, 2])
    expect(b.secondary).toBe(true)
    splitter.splitToNewPanel(doc)
    expect(doc.secondary).toBeFalsy()
    selectWorkspaceTab(ctx, 2)
    expect([selected.value, pinned.value]).toEqual([2, 1])
    selectWorkspaceTab(ctx, 'doc')
    expect([selected.value, pinned.value]).toEqual(['doc', 2])
    selectWorkspaceTab(ctx, 99)
    expect(selected.value).toBe('doc')
    splitter.moveToPane(doc, 'panel-1')
    expect(doc.secondary).toBe(true)
    expect([selected.value, pinned.value]).toEqual([1, 'doc'])
    selectWorkspaceTab(ctx, 2)
    expect([selected.value, pinned.value]).toEqual([2, 1])
    splitter.moveToPane(b, 'panel-1')
    expect([selected.value, pinned.value]).toEqual([2, 1])
    splitter.moveToPane(b, 'panel-0')
    expect([selected.value, pinned.value]).toEqual([2, 'doc'])
    splitter.moveToPane(doc, 'panel-0')
    expect([selected.value, pinned.value]).toEqual(['doc', null])
    expect(tabs.value.some((tab) => tab.secondary)).toBe(false)
    tabs.value = [a]
    splitter.splitToNewPanel(a)
    expect(pinned.value).toBeNull()
  })

  it('拖动工具页时原栏恢复被覆盖的终端，目标栏记住新返回位置', () => {
    const tabs = ref([
      { key: 1 }, { key: 2 }, { key: 3, secondary: true }, { key: 'doc', tool: true }
    ])
    const ctx = { tabs, selected: ref(2), pinned: ref(3), previousTerminal: ref(null) }
    const splitter = createSplitController(ctx)
    const doc = tabs.value[3]
    selectWorkspaceTab(ctx, doc.key)
    splitter.moveToPane(doc, 'panel-1')
    expect([ctx.selected.value, ctx.pinned.value]).toEqual([2, 'doc'])
    expect(doc.returnTo).toBe(3)
    splitter.moveToPane(doc, 'panel-0')
    expect([ctx.selected.value, ctx.pinned.value]).toEqual(['doc', 3])
    expect(doc.returnTo).toBe(2)
  })

  it('单栏只在右侧 35% 显示分屏提示，已有分屏只接受另一侧', () => {
    const bounds = { left: 120, width: 800 }
    const target = (x, split = false, side = 'panel-0', from = 'panel-0') =>
      paneDropTarget(bounds, x, split, side, from)
    expect(target(639)).toBeNull()
    expect(target(640)).toBe('panel-1')
    expect(target(885, true)).toBeNull()
    expect(target(120, true, 'panel-1')).toBe('panel-1')
    expect(target(121, true, 'panel-0', 'panel-1')).toBe('panel-0')
    expect(target(121, true, '')).toBeNull()
    expect(target(885, false, 'panel-0', '')).toBeNull()
  })

  it('分屏切换固定锚点、可复用伙伴与新建占位', async () => {
    const tabs = ref([
      { key: 1, id: '1', connectionType: 'loop' },
      { key: 2, id: '2', connectionType: 'serial', connected: true },
      { key: 3, id: '3', connectionType: 'tcp', locked: true }
    ])
    const selected = ref(1)
    const pinned = ref(null)
    const direction = ref('row')
    const ratio = ref(0.5)
    const currentTool = ref('')
    const panels = new Map()
    const add = vi.fn()
    const nextTick = vi.fn(() => Promise.resolve())
    const setMessage = vi.fn()
    const defaultHistory = ref(2000)
    const splitter = createSplitController({
      tabs,
      terminals: computed(() => tabs.value),
      selected,
      pinned,
      direction,
      ratio,
      currentTool,
      panels,
      defaultHistory,
      visible: (tab) => tab.key === selected.value || tab.key === pinned.value,
      add,
      nextTick,
      setMessage
    })

    await splitter.split('row')
    expect(selected.value).toBe(2)
    expect(pinned.value).toBe(1)
    expect(direction.value).toBe('row')
    expect(add).not.toHaveBeenCalled()

    // 已分屏时同轴再次操作合并分屏，换轴只切换方向。
    pinned.value = 1
    selected.value = 2
    await splitter.split('row')
    expect(pinned.value).toBeNull()
    pinned.value = 1
    await splitter.split('column')
    expect(pinned.value).toBe(1)
    expect(direction.value).toBe('column')

    tabs.value = [{ key: 1, id: '1', connectionType: 'ssh' }]
    pinned.value = null
    selected.value = 1
    add.mockReturnValueOnce(false)
    await splitter.split('row')
    expect(pinned.value).toBeNull()

    tabs.value = [{ key: 1, id: '1', connectionType: 'ssh' }]
    selected.value = 1
    add.mockImplementationOnce(() => {
      tabs.value.push({ key: 4, id: '4', connectionType: 'loop' })
      selected.value = 4
      return true
    })
    await splitter.split('column')
    expect(add).toHaveBeenCalledTimes(2)
    expect(pinned.value).toBe(1)
    expect(nextTick).toHaveBeenCalled()
    expect(setMessage).toHaveBeenCalledWith('分屏面板未就绪')

    // 新分屏面板存在时只预置离线占位，不自动连接。
    const restoreOffline = vi.fn()
    panels.set(4, { restoreOffline })
    pinned.value = null
    selected.value = 1
    tabs.value = [{ key: 1, id: '1', connectionType: 'ssh' }]
    add.mockImplementationOnce(() => {
      tabs.value.push({ key: 4, id: '4', connectionType: 'loop' })
      selected.value = 4
      return true
    })
    await splitter.split('row')
    expect(restoreOffline).toHaveBeenCalledWith({
      endpoint: { kind: 'ssh' },
      history: 2000,
      fontSize: 14,
      interactive: false,
      numbered: true,
      wrap: true,
      bottomHeight: 0
    })

    currentTool.value = 'logs'
    pinned.value = null
    await splitter.split('row')
    expect(pinned.value).toBeNull()
    currentTool.value = ''
    tabs.value = []
    await splitter.split('row')
    expect(pinned.value).toBeNull()
  })

  it('分隔条只响应捕获指针事件，键盘微调限制在 20%-80%', () => {
    const ratio = ref(0.5)
    const direction = ref('row')
    const splitter = createSplitController({
      tabs: ref([]),
      terminals: ref([]),
      selected: ref(1),
      pinned: ref(null),
      direction,
      ratio,
      currentTool: ref(''),
      panels: new Map(),
      defaultHistory: ref(0),
      visible: () => true,
      add: vi.fn(),
      nextTick: vi.fn(),
      setMessage: vi.fn()
    })
    const getBoundingClientRect = vi.fn(() => ({ left: 0, top: 0, width: 100, height: 200 }))
    const handle = {
      hasPointerCapture: vi.fn(() => false),
      parentElement: { getBoundingClientRect }
    }
    const event = { currentTarget: handle, pointerId: 7, clientX: 75, clientY: 120 }
    splitter.resizeSplit(event)
    expect(handle.hasPointerCapture).toHaveBeenCalledWith(7)
    expect(getBoundingClientRect).not.toHaveBeenCalled()
    expect(ratio.value).toBe(0.5)

    handle.hasPointerCapture.mockReturnValue(true)
    splitter.resizeSplit(event)
    expect(ratio.value).toBe(0.75)
    direction.value = 'column'
    splitter.resizeSplit({ ...event, clientX: 10, clientY: 140 })
    expect(ratio.value).toBe(0.7)

    direction.value = 'row'
    ratio.value = 0.5
    const prevented = { key: 'ArrowLeft', preventDefault: vi.fn() }
    splitter.adjustSplit(prevented)
    expect(prevented.preventDefault).toHaveBeenCalled()
    expect(ratio.value).toBe(0.45)
    const other = { key: 'ArrowUp', preventDefault: vi.fn() }
    splitter.adjustSplit(other)
    expect(other.preventDefault).not.toHaveBeenCalled()
    expect(ratio.value).toBe(0.45)
    splitter.adjustSplit({ key: 'ArrowDown', preventDefault: vi.fn() })
    expect(ratio.value).toBe(0.45)
    ratio.value = 0.79
    splitter.adjustSplit({ key: 'ArrowRight', preventDefault: vi.fn() })
    expect(ratio.value).toBe(0.8)
    splitter.adjustSplit({ key: 'ArrowLeft', preventDefault: vi.fn() })
    expect(ratio.value).toBe(0.75)
  })
})

function shortcutTarget({
  dialog = false,
  panelKey = null,
  input = false,
  elSwitch = false,
  keyboard = false
} = {}) {
  const target = {
    dataset: panelKey === null ? {} : { panelKey: String(panelKey) },
    classList: { contains: (name) => name === 'keyboard' && keyboard },
    closest: vi.fn((selector) => {
      if (selector === '.el-dialog') return dialog ? {} : null
      if (selector === '[data-panel-key]') return panelKey === null ? null : target
      if (selector.includes('input:not(.el-switch__input)')) return input && !elSwitch ? target : null
      return null
    })
  }
  return target
}

function keyEvent(overrides = {}) {
  return {
    key: 'n',
    code: 'KeyN',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    repeat: false,
    target: shortcutTarget(),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides
  }
}

describe('工作区快捷键', () => {
  it('过滤失活、输入法、弹窗和没有目标面板的分屏快捷键', () => {
    useLinuxShortcuts()
    const documentRef = { querySelector: vi.fn(() => null) }
    const panels = new Map()
    const activePanel = vi.fn()
    const base = { panels, activePanel, documentRef }
    expect(
      resolveWorkspaceShortcut(keyEvent(), { ...base, active: false, currentTool: '' })
    ).toBeNull()
    expect(
      resolveWorkspaceShortcut(keyEvent({ isComposing: true }), {
        ...base,
        active: true,
        currentTool: ''
      })
    ).toBeNull()
    expect(
      resolveWorkspaceShortcut(keyEvent({ defaultPrevented: true }), {
        ...base,
        active: true,
        currentTool: ''
      })
    ).toBeNull()
    expect(
      resolveWorkspaceShortcut(keyEvent({ target: shortcutTarget({ dialog: true }) }), {
        ...base,
        active: true,
        currentTool: ''
      })
    ).toBeNull()
    documentRef.querySelector.mockReturnValueOnce({})
    expect(
      resolveWorkspaceShortcut(keyEvent(), { ...base, active: true, currentTool: '' })
    ).toBeNull()

    // 分屏字号和搜索需要找到焦点所在面板或活动面板，找不到时不能吞掉按键。
    const noPanel = keyEvent({ key: '+', code: 'Equal' })
    expect(resolveWorkspaceShortcut(noPanel, { ...base, active: true, currentTool: '' })).toBeNull()
    expect(noPanel.preventDefault).not.toHaveBeenCalled()
    activePanel.mockReturnValueOnce(null)
    expect(
      resolveWorkspaceShortcut(keyEvent({ key: 'f', code: 'KeyF' }), {
        ...base,
        active: true,
        currentTool: ''
      })
    ).toBeNull()

    // 工具页内不处理面板字号/搜索。
    expect(
      resolveWorkspaceShortcut(keyEvent({ key: 'f', code: 'KeyF' }), {
        ...base,
        active: true,
        currentTool: 'doc'
      })
    ).toBeNull()
  })

  it('分屏面板快捷键作用于焦点面板块，工具页仍分发工作区命令', () => {
    useLinuxShortcuts()
    const panels = new Map()
    const panel = { zoom: vi.fn(), showFind: vi.fn() }
    const active = { zoom: vi.fn(), showFind: vi.fn() }
    panels.set(5, panel)
    const documentRef = { querySelector: vi.fn(() => null) }
    const activePanel = vi.fn(() => active)
    const zoomEvent = keyEvent({ key: '+', code: 'Equal', target: shortcutTarget({ panelKey: 5 }) })
    expect(
      resolveWorkspaceShortcut(zoomEvent, {
        active: true,
        currentTool: '',
        panels,
        activePanel,
        documentRef
      })
    ).toEqual({ kind: 'panel', command: 'Terminal:zoomIn', zoom: 1, panel })
    expect(zoomEvent.preventDefault).toHaveBeenCalled()
    expect(zoomEvent.stopPropagation).toHaveBeenCalled()
    expect(activePanel).not.toHaveBeenCalled()

    const findEvent = keyEvent({ key: 'f', code: 'KeyF' })
    expect(
      resolveWorkspaceShortcut(findEvent, {
        active: true,
        currentTool: '',
        panels,
        activePanel,
        documentRef
      })
    ).toEqual({ kind: 'panel', command: 'Terminal:find', zoom: undefined, panel: active })
    expect(activePanel).toHaveBeenCalledTimes(1)
  })

  it('输入框和画布组合键放行，普通命令防重入并拦截 repeat', () => {
    useLinuxShortcuts()
    const documentRef = { querySelector: vi.fn(() => null) }
    const ctx = {
      active: true,
      currentTool: '',
      panels: new Map(),
      activePanel: vi.fn(),
      documentRef
    }
    const otherPane = keyEvent({
      key: 'F6',
      code: 'F6',
      ctrlKey: false,
      target: shortcutTarget({ input: true })
    })
    expect(resolveWorkspaceShortcut(otherPane, ctx)).toBeNull()
    expect(otherPane.preventDefault).not.toHaveBeenCalled()
    expect(resolveWorkspaceShortcut(otherPane, { ...ctx, split: true })).toEqual({
      kind: 'command',
      command: 'Tab:focusOther'
    })
    const inputEvent = keyEvent({ target: shortcutTarget({ input: true }) })
    expect(resolveWorkspaceShortcut(inputEvent, ctx)).toBeNull()
    expect(inputEvent.preventDefault).not.toHaveBeenCalled()

    const switchEvent = keyEvent({ target: shortcutTarget({ elSwitch: true }) })
    expect(resolveWorkspaceShortcut(switchEvent, ctx)).toEqual({
      kind: 'command',
      command: 'Tab:newConnection'
    })
    expect(switchEvent.preventDefault).toHaveBeenCalled()

    const canvasEvent = keyEvent({
      key: 'd',
      code: 'KeyD',
      target: shortcutTarget({ keyboard: true })
    })
    expect(resolveWorkspaceShortcut(canvasEvent, ctx)).toBeNull()
    expect(canvasEvent.preventDefault).not.toHaveBeenCalled()
    const canvasCombo = keyEvent({
      key: 'd',
      code: 'KeyD',
      shiftKey: true,
      target: shortcutTarget({ keyboard: true })
    })
    expect(resolveWorkspaceShortcut(canvasCombo, ctx)).toEqual({
      kind: 'command',
      command: 'Tab:toggleAllConnections'
    })
    expect(canvasCombo.preventDefault).toHaveBeenCalled()

    // macOS 的 Command 组合键不交给远端画布。
    setShortcutPlatform('mac')
    restoreShortcuts()
    const canvasMeta = keyEvent({
      key: 'd',
      code: 'KeyD',
      ctrlKey: false,
      metaKey: true,
      target: shortcutTarget({ keyboard: true })
    })
    expect(resolveWorkspaceShortcut(canvasMeta, ctx)).toEqual({
      kind: 'command',
      command: 'Tab:split'
    })
    expect(canvasMeta.preventDefault).toHaveBeenCalled()

    useLinuxShortcuts()
    const repeatEvent = keyEvent({ repeat: true })
    expect(resolveWorkspaceShortcut(repeatEvent, ctx)).toBeNull()
    expect(repeatEvent.preventDefault).toHaveBeenCalled()
    expect(repeatEvent.stopPropagation).toHaveBeenCalled()
    expect(
      resolveWorkspaceShortcut(keyEvent({ key: 'z', code: 'Digit1' }), ctx)
    ).toBeNull()
  })

  it('分发全部工作区快捷键命令并处理全屏失败', async () => {
    useLinuxShortcuts()
    const tabs = ref([
      { key: 1, id: '1', locked: false },
      { key: 2, id: '2', locked: true },
      { key: 3, id: '3', locked: false }
    ])
    const selected = ref(1)
    const sidebar = {
      value: {
        edit: vi.fn(),
        toggleBottom: vi.fn(),
        toggle: vi.fn(),
        refresh: vi.fn()
      }
    }
    const panels = new Map()
    const terminal = {
      toggle: vi.fn(),
      toggleMode: vi.fn(),
      toggleWrap: vi.fn(),
      saveLog: vi.fn(),
      clear: vi.fn()
    }
    panels.set(1, terminal)
    const api = {
      tabs,
      terminals: computed(() => tabs.value),
      selected,
      panels,
      sidebar,
      message: ref(''),
      invoke: vi.fn(() => Promise.resolve()),
      select: vi.fn((key) => (selected.value = key)),
      add: vi.fn(() => true),
      focusOther: vi.fn(),
      reopen: vi.fn(),
      split: vi.fn(),
      toggleAll: vi.fn(),
      pin: vi.fn(),
      move: vi.fn(),
      remove: vi.fn(),
      showTool: vi.fn()
    }
    const run = (command) => runShortcutCommand(command, api)

    run('Tab:newConnection')
    expect(sidebar.value.edit).toHaveBeenCalledWith()
    run('Tab:loop')
    expect(api.add).toHaveBeenCalledWith()
    run('Tab:split')
    expect(api.split).toHaveBeenCalledWith('row')
    run('Tab:splitDown')
    expect(api.split).toHaveBeenCalledWith('column')
    run('View:toggleBottom')
    expect(sidebar.value.toggleBottom).toHaveBeenCalledTimes(1)
    run('Terminal:toggleMode')
    expect(terminal.toggleMode).toHaveBeenCalledTimes(1)
    run('Tab:focusOther')
    expect(api.focusOther).toHaveBeenCalledOnce()
    run('Tab:reopen')
    expect(api.reopen).toHaveBeenCalledOnce()
    run('Tab:close')
    expect(api.remove).toHaveBeenCalledWith(tabs.value[0])
    run('Tab:toggleConnection')
    expect(terminal.toggle).toHaveBeenCalledTimes(1)
    run('Tab:toggleAllConnections')
    expect(api.toggleAll).toHaveBeenCalledWith(false)
    tabs.value[1].locked = false
    run('Tab:toggleAllConnections')
    expect(api.toggleAll).toHaveBeenLastCalledWith(true)
    run('Terminal:toggleWordWrap')
    expect(terminal.toggleWrap).toHaveBeenCalledTimes(1)
    run('Terminal:saveLogAs')
    expect(terminal.saveLog).toHaveBeenCalledTimes(1)
    run('Terminal:clear')
    expect(terminal.clear).toHaveBeenCalledTimes(1)
    run('Tab:pinCurrent')
    expect(api.pin).toHaveBeenCalledWith(tabs.value[0])
    run('Tab:moveFirst')
    expect(api.move).toHaveBeenCalledWith(tabs.value[0], true)
    run('Tab:moveLast')
    expect(api.move).toHaveBeenCalledWith(tabs.value[0], false)
    run('CommandEditor:open')
    expect(api.showTool).toHaveBeenCalledWith('commands')
    run('ConnectionList:toggle')
    expect(sidebar.value.toggle).toHaveBeenCalledTimes(1)
    run('SerialPort:refresh')
    expect(sidebar.value.refresh).toHaveBeenCalledTimes(1)
    run('Tab:next')
    expect(api.select).toHaveBeenLastCalledWith(2)
    run('Tab:next')
    expect(api.select).toHaveBeenLastCalledWith(3)
    run('Tab:next')
    expect(api.select).toHaveBeenLastCalledWith(1)
    run('Tab:prev')
    expect(api.select).toHaveBeenLastCalledWith(3)
    run('Unknown:command')

    await run('Window:toggleFullscreen')
    expect(api.invoke).toHaveBeenCalledWith('fullscreen')
    api.invoke.mockRejectedValueOnce(Error('全屏失败'))
    await run('Window:toggleFullscreen')
    await Promise.resolve()
    expect(api.message.value).toBe('Error: 全屏失败')

    // 未选中标签时关闭、固定和移动操作不抛错。
    selected.value = 99
    run('Tab:close')
    run('Tab:pinCurrent')
    run('Tab:moveFirst')
    // 无选中标签时 close 将 undefined 交给 remove，由会话层安全忽略。
    expect(api.remove).toHaveBeenCalledTimes(2)
    expect(api.remove).toHaveBeenLastCalledWith(undefined)
  })
})
