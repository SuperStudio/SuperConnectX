/**
 * 连接侧边栏拆分模块测试（Node 环境）：
 * 纯列表模型、持久化字段转换、展示格式化、排序菜单弹层与外部点击清理。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import {
  applySerialPortTypes,
  buildFilteredSerialPorts,
  filterConnectionsByKeyword,
  filterSerialPortsByKeyword,
  filterVisibleConnections,
  getSerialPortDisplayName,
  groupConnectionsByType,
  isHiddenSerialConnection,
  isSystemDebugPort,
  sortConnectionsByName,
  sortSerialPortsByName
} from '../../apps/superconnectx/src/renderer/src/features/connections/connectionSidebarModel'
import {
  buildSidebarAppSettings,
  DEFAULT_SIDEBAR_DISPLAY_SETTINGS,
  mergeDisplaySettings,
  parseSavedSidebarState,
  parseStoredDisplaySettings
} from '../../apps/superconnectx/src/renderer/src/features/connections/connectionSidebarSettings'
import {
  connectionDisplayHost,
  createSidebarMenuItems,
  getPortFriendlyName,
  hasPortDetails,
  protocolGroupLabel
} from '../../apps/superconnectx/src/renderer/src/features/connections/connectionSidebarDisplay'
import {
  bindSortMenuDismiss,
  resolveSortMenuPosition,
  resolveSortSelection,
  shouldCloseSortMenuForClick,
  useSidebarSortMenu
} from '../../apps/superconnectx/src/renderer/src/features/connections/useSidebarSortMenu'
import { serialPortTypes } from '../../apps/superconnectx/src/shared/SerialPortType'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('connectionSidebarModel', () => {
  it('保留串口路径展示名和系统调试口识别规则', () => {
    expect(getSerialPortDisplayName('/dev/ttyUSB0')).toBe('ttyUSB0')
    expect(getSerialPortDisplayName(String.raw`\\.\COM10`)).toBe('COM10')
    expect(isSystemDebugPort('/dev/cu.debug-console')).toBe(true)
    expect(isSystemDebugPort('/dev/tty.debug-console2')).toBe(false)
  })

  it('搜索连接时匹配名称、协议、主机和端口并返回副本', () => {
    const connections = [
      { name: 'Router', connectionType: 'telnet', host: '10.0.0.1', port: 23 },
      { name: 'Server', connectionType: 'ssh', host: 'example.com', port: 22 }
    ]
    const all = filterConnectionsByKeyword(connections, '')
    expect(all).toEqual(connections)
    expect(all).not.toBe(connections)
    expect(filterConnectionsByKeyword(connections, 'EXAMPLE')).toEqual([connections[1]])
    expect(filterConnectionsByKeyword(connections, '23')).toEqual([connections[0]])
    expect(filterConnectionsByKeyword(connections, 'missing')).toEqual([])
  })

  it('搜索串口时覆盖显示名、路径和硬件详情', () => {
    const ports = [
      { path: 'COM3', displayName: '仪表口', friendlyName: 'USB UART', manufacturer: 'WCH' },
      {
        path: 'COM4',
        vendorId: '0403',
        productId: '6001',
        serialNumber: 'FT123',
        pnpId: 'FTDIBUS\\VID_0403',
        locationId: '1-2'
      }
    ]
    expect(filterSerialPortsByKeyword(ports, '')).toEqual(ports)
    expect(filterSerialPortsByKeyword(ports, '')).not.toBe(ports)
    expect(filterSerialPortsByKeyword(ports, '仪表')).toEqual([ports[0]])
    expect(filterSerialPortsByKeyword(ports, 'wch')).toEqual([ports[0]])
    expect(filterSerialPortsByKeyword(ports, 'ft123')).toEqual([ports[1]])
    expect(filterSerialPortsByKeyword(ports, 'ftdibus')).toEqual([ports[1]])
    expect(filterSerialPortsByKeyword(ports, '1-2')).toEqual([ports[1]])
    expect(filterSerialPortsByKeyword(ports, 'COM9')).toEqual([])
  })

  it('按自然顺序排列串口且不修改原数组', () => {
    const ports = [
      { path: 'COM10', displayName: 'COM10' },
      { path: 'COM2', displayName: 'COM2' },
      { path: '/dev/ttyUSB0' }
    ]
    const original = ports.map((port) => port.path)
    expect(sortSerialPortsByName(ports, 'asc').map((port) => port.path)).toEqual([
      '/dev/ttyUSB0',
      'COM2',
      'COM10'
    ])
    expect(sortSerialPortsByName(ports, 'desc').map((port) => port.path)).toEqual([
      'COM10',
      'COM2',
      '/dev/ttyUSB0'
    ])
    expect(ports.map((port) => port.path)).toEqual(original)
  })

  it('按名称排序连接忽略大小写，按添加顺序保持分组内原始顺序', () => {
    const connections = [
      { id: 1, name: 'beta', connectionType: 'ssh' },
      { id: 2, name: 'Alpha', connectionType: 'ssh' },
      { id: 3, name: 'no-type' }
    ]
    expect(sortConnectionsByName(connections, 'asc').map((item) => item.name)).toEqual([
      'Alpha',
      'beta',
      'no-type'
    ])
    expect(groupConnectionsByType(connections, 'name', 'desc')).toEqual({
      ssh: [connections[0], connections[1]],
      other: [connections[2]]
    })
    const addOrder = groupConnectionsByType(connections, 'addOrder', 'desc')
    expect(addOrder.ssh).toEqual([connections[0], connections[1]])
    expect(addOrder.ssh).not.toBe(connections)
    expect(groupConnectionsByType([], 'name', 'asc')).toEqual({})
  })

  it('组合类型筛选、搜索和排序，并只在名称排序时改变枚举顺序', () => {
    const ports = [
      { path: 'COM10', type: 'usb' as const, displayName: 'COM10' },
      { path: 'COM2', type: 'usb' as const, displayName: 'COM2' },
      { path: 'COM3', type: 'bluetooth' as const, displayName: 'COM3' }
    ]
    expect(
      buildFilteredSerialPorts({
        ports,
        visibleTypes: ['usb'],
        keyword: '',
        sortBy: 'name',
        sortDir: 'asc'
      }).map((port) => port.path)
    ).toEqual(['COM2', 'COM10'])
    expect(
      buildFilteredSerialPorts({
        ports,
        visibleTypes: ['usb'],
        keyword: '10',
        sortBy: 'addOrder',
        sortDir: 'desc'
      }).map((port) => port.path)
    ).toEqual(['COM10'])
    expect(
      buildFilteredSerialPorts({
        ports,
        visibleTypes: [],
        keyword: '',
        sortBy: 'name',
        sortDir: 'asc'
      })
    ).toEqual([])
  })

  it('补齐未提供的串口类型但不覆盖显式类型和原对象', () => {
    const input = [
      { path: 'COM3', friendlyName: 'USB Serial' },
      { path: 'COM4', type: 'virtual' as const }
    ]
    const result = applySerialPortTypes(input)
    expect(result.map((port) => port.type)).toEqual(['usb', 'virtual'])
    expect(input[0]).not.toHaveProperty('type')
    expect(result[0]).not.toBe(input[0])
  })

  it('在已枚举且类型隐藏时隐藏串口连接，离线和非串口连接保留', () => {
    const ports = [
      { path: 'COM2', type: 'bluetooth' as const },
      { path: '/dev/cu.usb-pair', type: 'usb' as const }
    ]
    const connections = [
      { id: 1, name: '已枚举蓝牙', connectionType: 'serial', host: 'COM2' },
      { id: 2, name: '旧版 com', connectionType: 'com', comName: 'com2' },
      { id: 3, name: '离线', connectionType: 'serial', host: 'COM9' },
      { id: 4, name: '网络', connectionType: 'tcp', host: 'COM2', port: 23 },
      { id: 5, name: 'macOS 别名', connectionType: 'serial', host: '/dev/tty.usb-pair' }
    ]
    expect(isHiddenSerialConnection(connections[0], ports, ['usb'])).toBe(true)
    expect(isHiddenSerialConnection(connections[1], ports, ['usb'])).toBe(true)
    expect(isHiddenSerialConnection(connections[2], ports, ['usb'])).toBe(false)
    expect(isHiddenSerialConnection(connections[3], ports, ['usb'])).toBe(false)
    expect(isHiddenSerialConnection(connections[4], ports, ['usb'])).toBe(false)
    expect(isHiddenSerialConnection(connections[4], ports, ['bluetooth'])).toBe(true)
    expect(isHiddenSerialConnection({ connectionType: 'serial' }, ports, [])).toBe(false)
    expect(filterVisibleConnections(connections, ports, ['usb']).map((item) => item.id)).toEqual([
      3,
      4,
      5
    ])
    expect(serialPortTypes).toEqual(['usb', 'bluetooth', 'virtual', 'none'])
  })
})

describe('connectionSidebarSettings', () => {
  const snapshot = {
    showConnectionList: false,
    showBottomPanel: true,
    serialPortExpanded: false,
    sidebarWidth: 360,
    connectionGroupExpanded: { ssh: false, tcp: true },
    connectionSortBy: 'name' as const,
    connectionSortDir: 'desc' as const
  }

  it('拒绝损坏的侧栏存储，忽略非法字段并保留默认值', () => {
    expect(parseSavedSidebarState(null)).toBeUndefined()
    expect(parseSavedSidebarState([])).toBeUndefined()
    expect(parseSavedSidebarState({ sidebar: 'bad' })).toBeUndefined()
    expect(parseSavedSidebarState({ sidebar: {} })).toEqual({
      showConnectionList: true,
      showBottomPanel: true,
      serialPortExpanded: true
    })
    expect(
      parseSavedSidebarState({
        sidebar: {
          showConnectionList: false,
          showBottomPanel: 'yes',
          serialPortExpanded: false,
          sidebarWidth: 0,
          connectionGroupExpanded: { ssh: false, tcp: 'no', udp: true },
          connectionSortBy: 'unknown',
          connectionSortDir: 'desc'
        }
      })
    ).toEqual({
      showConnectionList: false,
      showBottomPanel: true,
      serialPortExpanded: false,
      connectionGroupExpanded: { ssh: false, udp: true },
      connectionSortDir: 'desc'
    })
    for (const sidebarWidth of [-1, Number.NaN, Number.POSITIVE_INFINITY, '360']) {
      expect(parseSavedSidebarState({ sidebar: { sidebarWidth } })).not.toHaveProperty(
        'sidebarWidth'
      )
    }
    expect(parseSavedSidebarState({ sidebar: { sidebarWidth: 410, connectionSortBy: 'name' } }))
      .toMatchObject({ sidebarWidth: 410, connectionSortBy: 'name' })
  })

  it('读取全局显示设置时过滤非法串口类型并返回默认值副本', () => {
    const defaults = parseStoredDisplaySettings(null)
    expect(defaults).toEqual(DEFAULT_SIDEBAR_DISPLAY_SETTINGS)
    expect(defaults.visiblePortTypes).not.toBe(DEFAULT_SIDEBAR_DISPLAY_SETTINGS.visiblePortTypes)
    defaults.visiblePortTypes.push('usb')
    expect(DEFAULT_SIDEBAR_DISPLAY_SETTINGS.visiblePortTypes).toEqual([...serialPortTypes])

    expect(
      parseStoredDisplaySettings({
        showPortType: false,
        visiblePortTypes: ['usb', 'bogus', 1],
        showSerialPortFriendlyName: false,
        showSerialPortDetails: true
      })
    ).toEqual({
      showPortType: false,
      visiblePortTypes: ['usb'],
      showSerialPortFriendlyName: false,
      showSerialPortDetails: true
    })
    expect(parseStoredDisplaySettings({ visiblePortTypes: 'usb' }).visiblePortTypes).toEqual([
      ...serialPortTypes
    ])
    expect(parseStoredDisplaySettings({ visiblePortTypes: [] }).visiblePortTypes).toEqual([])
  })

  it('合并设置更新只覆盖出现的字段，显式 undefined 视为关闭', () => {
    const current = { ...DEFAULT_SIDEBAR_DISPLAY_SETTINGS }
    const snapshotBefore = { ...current, visiblePortTypes: [...current.visiblePortTypes] }
    expect(mergeDisplaySettings(current, null)).toBe(current)
    expect(mergeDisplaySettings(current, undefined)).toBe(current)

    const partial = mergeDisplaySettings(current, { showPortType: false })
    expect(partial).toMatchObject({ showPortType: false, showSerialPortDetails: false })
    expect(partial.visiblePortTypes).toBe(current.visiblePortTypes)

    const explicitOff = mergeDisplaySettings(current, {
      showSerialPortFriendlyName: undefined,
      visiblePortTypes: ['usb']
    })
    expect(explicitOff.showSerialPortFriendlyName).toBe(false)
    expect(explicitOff.visiblePortTypes).toEqual(['usb'])
    expect(current).toEqual(snapshotBefore)
    expect(current.visiblePortTypes).not.toBe(snapshotBefore.visiblePortTypes)

    expect(
      mergeDisplaySettings(current, {
        showPortType: true,
        visiblePortTypes: [],
        showSerialPortFriendlyName: true,
        showSerialPortDetails: true
      })
    ).toEqual({
      showPortType: true,
      visiblePortTypes: [],
      showSerialPortFriendlyName: true,
      showSerialPortDetails: true
    })
  })

  it('保存侧栏快照时保留其他应用设置并深拷贝分组状态', () => {
    const current = { theme: 'dark', sidebar: { stale: true } }
    const saved = buildSidebarAppSettings(current, snapshot)
    expect(saved.theme).toBe('dark')
    expect(saved.sidebar).toEqual({
      showConnectionList: false,
      showBottomPanel: true,
      serialPortExpanded: false,
      sidebarWidth: 360,
      connectionGroupExpanded: { ssh: false, tcp: true },
      connectionSortBy: 'name',
      connectionSortDir: 'desc'
    })
    expect(current).toEqual({ theme: 'dark', sidebar: { stale: true } })
    expect((saved.sidebar as { connectionGroupExpanded: Record<string, boolean> }).connectionGroupExpanded).not.toBe(
      snapshot.connectionGroupExpanded
    )
    expect(buildSidebarAppSettings('bad', snapshot)).not.toHaveProperty('theme')
  })
})

describe('connectionSidebarDisplay', () => {
  it('格式化串口友好名并识别是否存在硬件详情', () => {
    expect(getPortFriendlyName({ path: 'COM3', friendlyName: ' USB UART (COM3) ' })).toBe(
      'USB UART'
    )
    expect(getPortFriendlyName({ path: '/dev/tty(0)', friendlyName: 'UART (/dev/tty(0))' })).toBe(
      'UART'
    )
    expect(getPortFriendlyName({ path: 'COM3', friendlyName: 'USB UART' })).toBe('USB UART')
    expect(getPortFriendlyName({ path: 'COM3', friendlyName: '  ' })).toBe('')
    expect(hasPortDetails({ path: 'COM1' })).toBe(false)
    expect(hasPortDetails({ path: 'COM1', friendlyName: 'x' })).toBe(true)
    expect(hasPortDetails({ path: 'COM1', locationId: '1-1' })).toBe(true)
  })

  it('生成协议标题、连接显示地址和底部菜单', () => {
    expect(protocolGroupLabel('ssh')).toBe('SSH(beta)')
    expect(protocolGroupLabel('telnet')).toBe('TELNET')
    expect(connectionDisplayHost({ connectionType: 'serial', host: 'COM3' })).toBe('COM3')
    expect(
      connectionDisplayHost(
        { connectionType: 'serial', host: '/dev/ttyUSB0' },
        () => '仪表口'
      )
    ).toBe('仪表口')
    expect(
      connectionDisplayHost({ connectionType: 'serial', host: '/dev/ttyUSB0' }, () => '')
    ).toBe('ttyUSB0')
    expect(connectionDisplayHost({ connectionType: 'ssh', host: 'host' })).toBe('host')
    expect(connectionDisplayHost({ connectionType: 'tcp' })).toBe('')
    expect(createSidebarMenuItems((key) => `T:${key}`)).toEqual([
      { id: 'settings', label: 'T:sidebar.settings' },
      { id: 'shortcuts', label: 'T:sidebar.shortcuts' },
      { divider: true },
      { id: 'plugins', label: 'T:sidebar.plugins' },
      { id: 'checkUpdate', label: 'T:sidebar.checkUpdate' },
      { divider: true },
      { id: 'about', label: 'T:titlebar.about' }
    ])
  })
})

describe('useSidebarSortMenu', () => {
  it('弹出菜单在右侧溢出时左移且不越过边距', () => {
    expect(resolveSortMenuPosition({ left: 100, bottom: 30 }, 800)).toEqual({ x: 100, y: 34 })
    expect(resolveSortMenuPosition({ left: 700, bottom: 30 }, 800)).toEqual({ x: 616, y: 34 })
    expect(resolveSortMenuPosition({ left: -20, bottom: 10 }, 100)).toEqual({ x: 4, y: 14 })
  })

  it('选择相同排序字段只翻转方向，选择新字段保持方向', () => {
    expect(resolveSortSelection('name', 'asc', 'name')).toEqual({
      fieldChanged: false,
      dirChanged: true,
      sortBy: 'name',
      sortDir: 'desc'
    })
    expect(resolveSortSelection('name', 'desc', 'addOrder')).toEqual({
      fieldChanged: true,
      dirChanged: false,
      sortBy: 'addOrder',
      sortDir: 'desc'
    })
  })

  it('判断点击是否应关闭菜单：菜单内部和控制按钮内部保持打开', () => {
    const inside = { id: 'inside' }
    const outside = { id: 'outside' }
    const control = { contains: (node: Node) => node === (inside as unknown as Node) }
    const menuTarget = { closest: (selector: string) => (selector === '.sort-dropdown' ? {} : null) }
    expect(
      shouldCloseSortMenuForClick({ menuVisible: false, target: outside, control })
    ).toBe(false)
    expect(
      shouldCloseSortMenuForClick({ menuVisible: true, target: menuTarget, control })
    ).toBe(false)
    expect(
      shouldCloseSortMenuForClick({ menuVisible: true, target: inside, control })
    ).toBe(false)
    expect(
      shouldCloseSortMenuForClick({ menuVisible: true, target: outside, control })
    ).toBe(true)
    expect(
      shouldCloseSortMenuForClick({ menuVisible: true, target: outside, control: null })
    ).toBe(false)
  })

  it('绑定文档点击监听并在清理后不再影响菜单状态', () => {
    const listeners = new Set<(event: MouseEvent) => void>()
    const documentLike = {
      addEventListener: vi.fn((_type: 'click', listener: (event: MouseEvent) => void) => {
        listeners.add(listener)
      }),
      removeEventListener: vi.fn((_type: 'click', listener: (event: MouseEvent) => void) => {
        listeners.delete(listener)
      })
    }
    const menuVisible = ref(true)
    const insideNode = { id: 'inside' }
    const control = {
      contains: (node: Node) => node === (insideNode as unknown as Node)
    }
    const controlRef = shallowRef<HTMLElement | null>(control as unknown as HTMLElement)
    const dispose = bindSortMenuDismiss(documentLike, { menuVisible, controlRef })
    expect(documentLike.addEventListener).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(1)

    const dispatch = (target: unknown): void => {
      for (const listener of [...listeners]) {
        listener({ target } as MouseEvent)
      }
    }

    dispatch({ closest: () => ({}) })
    expect(menuVisible.value).toBe(true)
    dispatch(insideNode)
    expect(menuVisible.value).toBe(true)
    dispatch({ id: 'outside' })
    expect(menuVisible.value).toBe(false)

    dispose()
    expect(documentLike.removeEventListener).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(0)
    menuVisible.value = true
    dispose()
    expect(documentLike.removeEventListener).toHaveBeenCalledTimes(1)
  })

  it('非 popup 模式计算弹层位置并在再次点击时收起', () => {
    vi.stubGlobal('window', { innerWidth: 1000 })
    const controlRef = shallowRef<HTMLElement | null>({
      getBoundingClientRect: () => ({ left: 900, bottom: 40 })
    } as unknown as HTMLElement)
    const updateSortBy = vi.fn()
    const updateSortDir = vi.fn()
    const menu = useSidebarSortMenu({
      sortBy: () => 'name',
      sortDir: () => 'asc',
      t: (key) => `T:${key}`,
      popup: null,
      controlRef,
      updateSortBy,
      updateSortDir
    })
    expect(menu.sortOptions.value).toEqual([
      { value: 'name', label: 'T:sidebar.sortByName' },
      { value: 'addOrder', label: 'T:sidebar.sortByAddOrder' }
    ])
    menu.toggleSortMenu()
    expect(menu.sortMenuVisible.value).toBe(true)
    expect(menu.sortMenuPos.value).toEqual({ x: 816, y: 44 })
    menu.toggleSortMenu()
    expect(menu.sortMenuVisible.value).toBe(false)

    menu.sortMenuVisible.value = true
    menu.setSortField('name')
    expect(updateSortDir).toHaveBeenCalledWith('desc')
    expect(updateSortBy).not.toHaveBeenCalled()
    expect(menu.sortMenuVisible.value).toBe(false)

    menu.setSortField('addOrder')
    expect(updateSortBy).toHaveBeenCalledWith('addOrder')
    expect(updateSortDir).toHaveBeenCalledTimes(1)
  })

  it('popup 模式把菜单项和锚点交给宿主并在选择后更新排序', () => {
    const selected: string[] = []
    const popup = vi.fn(
      (
        items: Array<[string, string, boolean?, boolean?] | null>,
        select: (key: string) => void
      ) => {
        selected.push(JSON.stringify(items))
        select('name')
        select('unknown')
      }
    )
    const controlRef = shallowRef<HTMLElement | null>({
      getBoundingClientRect: () => ({ left: 10, bottom: 20 })
    } as unknown as HTMLElement)
    const updateSortBy = vi.fn()
    const updateSortDir = vi.fn()
    const menu = useSidebarSortMenu({
      sortBy: () => 'addOrder',
      sortDir: () => 'asc',
      t: (key) => `T:${key}`,
      popup,
      controlRef,
      updateSortBy,
      updateSortDir
    })
    menu.toggleSortMenu()
    expect(menu.sortMenuVisible.value).toBe(false)
    expect(popup).toHaveBeenCalledTimes(1)
    expect(popup.mock.calls[0][2]).toEqual({ left: 10, bottom: 20 })
    expect(selected).toEqual([
      JSON.stringify([
        ['name', 'T:sidebar.sortByName'],
        ['addOrder', 'T:sidebar.sortByAddOrder ↑']
      ])
    ])
    expect(updateSortBy).toHaveBeenCalledWith('name')
    expect(updateSortDir).not.toHaveBeenCalled()
  })
})

describe('侧边栏拆分后的 DOM 与 smoke 标记', () => {
  const read = (name: string): string =>
    readFileSync(
      resolve('apps/superconnectx/src/renderer/src/features/connections', name),
      'utf8'
    )

  it('侧栏按新建、搜索、工具栏纵向排列，串口操作支持悬停和键盘聚焦', () => {
    const sidebar = read('ConnectionSidebar.vue')
    const serial = read('SerialPortGroup.vue')
    expect(sidebar).toMatch(/\.connection-list-fixed\s*\{[^}]*flex-direction: column/)
    expect(sidebar).not.toContain('grid-template-columns')
    expect(serial).toContain('.serial-port-card:is(:hover, :focus-within) .serial-port-right')
    expect(serial).toContain('var(--sidebar-disconnect-hover)')
  })

  it('保留侧栏新建、工具栏、排序弹层和串口/协议卡片选择器', () => {
    const sidebar = read('ConnectionSidebar.vue')
    const serial = read('SerialPortGroup.vue')
    const group = read('ConnectionGroup.vue')
    for (const marker of [
      'class="connection-list-fixed"',
      'class="btn-primary"',
      'class="connection-toolbar"',
      'class="sidebar-icon-btn"',
      'class="context-menu sort-dropdown"',
      'ref="sortControlRef"',
      'brand="SuperStudio"'
    ]) {
      expect(sidebar).toContain(marker)
    }
    for (const marker of [
      'data-testid="serial-port-group"',
      ':data-state="serialStatus?.(port.path)?.phase"',
      'class="connection-card serial-port-card"',
      'class="port-state"',
      'tabindex="0"',
      '@contextmenu.prevent="$emit(\'serialPortContextMenu\', { event: $event, port })"'
    ]) {
      expect(serial).toContain(marker)
    }
    for (const marker of [
      'class="connection-card"',
      'conn.connectionType === \'ftp\' && conn.ftpMode === \'server\'',
      'class="ribbon-badge"',
      'class="conn-name"',
      'class="connection-actions"'
    ]) {
      expect(group).toContain(marker)
    }
  })
})
