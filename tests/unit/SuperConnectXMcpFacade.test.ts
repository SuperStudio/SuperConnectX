import { beforeEach, describe, expect, it, vi } from 'vitest'
import SuperConnectXMcpFacade, {
  decodeMcpCommand,
  normalizeComPortName
} from '../../apps/superconnectx/src/main/mcp/SuperConnectXMcpFacade'

vi.mock('../../apps/superconnectx/src/main/ipc/IpcSerialPort', () => ({
  default: { getInstance: () => ({ listSerialPorts: vi.fn(async () => [{ path: 'COM3' }]) }) }
}))

const stopMcpSession = vi.fn(async () => ({ success: true }))
const startMcpSerialSession = vi.fn(async () => ({ success: true, sessionId: 'mcp-new' }))
const sendMcpSession = vi.fn(async () => ({ success: true }))

let mockSessions = [
  { sessionId: 's1', connectionType: 'com', owner: 'user', state: 'connected', endpoint: 'COM3' },
  { sessionId: 'mcp-1', connectionType: 'com', owner: 'ai', state: 'connected', endpoint: 'COM4' }
]
let mockBuffer: Array<{ seq: number; data: string }> = []
let mockSeq = 0
const mockCloseListeners = new Set<(sessionId: string) => void>()

const pushMockLine = (data: string) => {
  mockSeq += 1
  mockBuffer.push({ seq: mockSeq, data })
}

const triggerMockClose = (sessionId: string) => {
  mockSessions = mockSessions.filter((s) => s.sessionId !== sessionId)
  for (const listener of mockCloseListeners) listener(sessionId)
}

vi.mock('../../apps/superconnectx/src/main/ipc/IpcConnector', () => ({
  default: {
    getInstance: () => ({
      listMcpSessions: () => mockSessions,
      hasMcpSession: (sessionId: string) => mockSessions.some((s) => s.sessionId === sessionId),
      onMcpSessionClosed: (listener: (sessionId: string) => void) => {
        mockCloseListeners.add(listener)
        return () => mockCloseListeners.delete(listener)
      },
      getMcpReceiveCursor: () => mockSeq,
      readMcpSession: (sessionId: string, maxLines = 500) => ({
        sessionId,
        lines: mockBuffer.slice(-maxLines).map((e) => e.data),
        truncated: false
      }),
      readMcpSessionSince: (sessionId: string, afterCursor: number, maxLines = 500) => {
        const newer = mockBuffer.filter((e) => e.seq > afterCursor)
        const slice = newer.slice(-maxLines)
        return {
          sessionId,
          lines: slice.map((e) => e.data),
          truncated: slice.length < newer.length,
          cursor: slice.length > 0 ? slice[slice.length - 1].seq : Math.max(afterCursor, mockSeq)
        }
      },
      getMcpLogFilePath: vi.fn(async () => ({ success: false, message: 'missing' })),
      sendMcpSession,
      stopMcpSession,
      startMcpSerialSession
    })
  }
}))

describe('SuperConnectXMcpFacade', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSessions = [
      { sessionId: 's1', connectionType: 'com', owner: 'user', state: 'connected', endpoint: 'COM3' },
      { sessionId: 'mcp-1', connectionType: 'com', owner: 'ai', state: 'connected', endpoint: 'COM4' }
    ]
    mockBuffer = []
    mockSeq = 0
    mockCloseListeners.clear()
  })

  it('reads current serial ports and sessions through existing host services', async () => {
    const facade = new SuperConnectXMcpFacade()
    await expect(facade.listSerialPorts()).resolves.toEqual([{ path: 'COM3' }])
    await expect(facade.listSessions()).resolves.toEqual([
      { sessionId: 's1', connectionType: 'com', owner: 'user', state: 'connected', endpoint: 'COM3' },
      { sessionId: 'mcp-1', connectionType: 'com', owner: 'ai', state: 'connected', endpoint: 'COM4' }
    ])
  })

  it('returns a bounded missing-log error', async () => {
    const facade = new SuperConnectXMcpFacade()
    await expect(facade.readLogTail('missing')).rejects.toThrow('missing')
  })

  it('allows stopping both user-owned and ai-owned sessions, clears leases, and normalizes Windows COM ports', async () => {
    const facade = new SuperConnectXMcpFacade()
    await facade.acquireWriteLease('s1', 'agent-a', 30_000)

    await expect(facade.startSessionPort('com3')).rejects.toThrow('already in use')
    expect(startMcpSerialSession).not.toHaveBeenCalled()

    await expect(facade.stopSession('s1')).resolves.toEqual({ success: true })
    expect(stopMcpSession).toHaveBeenCalledWith('s1')
    expect(() => facade.assertWriteLease('s1', 'agent-a')).toThrow('Write lease required')

    await expect(facade.stopSession('mcp-1')).resolves.toEqual({ success: true })
    expect(stopMcpSession).toHaveBeenCalledWith('mcp-1')

    await expect(facade.startSessionPort('com9', 115200, 'agent-a', { receiveHex: true })).resolves.toEqual({
      success: true,
      sessionId: 'mcp-new'
    })
    expect(startMcpSerialSession).toHaveBeenCalledWith('COM9', 115200, 'agent-a', { receiveHex: true })
  })

  it('decodes hex and base64 payloads and rejects malformed binary inputs', async () => {
    expect(normalizeComPortName(' com12 ')).toBe('COM12')
    expect(normalizeComPortName('/dev/ttyUSB0')).toBe('/dev/ttyUSB0')

    const hexDecoded = decodeMcpCommand('01 03 00 ff', 'hex')
    expect(hexDecoded.raw).toBe(true)
    expect(hexDecoded.source).toBe('hex')
    expect(hexDecoded.byteLength).toBe(4)
    expect(hexDecoded.displayCommand).toBe('01 03 00 FF')
    expect(Buffer.from(hexDecoded.payload, 'latin1')).toEqual(Buffer.from([0x01, 0x03, 0x00, 0xff]))

    const b64Decoded = decodeMcpCommand('AQMA/w==', 'base64')
    expect(b64Decoded.raw).toBe(true)
    expect(b64Decoded.source).toBe('hex')
    expect(b64Decoded.byteLength).toBe(4)
    expect(b64Decoded.displayCommand).toBe('01 03 00 FF')
    expect(Buffer.from(b64Decoded.payload, 'latin1')).toEqual(Buffer.from([0x01, 0x03, 0x00, 0xff]))

    expect(() => decodeMcpCommand('01 0', 'hex')).toThrow('Invalid hex')
    expect(() => decodeMcpCommand('not!base64', 'base64')).toThrow('Invalid base64')

    const facade = new SuperConnectXMcpFacade()
    await facade.sendSession('s1', 'AA 55', { encoding: 'hex' })
    expect(sendMcpSession).toHaveBeenCalledWith('s1', Buffer.from([0xaa, 0x55]).toString('latin1'), {
      raw: true,
      source: 'hex',
      displayCommand: 'AA 55',
      byteLength: 2,
      isHex: true
    })
  })

  it('sendSessionAndWait matches only new lines after send cursor and aborts when session closes', async () => {
    const facade = new SuperConnectXMcpFacade()
    pushMockLine('OLD OK')

    sendMcpSession.mockImplementationOnce(async () => {
      setTimeout(() => pushMockLine('NEW OK'), 20)
      return { success: true }
    })
    const matched = (await facade.sendSessionAndWait('s1', 'AT', {
      type: 'literal',
      pattern: 'OK',
      timeoutMs: 500
    })) as { success: boolean; matchedLine?: string; response?: string[] }
    expect(matched.success).toBe(true)
    expect(matched.matchedLine).toBe('NEW OK')

    sendMcpSession.mockImplementationOnce(async () => {
      setTimeout(() => triggerMockClose('s1'), 20)
      return { success: true }
    })
    const aborted = (await facade.sendSessionAndWait('s1', 'AT', {
      type: 'literal',
      pattern: 'NEVER',
      timeoutMs: 5_000
    })) as { success: boolean; closed?: boolean }
    expect(aborted.success).toBe(false)
    expect(aborted.closed).toBe(true)
  })

  it('serializes concurrent sends per session in FIFO order and clears all leases on clearAllLeases', async () => {
    const facade = new SuperConnectXMcpFacade()
    await facade.acquireWriteLease('s1', 'owner-1', 30_000)
    await facade.acquireWriteLease('mcp-1', 'owner-2', 30_000)
    facade.clearAllLeases()
    expect(() => facade.assertWriteLease('s1', 'owner-1')).toThrow('Write lease required')
    expect(() => facade.assertWriteLease('mcp-1', 'owner-2')).toThrow('Write lease required')

    const order: string[] = []
    sendMcpSession.mockImplementationOnce(async (_sid: string, cmd: string) => {
      await new Promise((resolve) => setTimeout(resolve, 40))
      order.push(cmd)
      return { success: true }
    })
    sendMcpSession.mockImplementationOnce(async (_sid: string, cmd: string) => {
      order.push(cmd)
      return { success: true }
    })

    await Promise.all([facade.sendSession('s1', 'FIRST'), facade.sendSession('s1', 'SECOND')])
    expect(order).toEqual(['FIRST', 'SECOND'])
  })
})
