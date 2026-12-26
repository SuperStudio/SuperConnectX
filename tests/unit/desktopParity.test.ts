import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { SETTINGS_INDEX } from '../../apps/superconnectx/src/renderer/src/features/settings/settingsIndex'
import { enabled } from '../../native/desktop/ui/settingsSupport.js'
import {
  serialActionItems,
  journalItems,
  endingItems,
  nativeMenu
} from '../../native/desktop/ui/nativeMenu'
import { vi } from 'vitest'
import { choiceBounds } from '../../native/desktop/ui/choicePopup.js'

it('串口选项保留会话状态并禁用离线操作', () => {
  const base = {
    connected: false,
    logging: false,
    interactive: false,
    wrap: true,
    recentLabel: '最近数据',
    reconnect: false
  }
  expect(serialActionItems(base)).toEqual([
    ['mode', '终端模式'],
    ['wrap', '自动换行', true, true],
    ['reconnect', '断线重连', true, false],
    null,
    ['recent', '最近数据', false],
    ['snapshot', '保存屏幕快照', false]
  ])
  const live = serialActionItems({
    ...base,
    connected: true,
    interactive: true,
    logging: true,
    reconnect: null
  })
  expect(live).toContainEqual(['mode', '日志视图'])
  expect(live).toContainEqual(['recent', '最近数据', true])
  expect(live).toContainEqual(['snapshot', '保存屏幕快照', true])
  expect(live.some((item) => item?.[0] === 'reconnect')).toBe(false)
  expect(serialActionItems({ ...base, logging: true })).toContainEqual(['save', '日志另存为'])
})

it('长列表按可见空间上下翻转，并为窄窗口、滚动和筛选留出边距', () => {
  for (const top of [12, 160, 197, 380]) {
    const rect = { left: 302, width: 88, top, bottom: top + 26 }
    const b = choiceBounds(rect, 400, 440, 58, true)
    const y = b.above ? b.top - b.maxHeight : b.top
    expect(y).toBeGreaterThanOrEqual(8)
    expect(y + b.maxHeight).toBeLessThanOrEqual(432)
    expect(b.left + b.width).toBeLessThanOrEqual(392)
    expect(b.above).toBe(top > 207)
    expect(b.maxHeight).toBeLessThanOrEqual(276)
  }
  expect(
    choiceBounds({ left: 0, width: 200, top: 260, bottom: 290 }, 320, 440, 2, false).above
  ).toBe(false)
})

// 新增控件必须明确列为支持或未实现，不能悄悄消失。
it('设置开放清单与迁移差异表一致', () => {
  const missing = SETTINGS_INDEX.filter((item) => !enabled(item.id)).map((item) => item.id)
  expect(missing).toEqual([])
  expect(SETTINGS_INDEX).toHaveLength(66)
  expect(
    SETTINGS_INDEX.filter((item) => item.group === 'notifications.general').map(
      (item) => item.settingKey
    )
  ).toEqual(['notificationPosition', 'notificationDuration', 'systemNotifications'])
  const events = SETTINGS_INDEX.filter((item) => item.group === 'notifications.events')
  expect(new Set(events.map((item) => item.id)).size).toBe(16)
  expect(events.every((item) => item.category === 'notifications')).toBe(true)
  for (const item of SETTINGS_INDEX.filter((row) => enabled(row.id))) {
    expect(enabled(item.category)).toBe(true)
    if (item.group) expect(enabled(item.group)).toBe(true)
  }
})
it('原生菜单按端口状态启用操作，取消或失败后释放资源', async () => {
  const close = vi.fn()
  const popup = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(Error('cancelled'))
  const create = vi.fn().mockResolvedValue({ popup, close })
  class LogicalPosition {
    constructor(
      readonly x: number,
      readonly y: number
    ) {}
  }
  vi.stubGlobal('window', {
    __TAURI__: { menu: { Menu: { new: create } }, dpi: { LogicalPosition } }
  })
  try {
    const select = vi.fn()
    const pos = { left: 22, bottom: 64 }
    await nativeMenu(journalItems(false, true), select, pos)
    const { items } = create.mock.calls[0][0]
    expect(items.map((item: { enabled: boolean }) => item.enabled)).toEqual([
      true,
      true,
      false,
      undefined,
      true,
      false
    ])
    expect(journalItems(true, false)).toHaveLength(5)
    items[0].action()
    expect(select).toHaveBeenCalledWith('file')
    expect(popup).toHaveBeenCalledWith(new LogicalPosition(22, 67))
    await expect(nativeMenu(endingItems('CR'), select, pos)).rejects.toThrow('cancelled')
    expect(create.mock.calls[1][0].items.map((i: { checked: boolean }) => i.checked)).toEqual([
      false,
      true,
      false
    ])
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('立即写入按 25 ms 读超时说明写盘频率，中英文一致', async () => {
  const zh = (await import('../../apps/superconnectx/src/renderer/src/locales/lang/zh-CN.json'))
    .default.logSettings.logWriteIntervalImmediateIntro
  const en = (await import('../../apps/superconnectx/src/renderer/src/locales/lang/en-US.json'))
    .default.logSettings.logWriteIntervalImmediateIntro
  expect(zh).toContain('25 ms')
  expect(zh).toContain('40 次')
  expect(zh).not.toContain('100 次')
  expect(en).toContain('25 ms')
  expect(en).toContain('40 writes')
  expect(en).not.toContain('100 times')
})

it('中英文菜单、FTP 与凭据选项保持一致', async () => {
  const zh = (await import('../../apps/superconnectx/src/renderer/src/locales/lang/zh-CN.json'))
    .default.desktop
  const en = (await import('../../apps/superconnectx/src/renderer/src/locales/lang/en-US.json'))
    .default.desktop
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  for (const key of [
    'ftp',
    'ftpServer',
    'supercom',
    'legacyBackup',
    'toggleEdit',
    'credentials',
    'forget'
  ] as const) {
    expect(en[key]).not.toEqual(zh[key])
    expect(en[key]).toBeTruthy()
  }
})

// 复刻 Tauri 的 JSON Merge Patch（RFC 7396）：数组整体替换，不按元素合并。
function mergePatch(target: unknown, patch: unknown): unknown {
  const object = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  const source = object(target)
  const changes = object(patch)
  if (!source || !changes) return structuredClone(patch)
  const next: Record<string, unknown> = { ...source }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key]
    else next[key] = mergePatch(next[key], value)
  }
  return next
}

it('有效窗口配置保留标题、尺寸、隐藏启动和 macOS 红绿灯位置', () => {
  const path = resolve('native/desktop/tauri.conf.json')
  const base = JSON.parse(readFileSync(path, 'utf8'))
  const platformPath = resolve('native/desktop/tauri.macos.conf.json')
  let effective = structuredClone(base)
  if (existsSync(platformPath))
    effective = mergePatch(effective, JSON.parse(readFileSync(platformPath, 'utf8')))
  // 平台配置若再拆成窗口片段，会整段换掉 windows 数组，标题和尺寸回落默认值。
  expect(effective.app.windows[0]).toMatchObject({
    title: 'SuperConnectX · 连接终端与日志检索',
    width: 1040,
    height: 680,
    minWidth: 640,
    minHeight: 440,
    visible: false,
    focus: false,
    dragDropEnabled: false,
    titleBarStyle: 'Overlay',
    hiddenTitle: true,
    trafficLightPosition: { x: 12, y: 17 }
  })
})

it('隐藏原生标题栏后由 Tauri 拖动区域移动窗口，菜单和右侧控件仍可点击', () => {
  const config = JSON.parse(readFileSync(resolve('native/desktop/tauri.conf.json'), 'utf8'))
  const permissions = new Set<string>(
    config.app.security.capabilities.flatMap((c: { permissions: string[] }) => c.permissions)
  )
  // Tauri 的拖动脚本调用 plugin:window|start_dragging / internal_toggle_maximize，需要显式授权。
  expect(permissions.has('core:window:allow-start-dragging')).toBe(true)
  expect(permissions.has('core:window:allow-internal-toggle-maximize')).toBe(true)
  const titlebar = readFileSync(resolve('packages/foundation/src/shell/WindowTitleBar.vue'), 'utf8')
  // -webkit-app-region 只在 Electron 生效；WKWebView 使用 data-tauri-drag-region。
  expect(titlebar).toContain('data-tauri-drag-region="deep"')
})
