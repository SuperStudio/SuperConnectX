// 沿用旧版操作标识与默认按键，测试进程只在内存中修改。
const definitions = {
  'Tab:newConnection': ['新建连接', 'Ctrl N'],
  'Tab:close': ['关闭当前标签', 'Ctrl W'],
  'Tab:toggleConnection': ['打开/断开当前连接', 'Ctrl D'],
  'Tab:toggleAllConnections': ['打开/断开全部连接', 'Ctrl Shift D'],
  'Terminal:find': ['搜索终端', 'Ctrl F'],
  'Terminal:clear': ['清空终端', 'Ctrl Shift C'],
  'Tab:pinCurrent': ['固定/取消固定标签', 'Ctrl E'],
  'Tab:prev': ['切换到上一个标签', 'Ctrl Tab'],
  'Tab:next': ['切换到下一个标签', 'Ctrl Shift Tab'],
  'Tab:moveFirst': ['标签移到最前', 'Ctrl Shift Q'],
  'Tab:moveLast': ['标签移到最后', 'Ctrl Shift W'],
  'CommandEditor:open': ['打开命令编辑器', 'Ctrl Shift E'],
  'ConnectionList:toggle': ['显示/隐藏连接列表', 'Ctrl B'],
  'SerialPort:refresh': ['刷新串口列表', 'Ctrl F5'],
  'Window:toggleFullscreen': ['切换全屏', 'F11'],
  'Terminal:toggleWordWrap': ['自动换行', 'Alt Z'],
  'Terminal:zoomIn': ['放大终端字号', 'Ctrl +'],
  'Terminal:zoomOut': ['缩小终端字号', 'Ctrl -'],
  'Terminal:zoomReset': ['重置终端字号', 'Ctrl 0'],
  'Terminal:saveLogAs': ['日志另存为', 'Ctrl Shift S'],
  'Tab:loop': ['打开临时终端', 'Ctrl Shift T'],
  'Tab:split': ['左右分屏', 'Ctrl Shift Backslash']
}
const defaults = () =>
  Object.entries(definitions).map(([action, [, keys]]) => ({ action, keys: keys.split(' ') }))
let bindings = defaults(),
  persist = false
export function restoreShortcuts(legacy) {
  persist = true
  try {
    const saved = JSON.parse(localStorage.getItem('scx.shortcuts') || '[]')
    if (Array.isArray(legacy)) saved.push(...legacy)
    bindings = defaults().map((item) => {
      const keys = saved.find((row) => row.action === item.action)?.keys
      return Array.isArray(keys) && keys.every((k) => typeof k === 'string')
        ? { ...item, keys }
        : item
    })
  } catch {
    bindings = defaults()
  }
}
export const shortcutStore = {
  getShortcutActions: async () =>
    Object.fromEntries(Object.entries(definitions).map(([key, [title]]) => [key, title])),
  getDefaultShortcuts: async () => defaults(),
  getShortcuts: async () => structuredClone(bindings),
  saveShortcuts: async (rows) => {
    const data = JSON.stringify(rows)
    if (persist) localStorage.setItem('scx.shortcuts', data)
    bindings = JSON.parse(data)
    return true
  }
}
export function lookupShortcut(e) {
  const key =
    // macOS Option 组合键可能生成特殊字符，按物理字母键匹配。
    e.altKey && /^Key[A-Z]$/.test(e.code)
      ? e.code.slice(3)
      : e.key === ' '
        ? 'Space'
        : e.code === 'Backslash' && !e.key
          ? 'Backslash'
          : e.key?.toUpperCase() || e.code.replace(/^Key/, '')
  const match = (ctrl, meta, input = key, shift = e.shiftKey) =>
    bindings.find(
      ({ keys }) =>
        keys.length &&
        keys.includes('Ctrl') === ctrl &&
        keys.includes('Meta') === meta &&
        keys.includes('Alt') === e.altKey &&
        keys.includes('Shift') === shift &&
        (keys.at(-1).toUpperCase() === input.toUpperCase() ||
          (keys.at(-1) === 'Backslash' && e.code === 'Backslash'))
    )?.action
  const lookup = (input, shift) =>
    match(e.ctrlKey, e.metaKey, input, shift) ||
    (e.metaKey && !e.ctrlKey && match(true, false, input, shift))
  // 先尊重显式绑定，再兼容主键盘的 = / Shift 加号和小键盘。不会覆盖已改绑的动作。
  const direct = lookup(key, e.shiftKey)
  if (direct || (!e.ctrlKey && !e.metaKey) || e.altKey) return direct
  const alias = { Equal: '+', NumpadAdd: '+', Minus: '-', NumpadSubtract: '-', Numpad0: '0' }[
    e.code
  ]
  if (key === '+' || key === '=' || alias === '+') return lookup('+', false)
  if (alias && !e.shiftKey) return lookup(alias, false)
}

export function terminalFontSize(size, change = 0) {
  const base = Number.isInteger(size) ? size : 14
  return Math.min(30, Math.max(8, base + change))
}
export function zoomStep(command) {
  return { 'Terminal:zoomIn': 1, 'Terminal:zoomOut': -1, 'Terminal:zoomReset': 0 }[command]
}
