/**
 * 侧边栏持久化数据与显示偏好的纯转换。
 * 所有读取都像旧版本一样对缺失字段给出默认值，但拒绝损坏的类型，避免把异常值写回存储。
 */
import { cloneJson, isRecord } from '../../../../shared/json'
import { serialPortTypes, type SerialPortType } from '../../../../shared/SerialPortType'
import type { ConnectionSortBy, ConnectionSortDir } from './connectionSidebarModel'

export interface SavedSidebarState {
  showConnectionList: boolean
  showBottomPanel: boolean
  serialPortExpanded: boolean
  sidebarWidth?: number
  connectionGroupExpanded?: Record<string, boolean>
  connectionSortBy?: ConnectionSortBy
  connectionSortDir?: ConnectionSortDir
}

export interface SidebarDisplaySettings {
  showPortType: boolean
  visiblePortTypes: SerialPortType[]
  showSerialPortFriendlyName: boolean
  showSerialPortDetails: boolean
}

export interface DisplaySettingsPatch {
  showPortType?: boolean
  visiblePortTypes?: SerialPortType[]
  showSerialPortFriendlyName?: boolean
  showSerialPortDetails?: boolean
}

export interface SidebarPersistedState {
  showConnectionList: boolean
  showBottomPanel: boolean
  serialPortExpanded: boolean
  sidebarWidth: number
  connectionGroupExpanded: Record<string, boolean>
  connectionSortBy: ConnectionSortBy
  connectionSortDir: ConnectionSortDir
}

export const DEFAULT_SIDEBAR_DISPLAY_SETTINGS: SidebarDisplaySettings = {
  showPortType: true,
  visiblePortTypes: [...serialPortTypes],
  showSerialPortFriendlyName: true,
  showSerialPortDetails: false
}

/** 恢复侧栏布局和排序；未保存或字段损坏时保留调用方当前值。 */
export function parseSavedSidebarState(raw: unknown): SavedSidebarState | undefined {
  if (!isRecord(raw) || !isRecord(raw.sidebar)) return undefined
  const data = raw.sidebar
  const state: SavedSidebarState = {
    showConnectionList: typeof data.showConnectionList === 'boolean' ? data.showConnectionList : true,
    showBottomPanel: typeof data.showBottomPanel === 'boolean' ? data.showBottomPanel : true,
    serialPortExpanded:
      typeof data.serialPortExpanded === 'boolean' ? data.serialPortExpanded : true
  }
  if (
    typeof data.sidebarWidth === 'number' &&
    Number.isFinite(data.sidebarWidth) &&
    data.sidebarWidth > 0
  ) {
    state.sidebarWidth = data.sidebarWidth
  }
  if (isRecord(data.connectionGroupExpanded)) {
    const expanded: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(data.connectionGroupExpanded)) {
      if (typeof value === 'boolean') expanded[key] = value
    }
    state.connectionGroupExpanded = expanded
  }
  if (data.connectionSortBy === 'name' || data.connectionSortBy === 'addOrder') {
    state.connectionSortBy = data.connectionSortBy
  }
  if (data.connectionSortDir === 'asc' || data.connectionSortDir === 'desc') {
    state.connectionSortDir = data.connectionSortDir
  }
  return state
}

/** 读取全局设置中与串口显示相关的字段；数组缺省时恢复全部串口类型。 */
export function parseStoredDisplaySettings(raw: unknown): SidebarDisplaySettings {
  const settings = isRecord(raw) ? raw : {}
  const visibleTypes = Array.isArray(settings.visiblePortTypes)
    ? settings.visiblePortTypes.filter(
        (value): value is SerialPortType =>
          typeof value === 'string' && (serialPortTypes as readonly string[]).includes(value)
      )
    : [...serialPortTypes]
  return {
    showPortType:
      typeof settings.showPortType === 'boolean'
        ? settings.showPortType
        : DEFAULT_SIDEBAR_DISPLAY_SETTINGS.showPortType,
    visiblePortTypes: visibleTypes,
    showSerialPortFriendlyName:
      typeof settings.showSerialPortFriendlyName === 'boolean'
        ? settings.showSerialPortFriendlyName
        : DEFAULT_SIDEBAR_DISPLAY_SETTINGS.showSerialPortFriendlyName,
    showSerialPortDetails:
      typeof settings.showSerialPortDetails === 'boolean'
        ? settings.showSerialPortDetails
        : DEFAULT_SIDEBAR_DISPLAY_SETTINGS.showSerialPortDetails
  }
}

/** settings-updated 事件只覆盖明确出现的键；值为 undefined 也视为显式关闭。 */
export function mergeDisplaySettings(
  current: SidebarDisplaySettings,
  patch: DisplaySettingsPatch | null | undefined
): SidebarDisplaySettings {
  if (!patch) return current
  return {
    showPortType: 'showPortType' in patch ? !!patch.showPortType : current.showPortType,
    visiblePortTypes: Array.isArray(patch.visiblePortTypes)
      ? patch.visiblePortTypes
      : current.visiblePortTypes,
    showSerialPortFriendlyName:
      'showSerialPortFriendlyName' in patch
        ? !!patch.showSerialPortFriendlyName
        : current.showSerialPortFriendlyName,
    showSerialPortDetails:
      'showSerialPortDetails' in patch ? !!patch.showSerialPortDetails : current.showSerialPortDetails
  }
}

/** 保存时保留 app settings 的其他字段，只替换 sidebar 快照。 */
export function buildSidebarAppSettings(
  currentSettings: unknown,
  snapshot: SidebarPersistedState
): Record<string, unknown> {
  const base = isRecord(currentSettings) ? currentSettings : {}
  const expandedCopy = cloneJson(snapshot.connectionGroupExpanded)
  return {
    ...base,
    sidebar: {
      showConnectionList: Boolean(snapshot.showConnectionList),
      showBottomPanel: Boolean(snapshot.showBottomPanel),
      serialPortExpanded: Boolean(snapshot.serialPortExpanded),
      sidebarWidth: Number(snapshot.sidebarWidth),
      connectionGroupExpanded: expandedCopy,
      connectionSortBy: snapshot.connectionSortBy,
      connectionSortDir: snapshot.connectionSortDir
    }
  }
}
