import { terminalFontSize } from './shortcuts'

// 底栏弹层复用菜单项格式 [操作值, 文案, 可用, 已选]，null 表示分隔线。其他系统菜单仍由 Tauri 绘制。
export function journalItems(connected, interactive) {
  return [
    ['file', '打开日志'],
    ['folder', '日志目录'],
    ['rotate', '新分卷', connected],
    null,
    ['save', '日志另存为'],
    ...(interactive ? [['snapshot', '保存屏幕快照', connected]] : [])
  ]
}
export function serialActionItems({
  connected,
  logging,
  interactive,
  wrap,
  reconnect,
  reconnectLabel = '断线重连',
  recentLabel
}) {
  return [
    ['mode', interactive ? '日志视图' : '终端模式'],
    ['wrap', '自动换行', true, wrap],
    ...(reconnect == null ? [] : [['reconnect', reconnectLabel, true, reconnect]]),
    null,
    ['recent', recentLabel, connected],
    ...(logging ? journalItems(connected, interactive) : [['snapshot', '保存屏幕快照', connected]])
  ]
}

export function endingItems(current) {
  return ['CRLF', 'CR', 'LF'].map((key) => [key, key, true, current === key])
}

// 只列常用字号和当前值，避免小窗口菜单过长。用快捷键微调过的奇数字号也要有勾选项。
export function fontSizeItems(current) {
  const sizes = [...new Set([8, 10, 12, 14, 16, 18, 20, 24, 30, current])].sort((a, b) => a - b)
  return [
    ['bigger', '放大 1 px', terminalFontSize(current, 1) > current],
    ['smaller', '缩小 1 px', terminalFontSize(current, -1) < current],
    null,
    ...sizes.map((size) => [
      String(size),
      size === 14 ? '14 px（默认）' : size + ' px',
      true,
      current === size
    ])
  ]
}

// 自动回归使用同一份系统菜单资源和回调，截住最后的显示步骤，避免测试抢占焦点。
let menuProbe
export function observeMenus(probe) {
  menuProbe = probe
}
let sequence = 0
export async function nativeMenu(items, select, anchor) {
  const {
    menu: { Menu },
    dpi: { LogicalPosition }
  } = window.__TAURI__
  const id = ++sequence
  const menu = await Menu.new({
    items: items.map((item) => {
      if (!item) return { item: 'Separator' }
      const [key, text, enabled = true, checked] = item
      return {
        id: 'scx-' + id + '-' + key,
        text,
        enabled,
        ...(checked === undefined ? {} : { checked }),
        action: () => select(key)
      }
    })
  })
  try {
    // 隐藏窗口只创建和释放原生资源，禁止弹出系统菜单或抢焦点。
    if (anchor && menuProbe) menuProbe(items, select)
    else if (anchor) await menu.popup(new LogicalPosition(anchor.left, anchor.bottom + 3))
  } finally {
    await menu.close()
  }
}
