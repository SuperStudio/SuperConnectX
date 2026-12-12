/**
 * Connection navigation feature state: saved connections, serial ports, search,
 * grouping and sidebar preferences.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

import { parseSerialPortType, serialPortTypes, type SerialPortType } from '../../../../shared/SerialPortType'
export type { SerialPortType } from '../../../../shared/SerialPortType'

export function getSerialPortDisplayName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() || path
}

/** 系统调试口仍归入“其他”筛选，避免改变已保存的类型偏好。 */
export function isSystemDebugPort(path: string): boolean {
  return /^\/dev\/(?:tty|cu)\.debug-console$/.test(path)
}

// 显式注入桌面存储与设备枚举。无宿主时只提供内存中的过滤和排序。
export interface SidebarHost {
  storage: Pick<Window['storageApi'], 'getConnections' | 'getSettings' | 'getAppSettings' | 'saveAppSettings'>
  listSerialPorts: Window['connectApi']['listSerialPorts']
}

export function useConnectionSidebar(host?: SidebarHost) {
  const { t } = useI18n()
  const connections = ref<any[]>([])
  const searchKeyword = ref('')
  const filterConnection = ref<any[]>([])
  const serialPorts = ref<SerialPortInfo[]>([])
  const showConnectionList = ref(true)
  const showBottomPanel = ref(true)
  const sidebarWidth = ref(320)
  const serialPortExpanded = ref(true)
  const showPortType = ref(true)
  const showSerialPortFriendlyName = ref(true)
  const showSerialPortDetails = ref(false)
  const connectionGroupExpanded = ref<Record<string, boolean>>({ telnet: true, ftp: true, ssh: true })
  // 连接列表排序：按名称 / 按添加顺序（存储返回的原始顺序），可升/降序
  const connectionSortBy = ref<'name' | 'addOrder'>('addOrder')
  const connectionSortDir = ref<'asc' | 'desc'>('asc')

  const visiblePortTypes = ref<SerialPortType[]>([...serialPortTypes])

  const filterList = (): void => {
    if (!searchKeyword.value) {
      filterConnection.value = connections.value
      return
    }
    const keyword = searchKeyword.value.toLowerCase()
    filterConnection.value = connections.value.filter(item =>
      item.name?.toLowerCase().includes(keyword) || item.connectionType?.toLowerCase().includes(keyword) || item.host?.toLowerCase().includes(keyword) || String(item.port).includes(keyword)
    )
  }
  const filteredSerialPorts = computed(() => {
    const keyword = searchKeyword.value.toLowerCase()
    let ports = serialPorts.value.filter(port => visiblePortTypes.value.includes(port.type ?? 'none'))
    if (keyword) {
      ports = ports.filter(port => [port.displayName, port.path, port.friendlyName, port.manufacturer, port.vendorId, port.productId, port.serialNumber, port.pnpId, port.locationId].some(value => value?.toLowerCase().includes(keyword)))
    }
    // 按名称排序时使用自然排序（COM2 < COM10），按添加顺序保持原始顺序
    if (connectionSortBy.value === 'name') {
      const dir = connectionSortDir.value === 'asc' ? 1 : -1
      ports = ports.slice().sort((a, b) => {
        const cmp = (a.displayName || a.path).localeCompare(b.displayName || b.path, undefined, { numeric: true, sensitivity: 'base' })
        return cmp * dir
      })
    }
    return ports
  })
  const connectionGroups = computed(() => {
    const groups: Record<string, any[]> = {}
    const list = filterConnection.value.slice()
    if (connectionSortBy.value === 'name') {
      list.sort((a, b) => {
        const cmp = String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
        return connectionSortDir.value === 'asc' ? cmp : -cmp
      })
    }
    // 'addOrder' 保持存储返回的原始顺序，不做排序
    list.forEach(connection => {
      const type = connection.connectionType || 'other'
      ;(groups[type] ??= []).push(connection)
    })
    return groups
  })
  const handleSearch = (keyword: string): void => { searchKeyword.value = keyword }

  const loadConnections = async (): Promise<void> => {
    if (!host) return
    try {
      const savedConnections = await host.storage.getConnections()
      connections.value = Array.isArray(savedConnections) ? savedConnections : []
    } catch (error) {
      ElMessage.error(t('dialog.loadFailed'))
      console.error(t('dialog.loadFailed'), error)
      connections.value = []
    }
  }
  const applySerialPortTypes = (ports: SerialPortInfo[]): SerialPortInfo[] => ports.map(port => ({ ...port, type: port.type ?? parseSerialPortType(port) }))
  const loadSerialPorts = async (): Promise<void> => {
    if (!host) return
    try {
      serialPorts.value = applySerialPortTypes(await host.listSerialPorts())
    } catch (error) {
      console.error(t('notification.scanPortsFailed'), error)
      serialPorts.value = []
    }
  }
  const handleSerialPortsChanged = (ports: SerialPortInfo[]): void => { serialPorts.value = applySerialPortTypes(ports) }

  const loadSidebarState = async (): Promise<void> => {
    if (!host) return
    try {
      const savedState = await host.storage.getAppSettings()
      if (savedState?.sidebar) {
        showConnectionList.value = savedState.sidebar.showConnectionList ?? true
        showBottomPanel.value = savedState.sidebar.showBottomPanel ?? true
        serialPortExpanded.value = savedState.sidebar.serialPortExpanded ?? true
        if (savedState.sidebar.sidebarWidth) sidebarWidth.value = savedState.sidebar.sidebarWidth
        connectionGroupExpanded.value = { ...connectionGroupExpanded.value, ...savedState.sidebar.connectionGroupExpanded }
        if (savedState.sidebar.connectionSortBy === 'name' || savedState.sidebar.connectionSortBy === 'addOrder') {
          connectionSortBy.value = savedState.sidebar.connectionSortBy
        }
        if (savedState.sidebar.connectionSortDir === 'asc' || savedState.sidebar.connectionSortDir === 'desc') {
          connectionSortDir.value = savedState.sidebar.connectionSortDir
        }
      }
      const settings = await host.storage.getSettings()
      showPortType.value = settings.showPortType ?? true
      visiblePortTypes.value = Array.isArray(settings.visiblePortTypes) ? settings.visiblePortTypes : [...serialPortTypes]
      showSerialPortFriendlyName.value = settings.showSerialPortFriendlyName ?? true
      showSerialPortDetails.value = settings.showSerialPortDetails ?? false
    } catch (error) {
      console.error(t('common.loadFailed'), error)
    }
  }
  const saveSidebarState = async (): Promise<void> => {
    if (!host) return
    try {
      const currentSettings = await host.storage.getAppSettings()
      await host.storage.saveAppSettings({
        ...currentSettings,
        sidebar: {
          showConnectionList: Boolean(showConnectionList.value),
          showBottomPanel: Boolean(showBottomPanel.value),
          serialPortExpanded: Boolean(serialPortExpanded.value),
          sidebarWidth: Number(sidebarWidth.value),
          connectionGroupExpanded: JSON.parse(JSON.stringify(connectionGroupExpanded.value)),
          connectionSortBy: connectionSortBy.value,
          connectionSortDir: connectionSortDir.value
        }
      })
    } catch (error) {
      console.error(t('common.saveFailed'), error)
    }
  }
  const toggleConnectionList = (): void => { showConnectionList.value = !showConnectionList.value }
  const toggleBottomPanel = (): void => { showBottomPanel.value = !showBottomPanel.value }

  watch([showConnectionList, showBottomPanel, serialPortExpanded, connectionGroupExpanded, sidebarWidth, connectionSortBy, connectionSortDir], saveSidebarState, { deep: true })
  watch([connections, searchKeyword], filterList, { immediate: true, deep: true })

  /** 应用设置更新（settings-updated 事件 detail）中与侧栏展示相关的偏好 */
  const applySettings = (settings: {
    showPortType?: boolean
    visiblePortTypes?: SerialPortType[]
    showSerialPortFriendlyName?: boolean
    showSerialPortDetails?: boolean
  } | null | undefined): void => {
    if (!settings) return
    if (Array.isArray(settings.visiblePortTypes)) visiblePortTypes.value = settings.visiblePortTypes
    if ('showPortType' in settings) showPortType.value = !!settings.showPortType
    if ('showSerialPortFriendlyName' in settings) showSerialPortFriendlyName.value = !!settings.showSerialPortFriendlyName
    if ('showSerialPortDetails' in settings) showSerialPortDetails.value = !!settings.showSerialPortDetails
  }

  return { connections, searchKeyword, filterConnection, serialPorts, showConnectionList, showBottomPanel, sidebarWidth, serialPortExpanded, showPortType, showSerialPortFriendlyName, showSerialPortDetails, connectionGroupExpanded, filteredSerialPorts, connectionGroups, connectionSortBy, connectionSortDir, handleSearch, loadConnections, loadSerialPorts, handleSerialPortsChanged, loadSidebarState, saveSidebarState, toggleConnectionList, toggleBottomPanel, parseSerialPortType, applySettings }
}
