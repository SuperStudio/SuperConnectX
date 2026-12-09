import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { reactive, ref } from 'vue'
import {
  sanitizeSessionTabForPersistence,
  useSessionRestore
} from '@/renderer/src/features/tabs/useSessionRestore'

const mockStorageApi = {
  getAppSettings: vi.fn().mockResolvedValue({}),
  saveAppSettings: vi.fn().mockResolvedValue({})
}

const localStorageMap = new Map<string, string>()

describe('useSessionRestore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    localStorageMap.clear()
    ;(globalThis as any).localStorage = {
      getItem: (key: string) => (localStorageMap.has(key) ? localStorageMap.get(key)! : null),
      setItem: (key: string, value: string) => localStorageMap.set(key, value),
      removeItem: (key: string) => localStorageMap.delete(key)
    }
    ;(globalThis as any).window = {
      storageApi: mockStorageApi
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sanitizeSessionTabForPersistence 剥离 externalSession/createdByMcp/password 并还原 mcp-* 串口 sessionId', () => {
    const cleaned = sanitizeSessionTabForPersistence({
      id: 'com-COM15',
      connectionType: 'com',
      comName: 'COM15',
      name: 'COM15',
      sessionId: 'mcp-1234-5678',
      password: 'secret',
      externalSession: true,
      createdByMcp: false
    })

    expect(cleaned.sessionId).toBe('COM15')
    expect(cleaned.password).toBeUndefined()
    expect(cleaned.externalSession).toBeUndefined()
    expect(cleaned.createdByMcp).toBeUndefined()
  })

  it('sanitizeSessionTabForPersistence 保留非 mcp-* 与非串口会话原有 sessionId', () => {
    const sshTab = sanitizeSessionTabForPersistence({
      id: 'ssh-1',
      connectionType: 'ssh',
      sessionId: 'ssh-1001',
      host: '10.0.0.1',
      password: 'secret'
    })
    expect(sshTab.sessionId).toBe('ssh-1001')
    expect(sshTab.password).toBeUndefined()

    const comTab = sanitizeSessionTabForPersistence({
      id: 'com-COM11',
      connectionType: 'com',
      comName: 'COM11',
      sessionId: 'COM11'
    })
    expect(comTab.sessionId).toBe('COM11')
  })

  it('保存会话快照时过滤 MCP 临时标签，并清洗被复用用户标签的运行时字段', async () => {
    const connectionTabs = ref<any[]>([
      {
        id: 'com-COM15',
        connectionType: 'com',
        comName: 'COM15',
        name: 'COM15',
        sessionId: 'mcp-reused-id',
        externalSession: true
      },
      {
        id: 'com-COM12',
        connectionType: 'com',
        comName: 'COM12',
        name: 'COM12',
        sessionId: 'mcp-ephemeral-id',
        externalSession: true,
        createdByMcp: true
      }
    ])
    const activeTabId = ref('com-COM15')
    const pinnedTabs = new Set<string>()
    const splitState = reactive({
      panels: [{ id: 'panel-0', activeTabId: 'com-COM15', tabIds: ['com-COM15', 'com-COM12'] }],
      direction: 'horizontal' as const,
      splitRatio: 0.5
    })

    const controller = useSessionRestore({
      connectionTabs,
      activeTabId,
      pinnedTabs,
      splitState,
      isConnected: () => true,
      shouldPersistTab: (tab) => !tab.createdByMcp
    })

    await controller.restore()
    controller.scheduleSave()
    await vi.advanceTimersByTimeAsync(600)

    expect(mockStorageApi.saveAppSettings).toHaveBeenCalledTimes(1)
    const savedSession = mockStorageApi.saveAppSettings.mock.calls[0][0].session
    expect(savedSession.tabs).toHaveLength(1)
    expect(savedSession.tabs[0].id).toBe('com-COM15')
    expect(savedSession.tabs[0].sessionId).toBe('COM15')
    expect(savedSession.tabs[0].externalSession).toBeUndefined()
    expect(savedSession.tabs[0].createdByMcp).toBeUndefined()
    expect(savedSession.tabs[0].wasConnected).toBe(true)
  })

  it('applyToWorkspace 恢复历史快照时自动清洗残留的 externalSession 与 mcp-* sessionId', async () => {
    mockStorageApi.getAppSettings.mockResolvedValueOnce({
      session: {
        tabs: [
          {
            id: 'com-COM15',
            connectionType: 'com',
            comName: 'COM15',
            name: 'COM15',
            sessionId: 'mcp-stale-before-restart',
            externalSession: true,
            wasConnected: true
          }
        ],
        activeTabId: 'com-COM15',
        pinnedTabIds: [],
        panels: [{ id: 'panel-0', activeTabId: 'com-COM15', tabIds: ['com-COM15'] }],
        direction: 'horizontal',
        splitRatio: 0.5
      }
    })

    const connectionTabs = ref<any[]>([])
    const activeTabId = ref('')
    const pinnedTabs = new Set<string>()
    const splitState = reactive({
      panels: [{ id: 'panel-0', activeTabId: '', tabIds: [] as string[] }],
      direction: 'horizontal' as const,
      splitRatio: 0.5
    })

    const controller = useSessionRestore({
      connectionTabs,
      activeTabId,
      pinnedTabs,
      splitState,
      isConnected: () => false
    })

    await controller.restore()
    await controller.applyToWorkspace()

    expect(connectionTabs.value).toHaveLength(1)
    expect(connectionTabs.value[0].sessionId).toBe('COM15')
    expect(connectionTabs.value[0].externalSession).toBeUndefined()
    expect(connectionTabs.value[0].wasConnected).toBe(true)
  })
})
