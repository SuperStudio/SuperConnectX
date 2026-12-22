import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

const elMessage = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}))
const elMessageBox = vi.hoisted(() => ({
  confirm: vi.fn(),
  prompt: vi.fn()
}))

vi.mock('element-plus', () => ({ ElMessage: elMessage, ElMessageBox: elMessageBox }))

import {
  SYNTAX_PREDEFINE_COLORS,
  buildSyntaxPreviewModel,
  createSyntaxIdState,
  createSyntaxRuleGroup,
  createSyntaxSubRule,
  duplicateSyntaxRuleGroup,
  normalizeLoadedSyntaxGroups,
  positionSyntaxContextMenu,
  type SyntaxRuleGroup,
  type SyntaxSubRule
} from '../../apps/superconnectx/src/renderer/src/features/settings/syntaxHighlightModel'
import {
  useSyntaxHighlight,
  type SyntaxPreviewModelLike,
  type UseSyntaxHighlightOptions
} from '../../apps/superconnectx/src/renderer/src/features/settings/useSyntaxHighlight'
import type { SettingsTranslator } from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsPersistence'

const t: SettingsTranslator = (key) => key

interface FakeStyleElement {
  tagName: string
  textContent: string
  removed: boolean
  remove: () => void
}

interface FakeMutationObserverInstance {
  callback: () => void
  observed: { target: unknown; options: unknown } | null
  disconnected: boolean
  trigger: () => void
}

interface TestContext {
  syntax: ReturnType<typeof useSyntaxHighlight>
  saved: SyntaxRuleGroup[][]
  match: ReturnType<typeof vi.fn>
  model: {
    setValue: (value: string) => void
    getValue: () => string
    wasDisposed: () => boolean
  }
  editor: {
    wasDisposed: () => boolean
    decorationCalls: Array<{
      old: string[]
      next: Array<{ range: unknown; options: { inlineClassName: string } }>
    }>
    triggerFocus: () => void
    triggerBlur: () => void
  }
  monaco: {
    createTextEditor: ReturnType<typeof vi.fn>
    editor: { setTheme: ReturnType<typeof vi.fn> }
  }
  document: {
    listeners: Map<string, Set<(event: unknown) => void>>
    styleElements: FakeStyleElement[]
    setContextMenuTarget: (target: unknown) => void
  }
  observers: FakeMutationObserverInstance[]
  container: ReturnType<typeof ref<HTMLElement | null>>
}

const cleanups: Array<() => void> = []

async function flushAsync(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
  await nextTick()
  for (let i = 0; i < rounds; i++) await Promise.resolve()
  await nextTick()
}

function createContextMenuStub() {
  let insideTarget: unknown = null
  return {
    stub: {
      contains(target: unknown): boolean {
        return target !== null && target === insideTarget
      }
    },
    setInsideTarget(target: unknown) {
      insideTarget = target
    }
  }
}

function createDocumentStub() {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const styleElements: FakeStyleElement[] = []
  const contextMenu = createContextMenuStub()
  const doc = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.get(type)?.delete(listener)
    },
    querySelector(selector: string) {
      return selector === '.context-menu' ? contextMenu.stub : null
    },
    createElement(tagName: string): FakeStyleElement {
      const style: FakeStyleElement = {
        tagName,
        textContent: '',
        removed: false,
        remove: () => {
          style.removed = true
        }
      }
      return style
    },
    head: {
      appendChild(element: FakeStyleElement) {
        styleElements.push(element)
      }
    },
    documentElement: {}
  }
  vi.stubGlobal('document', doc)
  return { listeners, styleElements, setContextMenuTarget: contextMenu.setInsideTarget }
}

function createObserverStub(observers: FakeMutationObserverInstance[]) {
  class Observer implements FakeMutationObserverInstance {
    callback: () => void
    observed: { target: unknown; options: unknown } | null = null
    disconnected = false

    constructor(callback: () => void) {
      this.callback = callback
      observers.push(this)
    }

    observe(target: unknown, options: unknown) {
      this.observed = { target, options }
    }

    disconnect() {
      this.disconnected = true
    }

    trigger() {
      this.callback()
    }
  }
  vi.stubGlobal('MutationObserver', Observer)
}

function createPreviewStub() {
  const contentListeners: Array<() => void> = []
  let modelValue = ''
  let modelDisposed = false
  let editorDisposed = false
  let focusListener: (() => void) | null = null
  let blurListener: (() => void) | null = null
  const decorationCalls: TestContext['editor']['decorationCalls'] = []
  let decorationSeq = 0

  const model: SyntaxPreviewModelLike = {
    getValue: () => modelValue,
    setValue: (value: string) => {
      modelValue = value
      for (const listener of [...contentListeners]) listener()
    },
    onDidChangeContent: (listener: () => void) => {
      contentListeners.push(listener)
    },
    getLinesContent: () => modelValue.split('\n'),
    dispose: () => {
      modelDisposed = true
    }
  }

  const editor = {
    getModel: () => model,
    onDidFocusEditorText: (listener: () => void) => {
      focusListener = listener
    },
    onDidBlurEditorText: (listener: () => void) => {
      blurListener = listener
    },
    deltaDecorations: (
      oldDecorations: string[],
      newDecorations: Array<{ range: unknown; options: { inlineClassName: string } }>
    ) => {
      decorationCalls.push({ old: oldDecorations, next: newDecorations })
      return newDecorations.map(() => `dec-${++decorationSeq}`)
    },
    dispose: () => {
      editorDisposed = true
    }
  }

  return {
    model,
    modelState: {
      setValue: (value: string) => model.setValue(value),
      getValue: () => model.getValue(),
      wasDisposed: () => modelDisposed
    },
    editor,
    editorState: {
      wasDisposed: () => editorDisposed,
      decorationCalls,
      triggerFocus: () => focusListener?.(),
      triggerBlur: () => blurListener?.()
    }
  }
}

function rule(id: number, overrides: Partial<SyntaxSubRule> = {}): SyntaxSubRule {
  return {
    id,
    matchType: 'regex',
    pattern: 'foo',
    caseSensitive: false,
    foreground: '#ff0000',
    background: '',
    bold: false,
    italic: false,
    underline: false,
    ...overrides
  }
}

function group(id: number, subRules: SyntaxSubRule[] = [], previewText = ''): SyntaxRuleGroup {
  return { id, name: `Group ${id}`, subRules, previewText }
}

function setupSyntax(options: {
  initial?: SyntaxRuleGroup[]
  container?: boolean
  match?: (rules: unknown[], lines: string[]) => Promise<number[][]>
} = {}): TestContext {
  const { listeners, styleElements, setContextMenuTarget } = createDocumentStub()
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600 })
  const observers: FakeMutationObserverInstance[] = []
  createObserverStub(observers)

  const preview = createPreviewStub()
  class FakeRange {
    args: number[]
    constructor(...args: number[]) {
      this.args = args
    }
  }
  const monaco = {
    createTextEditor: vi.fn(() => preview.editor),
    Range: FakeRange,
    editor: { setTheme: vi.fn() }
  }
  const container = ref<HTMLElement | null>(
    options.container === false ? null : ({ id: 'preview' } as unknown as HTMLElement)
  )
  const saved: SyntaxRuleGroup[][] = []
  const match = options.match
    ? vi.fn(options.match)
    : vi.fn(async () => [] as number[][])
  const props = {
    initial: options.initial ?? [group(100, [rule(10)], '')],
    match
  }

  const syntax = useSyntaxHighlight({
    props,
    onSave: (groups) => {
      saved.push(groups)
    },
    monaco: monaco as unknown as UseSyntaxHighlightOptions['monaco'],
    getMonacoTheme: () => 'vs-dark',
    getDefaultTerminalFont: () => 'JetBrains Mono',
    t,
    previewEditorContainer: container
  })
  cleanups.push(syntax.cleanup)

  return {
    syntax,
    saved,
    match,
    model: preview.modelState,
    editor: preview.editorState,
    monaco,
    document: { listeners, styleElements, setContextMenuTarget },
    observers,
    container
  }
}

async function mountSyntax(ctx: TestContext): Promise<void> {
  await ctx.syntax.mount()
  await flushAsync()
  // 吃掉落挂载时切换组 watch 排入的 150ms 预览定时器（测试夹具默认无规则）。
  vi.advanceTimersByTime(150)
  await flushAsync()
  // 初始预览的 match 调用可能是测试夹具默认值，后续断言只关注各用例主动触发的请求。
  ctx.match.mockClear()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  elMessageBox.confirm.mockReset()
  elMessageBox.prompt.mockReset()
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('syntaxHighlightModel', () => {
  it('deep-copies loaded groups, advances id counters and fills missing rule ids', () => {
    const state = createSyntaxIdState()
    const missingA = { ...rule(1), id: undefined as unknown as number }
    const missingB = { ...rule(1), id: null as unknown as number }
    const initial = [
      group(120, [rule(5), missingA, missingB]),
      group(105, [rule(20)])
    ]

    const loaded = normalizeLoadedSyntaxGroups(initial, state)

    expect(state.nextGroupId).toBe(121)
    expect(state.nextRuleId).toBe(102)
    expect(loaded.map((item) => item.id)).toEqual([120, 105])
    expect(loaded[0].name).toBe('Group 120')
    expect(loaded[1].subRules[0].pattern).toBe('foo')
    expect(loaded).not.toBe(initial)
    expect(loaded[0]).not.toBe(initial[0])
    expect(loaded[0].subRules[0]).not.toBe(initial[0].subRules[0])
    expect(initial[0].subRules[1].id).toBeUndefined()
    expect(initial[0].subRules[2].id).toBeNull()
    expect(loaded[0].subRules.map((item) => item.id)).toEqual([5, 100, 101])
    expect(loaded[1].subRules[0].id).toBe(20)
  })

  it('creates groups/rules and duplicates a group with fresh ids and isolated data', () => {
    const state = { nextGroupId: 110, nextRuleId: 210 }
    const createdGroup = createSyntaxRuleGroup('New Group', state)
    expect(createdGroup).toEqual({
      id: 110,
      name: 'New Group',
      subRules: [],
      previewText: ''
    })
    expect(state.nextGroupId).toBe(111)

    const createdRule = createSyntaxSubRule(state)
    expect(createdRule).toEqual({
      id: 210,
      matchType: 'regex',
      pattern: '',
      caseSensitive: false,
      foreground: '#FF4444',
      background: '',
      bold: false,
      italic: false,
      underline: false
    })
    expect(state.nextRuleId).toBe(211)

    const source = group(3, [rule(1), rule(2)], 'preview')
    const copied = duplicateSyntaxRuleGroup(source, state, 'Copy')
    expect(copied.id).toBe(111)
    expect(copied.name).toBe('Group 3 - Copy')
    expect(copied.subRules.map((item) => item.id)).toEqual([211, 212])
    expect(copied.previewText).toBe('preview')
    copied.subRules[0].pattern = 'changed'
    expect(source.subRules[0].pattern).toBe('foo')
    expect(state.nextGroupId).toBe(112)
    expect(state.nextRuleId).toBe(213)
  })

  it('keeps the context menu inside the viewport with a 10px margin', () => {
    expect(positionSyntaxContextMenu(100, 100, 800, 600)).toEqual({ left: 100, top: 100 })
    expect(positionSyntaxContextMenu(680, 492, 800, 600)).toEqual({ left: 680, top: 492 })
    expect(positionSyntaxContextMenu(681, 493, 800, 600)).toEqual({ left: 670, top: 482 })
    expect(positionSyntaxContextMenu(750, 550, 800, 600)).toEqual({ left: 670, top: 482 })
  })

  it('builds Monaco decorations and deduplicates CSS classes by style', () => {
    const rules = [
      rule(1, { foreground: '#ff0000', bold: true, underline: true }),
      rule(2, { foreground: '#ff0000', bold: true, underline: true }),
      rule(3, { foreground: '#00ff00', background: '#111111', italic: true })
    ]
    const result = buildSyntaxPreviewModel(rules, [
      [0, 0, 0, 4],
      [1, 1, 2, 3],
      [2, 9, 0, 1],
      [2, 2, 1, 5]
    ])

    expect(result.decorations).toEqual([
      { startLine: 1, startColumn: 1, endLine: 1, endColumn: 5, className: 'syntax-preview-hl-0' },
      { startLine: 2, startColumn: 3, endLine: 2, endColumn: 4, className: 'syntax-preview-hl-0' },
      { startLine: 3, startColumn: 2, endLine: 3, endColumn: 6, className: 'syntax-preview-hl-1' }
    ])
    expect(result.cssText).toContain(
      '.syntax-preview-hl-0 { color: #ff0000 !important; font-weight: bold !important; text-decoration: underline !important }\n'
    )
    expect(result.cssText).toContain(
      '.syntax-preview-hl-1 { color: #00ff00 !important; background-color: #111111 !important; font-style: italic !important }\n'
    )
    expect(buildSyntaxPreviewModel(rules, [])).toEqual({ decorations: [], cssText: '' })
  })
})

describe('useSyntaxHighlight rule editing and saving', () => {
  it('loads initial groups without mutating props and debounces saves by 180ms', () => {
    const initial = [group(120, [rule(10)])]
    const ctx = setupSyntax({ initial, container: false })
    const syntax = ctx.syntax

    syntax.loadGroups()
    expect(syntax.groups.value).toEqual(initial)
    expect(syntax.groups.value).not.toBe(initial)
    expect(syntax.activeGroup.value?.id).toBe(120)

    syntax.addGroup()
    expect(syntax.groups.value).toHaveLength(2)
    expect(syntax.activeGroup.value).toEqual({
      id: 121,
      name: 'syntaxSettings.newGroup 2',
      subRules: [],
      previewText: ''
    })
    syntax.addRule()
    expect(syntax.activeGroup.value?.subRules).toHaveLength(1)
    const newRule = syntax.activeGroup.value!.subRules[0]
    expect(newRule.id).toBe(100)
    expect(syntax.previewPending.value).toBe(true)

    expect(ctx.saved).toHaveLength(0)
    vi.advanceTimersByTime(179)
    expect(ctx.saved).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(ctx.saved).toHaveLength(1)
    expect(ctx.saved[0][1].subRules[0].id).toBe(100)

    // publish 必须是深拷贝，避免宿主随后被组件内部后续编辑污染。
    syntax.groups.value[1].name = 'changed after publish'
    expect(ctx.saved[0][1].name).not.toBe('changed after publish')
  })

  it('renames, copies and deletes groups through dialogs with cancellation branches', async () => {
    const ctx = setupSyntax({
      initial: [group(100, [rule(1)], 'a'), group(101, [rule(2)], 'b')],
      container: false
    })
    const syntax = ctx.syntax
    syntax.loadGroups()

    elMessageBox.prompt.mockResolvedValueOnce({ value: '  Renamed  ' })
    await syntax.renameGroup()
    expect(syntax.activeGroup.value?.name).toBe('Renamed')

    elMessageBox.prompt.mockResolvedValueOnce({ value: '   ' })
    await syntax.renameGroup()
    expect(syntax.activeGroup.value?.name).toBe('Renamed')
    elMessageBox.prompt.mockRejectedValueOnce('cancel')
    await syntax.renameGroup()
    expect(syntax.activeGroup.value?.name).toBe('Renamed')

    syntax.handleContextMenuCopy()
    expect(syntax.contextMenuVisible.value).toBe(false)
    expect(syntax.groups.value).toHaveLength(3)
    expect(syntax.activeGroup.value?.name).toBe('Renamed - common.copy')
    expect(syntax.activeGroup.value?.id).toBe(102)
    expect(syntax.activeGroup.value?.subRules.map((item) => item.id)).toEqual([100])
    expect(elMessage.success).toHaveBeenCalledWith('common.success')

    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await syntax.deleteGroup()
    expect(syntax.groups.value).toHaveLength(3)

    elMessageBox.confirm.mockResolvedValueOnce('confirm')
    await syntax.deleteGroup()
    expect(syntax.groups.value).toHaveLength(2)
    expect(syntax.activeGroup.value?.id).toBe(100)
    expect(syntax.activeGroupId.value).toBe(100)

    syntax.handleContextMenuDelete()
    expect(syntax.contextMenuVisible.value).toBe(false)
    await flushAsync()
    vi.advanceTimersByTime(180)
    expect(ctx.saved).toHaveLength(1)
  })

  it('handles rule/style edits: pattern marks pending, style schedules preview, previews flag clears', async () => {
    const ctx = setupSyntax({ initial: [group(100, [rule(10)])], container: false })
    const syntax = ctx.syntax
    syntax.loadGroups()
    syntax.activeGroup.value!.subRules.push(rule(11))
    syntax.deleteRule(0)
    expect(syntax.activeGroup.value?.subRules.map((item) => item.id)).toEqual([11])

    syntax.previewPending.value = true
    syntax.applyPreviewNow()
    expect(syntax.previewPending.value).toBe(false)

    syntax.onPatternChanged()
    expect(syntax.previewPending.value).toBe(true)
    syntax.onStyleChanged()
    expect(syntax.previewPending.value).toBe(true)
    vi.advanceTimersByTime(180)
    expect(ctx.saved).toHaveLength(1)
  })

  it('shows the context menu at clamped coordinates and closes it on outside clicks', () => {
    const ctx = setupSyntax({ initial: [group(100), group(101)], container: false })
    const syntax = ctx.syntax
    syntax.loadGroups()
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      clientX: 760,
      clientY: 560
    } as unknown as MouseEvent

    syntax.showGroupContextMenu(event, syntax.groups.value[1])

    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(syntax.activeGroup.value?.id).toBe(101)
    expect(syntax.contextMenuVisible.value).toBe(true)
    expect(syntax.contextMenuLeft.value).toBe(670)
    expect(syntax.contextMenuTop.value).toBe(482)

    const insideTarget = { id: 'menu-item' }
    const outsideTarget = { id: 'outside' }
    ctx.document.setContextMenuTarget(insideTarget)
    syntax.closeContextMenuOnClickOutside({ target: insideTarget } as unknown as MouseEvent)
    expect(syntax.contextMenuVisible.value).toBe(true)
    syntax.closeContextMenuOnClickOutside({ target: outsideTarget } as unknown as MouseEvent)
    expect(syntax.contextMenuVisible.value).toBe(false)

    syntax.contextMenuVisible.value = true
    syntax.handleContextMenuEdit()
    expect(syntax.contextMenuVisible.value).toBe(false)
  })
})

describe('useSyntaxHighlight Monaco preview', () => {
  it('initializes Monaco with the existing options, syncs focus and theme changes', async () => {
    const ctx = setupSyntax({ initial: [group(100, [rule(10)], '')] })
    await mountSyntax(ctx)

    expect(ctx.monaco.createTextEditor).toHaveBeenCalledTimes(1)
    expect(ctx.monaco.createTextEditor.mock.calls[0][0]).toBe(ctx.container.value)
    expect(ctx.monaco.createTextEditor.mock.calls[0][1]).toEqual({
      value: '',
      language: 'plaintext',
      readOnly: false,
      lineNumbers: 'on',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      theme: 'vs-dark',
      hover: { enabled: false },
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      codeLens: false,
      links: false,
      wordWrap: 'on',
      fontSize: 13,
      fontFamily: 'JetBrains Mono'
    })
    expect(ctx.syntax.previewFocused.value).toBe(false)
    ctx.editor.triggerFocus()
    expect(ctx.syntax.previewFocused.value).toBe(true)
    ctx.editor.triggerBlur()
    expect(ctx.syntax.previewFocused.value).toBe(false)

    expect(ctx.observers).toHaveLength(1)
    expect(ctx.observers[0].observed).toEqual({
      target: document.documentElement,
      options: { attributes: true, attributeFilter: ['data-theme'] }
    })
    ctx.observers[0].trigger()
    expect(ctx.monaco.editor.setTheme).toHaveBeenCalledWith('vs-dark')
  })

  it('applies style edits after 150ms but keeps pattern edits pending until 立即预览', async () => {
    const ctx = setupSyntax({ initial: [group(100, [rule(10)], '')] })
    await mountSyntax(ctx)
    ctx.syntax.activeGroup.value!.subRules = [rule(10)]
    ctx.match.mockResolvedValue([[0, 0, 1, 4]])

    ctx.syntax.onStyleChanged()
    vi.advanceTimersByTime(149)
    expect(ctx.match).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await flushAsync()
    expect(ctx.match).toHaveBeenCalledTimes(1)
    expect(ctx.editor.decorationCalls).toHaveLength(1)
    expect(ctx.document.styleElements).toHaveLength(1)
    expect(ctx.document.styleElements[0].textContent).toContain('color: #ff0000 !important')
    expect(ctx.saved).toHaveLength(0)
    vi.advanceTimersByTime(30)
    expect(ctx.saved).toHaveLength(1)

    ctx.match.mockClear()
    ctx.syntax.onPatternChanged()
    await flushAsync()
    expect(ctx.syntax.previewPending.value).toBe(true)
    vi.advanceTimersByTime(500)
    expect(ctx.match).not.toHaveBeenCalled()
    expect(ctx.saved).toHaveLength(2)
  })

  it('drops stale async match results and stale match errors', async () => {
    const ctx = setupSyntax({ initial: [group(100, [rule(10)], '')] })
    await mountSyntax(ctx)
    ctx.syntax.activeGroup.value!.subRules = [rule(10)]

    let resolveFirst: ((hits: number[][]) => void) | undefined
    let resolveSecond: ((hits: number[][]) => void) | undefined
    ctx.match
      .mockImplementationOnce(
        () =>
          new Promise<number[][]>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<number[][]>((resolve) => {
            resolveSecond = resolve
          })
      )

    const first = ctx.syntax.applyPreviewSyntax()
    const second = ctx.syntax.applyPreviewSyntax()
    expect(ctx.match).toHaveBeenCalledTimes(2)

    resolveSecond?.([[0, 0, 2, 5]])
    await second
    await flushAsync()
    expect(ctx.editor.decorationCalls).toHaveLength(1)
    expect(ctx.document.styleElements).toHaveLength(1)
    const decoration = ctx.editor.decorationCalls[0].next[0]
    expect(decoration.options.inlineClassName).toBe('syntax-preview-hl-0')
    expect((decoration.range as { args: number[] }).args).toEqual([1, 3, 1, 6])

    resolveFirst?.([[0, 0, 0, 1]])
    await first
    await flushAsync()
    expect(ctx.editor.decorationCalls).toHaveLength(1)
    expect(ctx.document.styleElements).toHaveLength(1)

    // 旧请求的错误也不应弹提示；只有最新版本失败才提示。
    let rejectOld: ((error: Error) => void) | undefined
    let rejectLatest: ((error: Error) => void) | undefined
    ctx.match
      .mockImplementationOnce(
        () =>
          new Promise<number[][]>((_, reject) => {
            rejectOld = reject
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<number[][]>((_, reject) => {
            rejectLatest = reject
          })
      )
    const oldRequest = ctx.syntax.applyPreviewSyntax()
    const latestRequest = ctx.syntax.applyPreviewSyntax()
    rejectOld?.(new Error('stale failure'))
    await oldRequest
    expect(elMessage.error).not.toHaveBeenCalled()
    rejectLatest?.(new Error('latest failure'))
    await latestRequest
    expect(elMessage.error).toHaveBeenCalledWith('Error: latest failure')
  })

  it('syncs user text edits and suppresses saves while switching groups', async () => {
    const first = group(100, [], '')
    const second = group(101, [], 'second')
    const ctx = setupSyntax({ initial: [first, second] })
    await mountSyntax(ctx)
    const selectedSecond = ctx.syntax.groups.value[1]
    expect(ctx.model.getValue()).toBe('')

    ctx.syntax.selectGroup(selectedSecond)
    await flushAsync()
    expect(ctx.model.getValue()).toBe('second')
    expect(ctx.syntax.previewPending.value).toBe(false)
    vi.advanceTimersByTime(500)
    expect(ctx.saved).toHaveLength(0)
    expect(ctx.match).not.toHaveBeenCalled()

    ctx.model.setValue('second typed')
    expect(selectedSecond.previewText).toBe('second typed')
    expect(ctx.syntax.previewPending.value).toBe(true)
    vi.advanceTimersByTime(180)
    expect(ctx.saved).toHaveLength(1)
    expect(ctx.saved[0][1].previewText).toBe('second typed')

    // 程序设置相同文本不触发 onDidChangeContent，也不重复保存。
    ctx.syntax.setPreviewText('second typed')
    vi.advanceTimersByTime(180)
    expect(ctx.saved).toHaveLength(1)
  })

  it('disposes the editor when the active group becomes null', async () => {
    const ctx = setupSyntax({ initial: [group(100, [], '')] })
    await mountSyntax(ctx)
    expect(ctx.editor.wasDisposed()).toBe(false)

    ctx.syntax.activeGroup.value = null
    await flushAsync()

    expect(ctx.editor.wasDisposed()).toBe(true)
    expect(ctx.model.wasDisposed()).toBe(true)
  })

  it('flushes pending saves and releases editor/style/listeners on cleanup', async () => {
    const ctx = setupSyntax({ initial: [group(100, [rule(10)], '')] })
    await mountSyntax(ctx)
    ctx.match.mockResolvedValue([[0, 0, 0, 3]])
    await ctx.syntax.applyPreviewSyntax()
    expect(ctx.document.styleElements).toHaveLength(1)
    const style = ctx.document.styleElements[0]
    expect(style.removed).toBe(false)

    ctx.syntax.addRule()
    expect(ctx.saved).toHaveLength(0)
    ctx.syntax.cleanup()

    expect(ctx.saved).toHaveLength(1)
    expect(ctx.saved[0][0].subRules).toHaveLength(2)
    expect(style.removed).toBe(true)
    expect(ctx.editor.wasDisposed()).toBe(true)
    expect(ctx.model.wasDisposed()).toBe(true)
    expect(ctx.observers[0].disconnected).toBe(true)
    expect(ctx.document.listeners.get('click')?.size ?? 0).toBe(0)
    expect(ctx.document.listeners.get('contextmenu')?.size ?? 0).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(ctx.saved).toHaveLength(1)
  })
})

describe('syntax constants', () => {
  it('keeps the color picker palette used by the template', () => {
    expect(SYNTAX_PREDEFINE_COLORS).toContain('#ffffff')
    expect(SYNTAX_PREDEFINE_COLORS).toContain('#ff0000')
    expect(SYNTAX_PREDEFINE_COLORS).toContain('#00bfff')
    expect(new Set(SYNTAX_PREDEFINE_COLORS).size).toBe(SYNTAX_PREDEFINE_COLORS.length)
  })
})
