import { nextTick, reactive, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sleep } from '../../native/desktop/ui/wait.js'
import { createTerminalBottom } from '../../native/desktop/ui/terminalBottom.js'
import { createTerminalFind } from '../../native/desktop/ui/terminalFind.js'
import { createTerminalFont } from '../../native/desktop/ui/terminalFont.js'
import { observeMenus } from '../../native/desktop/ui/nativeMenu.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  observeMenus(null)
})

describe('terminalBottom', () => {
  it('测量自然高度和可用空间，并把 bottom-size 限制在有效范围', async () => {
    const emit = vi.fn()
    const props = reactive({ showBottom: true, alignedBottomHeight: null })
    const bottom = createTerminalBottom({ props, emit })
    expect(emit).toHaveBeenCalledWith('bottom-size', { desired: 0, max: 0 })

    const root = {
      clientHeight: 500,
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ bottom: 500 })
    }
    const bottomEl = {
      style: { height: '120px', maxHeight: '260px' },
      children: [],
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ height: 180.4 })
    }
    bottom.root.value = root
    bottom.bottomEl.value = bottomEl
    bottom.measureBottom()
    expect(bottomEl.style).toEqual({ height: '120px', maxHeight: '260px' })
    expect(bottom.naturalHeight.value).toBe(181)
    expect(bottom.bottomMax.value).toBe(396)
    await nextTick()
    expect(emit).toHaveBeenLastCalledWith('bottom-size', { desired: 181, max: 396 })

    bottom.setBottomHeight(150.4)
    expect(bottom.panelHeight.value).toBe(150)
    await nextTick()
    expect(emit).toHaveBeenLastCalledWith('bottom-size', { desired: 150, max: 396 })

    props.alignedBottomHeight = 210
    expect(bottom.bottomControlsStyle.value).toEqual({ height: '210px' })
    emit.mockClear()
    bottom.resizeBottom({ clientY: 350 })
    expect(emit).toHaveBeenCalledWith('bottom-resize', 150)
    expect(bottom.panelHeight.value).toBe(150)
    bottom.resetBottom()
    expect(emit).toHaveBeenCalledWith('bottom-reset')
    expect(bottom.panelHeight.value).toBe(150)

    props.alignedBottomHeight = null
    bottom.resetBottom()
    expect(bottom.panelHeight.value).toBe(0)
    bottom.setBottomHeight(4000)
    expect(bottom.panelHeight.value).toBe(3000)
    bottom.setBottomHeight(Number.NaN)
    expect(bottom.panelHeight.value).toBe(0)
    bottom.dispose()
  })

  it('未显示或没有布局时不测量，隐藏底栏后重新上报 0', async () => {
    const emit = vi.fn()
    const props = reactive({ showBottom: false, alignedBottomHeight: null })
    const bottom = createTerminalBottom({ props, emit })
    const root = {
      clientHeight: 400,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ bottom: 400 })
    }
    const bottomEl = {
      style: {},
      children: [],
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ height: 100 })
    }
    bottom.root.value = root
    bottom.bottomEl.value = bottomEl
    bottom.measureBottom()
    expect(bottom.naturalHeight.value).toBe(0)
    expect(bottom.bottomMax.value).toBe(0)

    root.getClientRects = () => [{}]
    root.clientHeight = 0
    expect(bottom.measureBottom()).toBeUndefined()
    props.showBottom = true
    root.getClientRects = () => []
    expect(bottom.bottomMax.value).toBe(0)
  })
})

function createFindSetup(overrides = {}) {
  const session = { id: ref(1), ...overrides.session }
  const serial = { logMode: ref(false), ...overrides.serial }
  const journalView = ref(null)
  const journal = { journalView, ...overrides.journal }
  const viewport = {
    ready: Promise.resolve(),
    selection: { value: '' },
    clearSelection: vi.fn(),
    ...overrides.viewport
  }
  const root = ref({
    querySelector: vi.fn(() => null),
    contains: vi.fn(() => true)
  })
  const keyboard = ref({ focus: vi.fn() })
  const focusState = { restoringFromFind: false }
  const invoke = vi.fn().mockResolvedValue([0, 0])
  const report = vi.fn()
  const find = createTerminalFind({
    session,
    serial,
    journal,
    viewport,
    root,
    keyboard,
    focusState,
    invoke,
    report
  })
  return { find, session, serial, journal, viewport, root, keyboard, focusState, invoke, report }
}

describe('terminalFind', () => {
  it('日志编辑器接管查找时只打开原生控件，不触发画布查找或清空选区', async () => {
    const showEditorFind = vi.fn(() => true)
    const { find, viewport, invoke } = createFindSetup({
      serial: { logMode: ref(true) },
      journal: { journalView: ref({ showEditorFind }) }
    })
    find.showFind()
    await nextTick()
    expect(showEditorFind).toHaveBeenCalledOnce()
    expect(find.findOpen.value).toBe(false)
    expect(viewport.clearSelection).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('日志模式从日志选区预填关键词，交互模式从画布选区预填', async () => {
    const journalEl = { contains: vi.fn(() => true), find: vi.fn(), restoreFocus: vi.fn() }
    const selection = { anchorNode: {}, toString: () => '原文' }
    const active = { focus: vi.fn() }
    vi.stubGlobal('window', { getSelection: () => selection })
    vi.stubGlobal('document', { activeElement: active })
    const { find, root, viewport, invoke } = createFindSetup({
      serial: { logMode: ref(true) }
    })
    root.value.querySelector.mockReturnValue(journalEl)
    find.findInput.value = { focus: vi.fn(), select: vi.fn() }
    find.showFind()
    await nextTick()
    await find.searchQueue
    expect(find.keyword.value).toBe('原文')
    expect(find.findOpen.value).toBe(true)
    expect(viewport.clearSelection).toHaveBeenCalled()
    expect(find.findInput.value.focus).toHaveBeenCalled()
    expect(find.findInput.value.select).toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledWith('session_find', {
      id: 1,
      query: '原文',
      sensitive: false,
      index: 0,
      whole: false,
      pattern: false
    })

    // 超出 256 字符或带换行的日志选区不写入关键词。
    selection.toString = () => 'x'.repeat(257)
    find.closeFind(false)
    await find.searchQueue
    find.keyword.value = 'keep'
    find.showFind()
    await find.searchQueue
    expect(find.keyword.value).toBe('keep')

    // 非日志模式直接读取画布选区，即使选区不在 .journal 中也生效。
    const second = createFindSetup()
    second.viewport.selection.value = 'canvas words'
    vi.stubGlobal('window', { getSelection: () => ({ anchorNode: null, toString: () => '' }) })
    second.find.showFind()
    await second.find.searchQueue
    expect(second.find.keyword.value).toBe('canvas words')
    expect(second.viewport.clearSelection).toHaveBeenCalled()
  })

  it('串行查找以后发请求为准，旧响应和跨会话错误都不会污染结果', async () => {
    const { find, journal, session, invoke, report } = createFindSetup()
    find.findOpen.value = true
    find.keyword.value = 'AT'
    const first = Promise.withResolvers<[number, number]>()
    const second = Promise.withResolvers<[number, number]>()
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const p1 = find.runFind(0)
    // 让第一批请求进入 invoke 后再发出第二批，验证串行队列与 revision 丢弃。
    await sleep(0)
    expect(invoke).toHaveBeenCalledTimes(1)
    const p2 = find.runFind(1)
    first.resolve([0, 99])
    await p1
    await sleep(0)
    expect(invoke).toHaveBeenCalledTimes(2)
    // 旧响应先到但 revision 已过期，命中状态保持原值。
    expect(find.hitCount.value).toBe(0)
    second.resolve([1, 3])
    await p2
    expect(invoke.mock.calls[1][1]).toMatchObject({ index: 1, query: 'AT' })
    expect(find.currentHit.value).toBe(1)
    expect(find.hitCount.value).toBe(3)

    // 会话在等待期间切换：响应丢弃且错误不提示。
    const stale = Promise.withResolvers<[number, number]>()
    invoke.mockReturnValueOnce(stale.promise)
    find.keyword.value = 'old'
    const pending = find.runFind(0)
    await sleep(0)
    session.id.value = 2
    stale.reject(new Error('closed'))
    await pending
    expect(find.hitCount.value).toBe(3)
    expect(report).not.toHaveBeenCalled()

    // 当前会话的失败才上报。
    invoke.mockRejectedValueOnce(new Error('boom'))
    await find.runFind(0)
    expect(report).toHaveBeenCalledWith(expect.any(Error))

    // 日志视图使用本地 find，不请求 Rust。
    const local = { find: vi.fn(() => [2, 5]) }
    journal.journalView.value = local
    invoke.mockClear()
    await find.runFind(2)
    expect(local.find).toHaveBeenCalledWith('old', false, 2)
    expect(find.currentHit.value).toBe(2)
    expect(find.hitCount.value).toBe(5)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('输入防抖、跳转和大小写切换保持 revision 语义', async () => {
    vi.useFakeTimers()
    const { find, invoke } = createFindSetup()
    find.findOpen.value = true
    find.keyword.value = 'flash'
    find.hitCount.value = 4
    find.currentHit.value = 1
    find.scheduleFind()
    expect(find.hitCount.value).toBe(0)
    vi.advanceTimersByTime(99)
    expect(invoke).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await find.searchQueue
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls[0][1].query).toBe('flash')

    invoke.mockClear()
    invoke.mockResolvedValue([2, 9])
    find.hitCount.value = 4
    find.currentHit.value = 1
    find.navigateFind(-1)
    await find.searchQueue
    expect(invoke.mock.calls[0][1].index).toBe(0)
    expect(find.currentHit.value).toBe(2)
    expect(find.hitCount.value).toBe(9)
    find.navigateFind(1)
    await find.searchQueue
    expect(invoke.mock.calls[1][1].index).toBe(3)

    invoke.mockClear()
    find.toggleSearch(true)
    find.toggleSearch(false)
    expect(find.whole.value).toBe(true)
    expect(find.pattern.value).toBe(true)
    vi.clearAllTimers()
    find.matchCase()
    await find.searchQueue
    expect(find.sensitive.value).toBe(true)
    expect(invoke.mock.calls.at(-1)[1]).toMatchObject({
      sensitive: true,
      whole: true,
      pattern: true
    })
  })

  it('关闭查找恢复焦点并清理高亮，键盘处理忽略输入法组合', async () => {
    const target = {
      matches: vi.fn(() => false),
      isConnected: true,
      focus: vi.fn()
    }
    const journal = { restoreFocus: vi.fn(), find: vi.fn(), reset: vi.fn() }
    vi.stubGlobal('window', { getSelection: () => ({ anchorNode: null, toString: () => '' }) })
    vi.stubGlobal('document', { activeElement: target })
    const { find, root, journal: journalModule, keyboard, focusState, invoke } = createFindSetup()
    root.value.contains.mockReturnValue(true)
    journalModule.journalView.value = journal
    find.findInput.value = { focus: vi.fn(), select: vi.fn() }
    find.showFind()
    await nextTick()
    await find.searchQueue
    let restoringDuringFocus = false
    target.focus = vi.fn(() => {
      restoringDuringFocus = focusState.restoringFromFind
    })
    find.closeFind()
    await nextTick()
    await find.searchQueue
    expect(find.findOpen.value).toBe(false)
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(restoringDuringFocus).toBe(true)
    expect(focusState.restoringFromFind).toBe(false)

    // 上一次焦点位于日志时交还日志视图恢复。
    journal.restoreFocus.mockClear()
    target.matches.mockReturnValueOnce(true)
    find.showFind()
    await nextTick()
    find.closeFind()
    await nextTick()
    await find.searchQueue
    expect(journal.restoreFocus).toHaveBeenCalled()

    // 焦点节点已脱离文档时回退到终端键盘输入。
    target.matches.mockReturnValue(false)
    find.showFind()
    await nextTick()
    target.isConnected = false
    find.closeFind()
    await nextTick()
    expect(keyboard.value.focus).toHaveBeenCalledWith({ preventScroll: true })
    target.isConnected = true

    // 切回交互终端后按键搜索走 Rust 查找，不再读取模拟日志视图。
    journalModule.journalView.value = null
    invoke.mockClear()
    invoke.mockResolvedValue([1, 3])
    find.findOpen.value = true
    find.keyword.value = 'x'
    find.hitCount.value = 3
    find.currentHit.value = 2
    const prevent = vi.fn()
    find.findKey({ key: 'Enter', shiftKey: true, preventDefault: prevent })
    await find.searchQueue
    expect(invoke.mock.calls.at(-1)[1].index).toBe(1)
    expect(prevent).toHaveBeenCalled()
    invoke.mockClear()
    find.hitCount.value = 3
    find.currentHit.value = 1
    find.findKey({ key: 'F3', preventDefault: prevent })
    await find.searchQueue
    expect(invoke.mock.calls[0][1].index).toBe(2)
    find.findKey({ key: 'Escape', preventDefault: prevent })
    await nextTick()
    await find.searchQueue
    expect(find.findOpen.value).toBe(false)
    const composing = vi.fn()
    find.findKey({ key: 'Enter', isComposing: true, preventDefault: composing })
    expect(composing).not.toHaveBeenCalled()
    const ignored = vi.fn()
    expect(() => find.findKey({ key: 'x', preventDefault: ignored })).not.toThrow()
    expect(ignored).not.toHaveBeenCalled()
  })

  it('dispose 清理防抖定时器并让在途响应失效', async () => {
    vi.useFakeTimers()
    const { find, invoke } = createFindSetup()
    find.findOpen.value = true
    find.keyword.value = 'x'
    find.scheduleFind()
    find.dispose()
    await vi.advanceTimersByTimeAsync(500)
    expect(invoke).not.toHaveBeenCalled()

    const pending = Promise.withResolvers<[number, number]>()
    invoke.mockReturnValueOnce(pending.promise)
    const request = find.runFind(0)
    find.dispose()
    pending.resolve([1, 9])
    await request
    expect(find.hitCount.value).toBe(0)
    expect(find.currentHit.value).toBe(0)
  })
})

describe('terminalFont', () => {
  function setupFont(overrides = {}) {
    const persistSerial = vi.fn()
    const fit = vi.fn().mockResolvedValue(undefined)
    let can = true
    const report = vi.fn()
    const font = createTerminalFont({
      persistSerial,
      fit,
      canFit: () => can,
      report,
      ...overrides
    })
    return {
      font,
      persistSerial,
      fit,
      report,
      setCanFit: (value: boolean) => {
        can = value
      }
    }
  }

  it('字号限制在 8-30，设置变化才持久化并按需重排', () => {
    const { font, persistSerial, fit, setCanFit } = setupFont()
    expect(font.fontSize.value).toBe(14)
    expect(font.fontFamily.value).toBe(font.defaultFont)
    font.setFontSize(14)
    expect(persistSerial).not.toHaveBeenCalled()
    expect(fit).not.toHaveBeenCalled()

    font.setFontSize(20)
    expect(font.fontSize.value).toBe(20)
    expect(persistSerial).toHaveBeenCalledTimes(1)
    expect(fit).toHaveBeenCalledTimes(1)

    font.zoom(1)
    expect(font.fontSize.value).toBe(21)
    font.zoom(-1)
    expect(font.fontSize.value).toBe(20)
    font.zoom(0)
    expect(font.fontSize.value).toBe(14)
    font.setFontSize(2)
    expect(font.fontSize.value).toBe(8)
    font.setFontSize(99)
    expect(font.fontSize.value).toBe(30)

    setCanFit(false)
    persistSerial.mockClear()
    fit.mockClear()
    font.setFontSize(12)
    expect(font.fontSize.value).toBe(12)
    expect(persistSerial).toHaveBeenCalledTimes(1)
    expect(fit).not.toHaveBeenCalled()

    font.resetProtocolState()
    expect(font.fontSize.value).toBe(14)
    expect(font.fontFamily.value).toBe(font.defaultFont)
  })

  it('只拦截 Ctrl/Meta 滚轮缩放手势，普通滚轮交回日志滚动', () => {
    const { font } = setupFont()
    const prevented = vi.fn()
    const stopped = vi.fn()
    const event = { ctrlKey: true, metaKey: false, preventDefault: prevented, stopPropagation: stopped }
    font.guardWheel(event)
    expect(prevented).toHaveBeenCalled()
    expect(stopped).toHaveBeenCalled()
    const meta = { ctrlKey: false, metaKey: true, preventDefault: prevented, stopPropagation: stopped }
    font.guardWheel(meta)
    const plain = { ctrlKey: false, metaKey: false, preventDefault: prevented, stopPropagation: stopped }
    font.guardWheel(plain)
    expect(prevented).toHaveBeenCalledTimes(2)
    expect(stopped).toHaveBeenCalledTimes(2)
  })

  it('字体和字号菜单只列出可用字体，选择后更新、持久化并重排', async () => {
    const ctx = {
      font: '',
      measureText() {
        if (this.font.includes("'Menlo'")) return { width: 100 }
        return { width: this.font.endsWith('sans-serif') ? 200 : 201 }
      }
    }
    vi.stubGlobal('document', {
      createElement: () => ({ getContext: () => ctx })
    })
    const close = vi.fn()
    const create = vi.fn().mockResolvedValue({ close })
    class LogicalPosition {}
    vi.stubGlobal('window', {
      __TAURI__: { menu: { Menu: { new: create } }, dpi: { LogicalPosition } }
    })
    const { font, persistSerial, fit, setCanFit } = setupFont()
    let capturedItems: unknown[] = []
    let capturedSelect: ((key: string) => void) | undefined
    observeMenus((items: unknown[], select: (key: string) => void) => {
      capturedItems = items
      capturedSelect = select
    })
    await font.chooseFont({ left: 10, bottom: 20 })
    expect(capturedItems.map((item) => (item as string[])[0])).toEqual(['default', 'Menlo'])
    expect((capturedItems[0] as unknown[])[3]).toBe(true)
    capturedSelect?.('Menlo')
    expect(font.fontFamily.value).toBe("'Menlo', monospace")
    expect(persistSerial).toHaveBeenCalledTimes(1)
    expect(fit).toHaveBeenCalledTimes(1)

    capturedSelect?.('default')
    expect(font.fontFamily.value).toBe(font.defaultFont)
    expect(persistSerial).toHaveBeenCalledTimes(2)

    setCanFit(false)
    capturedItems = []
    await font.chooseFontSize({ left: 0, bottom: 10 })
    const keys = capturedItems.map((item) => (item as string[] | null)?.[0])
    expect(keys).toContain('bigger')
    expect(keys).toContain('smaller')
    expect(keys).toContain('20')
    capturedSelect?.('20')
    expect(font.fontSize.value).toBe(20)
    capturedSelect?.('bigger')
    expect(font.fontSize.value).toBe(21)
    capturedSelect?.('smaller')
    expect(font.fontSize.value).toBe(20)
    capturedSelect?.('8')
    expect(font.fontSize.value).toBe(8)
  })

  it('菜单创建失败通过 report 上报，不留下未处理拒绝', async () => {
    vi.stubGlobal('document', {
      createElement: () => ({ getContext: () => ({ font: '', measureText: () => ({ width: 1 }) }) })
    })
    class LogicalPosition {}
    vi.stubGlobal('window', {
      __TAURI__: {
        menu: { Menu: { new: vi.fn().mockRejectedValue(new Error('menu failed')) } },
        dpi: { LogicalPosition }
      }
    })
    const { font, report } = setupFont()
    await font.chooseFont({ left: 1, bottom: 2 })
    await font.chooseFontSize({ left: 1, bottom: 2 })
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls[0][0]).toBeInstanceOf(Error)
  })
})
