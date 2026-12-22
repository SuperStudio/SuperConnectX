import { channels, type NoticeEvent, type NoticeOptions } from './features/settings/noticeEvents'
import { ElMessage } from 'element-plus'
import type {
  NotificationCenter,
  NoticeLevel
} from '../../../../../packages/foundation/src/shell/useNotificationCenter'

type ConnectionEvent = 'disconnect' | 'reconnect'
interface Preferences extends NoticeOptions {
  notificationPosition: 'corner' | 'island' | 'off'
  notificationDuration: number
  systemNotifications: 'off' | 'background' | 'always'
  notifyClear: boolean
  notifyDisconnect: boolean
  notifyReconnect: boolean
}

interface NoticeHost {
  center: Pick<NotificationCenter, 'add' | 'remove' | 'clear'>
  preferences: () => Preferences
  translate: (key: string) => string
  background: () => boolean
  permission: (request: boolean) => Promise<boolean>
  send: (body: string) => Promise<void>
}

let host: NoticeHost | undefined
export function installNotifications(next: NoticeHost) {
  host = next
  return () => {
    next.center.clear()
    if (host === next) host = undefined
  }
}

function show(level: NoticeLevel, message: string, title?: string) {
  const current = host
  // 未挂载桌面通知中心的共享页面沿用 Element Plus。
  if (!current) return ElMessage[level](message)
  const settings = current.preferences()
  if (settings.notificationPosition === 'off') return
  const heading =
    title ?? current.translate(level === 'info' ? 'basicSettings.noticeInfo' : 'common.' + level)
  const id = current.center.add(heading, message, settings.notificationDuration, level)
  return { close: () => current.center.remove(id) }
}

function useSystem(current: NoticeHost) {
  const mode = current.preferences().systemNotifications
  return mode === 'always' || (mode === 'background' && current.background())
}

// 展示本地详情 → 异步查权限 → 复核宿主、焦点和事件开关 → 仅提交通用标题。
async function eventNotice(event: NoticeEvent, detail = '', level?: NoticeLevel) {
  const current = host
  if (!current) return
  const route = channels(current.preferences(), event)
  const title = current.translate('basicSettings.' + event)
  const severity = level ?? (event.endsWith('Failed') ? 'error' : event === 'disconnect' ? 'warning' : 'success')
  if (route.app) show(severity, detail, title)
  if (!route.system || !useSystem(current)) return
  try {
    if (
      (await current.permission(false)) &&
      current === host &&
      channels(current.preferences(), event).system &&
      useSystem(current)
    )
      await current.send(title)
  } catch (error) {
    console.warn('系统通知发送失败', error)
  }
}

// 只有用户主动开启系统通知或测试时才允许请求权限。
async function testSystem(send = false) {
  const current = host
  if (!current) return false
  try {
    if (!(await current.permission(true)) || current !== host) return false
    if (send) await current.send(current.translate('basicSettings.previewText'))
    return true
  } catch {
    return false
  }
}

export const notify = {
  success: (message: string) => show('success', message),
  info: (message: string) => show('info', message),
  warning: (message: string) => show('warning', message),
  error: (message: string) => show('error', message),
  event: eventNotice,
  connection: (event: ConnectionEvent, address: string) => eventNotice(event, address),
  cleared: (address: string) => eventNotice('cleared', address),
  testSystem
}
