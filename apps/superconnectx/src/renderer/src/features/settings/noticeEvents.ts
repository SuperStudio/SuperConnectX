// 事件清单同时驱动设置、搜索和运行时路由。系统只接收翻译后的事件名。
export const noticeEvents = [
  'connected',
  'manualDisconnect',
  'connectFailed',
  'disconnect',
  'reconnect',
  'retryFailed',
  'sendFailed',
  'cleared',
  'scroll',
  'rotated',
  'saved',
  'logFailed',
  'transfer',
  'transferFailed',
  'config',
  'configFailed',
] as const
export type NoticeEvent = typeof noticeEvents[number]
export type Channels = { app: boolean; system: boolean }
export type Routes = Partial<Record<NoticeEvent, Channels>>
export interface NoticeOptions {
  noticeChannels?: Routes
  notifyClear?: boolean
  notifyDisconnect?: boolean
  notifyReconnect?: boolean
  autoScrollToast?: boolean
}

const systemDefaults = new Set<NoticeEvent>([
  'connectFailed', 'retryFailed', 'logFailed', 'transfer', 'transferFailed'
])

export function channels(options: NoticeOptions, event: NoticeEvent): Channels {
  const saved = options.noticeChannels?.[event]
  if (saved) return saved
  // 未编辑过的旧配置沿用原开关，避免升级后重新打开用户关闭的提醒。
  if (event === 'disconnect' || event === 'reconnect') {
    const on = (event === 'disconnect' ? options.notifyDisconnect : options.notifyReconnect) ?? true
    return { app: on, system: on }
  }
  if (event === 'scroll') return { app: !!options.autoScrollToast, system: false }
  if (event === 'cleared') return { app: options.notifyClear ?? true, system: false }
  return { app: true, system: systemDefaults.has(event) }
}
