/**
 * 连接导航状态：已保存连接、串口枚举、搜索、分组、排序偏好与持久化。
 * 纯数据转换在 connectionSidebarModel / connectionSidebarSettings，本文件负责 Vue 状态与异步竞态。
 */
import { notify } from '../../notifications'
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { createSerialQueue } from '../../../../shared/async'
import { useI18n } from 'vue-i18n'

import {
  parseSerialPortType,
  serialPortTypes,
  type SerialPortType
} from '../../../../shared/SerialPortType'
import {
  applySerialPortTypes,
  buildFilteredSerialPorts,
  filterConnectionsByKeyword,
  filterVisibleConnections,
  groupConnectionsByType,
  type ConnectionSortBy,
  type ConnectionSortDir,
  type SidebarConnection
} from './connectionSidebarModel'
import {
  buildSidebarAppSettings,
  mergeDisplaySettings,
  parseSavedSidebarState,
  parseStoredDisplaySettings,
  type DisplaySettingsPatch
} from './connectionSidebarSettings'

export {
  getSerialPortDisplayName,
  isHiddenSerialConnection,
  isSystemDebugPort,
  type ConnectionSortBy,
  type ConnectionSortDir,
  type SidebarConnection
} from './connectionSidebarModel'

// 显式注入桌面存储与设备枚举。无宿主时只提供内存中的过滤和排序。
export interface SidebarHost {
  storage: Pick<
    Window['storageApi'],
    'getConnections' | 'getSettings' | 'getAppSettings' | 'saveAppSettings'
  >
  listSerialPorts: Window['connectApi']['listSerialPorts']
}

export function useConnectionSidebar(host?: SidebarHost) {
  const { t } = useI18n()
  const connections = ref<SidebarConnection[]>([])
  const searchKeyword = ref('')
  const serialPorts = ref<SerialPortInfo[]>([])
  const showConnectionList = ref(true)
  const showBottomPanel = ref(true)
  const sidebarWidth = ref(320)
  const serialPortExpanded = ref(true)
  const showPortType = ref(true)
  const showSerialPortFriendlyName = ref(true)
  const showSerialPortDetails = ref(false)
  const connectionGroupExpanded = ref<Record<string, boolean>>({
    telnet: true,
    ftp: true,
    ssh: true
  })
  // 连接列表排序：按名称 / 按添加顺序（存储返回的原始顺序），可升/降序
  const connectionSortBy = ref<ConnectionSortBy>('addOrder')
  const connectionSortDir = ref<ConnectionSortDir>('asc')

  const visiblePortTypes = ref<SerialPortType[]>([...serialPortTypes])

  const visibleConnections = computed(() =>
    filterVisibleConnections(connections.value, serialPorts.value, visiblePortTypes.value)
  )
  const hiddenConnectionCount = computed(
    () => connections.value.length - visibleConnections.value.length
  )
  const filterConnection = computed(() =>
    filterConnectionsByKeyword(visibleConnections.value, searchKeyword.value)
  )
  const filteredSerialPorts = computed(() =>
    buildFilteredSerialPorts({
      ports: serialPorts.value,
      visibleTypes: visiblePortTypes.value,
      keyword: searchKeyword.value,
      sortBy: connectionSortBy.value,
      sortDir: connectionSortDir.value
    })
  )
  const connectionGroups = computed(() =>
    groupConnectionsByType(filterConnection.value, connectionSortBy.value, connectionSortDir.value)
  )
  const handleSearch = (keyword: string): void => {
    searchKeyword.value = keyword
  }

  // 后发请求优先：旧请求晚到（成功或失败）都不能覆盖较新的状态。
  let connectionLoadSeq = 0
  const loadConnections = async (): Promise<void> => {
    if (!host) return
    const requestId = ++connectionLoadSeq
    try {
      const savedConnections = await host.storage.getConnections()
      if (requestId !== connectionLoadSeq) return
      connections.value = Array.isArray(savedConnections)
        ? (savedConnections as SidebarConnection[])
        : []
    } catch (error) {
      if (requestId !== connectionLoadSeq) return
      notify.error(t('dialog.loadFailed'))
      console.error(t('dialog.loadFailed'), error)
      connections.value = []
    }
  }

  let serialPortLoadSeq = 0
  const loadSerialPorts = async (): Promise<void> => {
    if (!host) return
    const requestId = ++serialPortLoadSeq
    try {
      const ports = await host.listSerialPorts()
      if (requestId !== serialPortLoadSeq) return
      serialPorts.value = applySerialPortTypes(ports)
    } catch (error) {
      if (requestId !== serialPortLoadSeq) return
      console.error(t('notification.scanPortsFailed'), error)
      serialPorts.value = []
    }
  }
  const handleSerialPortsChanged = (ports: SerialPortInfo[]): void => {
    // 热插拔通知比在途扫描更新，立即作废旧扫描结果。
    serialPortLoadSeq++
    serialPorts.value = applySerialPortTypes(ports)
  }

  let sidebarLoadSeq = 0
  const loadSidebarState = async (): Promise<void> => {
    if (!host) return
    const requestId = ++sidebarLoadSeq
    try {
      const savedState = await host.storage.getAppSettings()
      if (requestId !== sidebarLoadSeq) return
      const savedSidebar = parseSavedSidebarState(savedState)
      if (savedSidebar) {
        showConnectionList.value = savedSidebar.showConnectionList
        showBottomPanel.value = savedSidebar.showBottomPanel
        serialPortExpanded.value = savedSidebar.serialPortExpanded
        if (savedSidebar.sidebarWidth !== undefined) {
          sidebarWidth.value = savedSidebar.sidebarWidth
        }
        if (savedSidebar.connectionGroupExpanded) {
          connectionGroupExpanded.value = {
            ...connectionGroupExpanded.value,
            ...savedSidebar.connectionGroupExpanded
          }
        }
        if (savedSidebar.connectionSortBy) connectionSortBy.value = savedSidebar.connectionSortBy
        if (savedSidebar.connectionSortDir) connectionSortDir.value = savedSidebar.connectionSortDir
      }
      const settings = await host.storage.getSettings()
      if (requestId !== sidebarLoadSeq) return
      const display = parseStoredDisplaySettings(settings)
      showPortType.value = display.showPortType
      visiblePortTypes.value = display.visiblePortTypes
      showSerialPortFriendlyName.value = display.showSerialPortFriendlyName
      showSerialPortDetails.value = display.showSerialPortDetails
    } catch (error) {
      if (requestId === sidebarLoadSeq) console.error(t('common.loadFailed'), error)
    }
  }

  // 串行写入：watch 连续触发时，若较早的 getAppSettings 晚返回再保存会覆盖后续状态。
  const saveQueue = createSerialQueue()
  const saveSidebarState = (): Promise<void> => {
    if (!host) return Promise.resolve()
    const snapshot = {
      showConnectionList: showConnectionList.value,
      showBottomPanel: showBottomPanel.value,
      serialPortExpanded: serialPortExpanded.value,
      sidebarWidth: sidebarWidth.value,
      connectionGroupExpanded: connectionGroupExpanded.value,
      connectionSortBy: connectionSortBy.value,
      connectionSortDir: connectionSortDir.value
    }
    return saveQueue.run(async () => {
      try {
        const currentSettings = await host.storage.getAppSettings()
        await host.storage.saveAppSettings(buildSidebarAppSettings(currentSettings, snapshot))
      } catch (error) {
        console.error(t('common.saveFailed'), error)
      }
    })
  }
  const toggleConnectionList = (): void => {
    showConnectionList.value = !showConnectionList.value
  }
  const toggleBottomPanel = (): void => {
    showBottomPanel.value = !showBottomPanel.value
  }

  const stopStateWatch = watch(
    [
      showConnectionList,
      showBottomPanel,
      serialPortExpanded,
      connectionGroupExpanded,
      sidebarWidth,
      connectionSortBy,
      connectionSortDir
    ],
    saveSidebarState,
    { deep: true }
  )

  // 销毁后停止偏好监听并作废在途读取；已排队的保存保留，避免丢掉最后一项用户设置。
  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopStateWatch()
      connectionLoadSeq++
      serialPortLoadSeq++
      sidebarLoadSeq++
    })
  }

  /** 应用设置更新（settings-updated 事件 detail）中与侧栏展示相关的偏好 */
  const applySettings = (settings: DisplaySettingsPatch | null | undefined): void => {
    if (!settings) return
    const next = mergeDisplaySettings(
      {
        showPortType: showPortType.value,
        visiblePortTypes: visiblePortTypes.value,
        showSerialPortFriendlyName: showSerialPortFriendlyName.value,
        showSerialPortDetails: showSerialPortDetails.value
      },
      settings
    )
    showPortType.value = next.showPortType
    visiblePortTypes.value = next.visiblePortTypes
    showSerialPortFriendlyName.value = next.showSerialPortFriendlyName
    showSerialPortDetails.value = next.showSerialPortDetails
  }

  return {
    connections,
    searchKeyword,
    filterConnection,
    hiddenConnectionCount,
    serialPorts,
    showConnectionList,
    showBottomPanel,
    sidebarWidth,
    serialPortExpanded,
    showPortType,
    showSerialPortFriendlyName,
    showSerialPortDetails,
    connectionGroupExpanded,
    filteredSerialPorts,
    connectionGroups,
    connectionSortBy,
    connectionSortDir,
    handleSearch,
    loadConnections,
    loadSerialPorts,
    handleSerialPortsChanged,
    loadSidebarState,
    saveSidebarState,
    toggleConnectionList,
    toggleBottomPanel,
    parseSerialPortType,
    applySettings
  }
}
