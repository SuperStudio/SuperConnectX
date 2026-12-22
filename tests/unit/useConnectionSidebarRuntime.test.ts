/**
 * useConnectionSidebar 响应式运行时测试（Node 环境）：
 * 异步加载竞态、失败回退、串行保存队列、筛选排序联动与作用域清理。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sleep } from '../../native/desktop/ui/wait.js'
import { effectScope, nextTick } from 'vue'
import { useConnectionSidebar, type SidebarHost } from '../../apps/superconnectx/src/renderer/src/features/connections/useConnectionSidebar'
import { serialPortTypes } from '../../apps/superconnectx/src/shared/SerialPortType'

const { errorMock } = vi.hoisted(() => ({ errorMock: vi.fn() }))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('element-plus', () => ({ ElMessage: { error: errorMock } }))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushTurn = (): Promise<void> => sleep(0)

function createHost(overrides: {
  storage?: Partial<Record<'getConnections' | 'getSettings' | 'getAppSettings' | 'saveAppSettings', ReturnType<typeof vi.fn>>>
  listSerialPorts?: ReturnType<typeof vi.fn>
} = {}) {
  const storage = {
    getConnections: vi.fn().mockResolvedValue([]),
    getSettings: vi.fn().mockResolvedValue({}),
    getAppSettings: vi.fn().mockResolvedValue({}),
    saveAppSettings: vi.fn().mockResolvedValue(undefined),
    ...(overrides.storage ?? {})
  }
  const listSerialPorts = overrides.listSerialPorts ?? vi.fn().mockResolvedValue([])
  const host = { storage, listSerialPorts } as unknown as SidebarHost
  return { host, storage, listSerialPorts }
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  errorMock.mockClear()
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleErrorSpy.mockRestore()
})

describe('加载连接的竞态与失败回退', () => {
  it('加载成功保留数组结果，非数组回退为空数组', async () => {
    const { host, storage } = createHost()
    storage.getConnections.mockResolvedValueOnce([{ name: 'A', connectionType: 'tcp' }])
    const sidebar = useConnectionSidebar(host)
    await sidebar.loadConnections()
    expect(sidebar.connections.value).toEqual([{ name: 'A', connectionType: 'tcp' }])

    storage.getConnections.mockResolvedValueOnce('corrupted')
    await sidebar.loadConnections()
    expect(sidebar.connections.value).toEqual([])
  })

  it('旧请求晚到成功不能覆盖较新的连接列表', async () => {
    const first = deferred<unknown[]>()
    const second = deferred<unknown[]>()
    const { host, storage } = createHost()
    storage.getConnections.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const sidebar = useConnectionSidebar(host)
    const loadFirst = sidebar.loadConnections()
    const loadSecond = sidebar.loadConnections()
    second.resolve([{ name: 'new', connectionType: 'tcp' }])
    await loadSecond
    expect(sidebar.connections.value.map((item) => item.name)).toEqual(['new'])

    first.resolve([{ name: 'old', connectionType: 'tcp' }])
    await loadFirst
    expect(sidebar.connections.value.map((item) => item.name)).toEqual(['new'])
    expect(errorMock).not.toHaveBeenCalled()
  })

  it('旧请求晚到失败被忽略，不会清空新结果或弹出错误', async () => {
    const first = deferred<unknown[]>()
    const second = deferred<unknown[]>()
    const { host, storage } = createHost()
    storage.getConnections.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const sidebar = useConnectionSidebar(host)
    const loadFirst = sidebar.loadConnections()
    const loadSecond = sidebar.loadConnections()
    second.resolve([{ name: 'new', connectionType: 'tcp' }])
    await loadSecond
    first.reject(new Error('old failed'))
    await loadFirst
    expect(sidebar.connections.value.map((item) => item.name)).toEqual(['new'])
    expect(errorMock).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
  })

  it('当前请求失败时提示错误并清空连接列表', async () => {
    const { host, storage } = createHost()
    storage.getConnections.mockRejectedValueOnce(new Error('read failed'))
    const sidebar = useConnectionSidebar(host)
    sidebar.connections.value = [{ name: 'existing', connectionType: 'tcp' }]
    await sidebar.loadConnections()
    expect(errorMock).toHaveBeenCalledWith('dialog.loadFailed')
    expect(consoleErrorSpy).toHaveBeenCalledWith('dialog.loadFailed', expect.any(Error))
    expect(sidebar.connections.value).toEqual([])
  })
})

describe('串口加载的竞态与热插拔', () => {
  it('加载串口补齐类型并用后发请求覆盖旧结果', async () => {
    const first = deferred<SerialPortInfo[]>()
    const second = deferred<SerialPortInfo[]>()
    const { host, listSerialPorts } = createHost()
    listSerialPorts.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const sidebar = useConnectionSidebar(host)
    const loadFirst = sidebar.loadSerialPorts()
    const loadSecond = sidebar.loadSerialPorts()
    second.resolve([{ path: 'COM3', friendlyName: 'USB Serial' }])
    await loadSecond
    expect(sidebar.serialPorts.value).toEqual([
      { path: 'COM3', friendlyName: 'USB Serial', type: 'usb' }
    ])
    first.resolve([{ path: 'COM9', type: 'virtual' }])
    await loadFirst
    expect(sidebar.serialPorts.value).toEqual([
      { path: 'COM3', friendlyName: 'USB Serial', type: 'usb' }
    ])
    expect(listSerialPorts).toHaveBeenCalledTimes(2)
  })

  it('热插拔通知立即作废在途扫描结果，不覆盖新设备列表', async () => {
    const scan = deferred<SerialPortInfo[]>()
    const { host, listSerialPorts } = createHost()
    listSerialPorts.mockReturnValueOnce(scan.promise)
    const sidebar = useConnectionSidebar(host)
    const loading = sidebar.loadSerialPorts()
    sidebar.handleSerialPortsChanged([{ path: 'COM9', type: 'none' }])
    scan.resolve([{ path: 'COM3', type: 'usb' }])
    await loading
    expect(sidebar.serialPorts.value).toEqual([{ path: 'COM9', type: 'none' }])
  })

  it('扫描失败只记录日志并清空串口列表，不弹全局错误', async () => {
    const { host, listSerialPorts } = createHost()
    listSerialPorts.mockRejectedValueOnce(new Error('scan failed'))
    const sidebar = useConnectionSidebar(host)
    sidebar.handleSerialPortsChanged([{ path: 'COM3', type: 'usb' }])
    await sidebar.loadSerialPorts()
    expect(sidebar.serialPorts.value).toEqual([])
    expect(consoleErrorSpy).toHaveBeenCalledWith('notification.scanPortsFailed', expect.any(Error))
    expect(errorMock).not.toHaveBeenCalled()
  })
})

describe('恢复侧栏状态与显示设置', () => {
  it('按顺序恢复侧栏布局、排序和显示偏好', async () => {
    const order: string[] = []
    const { host, storage } = createHost()
    storage.getAppSettings.mockImplementation(async () => {
      order.push('app')
      return {
        sidebar: {
          showConnectionList: false,
          showBottomPanel: false,
          serialPortExpanded: false,
          sidebarWidth: 410,
          connectionGroupExpanded: { tcp: false, ssh: false },
          connectionSortBy: 'name',
          connectionSortDir: 'desc'
        }
      }
    })
    storage.getSettings.mockImplementation(async () => {
      order.push('settings')
      return {
        showPortType: false,
        visiblePortTypes: ['usb'],
        showSerialPortFriendlyName: false,
        showSerialPortDetails: true
      }
    })
    const sidebar = useConnectionSidebar(host)
    await sidebar.loadSidebarState()
    expect(order.slice(0, 2)).toEqual(['app', 'settings'])
    expect(sidebar.showConnectionList.value).toBe(false)
    expect(sidebar.showBottomPanel.value).toBe(false)
    expect(sidebar.serialPortExpanded.value).toBe(false)
    expect(sidebar.sidebarWidth.value).toBe(410)
    expect(sidebar.connectionGroupExpanded.value).toEqual({
      telnet: true,
      ftp: true,
      ssh: false,
      tcp: false
    })
    expect(sidebar.connectionSortBy.value).toBe('name')
    expect(sidebar.connectionSortDir.value).toBe('desc')
    expect(sidebar.showPortType.value).toBe(false)
    expect(sidebar.showSerialPortFriendlyName.value).toBe(false)
    expect(sidebar.showSerialPortDetails.value).toBe(true)
    sidebar.handleSerialPortsChanged([
      { path: 'COM2', type: 'usb' },
      { path: 'COM3', type: 'bluetooth' }
    ])
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM2'])
  })

  it('旧状态请求晚到不覆盖新布局和显示偏好', async () => {
    const firstApp = deferred<unknown>()
    const secondApp = deferred<unknown>()
    const secondSettings = deferred<unknown>()
    const { host, storage } = createHost()
    storage.getAppSettings
      .mockReturnValueOnce(firstApp.promise)
      .mockReturnValueOnce(secondApp.promise)
    storage.getSettings.mockReturnValueOnce(secondSettings.promise)
    const sidebar = useConnectionSidebar(host)
    const loadFirst = sidebar.loadSidebarState()
    const loadSecond = sidebar.loadSidebarState()

    secondApp.resolve({
      sidebar: { sidebarWidth: 400, connectionSortBy: 'name', connectionSortDir: 'desc' }
    })
    await flushTurn()
    expect(storage.getSettings).toHaveBeenCalledTimes(1)
    secondSettings.resolve({ showPortType: false, visiblePortTypes: ['bluetooth'] })
    await loadSecond
    expect(sidebar.sidebarWidth.value).toBe(400)
    expect(sidebar.connectionSortBy.value).toBe('name')
    expect(sidebar.showPortType.value).toBe(false)
    sidebar.handleSerialPortsChanged([
      { path: 'COM2', type: 'usb' },
      { path: 'COM3', type: 'bluetooth' }
    ])
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM3'])

    firstApp.resolve({
      sidebar: { sidebarWidth: 999, connectionSortBy: 'addOrder', connectionSortDir: 'asc' }
    })
    await loadFirst
    expect(sidebar.sidebarWidth.value).toBe(400)
    expect(sidebar.connectionSortBy.value).toBe('name')
    expect(sidebar.connectionSortDir.value).toBe('desc')
    expect(sidebar.showPortType.value).toBe(false)
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM3'])
    expect(storage.getSettings).toHaveBeenCalledTimes(1)
  })

  it('存储缺失或损坏时回退默认偏好，读取失败只记录日志', async () => {
    const { host, storage } = createHost()
    storage.getAppSettings.mockResolvedValueOnce({ sidebar: null })
    storage.getSettings.mockResolvedValueOnce({
      visiblePortTypes: 'bad',
      showPortType: false
    })
    const sidebar = useConnectionSidebar(host)
    await sidebar.loadSidebarState()
    expect(sidebar.serialPortExpanded.value).toBe(true)
    expect(sidebar.showPortType.value).toBe(false)
    expect(sidebar.showSerialPortFriendlyName.value).toBe(true)
    expect(sidebar.showSerialPortDetails.value).toBe(false)
    sidebar.handleSerialPortsChanged([
      { path: 'COM2', type: 'usb' },
      { path: 'COM3', type: 'bluetooth' },
      { path: 'COM4', type: 'virtual' }
    ])
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual([
      'COM2',
      'COM3',
      'COM4'
    ])
    expect([...serialPortTypes]).toEqual(['usb', 'bluetooth', 'virtual', 'none'])

    storage.getAppSettings.mockRejectedValueOnce(new Error('read failed'))
    await expect(sidebar.loadSidebarState()).resolves.toBeUndefined()
    expect(consoleErrorSpy).toHaveBeenCalledWith('common.loadFailed', expect.any(Error))
  })
})

describe('保存侧栏状态的串行队列与失败恢复', () => {
  it('连续保存按调用顺序串行执行，每次携带当时快照并保留其他设置', async () => {
    const firstGet = deferred<Record<string, unknown>>()
    const secondGet = deferred<Record<string, unknown>>()
    const firstSave = deferred<void>()
    const secondSave = deferred<void>()
    const { host, storage } = createHost()
    storage.getAppSettings
      .mockReturnValueOnce(firstGet.promise)
      .mockReturnValueOnce(secondGet.promise)
    storage.saveAppSettings
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise)
    const sidebar = useConnectionSidebar(host)
    sidebar.showConnectionList.value = false
    const saveFirst = sidebar.saveSidebarState()
    sidebar.showBottomPanel.value = false
    const saveSecond = sidebar.saveSidebarState()

    await flushTurn()
    expect(storage.getAppSettings).toHaveBeenCalledTimes(1)
    expect(storage.saveAppSettings).not.toHaveBeenCalled()
    firstGet.resolve({ keep: 'one', sidebar: { stale: true } })
    await flushTurn()
    expect(storage.saveAppSettings).toHaveBeenCalledTimes(1)
    expect(storage.saveAppSettings.mock.calls[0][0]).toMatchObject({
      keep: 'one',
      sidebar: { showConnectionList: false, showBottomPanel: true }
    })
    expect(storage.getAppSettings).toHaveBeenCalledTimes(1)

    firstSave.resolve()
    await flushTurn()
    expect(storage.getAppSettings).toHaveBeenCalledTimes(2)
    secondGet.resolve({ keep: 'two' })
    await flushTurn()
    expect(storage.saveAppSettings).toHaveBeenCalledTimes(2)
    expect(storage.saveAppSettings.mock.calls[1][0]).toMatchObject({
      keep: 'two',
      sidebar: { showConnectionList: false, showBottomPanel: false }
    })
    secondSave.resolve()
    await Promise.all([saveFirst, saveSecond])
  })

  it('读取或写入失败被捕获，后续保存仍继续执行', async () => {
    const { host, storage } = createHost()
    storage.getAppSettings.mockRejectedValueOnce(new Error('read failed'))
    const sidebar = useConnectionSidebar(host)
    await expect(sidebar.saveSidebarState()).resolves.toBeUndefined()
    expect(consoleErrorSpy).toHaveBeenCalledWith('common.saveFailed', expect.any(Error))
    expect(storage.saveAppSettings).not.toHaveBeenCalled()

    storage.getAppSettings.mockResolvedValueOnce({ keep: 2 })
    storage.saveAppSettings.mockRejectedValueOnce(new Error('write failed'))
    await expect(sidebar.saveSidebarState()).resolves.toBeUndefined()
    expect(storage.saveAppSettings).toHaveBeenCalledWith({
      keep: 2,
      sidebar: expect.objectContaining({ showConnectionList: true })
    })
    expect(consoleErrorSpy).toHaveBeenCalledTimes(2)

    storage.getAppSettings.mockResolvedValueOnce({ keep: 3 })
    await sidebar.saveSidebarState()
    expect(storage.saveAppSettings).toHaveBeenCalledTimes(2)
    expect(storage.saveAppSettings.mock.calls[1][0]).toMatchObject({ keep: 3 })
  })
})

describe('响应式监听、清理与本地行为', () => {
  it('状态变化通过 watch 触发保存，销毁作用域后停止监听与在途读取', async () => {
    const pendingConnections = deferred<unknown[]>()
    const pendingPorts = deferred<SerialPortInfo[]>()
    const pendingSidebar = deferred<unknown>()
    const { host, storage, listSerialPorts } = createHost()
    storage.getConnections.mockReturnValueOnce(pendingConnections.promise)
    listSerialPorts.mockReturnValueOnce(pendingPorts.promise)
    storage.getAppSettings.mockReturnValueOnce(pendingSidebar.promise)
    const scope = effectScope()
    const sidebar = scope.run(() => useConnectionSidebar(host))!
    const loadConnections = sidebar.loadConnections()
    const loadPorts = sidebar.loadSerialPorts()
    const loadSidebar = sidebar.loadSidebarState()

    sidebar.showConnectionList.value = false
    await nextTick()
    await flushTurn()
    expect(storage.saveAppSettings).toHaveBeenCalledTimes(1)
    expect(storage.saveAppSettings.mock.calls[0][0].sidebar.showConnectionList).toBe(false)

    sidebar.connectionGroupExpanded.value.ssh = false
    await nextTick()
    await flushTurn()
    expect(storage.saveAppSettings).toHaveBeenCalledTimes(2)
    expect(storage.saveAppSettings.mock.calls[1][0].sidebar.connectionGroupExpanded.ssh).toBe(false)

    scope.stop()
    storage.saveAppSettings.mockClear()
    storage.getAppSettings.mockClear()
    sidebar.showConnectionList.value = true
    await nextTick()
    await flushTurn()
    expect(storage.saveAppSettings).not.toHaveBeenCalled()

    pendingConnections.resolve([{ name: 'late', connectionType: 'tcp' }])
    pendingPorts.resolve([{ path: 'COM3', type: 'usb' }])
    pendingSidebar.resolve({ sidebar: { showConnectionList: false, sidebarWidth: 999 } })
    await Promise.all([loadConnections, loadPorts, loadSidebar])
    expect(sidebar.connections.value).toEqual([])
    expect(sidebar.serialPorts.value).toEqual([])
    expect(sidebar.sidebarWidth.value).toBe(320)
    expect(storage.getSettings).not.toHaveBeenCalled()
  })

  it('无宿主时加载和保存安全返回，本地排序筛选与开关仍可用', async () => {
    const sidebar = useConnectionSidebar()
    await expect(sidebar.loadConnections()).resolves.toBeUndefined()
    await expect(sidebar.loadSerialPorts()).resolves.toBeUndefined()
    await expect(sidebar.loadSidebarState()).resolves.toBeUndefined()
    await expect(sidebar.saveSidebarState()).resolves.toBeUndefined()
    expect(sidebar.showConnectionList.value).toBe(true)
    sidebar.toggleConnectionList()
    sidebar.toggleBottomPanel()
    expect(sidebar.showConnectionList.value).toBe(false)
    expect(sidebar.showBottomPanel.value).toBe(false)

    sidebar.handleSerialPortsChanged([
      { path: 'COM10', type: 'usb', displayName: 'COM10' },
      { path: 'COM2', type: 'usb', displayName: 'COM2' }
    ])
    sidebar.connectionSortBy.value = 'name'
    sidebar.connectionSortDir.value = 'asc'
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM2', 'COM10'])
    sidebar.connectionSortDir.value = 'desc'
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM10', 'COM2'])

    sidebar.connections.value = [
      { id: 1, name: 'beta', connectionType: 'ssh' },
      { id: 2, name: 'Alpha', connectionType: 'ssh' },
      { id: 3, name: 'Other' }
    ]
    sidebar.connectionSortDir.value = 'asc'
    expect(sidebar.connectionGroups.value.ssh.map((item) => item.name)).toEqual(['Alpha', 'beta'])
    expect(sidebar.connectionGroups.value.other.map((item) => item.name)).toEqual(['Other'])
    sidebar.handleSearch('alpha')
    expect(sidebar.searchKeyword.value).toBe('alpha')
    expect(sidebar.filterConnection.value.map((item) => item.name)).toEqual(['Alpha'])
  })

  it('合并 settings 更新时只覆盖明确字段，null 不改变设置', () => {
    const sidebar = useConnectionSidebar()
    sidebar.handleSerialPortsChanged([
      { path: 'COM2', type: 'usb' },
      { path: 'COM3', type: 'bluetooth' }
    ])
    sidebar.applySettings(null)
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM2', 'COM3'])
    sidebar.applySettings({
      showPortType: false,
      visiblePortTypes: ['usb'],
      showSerialPortFriendlyName: false,
      showSerialPortDetails: true
    })
    expect(sidebar.showPortType.value).toBe(false)
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM2'])
    expect(sidebar.showSerialPortFriendlyName.value).toBe(false)
    expect(sidebar.showSerialPortDetails.value).toBe(true)
    sidebar.applySettings({ showPortType: true })
    expect(sidebar.showPortType.value).toBe(true)
    expect(sidebar.filteredSerialPorts.value.map((port) => port.path)).toEqual(['COM2'])
  })
})
