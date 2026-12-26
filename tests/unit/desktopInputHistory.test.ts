import { nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { createInputHistory } from '../../native/desktop/ui/inputHistory.js'

type Field = {
  value: string
  selectionStart: number
  selectionEnd: number
  setSelectionRange: ReturnType<typeof vi.fn>
  setRangeText: ReturnType<typeof vi.fn>
}

afterEach(() => vi.unstubAllGlobals())

function field(value: string): Field {
  const target: Field = {
    value,
    selectionStart: value.length,
    selectionEnd: value.length,
    setSelectionRange: vi.fn((start: number, end: number) => {
      target.selectionStart = start
      target.selectionEnd = end
    }),
    setRangeText: vi.fn((text: string, start: number, end: number) => {
      target.value = target.value.slice(0, start) + text + target.value.slice(end)
      target.selectionStart = target.selectionEnd = start + text.length
    })
  }
  return target
}

function keyEvent(key: string, target: Field, extra: Record<string, unknown> = {}) {
  return {
    key,
    target,
    isComposing: false,
    keyCode: 0,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    ...extra
  }
}

function mockStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const getItem = vi.fn((key: string) => data.get(key) ?? null)
  const setItem = vi.fn((key: string, value: string) => {
    data.set(key, value)
  })
  vi.stubGlobal('localStorage', { getItem, setItem })
  return { data, getItem, setItem }
}

function setup(
  options: {
    kind?: string
    testing?: boolean
    showCommandHistory?: boolean
    max?: number
  } = {}
) {
  const kind = ref(options.kind ?? 'serial')
  const input = ref('')
  const preferences = ref({
    showCommandHistory: options.showCommandHistory ?? true,
    commandHistoryMaxCount: options.max ?? 10
  })
  const report = vi.fn()
  const submit = vi.fn()
  let testing = options.testing ?? false
  const history = createInputHistory({
    kind,
    input,
    preferences,
    isTesting: () => testing,
    report,
    submit
  })
  return {
    kind,
    input,
    preferences,
    report,
    submit,
    history,
    setTesting: (value: boolean) => {
      testing = value
    }
  }
}

it('历史记录仅对非 SSH/Telnet 协议遵循 showCommandHistory 开关', () => {
  const { kind, preferences, history } = setup()
  for (const value of ['serial', 'loop', 'tcp', 'udp']) {
    kind.value = value
    expect(history.allowHistory.value).toBe(true)
  }
  preferences.value.showCommandHistory = false
  expect(history.allowHistory.value).toBe(false)
  preferences.value.showCommandHistory = true
  for (const value of ['ssh', 'telnet']) {
    kind.value = value
    expect(history.allowHistory.value).toBe(false)
  }
})

it('readHistory 解析列表、过滤非字符串、按上限截断并兼容损坏数据', () => {
  const storage = mockStorage({
    'scx.sent.serial': JSON.stringify(['AT+1', 1, null, 'AT+2', 'AT+3'])
  })
  const { history, kind } = setup({ max: 2 })
  history.readHistory()
  expect(storage.getItem).toHaveBeenCalledWith('scx.sent.serial')
  expect(history.inputHistory.value).toEqual(['AT+1', 'AT+2'])

  mockStorage({ 'scx.sent.serial': '{bad' })
  history.inputHistory.value = ['old']
  history.readHistory()
  expect(history.inputHistory.value).toEqual([])

  mockStorage({ 'scx.sent.serial': JSON.stringify({ items: ['AT+1'] }) })
  history.inputHistory.value = ['old']
  history.readHistory()
  expect(history.inputHistory.value).toEqual([])

  mockStorage()
  history.inputHistory.value = ['old']
  history.readHistory()
  expect(history.inputHistory.value).toEqual([])

  const getItem = vi.fn(() => {
    throw Error('disabled')
  })
  vi.stubGlobal('localStorage', { getItem, setItem: vi.fn() })
  history.inputHistory.value = ['old']
  history.readHistory()
  expect(history.inputHistory.value).toEqual([])

  const blocked = mockStorage({ 'scx.sent.ssh': '["secret"]' })
  history.inputHistory.value = ['keep']
  kind.value = 'ssh'
  history.readHistory()
  expect(blocked.getItem).not.toHaveBeenCalled()
  expect(history.inputHistory.value).toEqual(['keep'])
})

it('testing 模式动态跳过本地读写和持久化，关闭后重新读取本地历史', () => {
  const storage = mockStorage({ 'scx.sent.serial': '["old"]' })
  const { history, setTesting, report } = setup()
  setTesting(true)
  history.inputHistory.value = ['kept']
  history.readHistory()
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(history.inputHistory.value).toEqual(['kept'])
  history.storeHistory(['memory'])
  expect(history.inputHistory.value).toEqual(['memory'])
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
  setTesting(false)
  history.readHistory()
  expect(storage.getItem).toHaveBeenCalledWith('scx.sent.serial')
  expect(history.inputHistory.value).toEqual(['old'])
})

it('storeHistory 成功写入，失败保留内存并提示，deleteHistory 过滤并重置 cursor', () => {
  const storage = mockStorage()
  const { history, report } = setup()
  history.storeHistory(['AT+1', 'AT+2'])
  expect(history.inputHistory.value).toEqual(['AT+1', 'AT+2'])
  expect(storage.setItem).toHaveBeenCalledWith('scx.sent.serial', '["AT+1","AT+2"]')
  expect(report).not.toHaveBeenCalled()

  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => null),
    setItem: vi.fn(() => {
      throw Error('quota')
    })
  })
  history.storeHistory(['new'])
  expect(history.inputHistory.value).toEqual(['new'])
  expect(report).toHaveBeenCalledWith('发送成功，无法保存历史命令')

  const next = mockStorage()
  history.inputHistory.value = ['a', 'b', 'a', 'c']
  history.cursor.value = 2
  history.historyOpen.value = true
  history.deleteHistory('a')
  expect(history.inputHistory.value).toEqual(['b', 'c'])
  expect(history.cursor.value).toBe(-1)
  expect(next.setItem).toHaveBeenCalledWith('scx.sent.serial', '["b","c"]')
  expect(history.historyOpen.value).toBe(true)
})

it('matches 忽略大小写过滤，进入历史后固定使用 draft 而非当前输入', () => {
  mockStorage({ 'scx.sent.serial': JSON.stringify(['AT+1', 'at+2', 'Foo']) })
  const { history, input } = setup()
  history.readHistory()
  input.value = ' at '
  expect(history.matches.value).toEqual(['AT+1', 'at+2'])

  history.cursor.value = 0
  history.draft.value = 'at'
  input.value = 'foo'
  expect(history.matches.value).toEqual(['AT+1', 'at+2'])
  history.draft.value = 'FOO'
  input.value = 'at'
  expect(history.matches.value).toEqual(['Foo'])
})

it('showHistory 刷新列表，hideHistory 与 pickHistory 正确更新弹层和光标', () => {
  const storage = mockStorage({ 'scx.sent.serial': '["AT+1"]' })
  const { history, input } = setup()
  history.cursor.value = 1
  history.showHistory(false)
  expect(history.historyOpen.value).toBe(true)
  expect(history.cursor.value).toBe(-1)
  expect(storage.getItem).not.toHaveBeenCalled()

  history.cursor.value = 1
  history.showHistory(true)
  expect(storage.getItem).toHaveBeenCalledWith('scx.sent.serial')
  expect(history.inputHistory.value).toEqual(['AT+1'])
  expect(history.cursor.value).toBe(-1)

  history.cursor.value = 0
  history.historyOpen.value = true
  history.hideHistory()
  expect(history.historyOpen.value).toBe(false)
  expect(history.cursor.value).toBe(-1)

  history.cursor.value = 0
  history.historyOpen.value = true
  history.pickHistory('AT+X')
  expect(input.value).toBe('AT+X')
  expect(history.historyOpen.value).toBe(false)
  expect(history.cursor.value).toBe(-1)
})

it('inputKey 处理 Esc 恢复草稿，Enter 提交、隐藏历史或插入换行', () => {
  const { history, input, submit } = setup()
  const target = field('abc')

  history.historyOpen.value = true
  history.cursor.value = -1
  input.value = 'abc'
  const escNoCursor = keyEvent('Escape', target)
  history.inputKey(escNoCursor)
  expect(input.value).toBe('abc')
  expect(history.historyOpen.value).toBe(false)
  expect(escNoCursor.preventDefault).not.toHaveBeenCalled()

  history.draft.value = 'orig'
  history.cursor.value = 1
  history.historyOpen.value = true
  input.value = 'AT+2'
  history.inputKey(keyEvent('Escape', target))
  expect(input.value).toBe('orig')
  expect(history.cursor.value).toBe(-1)
  expect(history.historyOpen.value).toBe(false)

  history.cursor.value = 0
  history.historyOpen.value = true
  input.value = 'x'
  const shiftEnter = keyEvent('Enter', target, { shiftKey: true })
  history.inputKey(shiftEnter)
  expect(shiftEnter.preventDefault).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(history.historyOpen.value).toBe(true)
  expect(history.cursor.value).toBe(0)

  history.cursor.value = -1
  history.historyOpen.value = false
  const enter = keyEvent('Enter', target)
  history.inputKey(enter)
  expect(enter.preventDefault).toHaveBeenCalled()
  expect(submit).toHaveBeenCalledTimes(1)

  submit.mockClear()
  history.cursor.value = 1
  history.historyOpen.value = true
  history.inputKey(keyEvent('Enter', target))
  expect(submit).not.toHaveBeenCalled()
  expect(history.historyOpen.value).toBe(false)
  expect(history.cursor.value).toBe(-1)

  input.value = 'abc'
  const ctrlTarget = field('abc')
  ctrlTarget.selectionStart = 1
  ctrlTarget.selectionEnd = 2
  history.cursor.value = 1
  history.historyOpen.value = true
  const ctrlEnter = keyEvent('Enter', ctrlTarget, { ctrlKey: true })
  history.inputKey(ctrlEnter)
  expect(ctrlTarget.setRangeText).toHaveBeenCalledWith('\n', 1, 2, 'end')
  expect(input.value).toBe('a\nc')
  expect(history.historyOpen.value).toBe(false)
  expect(submit).not.toHaveBeenCalled()
  expect(ctrlEnter.preventDefault).toHaveBeenCalled()
})

it('inputKey 在输入法组合态忽略方向键和 Enter', () => {
  mockStorage({ 'scx.sent.serial': '["alpha"]' })
  const { history, input, submit } = setup()
  history.readHistory()
  input.value = 'al'
  const target = field('al')
  const composing = keyEvent('ArrowUp', target, { isComposing: true })
  history.inputKey(composing)
  expect(composing.preventDefault).not.toHaveBeenCalled()
  expect(input.value).toBe('al')
  expect(history.historyOpen.value).toBe(false)
  const keyCode229 = keyEvent('Enter', target, { keyCode: 229 })
  history.inputKey(keyCode229)
  expect(keyCode229.preventDefault).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
})

it('方向键首次保存 draft、按 draft 循环并在 nextTick 后定位到末尾', async () => {
  mockStorage({ 'scx.sent.serial': JSON.stringify(['alpha', 'alpine', 'beta']) })
  const { history, input } = setup()
  history.readHistory()
  input.value = 'al'

  const first = field('al')
  const down = keyEvent('ArrowDown', first)
  history.inputKey(down)
  expect(down.preventDefault).toHaveBeenCalled()
  expect(history.draft.value).toBe('al')
  expect(history.cursor.value).toBe(0)
  expect(input.value).toBe('alpha')
  expect(history.historyOpen.value).toBe(true)
  first.value = input.value
  await nextTick()
  expect(first.setSelectionRange).toHaveBeenCalledWith(5, 5)

  const second = field('alpha')
  history.inputKey(keyEvent('ArrowDown', second))
  expect(history.cursor.value).toBe(1)
  expect(input.value).toBe('alpine')
  expect(history.draft.value).toBe('al')
  second.value = input.value
  await nextTick()
  expect(second.setSelectionRange).toHaveBeenCalledWith(6, 6)

  const up = field('alpine')
  history.inputKey(keyEvent('ArrowUp', up))
  expect(history.cursor.value).toBe(0)
  expect(input.value).toBe('alpha')

  // 已进入历史后不受当前光标位置限制，仍按历史循环切换。
  const middle = field('alpha')
  middle.selectionStart = 0
  middle.selectionEnd = 0
  history.inputKey(keyEvent('ArrowDown', middle))
  expect(history.cursor.value).toBe(1)
  expect(input.value).toBe('alpine')

  history.inputKey(keyEvent('Escape', field('alpine')))
  expect(input.value).toBe('al')
  expect(history.cursor.value).toBe(-1)

  input.value = 'al'
  const initialUp = field('al')
  history.inputKey(keyEvent('ArrowUp', initialUp))
  expect(history.cursor.value).toBe(1)
  expect(input.value).toBe('alpine')
})

it('nextTick 定位要求光标仍有效且目标值未变化', async () => {
  mockStorage({ 'scx.sent.serial': JSON.stringify(['alpha', 'alpine']) })
  const { history, input } = setup()
  history.readHistory()
  input.value = 'al'

  const stale = field('al')
  history.inputKey(keyEvent('ArrowDown', stale))
  expect(input.value).toBe('alpha')
  await nextTick()
  expect(stale.setSelectionRange).not.toHaveBeenCalled()

  input.value = 'al'
  history.cursor.value = -1
  history.historyOpen.value = false
  const hidden = field('al')
  history.inputKey(keyEvent('ArrowDown', hidden))
  expect(input.value).toBe('alpha')
  hidden.value = input.value
  history.inputKey(keyEvent('ArrowLeft', hidden))
  expect(history.cursor.value).toBe(-1)
  await nextTick()
  expect(hidden.setSelectionRange).not.toHaveBeenCalled()
})

it('方向键在修饰键、选区、非末尾光标、换行、无匹配或禁用历史时不触发', () => {
  const { history, input, kind, preferences } = setup()
  history.inputHistory.value = ['alpha', 'alpine']

  for (const mod of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey']) {
    history.cursor.value = -1
    history.historyOpen.value = false
    input.value = 'al'
    const event = keyEvent('ArrowDown', field('al'), { [mod]: true })
    history.inputKey(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(history.cursor.value).toBe(-1)
    expect(input.value).toBe('al')
  }

  const selected = field('al')
  selected.selectionStart = 0
  selected.selectionEnd = 1
  const selectedEvent = keyEvent('ArrowUp', selected)
  history.inputKey(selectedEvent)
  expect(selectedEvent.preventDefault).not.toHaveBeenCalled()
  expect(history.cursor.value).toBe(-1)

  const caretNotEnd = field('al')
  caretNotEnd.selectionStart = 0
  caretNotEnd.selectionEnd = 0
  const caretEvent = keyEvent('ArrowUp', caretNotEnd)
  history.inputKey(caretEvent)
  expect(caretEvent.preventDefault).not.toHaveBeenCalled()
  expect(history.cursor.value).toBe(-1)

  input.value = 'al\n'
  const multiline = field('al\n')
  const multilineEvent = keyEvent('ArrowUp', multiline)
  history.inputKey(multilineEvent)
  expect(multilineEvent.preventDefault).not.toHaveBeenCalled()
  expect(history.cursor.value).toBe(-1)

  history.inputHistory.value = []
  input.value = 'al'
  const empty = keyEvent('ArrowUp', field('al'))
  history.inputKey(empty)
  expect(empty.preventDefault).not.toHaveBeenCalled()

  history.inputHistory.value = ['alpha']
  input.value = 'al'
  kind.value = 'ssh'
  const blocked = keyEvent('ArrowDown', field('al'))
  history.inputKey(blocked)
  expect(blocked.preventDefault).not.toHaveBeenCalled()
  kind.value = 'serial'
  preferences.value.showCommandHistory = false
  const disabled = keyEvent('ArrowDown', field('al'))
  history.inputKey(disabled)
  expect(disabled.preventDefault).not.toHaveBeenCalled()
})

it('方向键切换历史后，左右方向键和 Home/End 隐藏历史，其它键保持', () => {
  const { history, input } = setup()
  history.inputHistory.value = ['alpha']
  input.value = 'alpha'
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
    history.cursor.value = 0
    history.draft.value = 'al'
    history.historyOpen.value = true
    const event = keyEvent(key, field('alpha'))
    history.inputKey(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(history.historyOpen.value).toBe(false)
    expect(history.cursor.value).toBe(-1)
  }

  history.cursor.value = 0
  history.historyOpen.value = true
  history.inputKey(keyEvent('a', field('alpha')))
  expect(history.historyOpen.value).toBe(true)
  expect(history.cursor.value).toBe(0)

  history.cursor.value = -1
  history.historyOpen.value = true
  history.inputKey(keyEvent('ArrowLeft', field('alpha')))
  expect(history.historyOpen.value).toBe(true)
})

it('rememberHistory 仅在允许历史且非脱敏/预设时写入，并遵循上限与测试模式', () => {
  const storage = mockStorage({ 'scx.sent.serial': JSON.stringify(['old']) })
  const { history, kind, preferences, setTesting } = setup({ max: 2 })

  history.rememberHistory('new')
  expect(storage.getItem).toHaveBeenCalledWith('scx.sent.serial')
  expect(storage.setItem).toHaveBeenCalledWith('scx.sent.serial', '["new","old"]')
  expect(history.inputHistory.value).toEqual(['new', 'old'])

  storage.getItem.mockClear()
  storage.setItem.mockClear()
  history.rememberHistory('secret', { masked: true })
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(history.inputHistory.value).toEqual(['new', 'old'])

  history.rememberHistory('preset-command', { preset: true })
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(history.inputHistory.value).toEqual(['new', 'old'])

  history.rememberHistory('old')
  expect(storage.setItem).toHaveBeenCalledWith('scx.sent.serial', '["old","new"]')
  expect(history.inputHistory.value).toEqual(['old', 'new'])

  storage.getItem.mockClear()
  storage.setItem.mockClear()
  kind.value = 'ssh'
  history.rememberHistory('ssh-command')
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()

  kind.value = 'serial'
  preferences.value.showCommandHistory = false
  history.rememberHistory('disabled')
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()

  preferences.value.showCommandHistory = true
  setTesting(true)
  storage.getItem.mockClear()
  storage.setItem.mockClear()
  history.rememberHistory('memory-only')
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(history.inputHistory.value).toEqual(['memory-only', 'old'])
})

it('未提供可选回调时使用安全默认值', () => {
  mockStorage({ 'scx.sent.serial': '["AT"]' })
  const kind = ref('serial')
  const input = ref('AT')
  const preferences = ref({ showCommandHistory: true, commandHistoryMaxCount: 5 })
  const history = createInputHistory({ kind, input, preferences })
  history.readHistory()
  expect(history.inputHistory.value).toEqual(['AT'])
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => null),
    setItem: vi.fn(() => {
      throw Error('full')
    })
  })
  expect(() => history.storeHistory(['X'])).not.toThrow()
  expect(history.inputHistory.value).toEqual(['X'])
  expect(() => history.inputKey(keyEvent('Enter', field('AT')))).not.toThrow()
})

it('收藏只存位置，发送重排、旧入口删除和协议切换不会留下重复命令', () => {
  const storage = mockStorage({'scx.sent.serial':'["OLD","STAR"]'})
  const { history, kind } = setup()
  history.readHistory()
  history.storeHistory(history.inputHistory.value, ['STAR'])
  expect(storage.data.get('scx.stars.serial')).toBe('[1]')
  history.rememberHistory('NEW')
  expect(history.readFavorites()).toEqual(['STAR'])
  expect(storage.data.get('scx.stars.serial')).toBe('[2]')
  history.deleteHistory('STAR')
  expect(history.readFavorites()).toEqual([])
  expect(storage.data.get('scx.stars.serial')).toBe('[]')
  kind.value = 'ssh'
  storage.getItem.mockClear()
  expect(history.readFavorites()).toEqual([])
  expect(storage.getItem).not.toHaveBeenCalled()
})
