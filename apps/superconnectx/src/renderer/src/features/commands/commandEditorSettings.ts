/**
 * 命令编辑器的按协议偏好读写。
 * 新旧格式兼容：设置项可能是按协议名索引的对象，也可能是旧的单个数字。
 */
import { isRecord } from '../../../../shared/json'
import type { CommandStorage } from './commandEditorTypes'

export const SELECTED_GROUP_ID_KEY = 'commandEditorSelectedGroupId'
export const CURRENT_COMMAND_ID_KEY = 'commandEditorCurrentCommandId'

/** 从 AppSettings 中读取按协议存储的值；旧版直接保存的数字按当前协议返回。 */
export function getProtocolValue(
  settings: unknown,
  key: string,
  connectionType: string
): number | null | undefined {
  if (!isRecord(settings)) return undefined
  const val = (settings as Record<string, unknown>)[key]
  if (val == null) return undefined
  // 新格式：Record<string, number | null>，如 { telnet: 3 }
  if (isRecord(val)) {
    return (val as Record<string, number | null | undefined>)[connectionType] ?? undefined
  }
  // 旧格式兼容：直接是 number 值
  if (typeof val === 'number') return val
  return undefined
}

/**
 * 合并写入当前协议的偏好值，不改动其他协议的条目。
 * 写入失败只影响“下次进入是否恢复上次选择”，不能阻断命令编辑主流程。
 */
export async function saveProtocolValue(
  storage: Pick<CommandStorage, 'getAppSettings' | 'saveAppSettings'>,
  key: string,
  connectionType: string,
  value: number | null
): Promise<void> {
  try {
    const currentSettings = (await storage.getAppSettings()) ?? {}
    const existing = currentSettings[key]
    const map: Record<string, unknown> =
      isRecord(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {}
    map[connectionType] = value
    await storage.saveAppSettings({
      ...currentSettings,
      [key]: map
    })
  } catch {
    // 忽略设置持久化失败；选区仍保留在当前组件内存中。
  }
}
