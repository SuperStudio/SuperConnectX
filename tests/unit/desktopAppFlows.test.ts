import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDocumentVisibility } from '../../native/desktop/ui/appEnvironment.js'
import { createLogViewer } from '../../native/desktop/ui/appLogViewer.js'
import { createAppUpdater } from '../../native/desktop/ui/appUpdater.js'
import { createAppActions } from '../../native/desktop/ui/appMenu.js'
import { createAppBootstrap } from '../../native/desktop/ui/appBootstrap.js'
import { editableLog } from '../../native/desktop/ui/journalEdit.js'

const initialEditableLog = editableLog.value
afterEach(() => {
  editableLog.value = initialEditableLog
  vi.useRealTimers()
})

describe('应用窗口可见性', () => {
  it('按初始隐藏状态创建，并成对接入和移除可见性监听', () => {
    const documentRef = { hidden: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const visibility = createDocumentVisibility(documentRef)
    expect(visibility.visible.value).toBe(false)
    visibility.start()
    expect(documentRef.addEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    const listener = documentRef.addEventListener.mock.calls[0][1]
    documentRef.hidden = false
    listener()
    expect(visibility.visible.value).toBe(true)
    documentRef.hidden = true
    listener()
    expect(visibility.visible.value).toBe(false)
    visibility.stop()
    expect(documentRef.removeEventListener).toHaveBeenCalledWith('visibilitychange', listener)
  })
})

describe('日志查看器', () => {
  function logSetup() {
    const invoke = vi.fn()
    const nextTick = vi.fn(() => Promise.resolve())
    const viewer = createLogViewer({ invoke, nextTick })
    viewer.body.value = { scrollTop: 120 }
    return { invoke, nextTick, ...viewer }
  }

  it('打开日志清空旧分页和错误，空结果与失败都释放忙碌状态', async () => {
    const ctx = logSetup()
    ctx.page.value = { hits: [] }
    ctx.pages.value = [1]
    ctx.input.value = 'old'
    ctx.invoke.mockResolvedValueOnce('demo.log')
    await ctx.open(false)
    expect(ctx.invoke).toHaveBeenCalledWith('open_log', { demo: false })
    expect(ctx.file.value).toBe('demo.log')
    expect(ctx.page.value).toBeNull()
    expect(ctx.pages.value).toEqual([])
    expect(ctx.input.value).toBe('')
    expect(ctx.busy.value).toBe('')
    expect(ctx.error.value).toBe('')

    ctx.invoke.mockResolvedValueOnce(null)
    await ctx.open(false)
    expect(ctx.file.value).toBe('demo.log')
    expect(ctx.busy.value).toBe('')

    ctx.invoke.mockRejectedValueOnce(Error('打不开'))
    await ctx.open(false)
    expect(ctx.error.value).toBe('Error: 打不开')
    expect(ctx.busy.value).toBe('')
  })

  it('打开期间再次触发会被忙碌标记挡住', async () => {
    const ctx = logSetup()
    let release
    ctx.invoke.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    const first = ctx.open(false)
    expect(ctx.busy.value).toBe('正在建立索引…')
    await ctx.open(false)
    expect(ctx.invoke).toHaveBeenCalledTimes(1)
    release(null)
    await first
    expect(ctx.busy.value).toBe('')
  })

  it('示例模式自动检索 ERROR 并滚动到结果开头', async () => {
    const ctx = logSetup()
    const result = { hits: [{ line: 2 }], next: 10 }
    ctx.invoke.mockImplementation(async (command) => {
      if (command === 'open_log') return 'demo.log'
      if (command === 'search_log') return result
      throw Error('unexpected')
    })
    await ctx.open(true)
    expect(ctx.invoke).toHaveBeenCalledWith('open_log', { demo: true })
    expect(ctx.invoke).toHaveBeenCalledWith('search_log', { query: 'ERROR', from: 1 })
    expect(ctx.input.value).toBe('ERROR')
    expect(ctx.active.value).toBe('ERROR')
    expect(ctx.page.value).toEqual(result)
    expect(ctx.pages.value).toEqual([1])
    expect(ctx.body.value.scrollTop).toBe(0)
    expect(ctx.nextTick).toHaveBeenCalled()
  })

  it('翻页维护历史栈，失败清空当前页但保留提示', async () => {
    const ctx = logSetup()
    ctx.invoke.mockResolvedValueOnce('demo.log')
    await ctx.open(false)
    ctx.input.value = '设备正常'
    ctx.invoke.mockResolvedValueOnce({ hits: [{ line: 2 }], next: 11 })
    await ctx.search()
    expect(ctx.pages.value).toEqual([1])
    expect(ctx.body.value.scrollTop).toBe(0)

    ctx.invoke.mockResolvedValueOnce({ hits: [{ line: 12 }], next: 21 })
    await ctx.search(1)
    expect(ctx.invoke).toHaveBeenLastCalledWith('search_log', { query: '设备正常', from: 11 })
    expect(ctx.pages.value).toEqual([1, 11])
    expect(ctx.active.value).toBe('设备正常')

    ctx.invoke.mockResolvedValueOnce({ hits: [{ line: 2 }], next: 11 })
    await ctx.search(-1)
    expect(ctx.invoke).toHaveBeenLastCalledWith('search_log', { query: '设备正常', from: 1 })
    expect(ctx.pages.value).toEqual([1])

    // 翻页失败不能覆盖旧查询内容，只清空结果页并保留错误。
    ctx.active.value = '设备正常'
    ctx.input.value = '失败查询'
    ctx.pages.value = [1, 11]
    ctx.invoke.mockRejectedValueOnce(Error('检索失败'))
    await ctx.search()
    expect(ctx.error.value).toBe('Error: 检索失败')
    expect(ctx.page.value).toBeNull()
    expect(ctx.active.value).toBe('设备正常')
    expect(ctx.pages.value).toEqual([1, 11])
    expect(ctx.busy.value).toBe('')
  })

  it('缺少查询或文件或忙碌时不发起检索，数字按中文格式展示', async () => {
    const ctx = logSetup()
    await ctx.search()
    expect(ctx.invoke).not.toHaveBeenCalled()
    ctx.file.value = 'demo.log'
    await ctx.search()
    expect(ctx.invoke).not.toHaveBeenCalled()
    ctx.input.value = 'query'
    ctx.busy.value = '检索中…'
    await ctx.search()
    expect(ctx.invoke).not.toHaveBeenCalled()
    expect(ctx.count(1234567)).toBe((1234567).toLocaleString('zh-CN'))
  })
})

describe('应用更新检查', () => {
  function updaterSetup(overrides = {}) {
    const invoke = vi.fn(() => Promise.resolve({ version: '2.0.0' }))
    const open = vi.fn(() => Promise.resolve())
    const preferences = ref({ autoCheckUpdate: true })
    const documentRef = {
      hasFocus: vi.fn(() => true),
      querySelector: vi.fn(() => null)
    }
    const updater = createAppUpdater({
      invoke,
      version: '1.0.0',
      preferences,
      getUpdater: () => ({ open }),
      documentRef,
      scheduleDelay: 3000,
      ...overrides
    })
    return { invoke, open, preferences, documentRef, updater }
  }

  it('并发检查复用请求，结束或失败后清理以允许下次检查', async () => {
    vi.useFakeTimers()
    const ctx = updaterSetup()
    let release
    ctx.invoke.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    const first = ctx.updater.checkRelease()
    const second = ctx.updater.checkRelease()
    expect(first).toBe(second)
    expect(ctx.invoke).toHaveBeenCalledTimes(1)
    release({ version: '2.0.0' })
    await expect(first).resolves.toEqual({ version: '2.0.0' })

    ctx.invoke.mockRejectedValueOnce(Error('offline'))
    await expect(ctx.updater.checkRelease()).rejects.toThrow('offline')
    ctx.invoke.mockResolvedValueOnce({ version: '1.0.0' })
    await expect(ctx.updater.checkRelease()).resolves.toEqual({ version: '1.0.0' })
    expect(ctx.invoke).toHaveBeenCalledTimes(3)
  })

  it('后台定时检查仅在前台无遮罩且版本不同时打开升级提示', async () => {
    vi.useFakeTimers()
    const ctx = updaterSetup()
    ctx.updater.scheduleUpdate()
    await vi.advanceTimersByTimeAsync(3000)
    expect(ctx.invoke).toHaveBeenCalledWith('check_release')
    expect(ctx.documentRef.hasFocus).toHaveBeenCalledTimes(1)
    expect(ctx.open).toHaveBeenCalledWith({ version: '2.0.0' })
  })

  it('关闭自动检查、同版本、失焦、存在遮罩时不打开升级提示', async () => {
    const cases = [
      () => ({ preferences: ref({ autoCheckUpdate: false }) }),
      () => ({ invoke: vi.fn(() => Promise.resolve({ version: '1.0.0' })) }),
      () => ({ documentRef: { hasFocus: () => false, querySelector: () => null } }),
      () => ({ documentRef: { hasFocus: () => true, querySelector: () => ({}) } }),
      () => ({ preferences: ref({ autoCheckUpdate: true }) })
    ]
    for (const [index, make] of cases.entries()) {
      vi.useFakeTimers()
      const base = updaterSetup()
      const overrides = make()
      const ctx = updaterSetup({ ...overrides })
      if (index === 4) {
        // 检查返回前用户关闭了自动检查。
        let release
        ctx.invoke.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
        ctx.updater.scheduleUpdate()
        await vi.advanceTimersByTimeAsync(3000)
        ctx.preferences.value.autoCheckUpdate = false
        release({ version: '2.0.0' })
        await Promise.resolve()
        await Promise.resolve()
      } else {
        ctx.updater.scheduleUpdate()
        await vi.advanceTimersByTimeAsync(3000)
      }
      expect(ctx.open).not.toHaveBeenCalled()
      expect(base.open).not.toHaveBeenCalled()
      vi.useRealTimers()
    }
  })

  it('后台检查失败静默处理，手动检查会标记并跳过后台提醒', async () => {
    vi.useFakeTimers()
    const ctx = updaterSetup()
    ctx.invoke.mockRejectedValueOnce(Error('断网'))
    ctx.updater.scheduleUpdate()
    await vi.advanceTimersByTimeAsync(3000)
    await Promise.resolve()
    expect(ctx.open).not.toHaveBeenCalled()

    const manual = updaterSetup()
    manual.open.mockReturnValueOnce('dialog')
    expect(manual.updater.startManualCheck()).toBe('dialog')
    expect(manual.open).toHaveBeenCalledWith()
    manual.updater.scheduleUpdate()
    await vi.advanceTimersByTimeAsync(3000)
    expect(manual.invoke).not.toHaveBeenCalled()
    expect(manual.open).toHaveBeenCalledTimes(1)
  })

  it('暴露版本、检查与打开项目链接入口，销毁时清理后台定时器', async () => {
    vi.useFakeTimers()
    const ctx = updaterSetup()
    expect(ctx.updater.updates.version).toBe('1.0.0')
    expect(ctx.updater.updates.check).toBe(ctx.updater.checkRelease)
    await ctx.updater.updates.open('https://example.invalid/release', '2.0.0', 'v2.0.0')
    expect(ctx.invoke).toHaveBeenCalledWith('open_project_link', {
      link: 'https://example.invalid/release',
      version: '2.0.0',
      releaseTag: 'v2.0.0'
    })
    ctx.invoke.mockClear()
    ctx.updater.scheduleUpdate()
    ctx.updater.dispose()
    await vi.advanceTimersByTimeAsync(3000)
    expect(ctx.invoke).not.toHaveBeenCalled()
  })
})

function menuSetup(overrides = {}) {
  const invoke = vi.fn(() => Promise.resolve())
  const maintenance = vi.fn(() => Promise.resolve({ success: true }))
  const confirm = vi.fn(() => Promise.resolve())
  const reportError = vi.fn()
  const storage = { setItem: vi.fn() }
  const reload = vi.fn()
  const toggleBlack = vi.fn(() => 'black-result')
  const desktop = ref(true)
  const about = ref(false)
  const transferVisible = ref(false)
  const migrating = ref(false)
  const panel = {
    value: {
      chooseFont: vi.fn(),
      chooseFontSize: vi.fn(),
      showTool: vi.fn(),
      split: vi.fn(),
      create: vi.fn(() => Promise.resolve()),
      add: vi.fn(() => Promise.resolve()),
      toggleSidebar: vi.fn(() => Promise.resolve()),
      toggleBottom: vi.fn(() => Promise.resolve()),
      saveLog: vi.fn(() => Promise.resolve()),
      showFind: vi.fn(() => Promise.resolve()),
      toggleWrap: vi.fn(() => Promise.resolve()),
      toggleMode: vi.fn(() => Promise.resolve()),
      toggleNumbers: vi.fn(() => Promise.resolve()),
      importConnections: vi.fn(() => Promise.resolve())
    }
  }
  const logViewer = { open: vi.fn(() => Promise.resolve('opened')) }
  const startManualCheck = vi.fn(() => Promise.resolve('checked'))
  const actions = createAppActions({
    invoke,
    maintenance,
    confirm,
    reportError,
    storage,
    reload,
    toggleBlack,
    desktop,
    about,
    transferVisible,
    migrating,
    panel,
    logViewer,
    startManualCheck,
    issuesUrl: 'https://issues.invalid',
    ...overrides
  })
  return {
    invoke,
    maintenance,
    confirm,
    reportError,
    storage,
    reload,
    toggleBlack,
    desktop,
    about,
    transferVisible,
    migrating,
    panel,
    logViewer,
    startManualCheck,
    actions
  }
}

describe('应用菜单动作', () => {
  it('系统动作走桌面命令，失败时报告错误', async () => {
    const ctx = menuSetup()
    for (const action of ['appDir', 'dataDir', 'enableCx', 'exit'])
      await ctx.actions.menuAction(action)
    expect(ctx.invoke.mock.calls).toEqual(
      ['appDir', 'dataDir', 'enableCx', 'exit'].map((action) => [
        'desktop_action',
        { action }
      ])
    )
    ctx.invoke.mockRejectedValueOnce(Error('命令失败'))
    await ctx.actions.menuAction('exit')
    expect(ctx.reportError).toHaveBeenCalledWith('Error: 命令失败')
  })

  it('打开普通链接并转发字体、工具页、分屏与面板动作', async () => {
    const ctx = menuSetup()
    await ctx.actions.openLink('https://example.invalid')
    expect(ctx.invoke).toHaveBeenCalledWith('open_project_link', {
      link: 'https://example.invalid'
    })
    ctx.invoke.mockRejectedValueOnce(Error('链接失败'))
    await ctx.actions.openLink('https://bad.invalid')
    expect(ctx.reportError).toHaveBeenCalledWith('Error: 链接失败')

    const anchor = { left: 1 }
    await ctx.actions.menuAction('font', anchor)
    expect(ctx.panel.value.chooseFont).toHaveBeenCalledWith(anchor)
    await ctx.actions.menuAction('fontSize', anchor)
    expect(ctx.panel.value.chooseFontSize).toHaveBeenCalledWith(anchor)

    for (const action of [
      'doc',
      'ascii',
      'logs',
      'ftp',
      'ftpServer',
      'virtualPorts',
      'commands',
      'settings',
      'shortcuts'
    ])
      await ctx.actions.menuAction(action)
    expect(ctx.panel.value.showTool.mock.calls).toEqual(
      [
        'doc',
        'ascii',
        'logs',
        'ftp',
        'ftpServer',
        'virtualPorts',
        'commands',
        'settings',
        'shortcuts'
      ].map((action) => [action])
    )

    await ctx.actions.menuAction('column')
    await ctx.actions.menuAction('row')
    expect(ctx.panel.value.split.mock.calls).toEqual([['column'], ['row']])

    const panelActions = [
      'create',
      'add',
      'toggleSidebar',
      'toggleBottom',
      'saveLog',
      'showFind',
      'toggleWrap',
      'toggleMode',
      'toggleNumbers',
      'importConnections'
    ]
    for (const action of panelActions) await ctx.actions.menuAction(action)
    for (const action of panelActions)
      expect(ctx.panel.value[action]).toHaveBeenCalledTimes(1)

    await ctx.actions.menuAction('open')
    expect(ctx.panel.value.showTool).toHaveBeenLastCalledWith('logs')
    expect(ctx.logViewer.open).toHaveBeenCalledWith(false)
  })

  it('切换弹窗与终端状态，转发主题、关于和手动检查', async () => {
    const ctx = menuSetup()
    await ctx.actions.menuAction('configZip')
    await ctx.actions.menuAction('migrate')
    await ctx.actions.menuAction('about')
    expect(ctx.transferVisible.value).toBe(true)
    expect(ctx.migrating.value).toBe(true)
    expect(ctx.about.value).toBe(true)

    editableLog.value = false
    await ctx.actions.menuAction('toggleEdit')
    expect(editableLog.value).toBe(true)
    await ctx.actions.menuAction('toggleEdit')
    expect(editableLog.value).toBe(false)

    await expect(ctx.actions.menuAction('toggleBlack')).resolves.toBe('black-result')
    expect(ctx.toggleBlack).toHaveBeenCalledWith(true)
    await ctx.actions.menuAction('checkUpdate')
    expect(ctx.startManualCheck).toHaveBeenCalledTimes(1)
    await ctx.actions.menuAction('feedback')
    expect(ctx.invoke).toHaveBeenCalledWith('open_project_link', {
      link: 'https://issues.invalid'
    })
    await ctx.actions.menuAction('unknown-action')
  })

  it('数据导入成功后写入界面状态并重载，取消静默忽略，失败上报', async () => {
    const ctx = menuSetup()
    ctx.maintenance.mockResolvedValueOnce({
      success: true,
      ui: { theme: { mode: 'dark' }, fontSize: 16 }
    })
    await ctx.actions.menuAction('supercom')
    expect(ctx.confirm).toHaveBeenCalledWith(
      '合并预设命令并覆盖同名高亮规则。导入前自动备份，完成后重新加载。',
      '确认导入'
    )
    expect(ctx.maintenance).toHaveBeenCalledWith('supercom')
    expect(ctx.storage.setItem.mock.calls).toEqual([
      ['theme', JSON.stringify({ mode: 'dark' })],
      ['fontSize', JSON.stringify(16)]
    ])
    expect(ctx.reload).toHaveBeenCalledTimes(1)

    ctx.reload.mockClear()
    ctx.storage.setItem.mockClear()
    ctx.maintenance.mockResolvedValueOnce({ success: false, ui: { theme: {} } })
    await ctx.actions.menuAction('legacyBackup')
    expect(ctx.confirm).toHaveBeenLastCalledWith(expect.stringContaining('1.x'), '确认导入')
    expect(ctx.storage.setItem).not.toHaveBeenCalled()
    expect(ctx.reload).not.toHaveBeenCalled()

    for (const reason of ['cancel', 'close']) {
      ctx.confirm.mockRejectedValueOnce(reason)
      await ctx.actions.menuAction('supercom')
    }
    expect(ctx.reportError).not.toHaveBeenCalled()

    ctx.confirm.mockRejectedValueOnce(Error('确认框失败'))
    await ctx.actions.menuAction('supercom')
    expect(ctx.reportError).toHaveBeenCalledWith('Error: 确认框失败')

    ctx.reportError.mockClear()
    ctx.confirm.mockResolvedValueOnce()
    ctx.maintenance.mockRejectedValueOnce(Error('导入失败'))
    await ctx.actions.menuAction('legacyBackup')
    expect(ctx.reportError).toHaveBeenCalledWith('Error: 导入失败')
  })
})

describe('应用启动编排', () => {
  function bootstrapSetup(overrides = {}) {
    const listeners = new Map()
    const windowRef = {
      addEventListener: vi.fn((type, listener) => listeners.set(type, listener)),
      removeEventListener: vi.fn((type, listener) => {
        if (listeners.get(type) === listener) listeners.delete(type)
      })
    }
    const invoke = vi.fn(() => Promise.resolve('desktop'))
    const loadSettings = vi.fn(() => Promise.resolve())
    const restoreTerminalTheme = vi.fn()
    const restoreCommands = vi.fn(() => Promise.resolve())
    const panel = {
      value: {
        restore: vi.fn(() => Promise.resolve()),
        showTool: vi.fn()
      }
    }
    const desktop = ref(false)
    const smokeMode = ref(false)
    const help = ref('')
    const error = ref('')
    const reportError = vi.fn()
    const scheduleUpdate = vi.fn()
    const nextTick = vi.fn(() => Promise.resolve())
    const runSmoke = vi.fn(() => Promise.resolve())
    const bootstrap = createAppBootstrap({
      invoke,
      windowRef,
      nextTick,
      loadSettings,
      restoreTerminalTheme,
      restoreCommands,
      panel,
      desktop,
      smokeMode,
      help,
      error,
      reportError,
      scheduleUpdate,
      runSmoke,
      ...overrides
    })
    return {
      listeners,
      windowRef,
      invoke,
      loadSettings,
      restoreTerminalTheme,
      restoreCommands,
      panel,
      desktop,
      smokeMode,
      help,
      error,
      reportError,
      scheduleUpdate,
      nextTick,
      runSmoke,
      bootstrap
    }
  }

  it('桌面模式监听设置失败并并行恢复，卸载时移除监听', async () => {
    const ctx = bootstrapSetup()
    await ctx.bootstrap.boot()
    expect(ctx.invoke).toHaveBeenCalledWith('boot')
    expect(ctx.loadSettings).toHaveBeenCalledWith(true)
    expect(ctx.desktop.value).toBe(true)
    expect(ctx.smokeMode.value).toBe(false)
    expect(ctx.restoreTerminalTheme).toHaveBeenCalledTimes(1)
    expect(ctx.panel.value.restore).toHaveBeenCalledTimes(1)
    expect(ctx.restoreCommands).toHaveBeenCalledTimes(1)
    expect(ctx.scheduleUpdate).toHaveBeenCalledTimes(1)
    expect(ctx.windowRef.addEventListener).toHaveBeenCalledWith(
      'settings-save-failed',
      expect.any(Function)
    )
    const listener = ctx.listeners.get('settings-save-failed')
    listener({ detail: '写入失败' })
    expect(ctx.reportError).toHaveBeenCalledWith('写入失败')

    ctx.bootstrap.dispose()
    expect(ctx.windowRef.removeEventListener).toHaveBeenCalledWith(
      'settings-save-failed',
      listener
    )
    expect(ctx.listeners.has('settings-save-failed')).toBe(false)
    ctx.bootstrap.dispose()
    expect(ctx.windowRef.removeEventListener).toHaveBeenCalledTimes(1)
  })

  it('浏览器模式不加载设置也不监听桌面事件，销毁无副作用', async () => {
    const ctx = bootstrapSetup({ invoke: vi.fn(() => Promise.resolve('browser')) })
    await ctx.bootstrap.boot()
    expect(ctx.desktop.value).toBe(false)
    expect(ctx.smokeMode.value).toBe(false)
    expect(ctx.loadSettings).not.toHaveBeenCalled()
    expect(ctx.restoreTerminalTheme).not.toHaveBeenCalled()
    expect(ctx.panel.value.restore).not.toHaveBeenCalled()
    expect(ctx.scheduleUpdate).not.toHaveBeenCalled()
    expect(ctx.windowRef.addEventListener).not.toHaveBeenCalled()
    ctx.bootstrap.dispose()
    expect(ctx.windowRef.removeEventListener).not.toHaveBeenCalled()
  })

  it('smoke 模式加载非桌面设置并在挂载后进入日志页执行隐藏窗口回归', async () => {
    const calls = []
    const ctx = bootstrapSetup({ invoke: vi.fn(() => Promise.resolve('smoke')) })
    ctx.loadSettings.mockImplementation(async (value) => {
      calls.push(['loadSettings', value])
    })
    ctx.panel.value.showTool.mockImplementation((tool) => calls.push(['showTool', tool]))
    ctx.nextTick.mockImplementation(async () => calls.push(['nextTick']))
    ctx.runSmoke.mockImplementation(async () => calls.push(['runSmoke']))
    await ctx.bootstrap.boot()
    expect(calls).toEqual([
      ['loadSettings', false],
      ['showTool', 'logs'],
      ['nextTick'],
      ['runSmoke']
    ])
    expect(ctx.smokeMode.value).toBe(true)
    expect(ctx.windowRef.addEventListener).not.toHaveBeenCalled()
    expect(ctx.restoreTerminalTheme).not.toHaveBeenCalled()
    expect(ctx.scheduleUpdate).not.toHaveBeenCalled()
  })

  it('设置加载失败显示帮助错误，恢复失败相互隔离且阻止后台更新提醒', async () => {
    const ctx = bootstrapSetup()
    ctx.loadSettings.mockRejectedValueOnce(Error('设置损坏'))
    ctx.panel.value.restore.mockRejectedValueOnce(Error('恢复失败'))
    await ctx.bootstrap.boot()
    expect(ctx.help.value).toBe('error')
    expect(ctx.error.value).toBe('Error: 设置损坏')
    expect(ctx.desktop.value).toBe(true)
    expect(ctx.restoreTerminalTheme).toHaveBeenCalledTimes(1)
    expect(ctx.panel.value.restore).toHaveBeenCalledTimes(1)
    expect(ctx.restoreCommands).toHaveBeenCalledTimes(1)
    expect(ctx.scheduleUpdate).not.toHaveBeenCalled()
    ctx.bootstrap.dispose()

    const recover = bootstrapSetup()
    recover.panel.value.restore.mockRejectedValueOnce(Error('恢复失败'))
    await expect(recover.bootstrap.boot()).resolves.toBeUndefined()
    expect(recover.help.value).toBe('')
    expect(recover.scheduleUpdate).toHaveBeenCalledTimes(1)
  })

  it('smoke 模式设置加载失败仍继续进入回归流程', async () => {
    const ctx = bootstrapSetup({ invoke: vi.fn(() => Promise.resolve('smoke')) })
    ctx.loadSettings.mockRejectedValueOnce(Error('设置损坏'))
    await ctx.bootstrap.boot()
    expect(ctx.help.value).toBe('error')
    expect(ctx.error.value).toBe('Error: 设置损坏')
    expect(ctx.panel.value.showTool).toHaveBeenCalledWith('logs')
    expect(ctx.runSmoke).toHaveBeenCalledTimes(1)
  })
})
