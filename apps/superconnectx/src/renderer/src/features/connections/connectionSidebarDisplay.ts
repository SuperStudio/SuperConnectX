/**
 * 侧边栏展示层的纯格式化：串口硬件详情、协议分组标题、连接地址和底部菜单。
 * 只依赖 props/i18n 入参，不读取全局状态，便于在 Node 单测中验证。
 */
import { serialName } from '../../../../shared/SerialPortName'
import type { SidebarConnection } from './connectionSidebarModel'

export type SidebarMenuItem = { id: string; label: string } | { divider: true }

/** 驱动友好名常附带 (路径) 后缀；显示前去掉重复后缀，保留路径作为独立设备标识。 */
export function getPortFriendlyName(port: Pick<SerialPortInfo, 'path' | 'friendlyName'>): string {
  const friendlyName = port.friendlyName?.trim()
  if (!friendlyName) return ''
  const escapedPath = port.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return friendlyName.replace(new RegExp(`\\s*\\(${escapedPath}\\)\\s*$`, 'i'), '').trim()
}

export function hasPortDetails(port: SerialPortInfo): boolean {
  return !!(
    port.friendlyName ||
    port.manufacturer ||
    port.vendorId ||
    port.productId ||
    port.serialNumber ||
    port.pnpId ||
    port.locationId
  )
}

/**
 * 协议分组标题显示名。
 * SSH 目前处于 beta 阶段，需在侧边栏明确标注，避免用户按稳定协议预期使用。
 */
export function protocolGroupLabel(type: string): string {
  return type === 'ssh' ? 'SSH(beta)' : type.toUpperCase()
}

/** 旧版串口连接可能只存 host，优先用端口显示名，缺省时退回路径短名。 */
export function connectionDisplayHost(
  connection: Pick<SidebarConnection, 'connectionType' | 'host'>,
  portLabel?: (path: string) => string
): string {
  const host = connection.host ?? ''
  if (connection.connectionType !== 'serial') return host
  return portLabel?.(host) || serialName(host)
}

/** 侧栏底部菜单项与 i18n 文案绑定，顺序保持与旧版一致。 */
export function createSidebarMenuItems(t: (key: string) => string): SidebarMenuItem[] {
  return [
    { id: 'settings', label: t('sidebar.settings') },
    { id: 'shortcuts', label: t('sidebar.shortcuts') },
    { divider: true },
    { id: 'plugins', label: t('sidebar.plugins') },
    { id: 'checkUpdate', label: t('sidebar.checkUpdate') },
    { divider: true },
    { id: 'about', label: t('titlebar.about') }
  ]
}
