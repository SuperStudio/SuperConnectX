import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { restoredConfigMatches, runAppSmoke } from '../../native/desktop/ui/appSmoke.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

function smokeFixture() {
  return {
    preferences: {
      visiblePortTypes: ['serial', 'tcp', 'usb'],
      terminalHistoryLines: 3000,
      supportedBaudRates: [115200, 250000, 3000000]
    },
    items: [
      {
        label: '测试端口',
        endpoint: {
          kind: 'serial',
          name: 'fixture',
          baud: 250000,
          dataBits: 7,
          parity: 'even',
          stopBits: 2,
          encoding: 'gbk',
          flowControl: 'software',
          hexDisplayMode: true
        }
      },
      { label: 'SSH', endpoint: { kind: 'ssh', host: 'example.invalid', port: 22 } }
    ],
    book: {
      groups: [{ groupId: 'g1', name: '测试命令组' }],
      commands: [
        {
          command: 'AT+TEST',
          groupId: 'g1',
          hexMode: false,
          appendNewline: true,
          appendCrc: false
        },
        { command: 'AT+LOCAL', groupId: 'g1' }
      ]
    }
  }
}

describe('隐藏窗口 smoke 恢复配置校验', () => {
  it('完整匹配恢复后的串口参数、回滚设置和命令表', () => {
    const { preferences, items, book } = smokeFixture()
    expect(restoredConfigMatches(preferences, items, book)).toBe(true)
  })

  it('任意关键字段缺失或不匹配时校验失败', () => {
    const variants = []
    const mutate = (fn) => {
      const fixture = smokeFixture()
      fn(fixture)
      variants.push(fixture)
    }

    mutate(({ preferences }) => (preferences.visiblePortTypes = ['serial', 'tcp']))
    mutate(({ preferences }) => (preferences.terminalHistoryLines = 1000))
    mutate(({ preferences }) => (preferences.supportedBaudRates = [115200, 250000]))
    mutate(({ preferences }) => (preferences.supportedBaudRates = [9600, 250000, 3000000]))
    mutate(({ preferences }) => (preferences.supportedBaudRates = [115200, 3000000]))
    mutate(({ book }) => (book.groups = []))
    mutate(({ book }) => (book.commands = [book.commands[0]]))
    mutate(({ book }) => (book.commands[0].command = 'AT+OTHER'))
    mutate(({ book }) => (book.commands[0].hexMode = true))
    mutate(({ book }) => (book.commands[0].appendNewline = false))
    mutate(({ book }) => (book.commands[0].appendCrc = true))
    mutate(({ book }) => (book.commands[1].command = 'AT+OTHER'))
    mutate(({ book }) => (book.commands[1].groupId = 'other'))
    mutate(({ items }) => items.pop())
    mutate(({ items }) => (items[1].endpoint = { kind: 'tcp', host: 'h', port: 1 }))
    mutate(({ items }) => (items[1].label = 'discard-me'))
    mutate(({ items }) => (items[0].label = '其他端口'))
    mutate(({ items }) => (items[0].endpoint.baud = 115200))
    mutate(({ items }) => (items[0].endpoint.name = 'other'))
    mutate(({ items }) => (items[0].endpoint.dataBits = 8))
    mutate(({ items }) => (items[0].endpoint.parity = 'none'))
    mutate(({ items }) => (items[0].endpoint.stopBits = 1))
    mutate(({ items }) => (items[0].endpoint.encoding = 'utf-8'))
    mutate(({ items }) => (items[0].endpoint.flowControl = 'none'))
    mutate(({ items }) => (items[0].endpoint.hexDisplayMode = false))
    mutate(({ preferences }) => (preferences.supportedBaudRates = [115200, 3000000, 250000]))

    for (const { preferences, items, book } of variants)
      expect(restoredConfigMatches(preferences, items, book)).toBe(false)
  })
})

function smokeWindow() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener: vi.fn((type, listener) => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    }),
    removeEventListener: vi.fn((type, listener) => {
      const list = (listeners.get(type) ?? []).filter((item) => item !== listener)
      if (list.length) listeners.set(type, list)
      else listeners.delete(type)
    }),
    emit(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event)
    }
  }
}

function smokeSetup({ restoring, items, book, changeBook } = {}) {
  const win = smokeWindow()
  vi.stubGlobal('window', win)
  const fixture = smokeFixture()
  const preferences = ref(fixture.preferences)
  const finish = []
  const invoke = vi.fn(async (command, args) => {
    if (command === 'restoring') return restoring
    if (command === 'profiles') return { items: items ?? fixture.items }
    if (command === 'finish_smoke') {
      finish.push(args)
      return null
    }
    throw Error('unexpected command ' + command)
  })
  const context = {
    invoke,
    nextTick: vi.fn(() => Promise.resolve()),
    preferences,
    changeBook:
      changeBook ??
      vi.fn(async () => {
        if (restoring) return book ?? fixture.book
        throw Error('unexpected changeBook')
      }),
    panel: { value: { showTool: vi.fn(), smoke: vi.fn(() => Promise.resolve(true)) } },
    ftpPanel: { value: { smoke: vi.fn(() => Promise.resolve(true)) } },
    version: '1.2.3',
    fetchResources: vi.fn(),
    menuAction: vi.fn(),
    file: ref(null),
    page: ref(null),
    error: ref(''),
    input: ref(''),
    open: vi.fn(() => Promise.reject(Error('日志打开失败'))),
    search: vi.fn()
  }
  return { win, fixture, preferences, finish, invoke, context }
}

describe('隐藏窗口 smoke 执行编排', () => {
  it('恢复配置匹配时上报成功并在结束后移除全部监听', async () => {
    const { win, finish, context } = smokeSetup({ restoring: true })
    await runAppSmoke(context)
    expect(win.addEventListener.mock.calls.map(([type]) => type)).toEqual([
      'error',
      'unhandledrejection',
      'settings-save-failed'
    ])
    expect(win.removeEventListener.mock.calls.map(([type]) => type)).toEqual([
      'error',
      'unhandledrejection',
      'settings-save-failed'
    ])
    expect(win.listeners.size).toBe(0)
    expect(context.changeBook).toHaveBeenCalledWith({ action: 'list' })
    expect(finish).toEqual([{ ok: true, detail: '' }])
  })

  it('恢复配置不匹配时上报失败原因', async () => {
    const { finish, context, fixture } = smokeSetup({ restoring: true })
    fixture.items[0].endpoint.baud = 115200
    await runAppSmoke(context)
    expect(finish).toEqual([{ ok: false, detail: '配置跨进程恢复失败' }])
  })

  it('运行中收集渲染异常和保存失败，异常退出时仍汇总并清理监听', async () => {
    const { win, finish, context } = smokeSetup({ restoring: false })
    context.open.mockImplementation(async () => {
      win.emit('settings-save-failed', { detail: '设置没保存' })
      win.emit('error', { message: '渲染崩了' })
      win.emit('unhandledrejection', { reason: '未处理异步失败' })
      throw Error('日志打开失败')
    })
    await runAppSmoke(context)
    expect(finish).toHaveLength(1)
    expect(finish[0].ok).toBe(false)
    expect(finish[0].detail).toContain('Error: 日志打开失败')
    expect(finish[0].detail).toContain('设置没保存')
    expect(finish[0].detail).toContain('日志检索检查失败 · 渲染崩了')
    expect(finish[0].detail).toContain('未处理异步失败')
    expect(win.listeners.size).toBe(0)
  })

  it('启动状态读取失败也走统一失败上报', async () => {
    const { win, finish, context, invoke } = smokeSetup({ restoring: false })
    invoke.mockImplementation(async (command, args) => {
      if (command === 'restoring') throw Error('IPC 断开')
      if (command === 'finish_smoke') {
        finish.push(args)
        return null
      }
      throw Error('unexpected')
    })
    await runAppSmoke(context)
    expect(context.open).not.toHaveBeenCalled()
    expect(finish).toHaveLength(1)
    expect(win.listeners.size).toBe(0)
  })

  it('上报结果失败时错误继续抛出，但监听仍被清理', async () => {
    const { win, context, invoke } = smokeSetup({ restoring: true })
    const original = invoke.getMockImplementation()
    invoke.mockImplementation(async (command, args) => {
      if (command === 'finish_smoke') throw Error('上报失败')
      return original(command, args)
    })
    await expect(runAppSmoke(context)).rejects.toThrow('上报失败')
    expect(win.listeners.size).toBe(0)
  })
})
