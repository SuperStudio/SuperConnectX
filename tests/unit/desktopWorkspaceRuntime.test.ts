import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serialFor } from '../../native/desktop/ui/serialPreferences.js'
import { portLabel } from '../../native/desktop/ui/serialPorts.js'
import { terminalFontSize } from '../../native/desktop/ui/shortcuts.js'
import { workspaceState } from '../../native/desktop/ui/workspaceState.js'
import {
  applyWorkspaceLayout,
  buildWorkspaceSnapshot,
  resolveSshPin,
  restoreWorkspace,
  saveWorkspaceLayout,
  workspaceStorageKey
} from '../../native/desktop/ui/workspaceLayout.js'
import { createWorkspaceSessions } from '../../native/desktop/ui/workspaceSessions.js'
import { selectWorkspaceTab } from '../../native/desktop/ui/workspaceTabs.js'
import { createToolLabels, createWorkspaceTools } from '../../native/desktop/ui/workspaceTools.js'
import { createWorkspaceMcpBridge, sessionSummary } from '../../native/desktop/ui/workspaceMcp.js'
import { createFailureMonitor } from '../../native/desktop/ui/workspaceMonitor.js'
import { runWorkspaceSmoke } from '../../native/desktop/ui/workspaceSmoke.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('工作区布局持久化', () => {
  it('坏工具和重复标签只跳过该项，分屏、固定页、返回位置按新下标恢复', async () => {
    const restoreLayout = vi.fn()
    const message = ref('')
    const saved = {
      tabs: [
        { tool: 'missing' },
        { endpoint: { kind: 'ssh', password: 'secret' }, fixed: true },
        { tool: 'commands', protocol: 'bad' },
        { tool: 'doc', returnTo: 1 },
        { tool: 'doc' },
        { endpoint: { kind: 'loop' } }
      ],
      selected: 3,
      pinned: 5,
      previous: 1,
      secondary: [2, 5]
    }
    await restoreWorkspace({
      invoke: async () => ({}),
      restoreShortcuts: vi.fn(),
      sidebar: { value: { restore: vi.fn() } },
      tools: { commands: '命令', doc: '文档' },
      restoreLayout,
      storage: { getItem: () => JSON.stringify(saved) },
      storageReady: ref(false),
      message,
      mcp: { restore: async () => undefined }
    })
    const layout = restoreLayout.mock.calls[0][0]
    expect(layout).toMatchObject({ selected: 1, previous: 0, pinned: 2, secondary: [2] })
    expect(layout.tabs).toMatchObject([
      { fixed: true, endpoint: { kind: 'ssh' } },
      { tool: 'doc', returnTo: 0 },
      { endpoint: { kind: 'loop' } }
    ])
    expect(JSON.stringify(layout)).not.toContain('secret')
    expect(message.value).toContain('3')
  })

  it('所有标签损坏时不以空布局覆盖原存储，仍允许后台服务启动', async () => {
    for (const raw of ['{', '{"tabs":[{"tool":"removed"}]}']) {
      const preserveLayout = ref(false)
      const storageReady = ref(false)
      const mcp = { restore: vi.fn(async () => undefined) }
      await restoreWorkspace({
        invoke: async () => ({}),
        restoreShortcuts: vi.fn(),
        sidebar: { value: { restore: vi.fn() } },
        tools: {},
        restoreLayout: vi.fn(),
        storage: { getItem: () => raw },
        storageReady,
        preserveLayout,
        message: ref(''),
        mcp
      })
      expect(preserveLayout.value).toBe(true)
      expect(storageReady.value).toBe(true)
      expect(mcp.restore).toHaveBeenCalledOnce()
    }
  })

  it('快照包含离线连接、固定与分屏位置，工具标签不带连接数据', () => {
    const tabs = ref([
      { id: 'doc', key: 'doc', tool: true, title: '使用说明' },
      { id: '1', key: 1, title: '终端', connectionType: 'serial', label: '端口' },
      { id: '2', key: 2, title: '终端', connectionType: 'ssh', label: '主机', secondary: true }
    ])
    const panels = new Map([
      [1, { snapshot: () => ({ endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 115200 } }) }],
      [2, { snapshot: () => ({ endpoint: { kind: 'ssh', host: 'h', port: 22, user: 'u' } }) }]
    ])
    const layout = buildWorkspaceSnapshot({
      tabs,
      panels,
      fixed: ref(new Set(['2'])),
      selected: ref(2),
      previousTerminal: ref(1),
      pinned: ref(1),
      direction: ref('column'),
      ratio: ref(0.65),
      tools: { doc: '使用说明', commands: '预设命令' }
    })
    expect(layout).toMatchObject({
      selected: 2,
      previous: 1,
      pinned: 1,
      secondary: [2],
      direction: 'column',
      ratio: 0.65
    })
    expect(layout.tabs[0]).toEqual({ tool: 'doc', fixed: false })
    expect(layout.tabs[1]).toMatchObject({
      fixed: false,
      label: '端口',
      endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 115200 }
    })
    expect(layout.tabs[2]).toMatchObject({
      fixed: true,
      label: '主机',
      endpoint: { kind: 'ssh', host: 'h', port: 22, user: 'u' }
    })
  })

  it('保存跳过空布局，写入失败返回 false 并保留原存储', () => {
    const storage = { setItem: vi.fn() }
    expect(saveWorkspaceLayout(storage, null)).toBe(true)
    expect(storage.setItem).not.toHaveBeenCalled()
    const layout = { tabs: [], selected: 0 }
    expect(saveWorkspaceLayout(storage, layout)).toBe(true)
    expect(storage.setItem).toHaveBeenCalledWith(workspaceStorageKey, JSON.stringify(layout))

    const failing = { setItem: vi.fn(() => { throw Error('quota') }) }
    expect(saveWorkspaceLayout(failing, layout)).toBe(false)
  })

  it('只从同主机同端口的已保存 SSH 配置回填指纹', () => {
    const endpoint = { kind: 'ssh', host: 'h', port: 22 }
    const profiles = [
      { label: '同主机', endpoint: { ...endpoint, pin: 'SHA256:ok' } },
      { label: '串口', endpoint: { kind: 'serial', name: '/dev/cu.a' } }
    ]
    expect(resolveSshPin(endpoint, '同主机', profiles)).toBe('SHA256:ok')
    expect(resolveSshPin({ ...endpoint, host: 'other' }, '同主机', profiles)).toBe('')
    expect(resolveSshPin({ ...endpoint, port: 2222 }, '同主机', profiles)).toBe('')
    expect(resolveSshPin(endpoint, '串口', profiles)).toBe('')
    expect(resolveSshPin(endpoint, '不存在', profiles)).toBe('')
    expect(resolveSshPin({ kind: 'serial', name: '/dev/cu.a' }, '串口', profiles)).toBe('')
  })

  it('按位置重建标签、固定状态和分屏，并在挂载后恢复离线页', async () => {
    const tools = { doc: '使用说明', commands: '预设命令' }
    const layout = workspaceState(
      {
        tabs: [
          { tool: 'doc', fixed: true },
          {
            endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 115200 },
            label: '串口A',
            history: 1000,
            fontSize: 15,
            interactive: true,
            wrap: false,
            numbered: false,
            bottomHeight: 200
          },
          {
            endpoint: { kind: 'ssh', host: 'h', port: 22, user: 'u' },
            label: 'SSH 已存',
            fixed: true
          }
        ],
        selected: 1,
        previous: 2,
        pinned: 2,
        direction: 'column',
        ratio: 0.6
      },
      tools
    )
    const tabs = ref([])
    const fixed = ref(new Set())
    const previousTerminal = ref(null)
    const pinned = ref(null)
    const selected = ref(0)
    const direction = ref('row')
    const ratio = ref(0.5)
    let sequence = 0
    const add = vi.fn(() => {
      sequence++
      tabs.value.push({ key: sequence, id: String(sequence), title: '回环', connectionType: 'loop' })
      selected.value = sequence
      return true
    })
    const toolTab = vi.fn((tool) => ({ id: tool, key: tool, tool: true, title: tool }))
    const panels = new Map()
    const restoreSerial = vi.fn()
    const restoreSsh = vi.fn()
    panels.set(1, { restoreOffline: restoreSerial })
    panels.set(2, { restoreOffline: restoreSsh })
    const profiles = ref([
      { label: 'SSH 已存', endpoint: { kind: 'ssh', host: 'h', port: 22, pin: 'SHA256:pin' } }
    ])
    const nextTick = vi.fn(() => Promise.resolve())

    await applyWorkspaceLayout(layout, {
      tabs,
      add,
      fixed,
      previousTerminal,
      pinned,
      selected,
      direction,
      ratio,
      toolTab,
      profiles,
      panels,
      nextTick
    })

    expect(toolTab).toHaveBeenCalledWith('doc', undefined)
    expect(add).toHaveBeenCalledTimes(2)
    expect(tabs.value.map((t) => t.key)).toEqual(['doc', 1, 2])
    expect(tabs.value[0]).toMatchObject({ id: 'doc', key: 'doc', tool: true })
    expect(tabs.value[1].label).toBe('串口A')
    expect([...fixed.value].sort()).toEqual(['2', 'doc'])
    expect(previousTerminal.value).toBe(2)
    expect(pinned.value).toBe(2)
    expect(tabs.value.map((t) => !!t.secondary)).toEqual([true, true, false])
    expect(selected.value).toBe(1)
    expect(direction.value).toBe('column')
    expect(ratio.value).toBe(0.6)
    expect(nextTick).toHaveBeenCalledTimes(1)
    expect(restoreSerial).toHaveBeenCalledWith({
      ...layout.tabs[1],
      endpoint: { ...layout.tabs[1].endpoint, pin: '' }
    })
    expect(restoreSsh).toHaveBeenCalledWith({
      ...layout.tabs[2],
      endpoint: { ...layout.tabs[2].endpoint, pin: 'SHA256:pin' }
    })
  })

  it('恢复期间已有标签或布局为空时保留当前工作区', async () => {
    const tabs = ref([{ key: 9, id: '9', title: '用户标签' }])
    const add = vi.fn()
    const toolTab = vi.fn()
    const ctx = {
      tabs,
      add,
      fixed: ref(new Set()),
      previousTerminal: ref(null),
      pinned: ref(null),
      selected: ref(9),
      direction: ref('row'),
      ratio: ref(0.5),
      toolTab,
      profiles: ref([]),
      panels: new Map(),
      nextTick: vi.fn()
    }
    await applyWorkspaceLayout(workspaceState({ tabs: [{ endpoint: { kind: 'loop' } }] }, { doc: '使用说明' }), ctx)
    await applyWorkspaceLayout(null, ctx)
    expect(add).not.toHaveBeenCalled()
    expect(toolTab).not.toHaveBeenCalled()
    expect(tabs.value).toEqual([{ key: 9, id: '9', title: '用户标签' }])
    expect(ctx.selected.value).toBe(9)
  })

  it('恢复入口读取旧版偏好并在持久化状态损坏时提示，不阻塞 MCP 启动', async () => {
    const tools = { doc: '使用说明' }
    const saved = workspaceState(
      { tabs: [{ endpoint: { kind: 'loop' }, fixed: true }], selected: 0 },
      tools
    )
    const stored = new Map([[workspaceStorageKey, JSON.stringify(saved)]])
    const storage = { getItem: vi.fn((key) => stored.get(key) ?? null) }
    const restoreShortcuts = vi.fn()
    const sidebar = { value: { restore: vi.fn(() => Promise.resolve()) } }
    const restoreLayout = vi.fn(() => Promise.resolve())
    const storageReady = ref(false)
    const message = ref('')
    const invoke = vi.fn(() => Promise.resolve({ shortcuts: [{ action: 'Tab:close' }] }))
    const mcp = { restore: vi.fn(() => Promise.resolve()) }

    await restoreWorkspace({
      invoke,
      restoreShortcuts,
      sidebar,
      tools,
      restoreLayout,
      storage,
      storageReady,
      message,
      mcp
    })

    expect(invoke).toHaveBeenCalledWith('legacy_preferences')
    expect(restoreShortcuts).toHaveBeenCalledWith([{ action: 'Tab:close' }])
    expect(sidebar.value.restore).toHaveBeenCalledWith({ shortcuts: [{ action: 'Tab:close' }] })
    const expected = workspaceState(JSON.parse(JSON.stringify(saved)), tools)
    expect(JSON.stringify(restoreLayout.mock.calls[0][0])).toBe(JSON.stringify(expected))
    expect(storageReady.value).toBe(true)
    expect(message.value).toBe('')
    expect(mcp.restore).toHaveBeenCalledTimes(1)
  })

  it('旧版偏好失败时回退空配置，布局 JSON 或恢复过程异常时给出提示', async () => {
    const invoke = vi.fn(() => Promise.reject(Error('legacy unavailable')))
    const restoreShortcuts = vi.fn()
    const sidebar = { value: { restore: vi.fn(() => Promise.resolve()) } }
    const restoreLayout = vi.fn(() => Promise.resolve())
    const storageReady = ref(false)
    const message = ref('')
    const mcp = { restore: vi.fn(() => Promise.resolve()) }
    await restoreWorkspace({
      invoke,
      restoreShortcuts,
      sidebar,
      tools: { doc: '使用说明' },
      restoreLayout,
      storage: { getItem: () => '{bad json' },
      storageReady,
      message,
      mcp
    })
    expect(restoreShortcuts).toHaveBeenCalledWith(undefined)
    expect(sidebar.value.restore).toHaveBeenCalledWith({})
    expect(restoreLayout).not.toHaveBeenCalled()
    expect(message.value).toBe('无法读取工作区布局')
    expect(storageReady.value).toBe(true)

    const message2 = ref('')
    const restoreLayoutFail = vi.fn(() => Promise.reject(Error('bad layout')))
    await restoreWorkspace({
      invoke: vi.fn(() => Promise.resolve({})),
      restoreShortcuts: vi.fn(),
      sidebar,
      tools: {},
      restoreLayout: restoreLayoutFail,
      storage: { getItem: () => null },
      storageReady: ref(false),
      message: message2,
      mcp: { restore: vi.fn(() => Promise.resolve()) }
    })
    expect(message2.value).toBe('无法读取工作区布局')
  })

  it('MCP 恢复失败异步写入提示，不等待启动完成', async () => {
    let rejectMcp
    const mcp = {
      restore: vi.fn(
        () =>
          new Promise((_, reject) => {
            rejectMcp = reject
          })
      )
    }
    const message = ref('')
    const storageReady = ref(false)
    await restoreWorkspace({
      invoke: vi.fn(() => Promise.resolve({})),
      restoreShortcuts: vi.fn(),
      sidebar: { value: { restore: vi.fn(() => Promise.resolve()) } },
      tools: {},
      restoreLayout: vi.fn(() => Promise.resolve()),
      storage: { getItem: () => null },
      storageReady,
      message,
      mcp
    })
    expect(storageReady.value).toBe(true)
    expect(message.value).toBe('')
    rejectMcp(Error('mcp down'))
    await Promise.resolve()
    await Promise.resolve()
    expect(message.value).toBe('MCP 启动失败，Error: mcp down')
  })
})

function sessionsSetup(overrides = {}) {
  const tabs = ref([])
  const selected = ref(0)
  const pinned = ref(null)
  const previousTerminal = ref(null)
  const fixed = ref(new Set())
  const message = ref('')
  const defaultHistory = ref(1000)
  const panels = new Map()
  const sidebar = { value: { edit: vi.fn(), editRemark: vi.fn() } }
  const devices = ref([])
  const portsMonitor = {
    scanned: ref(true),
    devices,
    refresh: vi.fn(async () => devices.value)
  }
  const groupTabs = vi.fn()
  const showTool = vi.fn()
  const emitFtpProfile = vi.fn()
  const select = vi.fn((key) => {
    selected.value = key
  })
  const visible = (tab) => tab.key === selected.value || tab.key === pinned.value
  const invoke = vi.fn()
  const nextTick = vi.fn(() => Promise.resolve())
  const sessions = createWorkspaceSessions({
    invoke,
    portsMonitor,
    tabs,
    terminals: computed(() => tabs.value.filter((t) => !t.tool)),
    selected,
    pinned,
    previousTerminal,
    fixed,
    panels,
    message,
    sidebar,
    defaultHistory,
    isFtpLocked: () => overrides.ftpLocked ?? false,
    select,
    visible,
    showTool,
    emitFtpProfile,
    groupTabs,
    ...overrides,
    nextTick: overrides.nextTick ?? nextTick
  })
  return {
    tabs,
    selected,
    pinned,
    previousTerminal,
    fixed,
    message,
    defaultHistory,
    panels,
    sidebar,
    devices,
    portsMonitor,
    groupTabs,
    showTool,
    emitFtpProfile,
    select,
    invoke,
    nextTick,
    sessions
  }
}

describe('工作区标签会话生命周期', () => {
  it('中键关闭沿用固定与断开保护，恢复只用白名单快照和新的离线会话', async () => {
    const setup = sessionsSetup()
    const { sessions, tabs, fixed, panels, invoke } = setup
    sessions.add()
    const tab = tabs.value[0]
    const restoreOffline = vi.fn()
    panels.set(1, {
      snapshot: () => ({
        endpoint: { kind: 'ssh', host: 'host', password: 'secret' },
        input: 'draft',
        session: 7
      })
    })
    panels.set(2, { restoreOffline })
    fixed.value.add(tab.id)
    await sessions.remove(tab)
    expect(sessions.canReopen.value).toBe(false)
    fixed.value.clear()
    await sessions.remove(tab)
    expect(sessions.canReopen.value).toBe(true)
    await sessions.reopen()
    expect(tabs.value[0].key).toBe(2)
    expect(restoreOffline.mock.calls[0][0].endpoint).toEqual({ kind: 'ssh', host: 'host' })
    expect(restoreOffline.mock.calls[0][0]).not.toHaveProperty('input')
    expect(invoke).not.toHaveBeenCalled()
    await sessions.remove(tabs.value[0], false)
    expect(sessions.canReopen.value).toBe(false)
  })

  it('恢复 SSH 只从匹配的保存配置取指纹，恢复串口复用现有实例', async () => {
    const profiles = ref([
      { label: 'saved', endpoint: { kind: 'ssh', host: 'example', port: 22, pin: 'trusted' } }
    ])
    const { sessions, tabs, panels, selected } = sessionsSetup({ profiles })
    sessions.add()
    tabs.value[0].label = 'saved'
    panels.set(1, {
      snapshot: () => ({ endpoint: { kind: 'ssh', host: 'example', port: 22, pin: 'untrusted' } })
    })
    const restoreOffline = vi.fn()
    panels.set(2, {
      restoreOffline,
      snapshot: () => ({ endpoint: { kind: 'serial', name: 'COM2' } })
    })
    await sessions.remove(tabs.value[0])
    await sessions.reopen()
    expect(restoreOffline.mock.calls[0][0].endpoint.pin).toBe('trusted')
    await sessions.remove(tabs.value[0])
    sessions.add()
    tabs.value[0].comName = 'COM2'
    sessions.add()
    await sessions.reopen()
    expect(tabs.value).toHaveLength(2)
    expect(selected.value).toBe(3)
  })

  it('恢复命令页保留协议并复用已开标签，右栏双击新建留在右栏', async () => {
    const openCommands = vi.fn()
    const { sessions, tabs, pinned } = sessionsSetup({ openCommands, tools: { commands: '命令' } })
    sessions.add()
    pinned.value = 1
    sessions.add(true, true)
    expect(tabs.value.at(-1).secondary).toBe(true)
    const tool = { tool: true, id: 'commands-ssh', key: 'commands-ssh', protocol: 'ssh' }
    tabs.value.push(tool)
    await sessions.remove(tool)
    await sessions.reopen()
    expect(openCommands).toHaveBeenCalledWith('ssh', expect.anything())
    expect(sessions.canReopen.value).toBe(false)
  })

  it('新增回环标签遵守并发上限和激活选项', () => {
    const ctx = sessionsSetup()
    expect(ctx.sessions.add()).toBe(true)
    expect(ctx.tabs.value).toHaveLength(1)
    expect(ctx.tabs.value[0]).toEqual({
      key: 1,
      id: '1',
      title: '回环',
      connectionType: 'loop',
      locked: false,
      phase: 'disconnected',
      history: 1000
    })
    expect(ctx.selected.value).toBe(1)
    expect(ctx.sessions.add(false)).toBe(true)
    expect(ctx.selected.value).toBe(1)
    expect(ctx.tabs.value).toHaveLength(2)
    ctx.message.value = '旧提示'
    ctx.sessions.add(false)
    expect(ctx.message.value).toBe('')

    ctx.tabs.value = Array.from({ length: 32 }, (_, i) => ({
      key: i + 1,
      id: String(i + 1),
      title: '回环'
    }))
    expect(ctx.sessions.add()).toBe(false)
    expect(ctx.message.value).toBe('最多同时打开 32 个标签')
    expect(ctx.tabs.value).toHaveLength(32)
  })

  it('FTP 配置只切换工具页或在编辑模式打开侧栏编辑', async () => {
    const ctx = sessionsSetup()
    const profile = {
      label: 'FTP',
      endpoint: { kind: 'ftp', ftpMode: 'server', host: 'h', port: 2121 }
    }
    await ctx.sessions.open(profile)
    expect(ctx.showTool).toHaveBeenCalledWith('ftpServer')
    expect(ctx.emitFtpProfile).toHaveBeenCalledWith(profile.endpoint)
    expect(ctx.emitFtpProfile.mock.calls[0][0]).not.toBe(profile.endpoint)
    expect(ctx.tabs.value).toHaveLength(0)

    await ctx.sessions.open({ ...profile, endpoint: { ...profile.endpoint, ftpMode: 'client' } })
    expect(ctx.showTool).toHaveBeenLastCalledWith('ftp')
    await ctx.sessions.open(profile, true)
    expect(ctx.sidebar.value.edit).toHaveBeenCalledWith(profile)
    expect(ctx.showTool).toHaveBeenCalledTimes(2)
  })

  it('重复打开串口复用标签，按配置、建连状态和编辑模式决定动作', async () => {
    const ctx = sessionsSetup()
    ctx.devices.value = [{ path: '/dev/cu.a' }]
    const existing = {
      key: 5,
      id: '5',
      comName: '/dev/cu.a',
      locked: false,
      label: '旧备注'
    }
    ctx.tabs.value.push(existing)
    const panel = { toggle: vi.fn(), openProfile: vi.fn() }
    ctx.panels.set(5, panel)
    const profile = {
      label: '配置',
      endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 115200 }
    }

    await ctx.sessions.open(profile)
    expect(ctx.select).toHaveBeenCalledWith(5)
    expect(existing.label).toBe('配置')
    expect(panel.openProfile).toHaveBeenCalledWith(profile, false)
    expect(ctx.tabs.value).toHaveLength(1)

    const plain = { endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 9600 } }
    existing.label = '保留'
    await ctx.sessions.open(plain)
    expect(panel.toggle).toHaveBeenCalledTimes(1)
    expect(panel.openProfile).toHaveBeenCalledTimes(1)
    expect(existing.label).toBe('保留')

    await ctx.sessions.open(profile, true)
    expect(panel.openProfile).toHaveBeenLastCalledWith(profile, true)
    expect(existing.label).toBe('配置')

    for (const flag of ['locked', 'openingPath', 'closing']) {
      const fresh = sessionsSetup()
      fresh.devices.value = [{ path: '/dev/cu.a' }]
      const tab = {
        key: 5,
        id: '5',
        comName: '/dev/cu.a',
        locked: false,
        label: '原'
      }
      tab[flag] = flag === 'openingPath' ? '/dev/cu.a' : true
      fresh.tabs.value.push(tab)
      const panel = { toggle: vi.fn(), openProfile: vi.fn() }
      fresh.panels.set(5, panel)
      await fresh.sessions.open(profile)
      expect(fresh.select).toHaveBeenCalledWith(5)
      expect(panel.toggle).not.toHaveBeenCalled()
      expect(panel.openProfile).not.toHaveBeenCalled()
      expect(tab.label).toBe('原')
    }
  })

  it('新建串口或网络标签设置建连标记，并在成功或失败后清理', async () => {
    const ctx = sessionsSetup()
    ctx.devices.value = [{ path: '/dev/cu.a' }]
    const seen = []
    const local = sessionsSetup({
      nextTick: vi.fn(async () => {
        seen.push(local.tabs.value.at(-1)?.openingPath)
      })
    })
    local.devices.value = [{ path: '/dev/cu.a' }]
    const panel = { openProfile: vi.fn(() => Promise.resolve()) }
    local.panels.set(1, panel)
    const profile = {
      label: '串口A',
      endpoint: { kind: 'serial', name: '/dev/cu.a', baud: 115200 }
    }
    await local.sessions.open(profile)
    expect(seen).toEqual(['/dev/cu.a'])
    expect(local.tabs.value).toHaveLength(1)
    expect(local.tabs.value[0]).toMatchObject({ key: 1, label: '串口A' })
    expect(local.tabs.value[0].openingPath).toBeNull()
    expect(panel.openProfile).toHaveBeenCalledWith(profile, false)

    // 打开失败仍清除 openingPath，避免标签永久不可再次打开。
    const failing = sessionsSetup()
    failing.devices.value = [{ path: '/dev/cu.a' }]
    failing.panels.set(1, {
      openProfile: vi.fn(() => Promise.reject(Error('打开失败')))
    })
    const badProfile = { endpoint: { kind: 'serial', name: '/dev/cu.a' } }
    await expect(failing.sessions.open(badProfile)).rejects.toThrow('打开失败')
    expect(failing.tabs.value[0].openingPath).toBeNull()
    expect(failing.tabs.value[0].label).toBeUndefined()

    // 空的干净回环页复用，已有标签或非回环页需要新开标签。
    ctx.tabs.value = [{ key: 9, id: '9', connectionType: 'loop', locked: false }]
    ctx.selected.value = 9
    const loopPanel = { openProfile: vi.fn(() => Promise.resolve()) }
    ctx.panels.set(9, loopPanel)
    await ctx.sessions.open(profile)
    expect(ctx.tabs.value).toHaveLength(1)
    expect(loopPanel.openProfile).toHaveBeenCalledWith(profile, false)
    expect(ctx.tabs.value[0].openingPath).toBeNull()

    ctx.tabs.value[0].label = '已有标题'
    const nextPanel = { openProfile: vi.fn(() => Promise.resolve()) }
    ctx.panels.set(1, nextPanel)
    await ctx.sessions.open(profile)
    expect(ctx.tabs.value).toHaveLength(2)
    expect(ctx.selected.value).toBe(1)
    expect(nextPanel.openProfile).toHaveBeenCalledWith(profile, false)
    expect(ctx.tabs.value[0].openingPath).toBeNull()
    expect(ctx.tabs.value[1].openingPath).toBeNull()

    const network = { label: '网络', endpoint: { kind: 'tcp', host: 'h', port: 1 } }
    const networkContext = sessionsSetup()
    networkContext.panels.set(1, { openProfile: vi.fn(() => Promise.resolve()) })
    await networkContext.sessions.open(network)
    expect(networkContext.tabs.value).toHaveLength(1)
    expect(networkContext.tabs.value[0].label).toBe('网络')
    expect(networkContext.tabs.value[0].openingPath).toBeNull()
  })

  it('旧版串口导入补全波特率、固定、选择并跳过重复与超额端口', async () => {
    const ctx = sessionsSetup()
    ctx.portsMonitor.scanned.value = false
    ctx.portsMonitor.refresh = vi.fn(async () => {
      ctx.portsMonitor.scanned.value = true
      return ctx.devices.value
    })
    ctx.devices.value = [{ path: '/dev/cu.a' }, { path: '/dev/cu.b' }]
    const restoreA = vi.fn()
    const restoreB = vi.fn()
    ctx.panels.set(1, { restoreOffline: restoreA })
    ctx.panels.set(2, { restoreOffline: restoreB })
    ctx.invoke.mockResolvedValueOnce([
      { name: '/dev/cu.a', baud: 115200, fixed: true },
      { name: '/dev/cu.b', selected: true },
      { name: '/dev/cu.a', baud: 9600 }
    ])
    const result = await ctx.sessions.importSerialTabs()
    expect(result).toEqual({ added: 2, skipped: 1 })
    expect(ctx.invoke).toHaveBeenCalledWith('legacy_serial_tabs')
    expect(ctx.portsMonitor.refresh).toHaveBeenCalledTimes(1)
    expect(ctx.tabs.value.map((t) => t.key)).toEqual([1, 2])
    expect([...ctx.fixed.value]).toEqual(['1'])
    expect(ctx.selected.value).toBe(2)
    expect(ctx.groupTabs).toHaveBeenCalledTimes(1)
    expect(ctx.tabs.value.every((t) => t.openingPath === null)).toBe(true)
    const expectedA = serialFor('/dev/cu.a')
    expectedA.baud = 115200
    expect(restoreA).toHaveBeenCalledWith({
      endpoint: expectedA,
      fontSize: terminalFontSize(expectedA.fontSize),
      interactive: !!expectedA.interactive,
      wrap: expectedA.wrap,
      numbered: expectedA.numbered
    })
    const endpointB = restoreB.mock.calls[0][0].endpoint
    expect(endpointB).toMatchObject({ kind: 'serial', name: '/dev/cu.b', baud: 9600 })
    expect(restoreB.mock.calls[0][0]).toMatchObject({
      fontSize: terminalFontSize(endpointB.fontSize),
      interactive: false,
      wrap: endpointB.wrap,
      numbered: endpointB.numbered
    })
    expect(ctx.nextTick.mock.calls.length).toBeGreaterThanOrEqual(2)

    // 已有端口与超限情况下不调用刷新或改变选中项。
    const skipped = sessionsSetup()
    skipped.tabs.value.push({ key: 9, id: '9', comName: '/dev/cu.a' })
    skipped.selected.value = 9
    skipped.invoke.mockResolvedValueOnce([{ name: '/dev/cu.a' }])
    await expect(skipped.sessions.importSerialTabs()).resolves.toEqual({ added: 0, skipped: 1 })
    expect(skipped.portsMonitor.refresh).not.toHaveBeenCalled()
    expect(skipped.groupTabs).not.toHaveBeenCalled()
    expect(skipped.selected.value).toBe(9)

    const full = sessionsSetup()
    full.devices.value = [{ path: '/dev/cu.c' }]
    full.tabs.value = Array.from({ length: 32 }, (_, i) => ({
      key: i + 1,
      id: String(i + 1)
    }))
    full.invoke.mockResolvedValueOnce([{ name: '/dev/cu.c' }])
    await expect(full.sessions.importSerialTabs()).resolves.toEqual({ added: 0, skipped: 1 })
    expect(full.tabs.value).toHaveLength(32)
  })

  it('关闭标签尊重固定、FTP 锁定和进行中状态', async () => {
    const ctx = sessionsSetup()
    await ctx.sessions.remove(null)
    const fixedTab = { key: 1, id: '1', locked: false }
    ctx.tabs.value.push(fixedTab)
    ctx.fixed.value.add('1')
    await ctx.sessions.remove(fixedTab)
    expect(ctx.tabs.value).toHaveLength(1)

    const unocked = sessionsSetup({ ftpLocked: true })
    const ftp = { key: 'ftp', id: 'ftp', tool: true, locked: false }
    unocked.tabs.value.push(ftp)
    await unocked.sessions.remove(ftp)
    expect(unocked.message.value).toBe('请先断开 FTP 连接')
    expect(unocked.tabs.value).toHaveLength(1)
    unocked.message.value = ''

    const guards = sessionsSetup()
    for (const flag of ['busy', 'openingPath', 'closing']) {
      const tab = { key: 2, id: '2', locked: false, [flag]: true }
      guards.tabs.value = [tab]
      const panel = { closeSession: vi.fn() }
      guards.panels.set(tab.key, panel)
      await guards.sessions.remove(tab)
      expect(guards.tabs.value).toHaveLength(1)
      expect(panel.closeSession).not.toHaveBeenCalled()
    }
  })

  it('锁定标签关闭失败保留提示，关闭后重新检查锁定与固定竞态', async () => {
    const failed = sessionsSetup()
    const tab = { key: 1, id: '1', locked: true, session: 7 }
    failed.tabs.value.push(tab)
    const panel = { closeSession: vi.fn(() => Promise.resolve(false)) }
    failed.panels.set(1, panel)
    await failed.sessions.remove(tab)
    expect(panel.closeSession).toHaveBeenCalledWith(7)
    expect(failed.message.value).toBe('断开或写入日志失败，已保留标签')
    expect(failed.tabs.value.some((item) => item.key === 1)).toBe(true)
    expect(tab.closing).toBe(false)

    const stillLocked = sessionsSetup()
    const lockedTab = { key: 1, id: '1', locked: true, session: 8 }
    stillLocked.tabs.value.push(lockedTab)
    let release
    const pending = new Promise((resolve) => (release = resolve))
    stillLocked.panels.set(1, {
      closeSession: vi.fn(async () => {
        await pending
        lockedTab.locked = true
        return true
      })
    })
    const closing = stillLocked.sessions.remove(lockedTab)
    expect(lockedTab.closing).toBe(true)
    release()
    await closing
    expect(stillLocked.tabs.value.some((item) => item.key === 1)).toBe(true)
    expect(lockedTab.closing).toBe(false)

    const becameFixed = sessionsSetup()
    const fixedDuringClose = { key: 1, id: '1', locked: true, session: 9 }
    becameFixed.tabs.value.push(fixedDuringClose)
    becameFixed.panels.set(1, {
      closeSession: vi.fn(async () => {
        fixedDuringClose.locked = false
        becameFixed.fixed.value.add('1')
        return true
      })
    })
    await becameFixed.sessions.remove(fixedDuringClose)
    expect(becameFixed.tabs.value.some((item) => item.key === 1)).toBe(true)
  })

  it('成功关闭清理分屏和上一标签，关闭活动终端后按旧版选中末页', async () => {
    const ctx = sessionsSetup()
    const one = { key: 1, id: '1', locked: true, session: 10 }
    const two = { key: 2, id: '2', locked: false, secondary: true }
    ctx.tabs.value = [one, two]
    ctx.selected.value = 2
    ctx.pinned.value = 1
    ctx.previousTerminal.value = 1
    ctx.panels.set(1, {
      closeSession: vi.fn(async () => {
        one.locked = false
        return true
      })
    })
    await ctx.sessions.remove(one)
    expect(ctx.tabs.value).toEqual([two])
    expect(ctx.pinned.value).toBeNull()
    expect(ctx.previousTerminal.value).toBeNull()
    expect(ctx.selected.value).toBe(2)

    const selectedCtx = sessionsSetup()
    const a = { key: 1, id: '1', locked: false, title: 'A' }
    const b = { key: 2, id: '2', locked: false, title: 'B' }
    const c = { key: 3, id: '3', locked: false, title: 'C' }
    selectedCtx.tabs.value = [a, b, c]
    selectedCtx.selected.value = 2
    await selectedCtx.sessions.remove(b)
    expect(selectedCtx.select).toHaveBeenCalledWith(3)
    expect(selectedCtx.tabs.value.map((t) => t.key)).toEqual([1, 3])

    const emptyCtx = sessionsSetup()
    const only = { key: 1, id: '1', locked: false }
    emptyCtx.tabs.value = [only]
    emptyCtx.selected.value = 1
    await emptyCtx.sessions.remove(only)
    expect(emptyCtx.tabs.value).toEqual([])
    expect(emptyCtx.selected.value).toBe(0)

    // 关闭活动工具标签时优先回到最近使用的终端标签。
    const toolCtx = sessionsSetup()
    const first = { key: 1, id: '1', locked: false }
    const tool = { key: 'doc', id: 'doc', tool: true }
    const second = { key: 2, id: '2', locked: false }
    toolCtx.tabs.value = [first, tool, second]
    toolCtx.selected.value = 'doc'
    toolCtx.previousTerminal.value = 1
    await toolCtx.sessions.remove(tool)
    expect(toolCtx.select).toHaveBeenCalledWith(1)

    const toolUnselected = sessionsSetup()
    const plain = { key: 1, id: '1', locked: false }
    const doc = { key: 'doc', id: 'doc', tool: true }
    toolUnselected.tabs.value = [plain, doc]
    toolUnselected.selected.value = 1
    await toolUnselected.sessions.remove(doc)
    expect(toolUnselected.select).not.toHaveBeenCalled()
    expect(toolUnselected.tabs.value).toEqual([plain])
  })

  it('从另一栏打开工具再切换工具，关闭时回到被覆盖的终端且不抢另一栏焦点', async () => {
    const ctx = sessionsSetup()
    const { tabs, selected, pinned, sessions } = ctx
    ctx.select.mockImplementation((key) => selectWorkspaceTab(ctx, key))
    tabs.value = [
      { key: 1, id: '1' },
      { key: 2, id: '2', secondary: true },
      { key: 3, id: '3' },
      { key: 'doc', id: 'doc', tool: true },
      { key: 'ascii', id: 'ascii', tool: true }
    ]
    selected.value = 2
    pinned.value = 1
    const [first, right, , doc, ascii] = tabs.value
    ctx.select(doc.key)
    ctx.select(ascii.key)
    ctx.select(right.key)
    await sessions.remove(ascii)
    expect([selected.value, pinned.value]).toEqual([2, 1])
    ctx.select(doc.key)
    ctx.select(right.key)
    ctx.select(doc.key)
    await sessions.remove(doc)
    expect([selected.value, pinned.value]).toEqual([first.key, right.key])
  })

  it('分屏保存并重建协议、固定状态和返回终端，原终端已关闭时安全补位', async () => {
    const ctx = sessionsSetup()
    const { tabs, selected, pinned, fixed, sessions, panels } = ctx
    const tools = createToolLabels()
    ctx.select.mockImplementation((key) => selectWorkspaceTab(ctx, key))
    const { toolTab } = createWorkspaceTools({ ...ctx, tools, translate: (_, fallback) => fallback })
    const layoutCtx = {
      ...ctx, tools, toolTab, add: sessions.add, profiles: ref([]), direction: ref('row'), ratio: ref(0.5)
    }
    for (let i = 1; i <= 3; i++) {
      sessions.add(false)
      panels.set(i, { snapshot: () => ({ endpoint: { kind: 'loop' } }) })
    }
    tabs.value.push(toolTab('commands', 'ssh'), toolTab('commands', 'udp'))
    tabs.value[1].secondary = true
    tabs.value[4].secondary = true
    selected.value = 1
    pinned.value = 2
    ctx.select(tabs.value[3].key)
    ctx.select(tabs.value[4].key)
    fixed.value.add(tabs.value[4].id)
    const saved = buildWorkspaceSnapshot(layoutCtx)
    expect(saved?.tabs.slice(3)).toEqual([
      { tool: 'commands', protocol: 'ssh', fixed: false, returnTo: 0 },
      { tool: 'commands', protocol: 'udp', fixed: true, returnTo: 1 }
    ])
    tabs.value = []
    fixed.value.clear()
    selected.value = 0
    pinned.value = null
    await applyWorkspaceLayout(workspaceState(JSON.parse(JSON.stringify(saved)), tools), layoutCtx)
    const [first, second, third, ssh, udp] = tabs.value
    expect(first.key).toBe(4)
    expect([selected.value, pinned.value]).toEqual(['commands-udp', 'commands-ssh'])
    expect(fixed.value.has(udp.id)).toBe(true)
    expect(ssh.returnTo).toBe(first.key)
    expect(udp.returnTo).toBe(second.key)
    await sessions.remove(first)
    await sessions.remove(ssh)
    expect([selected.value, pinned.value]).toEqual([udp.key, third.key])
    fixed.value.clear()
    await sessions.remove(udp)
    expect([selected.value, pinned.value]).toEqual([second.key, third.key])
  })

  it('分屏关闭可见标签优先在原侧补位，直到空侧才合并', async () => {
    const ctx = sessionsSetup()
    ctx.tabs.value = [
      { key: 1, id: '1' },
      { key: 2, id: '2', secondary: true },
      { key: 3, id: '3' },
      { key: 4, id: '4', secondary: true }
    ]
    ctx.selected.value = 3
    ctx.pinned.value = 2
    await ctx.sessions.remove(ctx.tabs.value[1])
    expect([ctx.selected.value, ctx.pinned.value]).toEqual([3, 4])
    await ctx.sessions.remove(ctx.tabs.value[1])
    expect([ctx.selected.value, ctx.pinned.value]).toEqual([1, 4])
    await ctx.sessions.remove(ctx.tabs.value[0])
    expect([ctx.selected.value, ctx.pinned.value]).toEqual([4, null])
    expect(ctx.tabs.value[0].secondary).toBeFalsy()
  })

  it('同步重命名同源标签，仅对已连接串口发送断开', async () => {
    const ctx = sessionsSetup()
    ctx.tabs.value = [
      { key: 1, id: '1', label: '原名', comName: '/dev/cu.a', connected: true, session: 3 },
      { key: 2, id: '2', label: '原名', comName: '/dev/cu.b', connected: false },
      { key: 3, id: '3', label: '其他' }
    ]
    ctx.sessions.rename('原名', '新名')
    expect(ctx.tabs.value.map((t) => t.label)).toEqual(['新名', '新名', '其他'])
    const closeA = vi.fn(() => Promise.resolve(true))
    const closeB = vi.fn(() => Promise.resolve(true))
    ctx.panels.set(1, { closeSession: closeA })
    ctx.panels.set(2, { closeSession: closeB })
    ctx.devices.value = [{ path: '/dev/cu.a' }, { path: '/dev/cu.b' }]
    await ctx.sessions.disconnect('/dev/cu.a')
    expect(closeA).toHaveBeenCalledWith(3)
    await ctx.sessions.disconnect('/dev/cu.b')
    expect(closeB).not.toHaveBeenCalled()
    await ctx.sessions.disconnect('/dev/cu.missing')
    expect(closeA).toHaveBeenCalledTimes(1)
  })
})

describe('工作区 MCP 桥接与后台断线检查', () => {
  it('公开会话摘要区分串口、网络、回环与所有权', () => {
    const panels = new Map()
    panels.set(1, { snapshot: () => ({ endpoint: { kind: 'serial', name: '/dev/cu.a' } }) })
    panels.set(2, {
      snapshot: () => ({ endpoint: { kind: 'tcp', host: '127.0.0.1', port: 9000 } })
    })
    panels.set(3, { snapshot: () => ({ endpoint: { kind: 'loop' } }) })

    expect(
      sessionSummary(
        { key: 1, session: 9, connectionType: 'serial', comName: '/dev/cu.a', aiSession: 9 },
        panels
      )
    ).toEqual({
      sessionId: '9',
      connectionType: 'serial',
      name: portLabel('/dev/cu.a'),
      endpoint: '/dev/cu.a',
      owner: 'ai',
      state: 'connected'
    })
    expect(
      sessionSummary({ key: 2, session: 10, connectionType: 'tcp', label: '服务器' }, panels)
    ).toMatchObject({ name: '服务器', endpoint: '127.0.0.1:9000', owner: 'user' })
    expect(
      sessionSummary({ key: 3, session: 11, connectionType: 'loop', title: '回环' }, panels)
    ).toMatchObject({ name: '回环', endpoint: 'loop', owner: 'user' })
  })

  function mcpSetup(overrides = {}) {
    const tabs = ref([])
    const selected = ref(1)
    const profiles = ref([])
    const storageReady = ref(true)
    const devices = ref([{ path: '/dev/cu.a' }])
    const portsMonitor = {
      devices,
      refresh: vi.fn(async () => devices.value)
    }
    const panels = new Map()
    let sequence = 0
    const add = vi.fn(() => {
      sequence++
      tabs.value.push({
        key: sequence,
        id: String(sequence),
        title: '回环',
        connectionType: 'loop',
        locked: false
      })
      return true
    })
    const remove = vi.fn(async () => {})
    const nextTick = vi.fn(() => Promise.resolve())
    const bridge = createWorkspaceMcpBridge({
      nextTick,
      tabs,
      terminals: computed(() => tabs.value.filter((t) => !t.tool)),
      selected,
      panels,
      profiles,
      portsMonitor,
      storageReady,
      add,
      remove,
      ...overrides
    })
    return {
      tabs,
      selected,
      profiles,
      storageReady,
      devices,
      portsMonitor,
      panels,
      add,
      remove,
      nextTick,
      bridge
    }
  }

  it('列出已连接会话并报告存储未就绪', () => {
    const ctx = mcpSetup()
    const connected = { key: 1, session: 5, connectionType: 'loop', connected: true, title: '回环' }
    const offline = { key: 2, session: 6, connectionType: 'loop', connected: false }
    ctx.tabs.value = [connected, offline, { key: 3, tool: true }]
    ctx.panels.set(1, { snapshot: () => ({ endpoint: { kind: 'loop' } }) })
    expect(ctx.bridge.list()).toEqual([
      {
        sessionId: '5',
        connectionType: 'loop',
        name: '回环',
        endpoint: 'loop',
        owner: 'user',
        state: 'connected'
      }
    ])
    ctx.storageReady.value = false
    expect(ctx.bridge.testing()).toBe(true)
    ctx.storageReady.value = true
    expect(ctx.bridge.testing()).toBe(false)
  })

  it('已保存连接校验类型、端口存在性和刷新期间配置变化', async () => {
    const ctx = mcpSetup()
    await expect(ctx.bridge.startSaved('missing', () => true)).rejects.toThrow(
      'Saved connection not found'
    )
    ctx.profiles.value = [
      { id: 'dup', label: 'A', endpoint: { kind: 'loop' } },
      { id: 'dup', label: 'B', endpoint: { kind: 'loop' } }
    ]
    await expect(ctx.bridge.startSaved('dup', () => true)).rejects.toThrow(
      'Saved connection not found'
    )

    ctx.profiles.value = [
      { id: 'ftp', label: 'FTP', endpoint: { kind: 'ftp' } },
      { id: 'ssh', label: 'SSH', endpoint: { kind: 'ssh', host: 'h', port: 22 } }
    ]
    await expect(ctx.bridge.startSaved('ftp', () => true)).rejects.toThrow(
      'Open FTP from the desktop'
    )
    await expect(ctx.bridge.startSaved('ssh', () => true)).rejects.toThrow(
      'SSH requires user authentication'
    )

    ctx.profiles.value = [
      { id: 'serial', label: '串口', endpoint: { kind: 'serial', name: '/dev/cu.missing' } }
    ]
    await expect(ctx.bridge.startSaved('serial', () => true)).rejects.toThrow('Port not found')
    expect(ctx.portsMonitor.refresh).toHaveBeenCalledTimes(1)

    const profile = { id: 'serial', label: '串口', endpoint: { kind: 'serial', name: '/dev/cu.a' } }
    ctx.profiles.value = [profile]
    ctx.portsMonitor.refresh.mockImplementationOnce(async () => {
      ctx.profiles.value = []
      return ctx.devices.value
    })
    await expect(ctx.bridge.startSaved('serial', () => true)).rejects.toThrow(
      'Saved connection changed'
    )

    ctx.profiles.value = [profile]
    ctx.portsMonitor.refresh.mockResolvedValue(ctx.devices.value)
    await expect(ctx.bridge.startSaved('serial', () => false)).rejects.toThrow(
      'Saved connection changed'
    )

    const start = vi.spyOn(ctx.bridge, 'start').mockResolvedValue('started')
    const valid = vi.fn(() => true)
    await expect(ctx.bridge.startSaved('serial', valid)).resolves.toBe('started')
    expect(start).toHaveBeenCalledWith('/dev/cu.a', null, valid, profile)
  })

  it('MCP 启动拒绝占用端口、超限、未授权并在结束时清理临时标签', async () => {
    const locked = mcpSetup()
    locked.tabs.value.push({ key: 5, id: '5', comName: '/dev/cu.a', locked: true })
    await expect(locked.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow(
      'Port already in use'
    )
    expect(locked.add).not.toHaveBeenCalled()

    const opening = mcpSetup()
    opening.tabs.value.push({ key: 6, id: '6', openingPath: '/dev/cu.a' })
    await expect(opening.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow(
      'Port already in use'
    )

    const full = mcpSetup()
    full.add.mockReturnValueOnce(false)
    await expect(full.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow(
      'Session limit reached'
    )
    expect(full.add).toHaveBeenCalledWith(false)
    full.selected.value = 0
    full.add.mockReturnValueOnce(false)
    await expect(full.bridge.start(null, null, () => true, { endpoint: { kind: 'loop' } })).rejects.toThrow(
      'Session limit reached'
    )
    expect(full.add).toHaveBeenLastCalledWith(true)

    const denied = mcpSetup()
    const deniedPanel = { openProfile: vi.fn() }
    denied.panels.set(1, deniedPanel)
    await expect(denied.bridge.start('/dev/cu.a', 9600, () => false)).rejects.toThrow(
      'MCP permission denied'
    )
    expect(deniedPanel.openProfile).not.toHaveBeenCalled()
    expect(denied.tabs.value[0].openingPath).toBeNull()
    expect(denied.remove).toHaveBeenCalledWith(denied.tabs.value[0])

    const failed = mcpSetup()
    failed.panels.set(1, { openProfile: vi.fn(() => Promise.reject(Error('dial failed'))) })
    await expect(failed.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow('dial failed')
    expect(failed.tabs.value[0].openingPath).toBeNull()
    expect(failed.remove).toHaveBeenCalledTimes(1)

    const lockedOnFailure = mcpSetup()
    lockedOnFailure.panels.set(1, {
      openProfile: vi.fn(async () => {
        lockedOnFailure.tabs.value[0].locked = true
        throw Error('写日志失败')
      })
    })
    await expect(lockedOnFailure.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow(
      '写日志失败'
    )
    expect(lockedOnFailure.tabs.value[0].openingPath).toBeNull()
    expect(lockedOnFailure.remove).not.toHaveBeenCalled()

    const notConnected = mcpSetup()
    notConnected.panels.set(1, {
      openProfile: vi.fn(() => Promise.resolve()),
      snapshot: vi.fn(() => ({ endpoint: { kind: 'serial' } }))
    })
    await expect(notConnected.bridge.start('/dev/cu.a', null, () => true)).rejects.toThrow(
      'Port connection failed'
    )
    expect(notConnected.remove).toHaveBeenCalledTimes(1)
  })

  it('MCP 启动成功写入应用所有权并保留已锁定会话', async () => {
    const ctx = mcpSetup()
    const panel = {
      openProfile: vi.fn(async () => {
        const tab = ctx.tabs.value[0]
        tab.connected = true
        tab.locked = true
        tab.session = 44
        tab.comName = '/dev/cu.a'
      }),
      snapshot: vi.fn(() => ({ endpoint: { kind: 'serial', name: '/dev/cu.a' } }))
    }
    ctx.panels.set(1, panel)
    const summary = await ctx.bridge.start('/dev/cu.a', 115200, () => true)
    expect(panel.openProfile).toHaveBeenCalledWith({
      endpoint: expect.objectContaining({ kind: 'serial', name: '/dev/cu.a', baud: 115200 }),
      history: undefined
    })
    expect(ctx.tabs.value[0].aiSession).toBe(44)
    expect(ctx.tabs.value[0].openingPath).toBeNull()
    expect(ctx.remove).not.toHaveBeenCalled()
    expect(summary).toMatchObject({
      sessionId: '44',
      connectionType: 'loop',
      owner: 'ai',
      name: portLabel('/dev/cu.a')
    })

    const profile = {
      label: 'SSH 配置',
      history: 1000,
      endpoint: { kind: 'ssh', host: 'h', port: 22, user: 'u' }
    }
    const saved = mcpSetup()
    const savedPanel = {
      openProfile: vi.fn(async () => {
        const tab = saved.tabs.value[0]
        tab.connected = true
        tab.locked = true
        tab.session = 45
      }),
      snapshot: vi.fn(() => ({ endpoint: { ...profile.endpoint } }))
    }
    saved.panels.set(1, savedPanel)
    const savedSummary = await saved.bridge.start(null, 0, () => true, profile)
    expect(savedPanel.openProfile).toHaveBeenCalledWith({
      endpoint: { ...profile.endpoint },
      history: 1000
    })
    expect(saved.tabs.value[0].label).toBe('SSH 配置')
    expect(savedSummary).toMatchObject({ sessionId: '45', name: 'SSH 配置', owner: 'ai' })
  })

  it('MCP 停止只移除 AI 创建且关闭成功的未锁定标签', async () => {
    const missing = mcpSetup()
    await expect(missing.bridge.stop(99)).rejects.toThrow('Session not found')

    const stopped = mcpSetup()
    const aiTab = { key: 1, id: '1', session: 7, aiSession: 7, locked: false }
    stopped.tabs.value = [aiTab]
    const close = vi.fn(() => Promise.resolve(true))
    stopped.panels.set(1, { closeSession: close })
    await expect(stopped.bridge.stop(7)).resolves.toBe(true)
    expect(close).toHaveBeenCalledWith(7)
    expect(stopped.remove).toHaveBeenCalledWith(aiTab)
    expect(stopped.nextTick).toHaveBeenCalledTimes(1)

    const userTab = { key: 1, id: '1', session: 8, aiSession: null, locked: false }
    const userCtx = mcpSetup()
    userCtx.tabs.value = [userTab]
    userCtx.panels.set(1, { closeSession: vi.fn(() => Promise.resolve(true)) })
    await expect(userCtx.bridge.stop(8)).resolves.toBe(true)
    expect(userCtx.remove).not.toHaveBeenCalled()

    const closeFailed = mcpSetup()
    const failedTab = { key: 1, id: '1', session: 9, aiSession: 9, locked: false }
    closeFailed.tabs.value = [failedTab]
    closeFailed.panels.set(1, { closeSession: vi.fn(() => Promise.resolve(false)) })
    await expect(closeFailed.bridge.stop(9)).resolves.toBe(false)
    expect(closeFailed.remove).not.toHaveBeenCalled()

    const relocked = mcpSetup()
    const relockedTab = { key: 1, id: '1', session: 10, aiSession: 10, locked: false }
    relocked.tabs.value = [relockedTab]
    relocked.panels.set(1, {
      closeSession: vi.fn(async () => {
        relockedTab.locked = true
        return true
      })
    })
    await expect(relocked.bridge.stop(10)).resolves.toBe(true)
    expect(relocked.remove).not.toHaveBeenCalled()

    const rejected = mcpSetup()
    const errorTab = { key: 1, id: '1', session: 11, aiSession: 11, locked: false }
    rejected.tabs.value = [errorTab]
    rejected.panels.set(1, { closeSession: vi.fn(() => Promise.reject(Error('close failed'))) })
    await expect(rejected.bridge.stop(11)).rejects.toThrow('close failed')
    expect(rejected.nextTick).not.toHaveBeenCalled()
    expect(rejected.remove).not.toHaveBeenCalled()
  })

  it('后台失败检查串行执行、匹配会话并在完成后恢复检查状态', async () => {
    const terminals = ref([{ key: 1, session: 10 }])
    const handleFailure = vi.fn(() => Promise.resolve())
    const panels = new Map([[1, { handleFailure }]])
    const setMessage = vi.fn()
    const invoke = vi.fn(() => Promise.resolve([
      { type: 'rotated', id: 10 },
      { type: 'failed', id: 10, reason: '设备断开' },
      { type: 'failed', id: 99, reason: '未知' }
    ]))
    const monitor = createFailureMonitor({ invoke, terminals, panels, setMessage })

    await monitor.check()
    expect(invoke).toHaveBeenCalledWith('session_events')
    expect(setMessage).not.toHaveBeenCalled()
    expect(handleFailure).toHaveBeenCalledOnce()
    expect(handleFailure).toHaveBeenCalledWith(10, '设备断开', false)
    expect(invoke).toHaveBeenCalledTimes(1)
    await monitor.check()
    expect(invoke).toHaveBeenCalledTimes(2)

    // 没有任何会话时不查询后台。
    terminals.value = [{ key: 1, session: null }]
    invoke.mockClear()
    await monitor.check()
    expect(invoke).not.toHaveBeenCalled()

    // 一次检查未完成时，重复调用直接返回。
    terminals.value = [{ key: 1, session: 11 }]
    let release
    invoke.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    const first = monitor.check()
    const second = monitor.check()
    expect(invoke).toHaveBeenCalledTimes(1)
    release([])
    await Promise.all([first, second])
    await monitor.check()
    expect(invoke).toHaveBeenCalledTimes(2)

    invoke.mockRejectedValueOnce(Error('后台失败'))
    setMessage.mockClear()
    await monitor.check()
    expect(setMessage).toHaveBeenCalledWith('Error: 后台失败')
    invoke.mockResolvedValueOnce([])
    await monitor.check()
    expect(invoke).toHaveBeenCalledTimes(4)
  })

  it('连接状态启停轮询定时器，卸载清理后不再检查', async () => {
    vi.useFakeTimers()
    const terminals = ref([{ key: 1, session: 10 }])
    const invoke = vi.fn(() => Promise.resolve([]))
    const monitor = createFailureMonitor({
      invoke,
      terminals,
      panels: new Map(),
      setMessage: vi.fn()
    })
    monitor.sync(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).not.toHaveBeenCalled()

    monitor.sync(true)
    await vi.advanceTimersByTimeAsync(499)
    expect(invoke).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(invoke).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(invoke).toHaveBeenCalledTimes(2)

    // 重复同步先清旧定时器，不会积累多重轮询。
    monitor.sync(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(invoke).toHaveBeenCalledTimes(3)
    monitor.sync(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).toHaveBeenCalledTimes(3)
    monitor.sync(true)
    monitor.dispose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).toHaveBeenCalledTimes(3)
  })
})

describe('工作区隐藏窗口 smoke', () => {
  it('连接上限校验失败时仍关闭已打开的全部会话', async () => {
    let opened = 0
    const invoke = vi.fn(async (command) => {
      if (command === 'session_open') return ++opened
      if (command === 'session_close') return null
      throw Error('unexpected command ' + command)
    })
    await expect(runWorkspaceSmoke({ invoke })).rejects.toThrow('连接上限失效')
    expect(opened).toBe(33)
    expect(invoke.mock.calls.filter(([command]) => command === 'session_close')).toHaveLength(32)
    const closedIds = invoke.mock.calls
      .filter(([command]) => command === 'session_close')
      .map(([, args]) => args.id)
    expect(closedIds).toEqual(Array.from({ length: 32 }, (_, i) => i + 1))
  })
})
