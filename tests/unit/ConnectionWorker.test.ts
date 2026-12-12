import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MainToWorkerMessage, WorkerToMainMessage } from '@/main/pool/WorkerPool'

// 只模拟线程端口和设备。所有请求均经过真实 Worker 的消息分发、参数检查和错误处理。
const sessionId = 'test-session'
const requestId = 'req-1'
const connInfo = {
  sessionId,
  host: '127.0.0.1',
  port: 23,
  username: '',
  password: '',
  receiveHex: true
}
const messages: WorkerToMainMessage[] = []
let dispatch: (msg: MainToWorkerMessage) => Promise<void>
const loaded: string[] = []
const driver = {
  start: vi.fn(),
  send: vi.fn(),
  disconnect: vi.fn(),
  setWindowSize: vi.fn(),
  setReceiveHex: vi.fn(),
  updateConfig: vi.fn()
}
function protocol(name: string) {
  loaded.push(name)
  return {
    default: class {
      constructor() {
        Object.assign(this, driver)
      }
    }
  }
}
vi.mock('worker_threads', () => ({
  workerData: { sessionId, knownHostsDir: '/tmp' },
  parentPort: {
    on: (event: string, listener: typeof dispatch) => {
      if (event === 'message') dispatch = listener
    },
    postMessage: (msg: WorkerToMainMessage) => messages.push(msg)
  }
}))
async function request(type: MainToWorkerMessage['type'], args: Partial<MainToWorkerMessage> = {}) {
  await dispatch({ type, sessionId, requestId, ...args })
  if (type !== 'shutdown')
    expect(messages.at(-1)).toMatchObject({ type: type + '-result', sessionId, requestId })
  return messages.at(-1)
}
const start = (connectionType = 'telnet') => request('start', { connectionType, connInfo })

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.doMock('@/main/protocol/ComClient', () => protocol('com'))
  vi.doMock('@/main/protocol/TelnetClient', () => protocol('telnet'))
  vi.doMock('@/main/protocol/SshClient', () => protocol('ssh'))

  loaded.length = messages.length = 0
  driver.start.mockResolvedValue({ success: true })
  driver.send.mockResolvedValue({ success: true })
  driver.updateConfig.mockResolvedValue({ success: true })
  driver.setWindowSize.mockResolvedValue({ success: true })
  await import('@/main/workers/ConnectionWorker')
  expect(messages).toEqual([{ type: 'ready', sessionId }])
  expect(loaded).toEqual([])
})

describe('ConnectionWorker', () => {
  it.each(['telnet', 'com', 'ssh'])(
    '只加载 %s，原样发送控制字节并合并接收日志',
    async (protocol) => {
      expect(await start(protocol)).toMatchObject({ success: true, connId: sessionId })
      expect(loaded).toEqual([protocol])
      const [, data, close, log] = driver.start.mock.calls[0]
      expect(log).toBeUndefined()
      data({ data: '中', timestamp: 'ts' })
      expect(messages.at(-1)).toEqual({
        type: 'data',
        sessionId,
        displayData: '中',
        timestamp: 'ts',
        isHex: true,
        logDisplayData: true
      })
      await request('update-config', { config: { receiveHex: 'false' } })
      expect(driver.setReceiveHex).toHaveBeenCalledWith(sessionId, false)
      data({ data: 'next', timestamp: 't' })
      expect(messages.at(-1)?.isHex).toBe(false)
      await request('send', { command: '\x03', raw: true })
      expect(driver.send).toHaveBeenCalledWith(sessionId, '\x03', expect.any(Function), {
        raw: true
      })
      driver.send.mock.calls[0][2]('masked')
      expect(messages.at(-1)).toEqual({ type: 'log', sessionId, logStr: 'masked' })
      close()
      expect(messages.at(-1)).toEqual({ type: 'close', sessionId })
    }
  )
  it.each(['start', 'send', 'resize', 'update-config'] as const)(
    '拒绝缺参数的 %s',
    async (type) => {
      expect(await request(type)).toMatchObject({ success: false })
    }
  )
  it('不接受未知驱动', async () => {
    expect(await start('unknown')).toMatchObject({
      success: false,
      message: 'Unknown connection type: unknown'
    })
    expect(loaded).toEqual([])
  })
  it('无法加载协议模块时返回原请求的失败响应', async () => {
    vi.doMock('@/main/protocol/SshClient', () => {
      throw new Error('module failed')
    })
    try {
      expect(await start('ssh')).toMatchObject({ success: false, message: expect.any(String) })
    } finally {
      vi.doMock('@/main/protocol/SshClient', () => protocol('ssh'))
    }
  })
  it('重新连接先关闭旧实例，重复连接同一协议无需重复加载模块', async () => {
    await start()
    await start()
    await start('ssh')
    expect(driver.disconnect).toHaveBeenCalledTimes(2)
    expect(loaded).toEqual(['telnet', 'ssh'])
  })
  it('断开后关闭，容忍底层清理失败', async () => {
    await start()
    driver.disconnect.mockRejectedValue(new Error('closed'))
    expect(await request('stop')).toMatchObject({ success: true })
    await request('shutdown')
    expect(driver.disconnect).toHaveBeenCalledWith(sessionId)
  })
  it('透传 PTY 行列', async () => {
    await start('ssh')
    await request('resize', { rows: 32, cols: 102 })
    expect(driver.setWindowSize).toHaveBeenCalledWith(sessionId, 32, 102)
  })
  it('区分主线程时间戳配置和协议配置', async () => {
    const config = { encoding: 'gbk' }
    expect(await request('update-config', { config })).toMatchObject({ success: false })
    await start()
    await request('update-config', { config: { logTimestamp: false } })
    expect(driver.updateConfig).not.toHaveBeenCalled()
    await request('update-config', { config })
    expect(driver.updateConfig).toHaveBeenCalledWith(sessionId, config)
  })
  it.each([
    ['start', 'start', { connectionType: 'telnet', connInfo }],
    ['send', 'send', { command: 'test' }],
    ['resize', 'setWindowSize', { rows: 40, cols: 120 }],
    ['update-config', 'updateConfig', { config: { encoding: 'utf8' } }]
  ] as const)('将 %s 的异常回传给主线程', async (type, method, args) => {
    if (type !== 'start') await start()
    driver[method].mockRejectedValueOnce(new Error('disconnected'))
    expect(await request(type, args)).toMatchObject({ success: false, message: 'disconnected' })
  })
})
