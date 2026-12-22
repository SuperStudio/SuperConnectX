import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

const elMessage = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn()
}))
const elMessageBox = vi.hoisted(() => ({
  confirm: vi.fn()
}))

vi.mock('element-plus', () => ({
  ElMessage: elMessage,
  ElMessageBox: elMessageBox
}))

import {
  clearConflictingShortcuts,
  filterShortcutItems,
  isSystemReservedShortcut,
  MODIFIER_KEYS,
  normalizeShortcutKey,
  resolveShortcutKeyInput,
  SYSTEM_RESERVED_COMBOS,
  validateShortcutKeys,
  type ShortcutItem,
  type ShortcutKeyEventLike,
  type ShortcutTranslator
} from '../../apps/superconnectx/src/renderer/src/features/settings/shortcutKeys'
import {
  useShortcutsPage,
  type ShortcutsStorage
} from '../../apps/superconnectx/src/renderer/src/features/settings/useShortcutsPage'

const t: ShortcutTranslator = (key, params) =>
  params?.action ? `${key}:${String(params.action)}` : key

async function flushAsync(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
  await nextTick()
  for (let i = 0; i < rounds; i++) await Promise.resolve()
  await nextTick()
}

function item(action: string, keys: string[]): ShortcutItem {
  return { action, keys }
}

function keyEvent(
  key: string,
  modifiers: Partial<Pick<ShortcutKeyEventLike, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>> = {}
): KeyboardEvent {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as KeyboardEvent
}

function createStorage() {
  const storage = {
    getShortcutActions: vi.fn(async () => ({ copy: 'Copy Text', paste: 'Paste' }) as unknown),
    getShortcuts: vi.fn(async () => [] as unknown),
    getDefaultShortcuts: vi.fn(async () => [] as unknown),
    saveShortcuts: vi.fn(async () => undefined as unknown)
  }
  return storage
}

function setup(overrides: Partial<{ storage: ReturnType<typeof createStorage> }> = {}) {
  const storage = overrides.storage ?? createStorage()
  const keyInput = { focus: vi.fn(), select: vi.fn() }
  const keyInputRef = ref<HTMLInputElement | null>(keyInput as unknown as HTMLInputElement)
  const page = useShortcutsPage({
    storage: storage as unknown as ShortcutsStorage,
    t,
    keyInputRef
  })
  return { page, storage, keyInput, keyInputRef }
}

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  elMessageBox.confirm.mockReset()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('shortcutKeys normalization and validation', () => {
  it('normalizes modifier aliases, Esc, numpad keys and single letters', () => {
    for (const alias of ['Control', 'CMD', 'Command', 'CommandOrControl', 'Super', 'Hyper']) {
      expect(normalizeShortcutKey(alias)).toBe('Ctrl')
    }
    for (const alias of ['Alt', 'Option']) {
      expect(normalizeShortcutKey(alias)).toBe('Alt')
    }
    for (const alias of ['Meta', 'Win', 'Windows']) {
      expect(normalizeShortcutKey(alias)).toBe('Meta')
    }
    expect(normalizeShortcutKey('Escape')).toBe('Esc')
    expect(normalizeShortcutKey('esc')).toBe('Esc')
    expect(normalizeShortcutKey('Numpad0')).toBe('Num0')
    expect(normalizeShortcutKey('NUMPADADD')).toBe('NumAdd')
    expect(normalizeShortcutKey('num5')).toBe('Num5')
    expect(normalizeShortcutKey('NumpadUnknown')).toBe('NumpadUnknown')
    expect(normalizeShortcutKey('a')).toBe('A')
    expect(normalizeShortcutKey('z')).toBe('Z')
    expect(normalizeShortcutKey('F5')).toBe('F5')
    expect(normalizeShortcutKey('Delete')).toBe('Delete')
  })

  it('detects system reserved shortcuts independent of order and aliases', () => {
    expect(SYSTEM_RESERVED_COMBOS).toContainEqual(['Ctrl', 'C'])
    expect(isSystemReservedShortcut(['Ctrl', 'C'])).toBe(true)
    expect(isSystemReservedShortcut(['control', 'c'])).toBe(true)
    expect(isSystemReservedShortcut(['Delete', 'Alt', 'Ctrl'])).toBe(true)
    expect(isSystemReservedShortcut(['Alt', 'Ctrl', 'Delete'])).toBe(true)
    expect(isSystemReservedShortcut(['Ctrl', 'Alt', 'End'])).toBe(true)
    expect(isSystemReservedShortcut(['Ctrl', 'Alt', 'Home'])).toBe(true)
    expect(isSystemReservedShortcut(['Ctrl', 'C', 'Shift'])).toBe(false)
    expect(isSystemReservedShortcut(['Ctrl', 'V'])).toBe(true)
    expect(isSystemReservedShortcut(['Ctrl', 'X'])).toBe(true)
    expect(isSystemReservedShortcut([])).toBe(false)
    expect(isSystemReservedShortcut(['Alt'])).toBe(false)
  })

  it('rejects empty, modifier-only, Enter, single-char and unknown single keys', () => {
    const context = {
      shortcuts: [] as ShortcutItem[],
      currentEditIndex: -1,
      t,
      getActionName: (action: string) => action
    }

    expect(validateShortcutKeys([], context)).toEqual({ valid: false, message: '', status: '' })
    expect(validateShortcutKeys(['Control'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidModifierOnly',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Meta'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidModifierOnly',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Enter'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidEnter',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['a'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidSingleKey',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['7'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidSingleKey',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Unknown'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.invalidShortcut',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Ctrl', 'Alt'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.mustIncludeNonModifier',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Ctrl', 'Alt', 'Shift', 'Meta'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.mustIncludeNonModifier',
      status: 'invalid'
    })
  })

  it('accepts whitelisted single keys and regular combos', () => {
    const context = {
      shortcuts: [] as ShortcutItem[],
      currentEditIndex: -1,
      t,
      getActionName: (action: string) => action
    }

    for (const key of ['F1', 'space', 'Tab', 'Delete', 'Num0', 'NumAdd', 'VolumeUp', 'CapsLock', '/', '`']) {
      expect(validateShortcutKeys([key], context)).toEqual({
        valid: true,
        message: 'shortcutsPage.shortcutAvailable',
        status: 'valid'
      })
    }
    expect(validateShortcutKeys(['Ctrl', 'Shift', 'K'], context)).toEqual({
      valid: true,
      message: 'shortcutsPage.shortcutAvailable',
      status: 'valid'
    })
    expect(validateShortcutKeys(['control', 'alt', 'd'], context).valid).toBe(true)
    expect(validateShortcutKeys(['Ctrl', 'C'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.systemReserved',
      status: 'invalid'
    })
    expect(validateShortcutKeys(['Alt', 'Ctrl', 'Delete'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.systemReserved',
      status: 'invalid'
    })
    expect(MODIFIER_KEYS).toContain('CommandOrControl')
  })

  it('reports conflicts with other rows while ignoring the row being edited', () => {
    const shortcuts = [
      item('copy', ['Ctrl', 'K']),
      item('paste', ['Ctrl', 'M']),
      item('cut', ['K', 'Control']),
      item('delete', ['Ctrl', 'Alt', 'J'])
    ]
    const context = {
      shortcuts,
      currentEditIndex: 1,
      t,
      getActionName: (action: string) => ({ copy: 'Copy Text' })[action] ?? action
    }

    expect(validateShortcutKeys(['control', 'k'], context)).toEqual({
      valid: false,
      message: 'shortcutsPage.shortcutConflict:Copy Text',
      status: 'conflict'
    })
    expect(validateShortcutKeys(['Ctrl', 'Alt', 'K'], context).valid).toBe(true)

    // 当前编辑行即使已有相同组合，也不应与自己冲突。
    expect(
      validateShortcutKeys(['Ctrl', 'M'], { ...context, currentEditIndex: 1 })
    ).toEqual({
      valid: true,
      message: 'shortcutsPage.shortcutAvailable',
      status: 'valid'
    })
    expect(validateShortcutKeys(['Ctrl', 'M'], { ...context, currentEditIndex: 0 })).toEqual({
      valid: false,
      message: 'shortcutsPage.shortcutConflict:paste',
      status: 'conflict'
    })
  })

  it('resolves keydown events into clear, confirm, preview and noop actions', () => {
    expect(resolveShortcutKeyInput(keyEvent('Escape'))).toEqual({ type: 'clear' })
    expect(resolveShortcutKeyInput(keyEvent('Esc'))).toEqual({ type: 'clear' })
    expect(resolveShortcutKeyInput(keyEvent('Backspace'))).toEqual({ type: 'clear' })
    expect(resolveShortcutKeyInput(keyEvent('Enter'))).toEqual({ type: 'confirm' })

    expect(
      resolveShortcutKeyInput(
        keyEvent('Control', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true })
      )
    ).toEqual({
      type: 'preview',
      keys: ['Ctrl', 'Alt', 'Shift', 'Meta'],
      validate: false
    })
    expect(resolveShortcutKeyInput(keyEvent('Shift', { shiftKey: true }))).toEqual({
      type: 'preview',
      keys: ['Shift'],
      validate: false
    })
    expect(resolveShortcutKeyInput(keyEvent('Control'))).toEqual({ type: 'noop' })
    expect(
      resolveShortcutKeyInput(
        keyEvent('k', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true })
      )
    ).toEqual({
      type: 'preview',
      keys: ['Ctrl', 'Alt', 'Shift', 'Meta', 'K'],
      validate: true
    })
    expect(resolveShortcutKeyInput(keyEvent('f5', { ctrlKey: true }))).toEqual({
      type: 'preview',
      keys: ['Ctrl', 'f5'],
      validate: true
    })
    expect(resolveShortcutKeyInput(keyEvent('a'))).toEqual({
      type: 'preview',
      keys: ['A'],
      validate: true
    })
  })

  it('clears only other conflicting rows and preserves row objects', () => {
    const shortcuts = [
      item('copy', ['Ctrl', 'K']),
      item('paste', ['Ctrl', 'V']),
      item('cut', ['K', 'Control']),
      item('other', ['Ctrl', 'Alt', 'K']),
      item('alias', ['control', 'k'])
    ]
    const rowRefs = [...shortcuts]

    clearConflictingShortcuts(shortcuts, ['control', 'K'], 1)

    expect(shortcuts[0].keys).toEqual([])
    expect(shortcuts[1].keys).toEqual(['Ctrl', 'V'])
    expect(shortcuts[2].keys).toEqual([])
    expect(shortcuts[3].keys).toEqual(['Ctrl', 'Alt', 'K'])
    expect(shortcuts[4].keys).toEqual([])
    expect(shortcuts.every((row, index) => row === rowRefs[index])).toBe(true)
  })

  it('filters shortcuts by action display name, action id and keys case-insensitively', () => {
    const shortcuts = [
      item('copy', ['Ctrl', 'K']),
      item('paste', ['Ctrl', 'V']),
      item('snake', ['Alt', 'F5'])
    ]
    const getActionName = (action: string) => ({ copy: 'Copy Text', paste: 'Paste' })[action] ?? action

    expect(filterShortcutItems(shortcuts, '', getActionName)).toBe(shortcuts)
    expect(filterShortcutItems(shortcuts, '   ', getActionName)).toBe(shortcuts)
    expect(filterShortcutItems(shortcuts, 'TEXT', getActionName).map((r) => r.action)).toEqual(['copy'])
    expect(filterShortcutItems(shortcuts, 'PASTE', getActionName).map((r) => r.action)).toEqual(['paste'])
    expect(filterShortcutItems(shortcuts, 'snake', getActionName).map((r) => r.action)).toEqual(['snake'])
    expect(filterShortcutItems(shortcuts, 'ctrl', getActionName).map((r) => r.action)).toEqual([
      'copy',
      'paste'
    ])
    expect(filterShortcutItems(shortcuts, 'f5', getActionName).map((r) => r.action)).toEqual(['snake'])
    expect(filterShortcutItems(shortcuts, 'missing', getActionName)).toEqual([])
  })
})

describe('useShortcutsPage loading and dialog state', () => {
  it('initializes actions and shortcuts, preserving data on invalid or empty responses', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const storage = createStorage()
    storage.getShortcutActions.mockResolvedValueOnce({ copy: 'Copy Text' })
    storage.getShortcuts.mockResolvedValueOnce([item('copy', ['Ctrl', 'K'])])
    const { page } = setup({ storage })

    page.init()
    await flushAsync()

    expect(storage.getShortcutActions).toHaveBeenCalledTimes(1)
    expect(storage.getShortcuts).toHaveBeenCalledTimes(1)
    expect(page.shortcutActions.value).toEqual({ copy: 'Copy Text' })
    expect(page.shortcuts.value).toEqual([item('copy', ['Ctrl', 'K'])])
    expect(page.getActionName('copy')).toBe('Copy Text')
    expect(page.getActionName('unknown')).toBe('unknown')

    // 非对象 action 映射与空数组快捷键不应覆盖已有状态。
    storage.getShortcutActions.mockResolvedValueOnce('invalid')
    storage.getShortcuts.mockResolvedValueOnce([])
    page.init()
    await flushAsync()
    expect(page.shortcutActions.value).toEqual({ copy: 'Copy Text' })
    expect(page.shortcuts.value).toEqual([item('copy', ['Ctrl', 'K'])])
  })

  it('logs load failures without throwing or clearing existing state', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const storage = createStorage()
    storage.getShortcutActions.mockRejectedValueOnce(new Error('actions failed'))
    storage.getShortcuts.mockRejectedValueOnce(new Error('shortcuts failed'))
    const { page } = setup({ storage })
    page.shortcuts.value = [item('copy', ['Ctrl', 'K'])]

    page.init()
    await flushAsync()

    expect(consoleError).toHaveBeenCalledWith(
      'Failed to load shortcut command mappings:',
      expect.any(Error)
    )
    expect(consoleError).toHaveBeenCalledWith('Failed to load shortcuts:', expect.any(Error))
    expect(page.shortcutActions.value).toEqual({})
    expect(page.shortcuts.value).toEqual([item('copy', ['Ctrl', 'K'])])
  })

  it('derives dialog title and confirmability from preview and validation state', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const { page } = setup()

    expect(page.dialogTitle.value).toBe('shortcutsPage.editShortcut')
    page.currentAction.value = 'copy'
    page.shortcutActions.value = { copy: 'Copy Text' }
    expect(page.dialogTitle.value).toBe('shortcutsPage.editShortcut : Copy Text')

    expect(page.isValidShortcut.value).toBe(false)
    page.previewKeys.value = ['Ctrl', 'K']
    page.validationStatus.value = 'valid'
    expect(page.isValidShortcut.value).toBe(true)
    expect(page.canConfirm.value).toBe(true)

    page.previewKeys.value = ['Ctrl', 'C']
    expect(page.isSystemReserved.value).toBe(true)
    expect(page.isValidShortcut.value).toBe(true)
    expect(page.canConfirm.value).toBe(false)

    page.previewKeys.value = []
    page.validationStatus.value = 'valid'
    expect(page.isValidShortcut.value).toBe(false)
    expect(page.canConfirm.value).toBe(false)
  })

  it('gives the dialog input focus and selection 100ms after opening', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const { page, keyInput } = setup()

    page.dialogVisible.value = true
    await flushAsync()
    expect(keyInput.focus).not.toHaveBeenCalled()
    expect(keyInput.select).not.toHaveBeenCalled()

    vi.advanceTimersByTime(99)
    expect(keyInput.focus).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(keyInput.focus).toHaveBeenCalledTimes(1)
    expect(keyInput.select).toHaveBeenCalledTimes(1)

    page.dialogVisible.value = false
    vi.advanceTimersByTime(200)
    expect(keyInput.focus).toHaveBeenCalledTimes(1)
  })

  it('opens the editor on row double click and focuses on nextTick', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const { page, keyInput } = setup()
    page.shortcuts.value = [item('copy', ['Ctrl', 'K']), item('paste', ['Ctrl', 'V'])]
    page.validationMessage.value = 'old message'
    page.validationStatus.value = 'conflict'

    page.handleRowDblClick(page.shortcuts.value[1])
    expect(page.currentEditIndex.value).toBe(1)
    expect(page.currentAction.value).toBe('paste')
    expect(page.previewKeys.value).toEqual(['Ctrl', 'V'])
    expect(page.inputKeys.value).toBe('Ctrl + V')
    expect(page.validationMessage.value).toBe('')
    expect(page.validationStatus.value).toBe('')
    expect(page.dialogVisible.value).toBe(true)

    // 双击路径的 nextTick 聚焦与对话框 watch 的 100ms 动画后聚焦都会发生。
    await nextTick()
    await flushAsync()
    expect(keyInput.focus).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(100)
    expect(keyInput.focus).toHaveBeenCalledTimes(2)
    expect(keyInput.select).toHaveBeenCalledTimes(1)
  })
})

describe('useShortcutsPage key recording and persistence', () => {
  it('handles keydown clear, modifier-only preview, validated preview and Enter confirm', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const storage = createStorage()
    const { page } = setup({ storage })
    page.shortcuts.value = [item('copy', ['Ctrl', 'K']), item('paste', ['Ctrl', 'V'])]
    page.shortcutActions.value = { copy: 'Copy Text' }
    page.currentEditIndex.value = 1
    page.validationMessage.value = 'existing'
    page.validationStatus.value = 'conflict'
    page.previewKeys.value = ['Ctrl', 'V']
    page.inputKeys.value = 'Ctrl + V'

    const clearEvent = keyEvent('Backspace')
    page.handleKeyDown(clearEvent)
    expect(clearEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(clearEvent.stopPropagation).toHaveBeenCalledTimes(1)
    expect(page.previewKeys.value).toEqual([])
    expect(page.inputKeys.value).toBe('')
    expect(page.validationMessage.value).toBe('')
    expect(page.validationStatus.value).toBe('')

    // 仅按修饰键只展示，不校验也不报错。
    const modifierEvent = keyEvent('Shift', { ctrlKey: true, shiftKey: true })
    page.handleKeyDown(modifierEvent)
    expect(page.previewKeys.value).toEqual(['Ctrl', 'Shift'])
    expect(page.inputKeys.value).toBe('Ctrl + Shift')
    expect(page.validationMessage.value).toBe('')
    expect(page.validationStatus.value).toBe('')

    // Ctrl+V 属于系统保留组合，先提示无效。
    page.handleKeyDown(keyEvent('v', { ctrlKey: true }))
    expect(page.previewKeys.value).toEqual(['Ctrl', 'V'])
    expect(page.inputKeys.value).toBe('Ctrl + V')
    expect(page.validationMessage.value).toBe('shortcutsPage.systemReserved')
    expect(page.validationStatus.value).toBe('invalid')
    expect(page.canConfirm.value).toBe(false)

    // 与当前行旧快捷键相同不构成冲突，组合合法时可确认。
    // 先切换到另一组合再录回当前行现有组合，验证跳过当前行。
    page.currentEditIndex.value = 0
    page.handleKeyDown(keyEvent('v', { ctrlKey: true, shiftKey: true }))
    expect(page.previewKeys.value).toEqual(['Ctrl', 'Shift', 'V'])
    expect(page.inputKeys.value).toBe('Ctrl + Shift + V')
    expect(page.validationMessage.value).toBe('shortcutsPage.shortcutAvailable')
    expect(page.validationStatus.value).toBe('valid')
    expect(page.canConfirm.value).toBe(true)

    // 与其他行键序/别名不同但标准化后相同会标记冲突。
    page.currentEditIndex.value = 1
    page.handleKeyDown(keyEvent('K', { ctrlKey: true }))
    expect(page.validationStatus.value).toBe('conflict')
    expect(page.validationMessage.value).toBe('shortcutsPage.shortcutConflict:Copy Text')
    expect(page.canConfirm.value).toBe(false)

    // 不可确认时 Enter 不清空、不保存、不关闭对话框。
    page.dialogVisible.value = true
    const enterRejected = keyEvent('Enter')
    page.handleKeyDown(enterRejected)
    await flushAsync()
    expect(enterRejected.preventDefault).toHaveBeenCalledTimes(1)
    expect(enterRejected.stopPropagation).toHaveBeenCalledTimes(1)
    expect(storage.saveShortcuts).not.toHaveBeenCalled()
    expect(page.dialogVisible.value).toBe(true)

    // 可确认时 Enter 触发保存并关闭。
    storage.saveShortcuts.mockResolvedValue(undefined)
    page.previewKeys.value = ['Ctrl', 'Shift', 'K']
    page.validationStatus.value = 'valid'
    page.currentEditIndex.value = 1
    page.handleKeyDown(keyEvent('Enter'))
    await flushAsync()
    expect(storage.saveShortcuts).toHaveBeenCalledTimes(1)
    expect(page.dialogVisible.value).toBe(false)
  })

  it('does not update preview when a plain key event yields no keys', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const { page } = setup()
    page.previewKeys.value = ['Ctrl', 'K']
    page.inputKeys.value = 'Ctrl + K'
    page.validationMessage.value = 'keep'
    page.validationStatus.value = 'valid'

    page.handleKeyDown(keyEvent('Control'))
    expect(page.previewKeys.value).toEqual(['Ctrl', 'K'])
    expect(page.inputKeys.value).toBe('Ctrl + K')
    expect(page.validationMessage.value).toBe('keep')
    expect(page.validationStatus.value).toBe('valid')
  })

  it('confirms shortcuts by clearing conflicts, saving mapped rows and broadcasting update', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const storage = createStorage()
    const { page } = setup({ storage })
    const rows = [
      item('copy', ['Ctrl', 'K']),
      item('paste', ['Ctrl', 'V']),
      item('cut', ['k', 'Control']),
      item('other', ['Ctrl', 'Alt', 'K'])
    ]
    page.shortcuts.value = rows
    page.currentEditIndex.value = 1
    page.previewKeys.value = ['control', 'K']
    page.validationStatus.value = 'valid'
    page.dialogVisible.value = true

    await page.confirmShortcut()

    expect(rows[0].keys).toEqual([])
    expect(rows[1].keys).toEqual(['control', 'K'])
    expect(rows[2].keys).toEqual([])
    expect(rows[3].keys).toEqual(['Ctrl', 'Alt', 'K'])
    expect(storage.saveShortcuts).toHaveBeenCalledTimes(1)
    const saved = storage.saveShortcuts.mock.calls[0][0] as ShortcutItem[]
    expect(saved).toEqual([
      item('copy', []),
      item('paste', ['control', 'K']),
      item('cut', []),
      item('other', ['Ctrl', 'Alt', 'K'])
    ])
    // 保存载荷的 keys 是副本，后续编辑不能污染已提交的数组。
    expect(saved[1].keys).not.toBe(rows[1].keys)
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect(dispatchEvent.mock.calls[0][0]).toBeInstanceOf(CustomEvent)
    expect((dispatchEvent.mock.calls[0][0] as CustomEvent).type).toBe('shortcuts-updated')
    expect(page.dialogVisible.value).toBe(false)
  })

  it('logs save failures but still closes the dialog without broadcasting', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const storage = createStorage()
    storage.saveShortcuts.mockRejectedValueOnce(new Error('save failed'))
    const { page } = setup({ storage })
    page.shortcuts.value = [item('copy', ['Ctrl', 'K']), item('paste', ['Ctrl', 'V'])]
    page.currentEditIndex.value = 1
    page.previewKeys.value = ['Ctrl', 'Shift', 'K']
    page.validationStatus.value = 'valid'
    page.dialogVisible.value = true

    await page.confirmShortcut()

    expect(page.shortcuts.value[1].keys).toEqual(['Ctrl', 'Shift', 'K'])
    expect(consoleError).toHaveBeenCalledWith('Failed to save shortcuts:', expect.any(Error))
    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(page.dialogVisible.value).toBe(false)
  })

  it('ignores confirmShortcut when the preview cannot be confirmed', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const storage = createStorage()
    const { page } = setup({ storage })
    page.shortcuts.value = [item('copy', ['Ctrl', 'K'])]
    page.currentEditIndex.value = 0
    page.previewKeys.value = ['Ctrl', 'C']
    page.validationStatus.value = 'valid'
    page.dialogVisible.value = true

    await page.confirmShortcut()

    expect(storage.saveShortcuts).not.toHaveBeenCalled()
    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(page.dialogVisible.value).toBe(true)
  })

  it('restores defaults after confirmation and broadcasts the update', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const storage = createStorage()
    const defaults = [item('copy', ['Ctrl', 'Insert'])]
    storage.getDefaultShortcuts.mockResolvedValueOnce(defaults)
    storage.getShortcuts.mockResolvedValueOnce(defaults)
    elMessageBox.confirm.mockResolvedValueOnce('confirm')
    const { page } = setup({ storage })
    page.shortcuts.value = [item('paste', ['Ctrl', 'V'])]

    await page.restoreDefaults()

    expect(elMessageBox.confirm).toHaveBeenCalledWith(
      'shortcutsPage.resetConfirm',
      'shortcutsPage.resetConfirmTitle',
      {
        confirmButtonText: 'common.confirm',
        cancelButtonText: 'common.cancel',
        type: 'warning',
        center: true,
        cancelButtonClass: 'el-button--danger'
      }
    )
    expect(storage.getDefaultShortcuts).toHaveBeenCalledTimes(1)
    expect(storage.saveShortcuts).toHaveBeenCalledWith(defaults)
    expect(storage.getShortcuts).toHaveBeenCalledTimes(1)
    expect(page.shortcuts.value).toEqual(defaults)
    expect(
      storage.saveShortcuts.mock.invocationCallOrder[0]
    ).toBeLessThan(storage.getShortcuts.mock.invocationCallOrder[0])
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect((dispatchEvent.mock.calls[0][0] as CustomEvent).type).toBe('shortcuts-updated')
    expect(elMessage.success).toHaveBeenCalledWith('shortcutsPage.resetSuccess')
    expect(elMessage.error).not.toHaveBeenCalled()
  })

  it('skips saving when default shortcuts are empty or the user cancels', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const storage = createStorage()
    elMessageBox.confirm.mockResolvedValueOnce('confirm')
    storage.getDefaultShortcuts.mockResolvedValueOnce([])
    const { page } = setup({ storage })
    page.shortcuts.value = [item('paste', ['Ctrl', 'V'])]

    await page.restoreDefaults()
    expect(storage.saveShortcuts).not.toHaveBeenCalled()
    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(elMessage.success).not.toHaveBeenCalled()
    expect(elMessage.error).not.toHaveBeenCalled()
    expect(page.shortcuts.value).toEqual([item('paste', ['Ctrl', 'V'])])

    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await page.restoreDefaults()
    expect(storage.getDefaultShortcuts).toHaveBeenCalledTimes(1)
    expect(consoleError).not.toHaveBeenCalled()
    expect(elMessage.error).not.toHaveBeenCalled()
  })

  it('reports non-cancel restore failures and logs the error', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const storage = createStorage()
    elMessageBox.confirm.mockResolvedValueOnce('confirm')
    storage.getDefaultShortcuts.mockRejectedValueOnce(new Error('defaults failed'))
    const { page } = setup({ storage })

    await page.restoreDefaults()

    expect(consoleError).toHaveBeenCalledWith(
      'Failed to restore default settings:',
      expect.any(Error)
    )
    expect(elMessage.error).toHaveBeenCalledWith('shortcutsPage.resetFailed')
    expect(elMessage.success).not.toHaveBeenCalled()
  })
})

describe('useShortcutsPage filtering and search', () => {
  it('filters rows by display name, action and keys and clears the search keyword', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    const { page } = setup()
    page.shortcutActions.value = { copy: 'Copy Text', paste: 'Paste' }
    page.shortcuts.value = [
      item('copy', ['Ctrl', 'K']),
      item('paste', ['Ctrl', 'V']),
      item('snake', ['Alt', 'F5'])
    ]

    expect(page.filteredShortcuts.value).toBe(page.shortcuts.value)
    page.searchKeyword.value = '   '
    expect(page.filteredShortcuts.value).toBe(page.shortcuts.value)
    page.searchKeyword.value = 'TEXT'
    expect(page.filteredShortcuts.value.map((row) => row.action)).toEqual(['copy'])
    page.searchKeyword.value = 'CTRL'
    expect(page.filteredShortcuts.value.map((row) => row.action)).toEqual(['copy', 'paste'])
    page.searchKeyword.value = 'f5'
    expect(page.filteredShortcuts.value.map((row) => row.action)).toEqual(['snake'])

    page.clearSearch()
    expect(page.searchKeyword.value).toBe('')
    expect(page.filteredShortcuts.value).toBe(page.shortcuts.value)
  })

  it('validates using the current edit row and provides normalized key helper', () => {
    const { page } = setup()
    page.shortcutActions.value = { copy: 'Copy Text' }
    page.shortcuts.value = [item('copy', ['Ctrl', 'K']), item('paste', ['Ctrl', 'M'])]
    page.currentEditIndex.value = 1

    expect(page.validateShortcut(['Ctrl', 'K'])).toEqual({
      valid: false,
      message: 'shortcutsPage.shortcutConflict:Copy Text',
      status: 'conflict'
    })
    expect(page.validateShortcut(['Ctrl', 'M']).status).toBe('valid')
    expect(page.normalizeKey('control')).toBe('Ctrl')
  })
})
