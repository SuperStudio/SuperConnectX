/**
 * 快捷键页的键名标准化、快捷键校验与列表过滤。
 *
 * 改这里会同时影响界面提示和保存结果：系统保留组合、冲突检测
 * 以及单键白名单必须与桌面宿主加载的默认快捷键保持兼容。
 */

export interface ShortcutItem {
  action: string
  keys: string[]
}

export type ShortcutValidationStatus = 'valid' | 'conflict' | 'invalid' | ''

export interface ShortcutValidationResult {
  valid: boolean
  message: string
  status: ShortcutValidationStatus
}

export type ShortcutTranslator = (key: string, params?: Record<string, unknown>) => string

export interface ShortcutValidationContext {
  shortcuts: ShortcutItem[]
  currentEditIndex: number
  t: ShortcutTranslator
  getActionName: (action: string) => string
}

export interface ShortcutKeyEventLike {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

export type ShortcutKeyInput =
  | { type: 'clear' }
  | { type: 'confirm' }
  | { type: 'preview'; keys: string[]; validate: boolean }
  | { type: 'noop' }

export const MODIFIER_KEYS = [
  'Ctrl',
  'Alt',
  'Shift',
  'Meta',
  'Control',
  'Cmd',
  'Command',
  'CommandOrControl',
  'Super',
  'Hyper',
  'Meta'
]

const PRESSED_MODIFIER_KEYS = ['Control', 'Alt', 'Shift', 'Meta']

const VALID_SINGLE_KEYS = [
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
  'space', 'tab', 'backspace', 'delete', 'insert', 'home', 'end',
  'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'escape', 'esc',
  'num0', 'num1', 'num2', 'num3', 'num4', 'num5', 'num6', 'num7', 'num8', 'num9',
  'numadd', 'numsubtract', 'nummultiply', 'numdivide', 'numdecimal', 'numenter',
  'volumeup', 'volumedown', 'volumemute', 'mediaplaypause', 'mediastop', 'medianext', 'mediaprevious',
  'capslock', 'numlock', 'scrolllock', 'printscreen', 'pause',
  '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`'
]

export const SYSTEM_RESERVED_COMBOS = [
  // Ctrl 系列
  ['Ctrl', 'C'],
  ['Ctrl', 'V'],
  ['Ctrl', 'X'],
  // Ctrl+Alt 系列
  ['Ctrl', 'Alt', 'Delete'],
  ['Ctrl', 'Alt', 'End'],
  ['Ctrl', 'Alt', 'Home']
]

/** 键名标准化：修饰键别名、Esc、数字小键盘与单字母大写。 */
export function normalizeShortcutKey(key: string): string {
  const upperKey = key.toUpperCase()

  // 修饰键标准化
  if (['CONTROL', 'CMD', 'COMMAND', 'COMMANDORCONTROL', 'SUPER', 'HYPER'].includes(upperKey)) {
    return 'Ctrl'
  }
  if (['ALT', 'OPTION'].includes(upperKey)) {
    return 'Alt'
  }
  if (upperKey === 'META' || upperKey === 'WIN' || upperKey === 'WINDOWS') {
    return 'Meta'
  }

  // 特殊键标准化
  if (upperKey === 'ESCAPE' || upperKey === 'ESC') return 'Esc'

  // 数字小键盘标准化
  if (upperKey.startsWith('NUMPAD') || upperKey.startsWith('NUM')) {
    const num = upperKey.replace(/^NUM(PAD)?/, '')
    const numMap: Record<string, string> = {
      '0': 'Num0', '1': 'Num1', '2': 'Num2', '3': 'Num3', '4': 'Num4',
      '5': 'Num5', '6': 'Num6', '7': 'Num7', '8': 'Num8', '9': 'Num9',
      'ADD': 'NumAdd', 'SUBTRACT': 'NumSubtract', 'MULTIPLY': 'NumMultiply',
      'DIVIDE': 'NumDivide', 'DECIMAL': 'NumDecimal', 'ENTER': 'NumEnter'
    }
    return numMap[num] || key
  }

  // 单字符字母转为大写
  if (/^[a-zA-Z]$/.test(key)) {
    return key.toUpperCase()
  }

  return key
}

function normalizedKeysMatch(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((key) => right.includes(key))
}

/** 系统保留组合：与顺序无关，但长度和键集合必须一致。 */
export function isSystemReservedShortcut(keys: string[]): boolean {
  if (keys.length === 0) return false
  const normalizedKeys = keys.map((key) => normalizeShortcutKey(key))
  return SYSTEM_RESERVED_COMBOS.some((reserved) =>
    normalizedKeysMatch(normalizedKeys, reserved)
  )
}

/** 快捷键合法性：修饰键、Enter、单键白名单、系统保留与当前列表冲突。 */
export function validateShortcutKeys(
  keys: string[],
  context: ShortcutValidationContext
): ShortcutValidationResult {
  const { shortcuts, currentEditIndex, t, getActionName } = context

  if (keys.length === 0) {
    return { valid: false, message: '', status: '' }
  }

  if (keys.length === 1) {
    const key = normalizeShortcutKey(keys[0])
    // 纯修饰键无效
    if (MODIFIER_KEYS.map((k) => k.toLowerCase()).includes(key.toLowerCase())) {
      return { valid: false, message: t('shortcutsPage.invalidModifierOnly'), status: 'invalid' }
    }
    // Enter 无效
    if (key.toLowerCase() === 'enter') {
      return { valid: false, message: t('shortcutsPage.invalidEnter'), status: 'invalid' }
    }
    // 单个字母或数字无效
    if (/^[A-Z0-9]$/.test(key)) {
      return { valid: false, message: t('shortcutsPage.invalidSingleKey'), status: 'invalid' }
    }
    // 单个功能键或特殊键有效
    if (!VALID_SINGLE_KEYS.includes(key.toLowerCase())) {
      return { valid: false, message: t('shortcutsPage.invalidShortcut'), status: 'invalid' }
    }
    return { valid: true, message: t('shortcutsPage.shortcutAvailable'), status: 'valid' }
  }

  // 组合键至少包含一个非修饰键
  const hasNonModifier = keys.some((key) => {
    const normalized = normalizeShortcutKey(key)
    return !MODIFIER_KEYS.map((m) => m.toLowerCase()).includes(normalized.toLowerCase())
  })
  if (!hasNonModifier) {
    return { valid: false, message: t('shortcutsPage.mustIncludeNonModifier'), status: 'invalid' }
  }

  if (isSystemReservedShortcut(keys)) {
    return { valid: false, message: t('shortcutsPage.systemReserved'), status: 'invalid' }
  }

  const normalizedKeys = keys.map((key) => normalizeShortcutKey(key))
  for (let i = 0; i < shortcuts.length; i++) {
    if (i === currentEditIndex) continue
    const existing = shortcuts[i].keys.map((key) => normalizeShortcutKey(key))
    if (normalizedKeysMatch(normalizedKeys, existing)) {
      return {
        valid: false,
        message: t('shortcutsPage.shortcutConflict', {
          action: getActionName(shortcuts[i].action)
        }),
        status: 'conflict'
      }
    }
  }

  return { valid: true, message: t('shortcutsPage.shortcutAvailable'), status: 'valid' }
}

/** 将键盘事件归类为清空、确认、预览或忽略，保持录制时的修饰键顺序。 */
export function resolveShortcutKeyInput(event: ShortcutKeyEventLike): ShortcutKeyInput {
  const key = event.key

  if (key === 'Escape' || key === 'Esc' || key === 'Backspace') {
    return { type: 'clear' }
  }
  if (key === 'Enter') {
    return { type: 'confirm' }
  }

  const keys: string[] = []
  const isModifierKey = PRESSED_MODIFIER_KEYS.includes(key)

  // 修饰键收集顺序固定为 Ctrl、Alt、Shift、Meta
  if (event.ctrlKey) keys.push('Ctrl')
  if (event.altKey) keys.push('Alt')
  if (event.shiftKey) keys.push('Shift')
  if (event.metaKey) keys.push('Meta')

  // 只按了修饰键时仅展示修饰键，不进入校验
  if (isModifierKey && keys.length > 0) {
    return { type: 'preview', keys, validate: false }
  }

  // 追加按下的非修饰键
  const normalizedKey = normalizeShortcutKey(key)
  if (!MODIFIER_KEYS.map((k) => k.toLowerCase()).includes(normalizedKey.toLowerCase())) {
    keys.push(normalizedKey)
  }

  if (keys.length > 0) {
    return { type: 'preview', keys, validate: true }
  }
  return { type: 'noop' }
}

/**
 * 确认快捷键时清掉其他行的冲突项。
 * 忽略当前编辑行；冲突判断沿用录制校验的“长度相同且键集合一致”。
 */
export function clearConflictingShortcuts(
  shortcuts: ShortcutItem[],
  keys: string[],
  currentEditIndex: number
): void {
  const normalizedKeys = keys.map((key) => normalizeShortcutKey(key))
  for (let i = 0; i < shortcuts.length; i++) {
    if (i === currentEditIndex) continue
    const existing = shortcuts[i].keys.map((key) => normalizeShortcutKey(key))
    if (normalizedKeysMatch(normalizedKeys, existing)) {
      shortcuts[i].keys = []
    }
  }
}

/** 搜索过滤：按操作显示名、action 与按键文本匹配，不区分大小写。 */
export function filterShortcutItems(
  shortcuts: ShortcutItem[],
  keywordInput: string,
  getActionName: (action: string) => string
): ShortcutItem[] {
  if (!keywordInput.trim()) {
    return shortcuts
  }
  const keyword = keywordInput.toLowerCase()
  return shortcuts.filter((item) => {
    const actionName = getActionName(item.action).toLowerCase()
    return (
      actionName.includes(keyword) ||
      item.action.toLowerCase().includes(keyword) ||
      item.keys.some((key) => key.toLowerCase().includes(keyword))
    )
  })
}
