/**
 * IpcMain 测试
 * 测试主窗口生命周期管理和 IPC handler 注册
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockAppHandlers, mockConnectorCleanup, mockBrowserWindows, mockDialogHandlers } = vi.hoisted(() => ({
  mockAppHandlers: new Map<string, Function>(),
  mockConnectorCleanup: vi.fn((): Promise<void> => Promise.resolve()),
  mockBrowserWindows: [] as any[],
  mockDialogHandlers: new Map<string, Function>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    setActivationPolicy: vi.fn(),
    getName: vi.fn(() => 'SuperConnectX'),
    getVersion: vi.fn(() => '1.0.0'),
    getAppPath: vi.fn(() => '/mock/app'),
    getPath: vi.fn((key: string) => {
      if (key === 'userData') return '/mock/userData'
      if (key === 'exe') return '/mock/app/superconnectx.exe'
      return '/mock'
    }),
    setPath: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    whenReady: vi.fn(() => Promise.resolve()),
    on: vi.fn((event: string, handler: Function) => mockAppHandlers.set(event, handler)),
    quit: vi.fn()
  },
  BrowserWindow: class {
    static getFocusedWindow() { return null }
    static getAllWindows() { return [] }
    constructor(options: object) {
      const events = new Map<string, Function>()
      Object.assign(this, {
        options,
        events,
        loadFile: vi.fn(),
        loadURL: vi.fn(),
        hide: vi.fn(),
        on: vi.fn((event: string, handler: Function) => events.set(event, handler)),
        isMaximized: vi.fn(() => false),
        isDestroyed: vi.fn(() => false),
        webContents: {
          on: vi.fn(),
          setWindowOpenHandler: vi.fn(),
          send: vi.fn()
        }
      })
      mockBrowserWindows.push(this)
    }
  },
  shell: { openExternal: vi.fn() },
  ipcMain: {
    handle(channel: string, handler: Function) {
      mockDialogHandlers.set(channel, handler)
    },
    on: vi.fn()
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ filePath: null }))
  },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  }
}))

vi.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: vi.fn() },
  optimizer: { watchWindowShortcuts: vi.fn() },
  is: { dev: true }
}))

vi.mock('@/main/ipc/IpcAppLogger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

vi.mock('@/main/ipc/IpcTray', () => ({
  default: { getInstance() { return { createTray: vi.fn(), destroyTray: vi.fn(), hideToTray: vi.fn() } } }
}))

vi.mock('@/main/ipc/IpcConnector', () => ({
  default: { getInstance() { return { init: vi.fn(), cleanup: mockConnectorCleanup, applySettings: vi.fn() } } }
}))

vi.mock('@/main/storage/SettingsStorage', () => ({
  default: class {
    getSettings() { return { minimizeToTray: false, autoBackup: false, backupInterval: 0, preventSleep: false } }
  }
}))

vi.mock('@/main/utils/BackupManager', () => ({
  default: { getInstance() { return { performBackup: vi.fn(), getBackupList: vi.fn(() => []) } } }
}))

vi.mock('@/main/updater/AppUpdater', () => ({
  default: {
    getInstance() {
      return { checkForUpdates: vi.fn(), startDownload: vi.fn(), quitAndInstall: vi.fn(), cancelDownload: vi.fn(), cachedUpdateInfo: null }
    }
  }
}))

vi.mock('@/main/utils/PrintAppInfo', () => ({ printAppInfo: vi.fn() }))

vi.mock('fs', () => ({
  default: {
    readFileSync: vi.fn(() => JSON.stringify({
      name: 'superconnectx', version: '1.0.0',
      devDependencies: { electron: '^38.1.2' },
      dependencies: { vue: '^3.5.21' }
    })),
    existsSync: vi.fn(() => false),
    mkdirSync: vi.fn()
  }
}))

import IpcMain, { getWindowCloseAction, getWindowFrameOptions } from '@/main/ipc/IpcMain'

describe('IpcMain', () => {
  let ipcMainInst: IpcMain

  beforeEach(() => {
    ;(IpcMain as any).sInstance = null
    ipcMainInst = IpcMain.getInstance()
    mockAppHandlers.clear()
    mockConnectorCleanup.mockClear()
    mockDialogHandlers.clear()
    mockBrowserWindows.length = 0
  })

  describe('getInstance', () => {
    it('should return same instance', () => {
      expect(IpcMain.getInstance()).toBe(IpcMain.getInstance())
    })
  })

  describe('window frame options', () => {
    it('uses native traffic lights only on macOS', () => {
      expect(getWindowFrameOptions('darwin')).toEqual({
        frame: true,
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 12, y: 9 }
      })
      expect(getWindowFrameOptions('win32')).toEqual({ frame: false, titleBarStyle: 'hidden' })
      expect(getWindowFrameOptions('linux')).toEqual({ frame: false, titleBarStyle: 'hidden' })
    })
  })

  it('隔离测试窗口从创建时就不可见且不接受焦点，常规启动不受影响', async () => {
    try {
      vi.stubEnv('SCX_BACKGROUND_TEST', '1')
      vi.stubEnv('SCX_USER_DATA_DIR', '/mock/test-profile')
      ipcMainInst.init({ flush: vi.fn() }, {})
      await Promise.resolve()
      expect(mockBrowserWindows[0].options).toMatchObject({ show: false, focusable: false, skipTaskbar: true })
      if (process.platform === 'darwin') {
        const { app } = await import('electron')
        expect(app.setActivationPolicy).toHaveBeenCalledWith('accessory')
      }
      vi.stubEnv('SCX_BACKGROUND_TEST', '0')
      ipcMainInst.init({ flush: vi.fn() }, {})
      await Promise.resolve()
      expect(mockBrowserWindows[1].options.show).not.toBe(false)
      expect(mockBrowserWindows[1].options.focusable).not.toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('window close action', () => {
    it('keeps Windows/Linux behavior and quits macOS when tray mode is disabled', () => {
      expect(getWindowCloseAction('darwin', false)).toBe('quit')
      expect(getWindowCloseAction('darwin', true)).toBe('hide')
      expect(getWindowCloseAction('win32', false)).toBe('close')
      expect(getWindowCloseAction('linux', false)).toBe('close')
    })
  })

  describe('quit cleanup', () => {
    it('prevents the first quit until connection cleanup completes', async () => {
      let finishCleanup: (() => void) | undefined
      mockConnectorCleanup.mockImplementationOnce(() => new Promise<void>((resolve) => {
        finishCleanup = resolve
      }))
      const flush = vi.fn()
      ipcMainInst.init({ flush }, {})
      const preventDefault = vi.fn()

      const quitPromise = mockAppHandlers.get('before-quit')!({ preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      // 第二次退出请求不能越过仍未完成的连接清理。
      await mockAppHandlers.get('before-quit')!({ preventDefault })
      expect(preventDefault).toHaveBeenCalledTimes(2)
      expect(mockConnectorCleanup).toHaveBeenCalledOnce()
      expect(flush).not.toHaveBeenCalled()

      finishCleanup?.()
      await quitPromise
      expect(flush).toHaveBeenCalledOnce()
      const { app } = await import('electron')
      expect(app.quit).toHaveBeenCalled()
    })
  })

  describe('getVersionInfo', () => {
    it('should return version info with all fields', () => {
      const info = ipcMainInst.getVersionInfo()
      expect(info).toHaveProperty('appVersion')
      expect(info).toHaveProperty('electronVersion')
      expect(info).toHaveProperty('electronVersionFromPackage')
      expect(info).toHaveProperty('vueVersion')
      expect(info).toHaveProperty('nodeVersion')
      expect(info).toHaveProperty('chromeVersion')
      expect(info).toHaveProperty('appName')
    })

    it('should return app name', () => {
      expect(ipcMainInst.getVersionInfo().appName).toBe('SuperConnectX')
    })

    it('should return correct package versions', () => {
      const info = ipcMainInst.getVersionInfo()
      expect(info.electronVersionFromPackage).toBe('38.1.2')
      expect(info.vueVersion).toBe('3.5.21')
    })
  })

  describe('init() - dialog handlers', () => {
    it('should register dialog handlers', () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      expect(mockDialogHandlers.has('open-file-dialog')).toBe(true)
      expect(mockDialogHandlers.has('save-file-dialog')).toBe(true)
      expect(mockDialogHandlers.has('open-directory-dialog')).toBe(true)
    })

    it('should return empty filePaths when no focused window', async () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      const result = await mockDialogHandlers.get('open-file-dialog')!({}, { title: 'test' })
      expect(result).toEqual({ filePaths: [] })
    })
  })

  describe('init() - update handlers', () => {
    it('should register update handlers', () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      expect(mockDialogHandlers.has('check-for-updates')).toBe(true)
      expect(mockDialogHandlers.has('start-download')).toBe(true)
      expect(mockDialogHandlers.has('quit-and-install')).toBe(true)
      expect(mockDialogHandlers.has('cancel-download')).toBe(true)
      expect(mockDialogHandlers.has('get-cached-update-info')).toBe(true)
    })

    it('should call checkForUpdates without error', async () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      await expect(mockDialogHandlers.get('check-for-updates')!()).resolves.toBeUndefined()
    })
  })

  describe('window maximized state notifications', () => {
    it('uses typed IPC and de-duplicates unchanged resize state', async () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      await vi.waitFor(() => expect(mockBrowserWindows).toHaveLength(1))
      const window = mockBrowserWindows[0]

      window.events.get('resize')!()
      window.events.get('resize')!()

      expect(window.webContents.send).toHaveBeenCalledTimes(1)
      expect(window.webContents.send).toHaveBeenCalledWith('window-maximized-changed', false)

      window.isMaximized.mockReturnValue(true)
      window.events.get('maximize')!()
      expect(window.webContents.send).toHaveBeenLastCalledWith('window-maximized-changed', true)
    })

    it('does not send after the window is destroyed', async () => {
      ipcMainInst.init({ flush: vi.fn() }, {})
      await vi.waitFor(() => expect(mockBrowserWindows).toHaveLength(1))
      const window = mockBrowserWindows[0]
      window.isDestroyed.mockReturnValue(true)

      window.events.get('resize')!()

      expect(window.webContents.send).not.toHaveBeenCalled()
    })
  })
})
