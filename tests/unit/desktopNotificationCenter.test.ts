import {
  notify,
  installNotifications
} from '../../apps/superconnectx/src/renderer/src/notifications'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useNotificationCenter } from '../../packages/foundation/src/shell/useNotificationCenter'

describe('useNotificationCenter', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('adds new notifications at the front of the queue', () => {
    const { add, items } = useNotificationCenter()
    add('First', 'one')
    add('Second', 'two')

    expect(items.value.map((item) => item.title)).toEqual(['Second', 'First'])
  })

  it('coalesces duplicate notifications and moves them to the front', () => {
    const onItemAdded = vi.fn()
    const { add, items } = useNotificationCenter(onItemAdded)
    const firstId = add('First', 'one')
    add('Second', 'two')
    const duplicateId = add('First', 'one')

    expect(duplicateId).toBe(firstId)
    expect(items.value).toHaveLength(2)
    expect(items.value[0]).toMatchObject({ id: firstId, count: 2 })
  })

  it('notifies after adding both new and duplicate items', async () => {
    const onItemAdded = vi.fn()
    const { add } = useNotificationCenter(onItemAdded)

    add('Title', 'message', 0)
    await nextTick()
    add('Title', 'message', 0)
    await nextTick()

    expect(onItemAdded).toHaveBeenCalledTimes(2)
  })

  it('removes individual notifications and clears the queue', () => {
    const { add, remove, clear, items } = useNotificationCenter()
    const firstId = add('First', 'one')
    add('Second', 'two')
    remove(firstId)

    expect(items.value).toHaveLength(1)
    clear()
    expect(items.value).toEqual([])
  })

  it('automatically removes a notification after its duration', () => {
    const { add, items } = useNotificationCenter()
    add('Title', 'message', 1000)

    vi.advanceTimersByTime(999)
    expect(items.value).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(items.value).toEqual([])
  })

  it('keeps notifications permanently by default', () => {
    const { add, items } = useNotificationCenter()
    add('Title', 'message')

    vi.runAllTimers()
    expect(items.value).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restarts the timer when a duplicate notification is added', () => {
    const { add, items } = useNotificationCenter()
    add('Title', 'message', 1000)
    vi.advanceTimersByTime(750)
    add('Title', 'message', 1000)

    vi.advanceTimersByTime(750)
    expect(items.value).toHaveLength(1)
    vi.advanceTimersByTime(250)
    expect(items.value).toEqual([])
  })

  it('keeps duration zero notifications until explicitly removed', () => {
    const { add, items } = useNotificationCenter()
    add('Title', 'message', 0)
    vi.runAllTimers()
    expect(items.value).toHaveLength(1)
  })

  it('does not schedule a timer for negative durations', () => {
    const { add, items } = useNotificationCenter()

    add('Title', 'message', -1)
    vi.runAllTimers()

    expect(items.value).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels timers when notifications are removed or cleared', () => {
    const { add, remove, clear } = useNotificationCenter()
    const id = add('First', 'one', 1000)
    add('Second', 'two', 1000)
    expect(vi.getTimerCount()).toBe(2)

    remove(id)
    expect(vi.getTimerCount()).toBe(1)
    clear()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('桌面通知路由', () => {
  const settings = {
    notificationPosition: 'corner' as const,
    notificationDuration: 3000,
    systemNotifications: 'off' as 'off' | 'background' | 'always',
    notifyClear: true,
    notifyDisconnect: true,
    notifyReconnect: true
  }
  function setup(options = {}) {
    const prefs = { ...settings, ...options }
    const center = useNotificationCenter()
    const send = vi.fn().mockResolvedValue(undefined)
    const permission = vi.fn().mockResolvedValue(true)
    const background = vi.fn(() => false)
    const dispose = installNotifications({
      center,
      preferences: () => prefs,
      translate: (key) => key,
      permission,
      send,
      background
    })
    return { prefs, ...center, send, permission, background, dispose }
  }
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('事件双开关互不覆盖，权限等待期间关闭系统列会取消发送', async () => {
    const routes = { connected: { app: false, system: true } }
    const { send, items, dispose } = setup({ systemNotifications: 'always', noticeChannels: routes })
    await notify.event('connected', 'COM9')
    expect(items.value).toEqual([])
    expect(send.mock.calls).toEqual([['basicSettings.connected']])
    const pending = notify.event('connected', 'COM9')
    routes.connected = { app: true, system: false }
    await pending
    await notify.event('connected', 'COM9')
    expect(items.value[0].message).toBe('COM9')
    expect(send).toHaveBeenCalledOnce()
    dispose()
  })

  it('清空提醒可独立关闭，系统只收到通用标题', async () => {
    const route = { app: true, system: true }
    const { items, send, dispose } = setup({ systemNotifications: 'always', noticeChannels: { cleared: route } })
    await notify.cleared('COM10')
    expect(items.value[0].message).toBe('COM10')
    expect(send.mock.calls).toEqual([['basicSettings.cleared']])
    route.app = route.system = false
    await notify.cleared('COM11')
    expect(items.value).toHaveLength(1)
    expect(send).toHaveBeenCalledOnce()
    dispose()
  })

  it('合并同类提示，常驻通知最多 50 条，关闭后无残留计时器', () => {
    const { items, dispose, send } = setup({ systemNotifications: 'always' })
    notify.success('ok')
    notify.success('ok')
    notify.error('ok')
    expect(items.value.map((item) => item.count)).toEqual([1, 2])
    notify.info('temp')?.close()
    expect(items.value).toHaveLength(2)
    for (let i = 0; i < 60; i++) notify.warning(String(i))
    expect(items.value).toHaveLength(50)
    expect(vi.getTimerCount()).toBe(50)
    expect(send).not.toHaveBeenCalled()
    dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('默认仅应用内，后台按事件开关发送且不带地址或错误详情', async () => {
    const { items, prefs, send, permission, background, dispose } = setup()
    await notify.connection('disconnect', 'private')
    expect(permission).not.toHaveBeenCalled()
    expect(items.value[0].message).toBe('private')
    prefs.systemNotifications = 'background'
    await notify.connection('disconnect', 'private')
    expect(send).not.toHaveBeenCalled()
    background.mockReturnValue(true)
    prefs.notifyReconnect = false
    await notify.connection('reconnect', 'private')
    expect(items.value).toHaveLength(1)
    expect(send).not.toHaveBeenCalled()
    await notify.connection('disconnect', 'private')
    expect(permission).toHaveBeenCalledWith(false)
    expect(send.mock.calls).toEqual([['basicSettings.disconnect']])
    vi.advanceTimersByTime(3000)
    expect(items.value).toEqual([])
    dispose()
  })

  it('应用内关闭与系统始终独立，权限返回时重新核对设置与窗口状态', async () => {
    const { items, prefs, send, permission, background, dispose } = setup({
      notificationPosition: 'off',
      systemNotifications: 'always'
    })
    await notify.connection('reconnect', 'name')
    expect(items.value).toEqual([])
    expect(send).toHaveBeenCalledTimes(1)
    permission.mockResolvedValueOnce(false)
    await notify.connection('disconnect', 'name')
    const pending = notify.connection('disconnect', 'name')
    prefs.notifyDisconnect = false
    await pending
    prefs.systemNotifications = 'background'
    background.mockReturnValue(true)
    const focused = notify.connection('reconnect', 'name')
    background.mockReturnValue(false)
    await focused
    expect(send).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('系统权限拒绝或发送失败保留应用内卡片，只有显式操作申请权限', async () => {
    const { items, permission, send, dispose } = setup({
      systemNotifications: 'always',
      notificationDuration: 0
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    permission.mockResolvedValueOnce(false)
    expect(await notify.testSystem()).toBe(false)
    expect(permission).toHaveBeenCalledWith(true)
    expect(await notify.testSystem(true)).toBe(true)
    expect(send).toHaveBeenCalledWith('basicSettings.previewText')
    send.mockRejectedValue(new Error('off'))
    expect(await notify.testSystem(true)).toBe(false)
    await notify.connection('disconnect', 'COM3')
    expect(warning).toHaveBeenCalledOnce()
    vi.runAllTimers()
    expect(items.value[0].message).toBe('COM3')
    dispose()
  })
})
