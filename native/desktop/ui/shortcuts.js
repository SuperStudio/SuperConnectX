// 沿用旧版操作标识。definitions 是 Windows/Linux 的默认键和标题，macKeys 是 macOS 的系统原生默认键。
const definitions = {
  'Tab:newConnection': ['新建连接', 'Ctrl N'],
  'Tab:close': ['关闭当前标签', 'Ctrl W'],
  'Tab:reopen': ['恢复最近关闭的标签', 'Ctrl Shift Y'],
  'Tab:focusOther': ['切换分屏焦点', 'F6'],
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
  'View:toggleBottom': ['切换底部面板', 'Ctrl J'],
  'Terminal:toggleMode': ['串口日志 / 终端模式', 'Ctrl Shift M']
}
// macOS 的应用快捷键用 Command（Meta），但以下组合必须保留 Control，否则会和系统或其他动作冲突：
// - Command+Tab / Command+Shift+Tab 切应用，Command+Shift+W / Q 关窗口或注销，标签切换与首尾移动继续用 Control；
// - Command+D / Command+Shift+D 是 iTerm2、Ghostty 等终端的左右/上下分屏，连接开关留在 Control+D / Control+Shift+D；
// - Command+F5 是键盘背光，刷新串口列表改用 Command+R；全屏使用系统通用的 Control+Command+F。
const macKeys = {
  'Tab:newConnection': 'Meta N',
  'Tab:close': 'Meta W',
  'Tab:reopen': 'Meta Shift Y',
  'Tab:toggleConnection': 'Ctrl D',
  'Tab:toggleAllConnections': 'Ctrl Shift D',
  'Terminal:find': 'Meta F',
  'Terminal:clear': 'Meta Shift C',
  'Tab:pinCurrent': 'Meta E',
  'Tab:prev': 'Ctrl Tab',
  'Tab:next': 'Ctrl Shift Tab',
  'Tab:moveFirst': 'Ctrl Shift Q',
  'Tab:moveLast': 'Ctrl Shift W',
  'CommandEditor:open': 'Meta Shift E',
  'ConnectionList:toggle': 'Meta B',
  'SerialPort:refresh': 'Meta R',
  'Window:toggleFullscreen': 'Ctrl Meta F',
  'Terminal:toggleWordWrap': 'Alt Z',
  'Terminal:zoomIn': 'Meta +',
  'Terminal:zoomOut': 'Meta -',
  'Terminal:zoomReset': 'Meta 0',
  'Terminal:saveLogAs': 'Meta Shift S',
  'Tab:loop': 'Meta Shift T',
  'View:toggleBottom': 'Meta J',
  'Terminal:toggleMode': 'Meta Shift M',
  'Tab:split': 'Meta D',
  'Tab:splitDown': 'Meta Shift D'
}
// Linux 和 Windows 沿用各自终端的常见分屏键，其余动作使用 definitions。
const splitKeys = {
  linux: { 'Tab:split': 'Ctrl Alt R', 'Tab:splitDown': 'Ctrl Alt D' },
  win: { 'Tab:split': 'Alt Shift +', 'Tab:splitDown': 'Alt Shift -' }
}
const splitTitles = { 'Tab:split': '左右分屏', 'Tab:splitDown': '上下分屏' }
let platformOverride
export function setShortcutPlatform(platform) {
  platformOverride = platform
}
export function shortcutPlatform() {
  if (platformOverride) return platformOverride
  const name = globalThis.navigator?.platform || ''
  if (/Mac/i.test(name)) return 'mac'
  if (/Win/i.test(name)) return 'win'
  return 'linux'
}
const actions = () => ({ ...definitions, ...splitTitles })
const defaultKeys = (action) => {
  const platform = shortcutPlatform()
  const pattern =
    platform === 'mac'
      ? macKeys[action] || definitions[action][1]
      : splitKeys[platform]?.[action] || definitions[action][1]
  return pattern.split(' ')
}
const defaults = () => Object.keys(actions()).map((action) => ({ action, keys: defaultKeys(action) }))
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
    Object.fromEntries(
      Object.entries(actions()).map(([key, value]) => [
        key,
        Array.isArray(value) ? value[0] : value
      ])
    ),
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
  // 默认键已按平台区分，Ctrl 与 Command 各按各的绑定匹配；不能再把 Meta 当作 Ctrl，
  // 否则 macOS 的 Command+Tab / Shift+W 和 Windows 的 Win+D 会被应用拦截。
  const lookup = (input, shift) => match(e.ctrlKey, e.metaKey, input, shift)
  // 先尊重显式绑定，再兼容主键盘的 = / Shift 加号和小键盘。不会覆盖已改绑的动作。
  const direct = lookup(key, e.shiftKey)
  if (direct) return direct
  const alias = { Equal: '+', NumpadAdd: '+', Minus: '-', NumpadSubtract: '-', Numpad0: '0' }[
    e.code
  ]
  const symbol = key === '+' || key === '=' || key === '_' || alias
  // 字母组合没有别名。Option 已按物理键匹配，不能把 Alt+Z 再解释成别的键。
  if (!symbol && ((!e.ctrlKey && !e.metaKey) || e.altKey)) return
  if (key === '+' || key === '=' || alias === '+') return lookup('+', e.altKey && e.shiftKey)
  // 美式键盘的 Shift+减号产生下划线。Windows 的上下分屏使用这个组合。
  if ((key === '_' || alias === '-') && e.shiftKey) return lookup('-', true)
  if (alias && !e.shiftKey) return lookup(alias, false)
}

export function terminalFontSize(size, change = 0) {
  const base = Number.isInteger(size) ? size : 14
  return Math.min(30, Math.max(8, base + change))
}
export function zoomStep(command) {
  return { 'Terminal:zoomIn': 1, 'Terminal:zoomOut': -1, 'Terminal:zoomReset': 0 }[command]
}
