import fs from 'fs/promises'
import path from 'path'
import IpcConnector from '../ipc/IpcConnector'
import IpcSerialPort from '../ipc/IpcSerialPort'
import type { McpFacade, McpSendEncoding, LogTailResult, SerialPortInfo, SessionSummary } from '../../shared/mcp/McpTypes'
import type { McpTemplateRegistry } from './McpTemplateRegistry'
import McpWriteLeaseManager from './McpWriteLeaseManager'
import {
  analyzeLogLines,
  applyLineEnding,
  compareLogLines,
  findLogAnomalies,
  redactSensitiveText,
  searchLogLines,
  summarizeLogLines
} from '@superx/mcp/log-analysis'
import type { DeviceTemplate } from '@superx/mcp/types'

const DEFAULT_MAX_BYTES = 64 * 1024
const DEFAULT_MAX_LINES = 500

export function normalizeComPortName(port: string): string {
  const trimmed = port.trim()
  return /^com\d+$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed
}

export interface DecodedMcpCommand {
  payload: string
  raw?: boolean
  source?: 'hex' | 'text'
  displayCommand: string
  byteLength: number
  isHex: boolean
}

export function decodeMcpCommand(command: string, encoding: McpSendEncoding = 'utf8'): DecodedMcpCommand {
  if (encoding === 'utf8') {
    return {
      payload: command,
      displayCommand: command,
      byteLength: Buffer.byteLength(command, 'utf8'),
      isHex: false
    }
  }

  if (encoding === 'hex') {
    const cleaned = command.replace(/\s+/g, '')
    if (!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
      throw new Error('Invalid hex payload: expected even-length hexadecimal characters')
    }
    const buf = Buffer.from(cleaned, 'hex')
    const displayCommand = cleaned.toUpperCase().match(/.{2}/g)?.join(' ') ?? ''
    return {
      payload: buf.toString('latin1'),
      raw: true,
      source: 'hex',
      displayCommand,
      byteLength: buf.length,
      isHex: true
    }
  }

  if (encoding === 'base64') {
    const cleaned = command.replace(/\s+/g, '')
    if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
      throw new Error('Invalid base64 payload')
    }
    const buf = Buffer.from(cleaned, 'base64')
    const displayCommand = Array.from(buf, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')
    return {
      payload: buf.toString('latin1'),
      raw: true,
      source: 'hex',
      displayCommand,
      byteLength: buf.length,
      isHex: true
    }
  }

  throw new Error(`Unsupported encoding: ${String(encoding)}`)
}

export default class SuperConnectXMcpFacade implements McpFacade {
  private readonly leases = new McpWriteLeaseManager()
  private readonly sendQueues = new Map<string, Promise<unknown>>()
  private readonly waitAborters = new Map<string, Set<() => void>>()
  private closeListenerBound = false

  constructor(private readonly templates?: McpTemplateRegistry) {
    this.ensureCloseListenerBound()
  }

  private ensureCloseListenerBound(): void {
    if (this.closeListenerBound) return
    const connector = IpcConnector.getInstance() as Partial<IpcConnector>
    if (typeof connector.onMcpSessionClosed === 'function') {
      connector.onMcpSessionClosed((sessionId) => {
        this.handleSessionClosed(sessionId)
      })
      this.closeListenerBound = true
    }
  }

  private handleSessionClosed(sessionId: string): void {
    const id = String(sessionId)
    this.leases.clear(id)
    const aborters = this.waitAborters.get(id)
    if (aborters) {
      for (const abort of aborters) abort()
      this.waitAborters.delete(id)
    }
  }

  private enqueueSessionOp<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const id = String(sessionId)
    const previous = this.sendQueues.get(id) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(task)
    const tail = next.then(
      () => undefined,
      () => undefined
    )
    this.sendQueues.set(id, tail)
    void tail.finally(() => {
      if (this.sendQueues.get(id) === tail) {
        this.sendQueues.delete(id)
      }
    })
    return next
  }

  private waitWithAbort(sessionId: string, ms: number): { promise: Promise<'timeout' | 'aborted'>; cancel: () => void } {
    const id = String(sessionId)
    let timer: ReturnType<typeof setTimeout> | null = null
    let settled = false
    let onAbort: (() => void) | null = null
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (onAbort) {
        const set = this.waitAborters.get(id)
        set?.delete(onAbort)
        if (set && set.size === 0) this.waitAborters.delete(id)
        onAbort = null
      }
    }
    const promise = new Promise<'timeout' | 'aborted'>((resolve) => {
      onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve('aborted')
      }
      const set = this.waitAborters.get(id) ?? new Set<() => void>()
      set.add(onAbort)
      this.waitAborters.set(id, set)
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        resolve('timeout')
      }, ms)
    })
    return { promise, cancel: cleanup }
  }

  async listSerialPorts(): Promise<SerialPortInfo[]> {
    return (await IpcSerialPort.getInstance().listSerialPorts(false)) as SerialPortInfo[]
  }

  async listSessions(): Promise<SessionSummary[]> {
    return IpcConnector.getInstance().listMcpSessions()
  }

  async readSession(sessionId: string, options: { maxLines?: number } = {}) {
    return IpcConnector.getInstance().readMcpSession(sessionId, options.maxLines)
  }

  async readLogTail(
    sessionId: string,
    options: { maxBytes?: number; maxLines?: number } = {}
  ): Promise<LogTailResult> {
    const maxBytes = Math.min(Math.max(options.maxBytes ?? DEFAULT_MAX_BYTES, 1), 1024 * 1024)
    const maxLines = Math.min(Math.max(options.maxLines ?? DEFAULT_MAX_LINES, 1), 10_000)
    const pathResult = await IpcConnector.getInstance().getMcpLogFilePath(sessionId)
    if (!pathResult.success || !pathResult.filePath) {
      throw new Error(pathResult.message || 'Log file not found')
    }

    const filePath = path.resolve(pathResult.filePath)
    const stat = await fs.stat(filePath)
    const start = Math.max(0, stat.size - maxBytes)
    const handle = await fs.open(filePath, 'r')
    try {
      const buffer = Buffer.alloc(stat.size - start)
      await handle.read(buffer, 0, buffer.length, start)
      const text = buffer.toString('utf8')
      const lines = text.split(/\r?\n/).filter((line) => line.length > 0)
      const limitedLines = lines.slice(-maxLines).map(redactSensitiveText)
      return {
        sessionId,
        lines: limitedLines,
        truncated: start > 0 || limitedLines.length < lines.length,
        nextOffset: stat.size
      }
    } finally {
      await handle.close()
    }
  }

  async searchLogs(sessionId: string, query: string, options: { maxBytes?: number; maxMatches?: number } = {}) {
    const tail = await this.readLogTail(sessionId, {
      maxBytes: options.maxBytes ?? 1024 * 1024,
      maxLines: 10_000
    })
    return searchLogLines(sessionId, tail.lines, query, {
      truncated: tail.truncated,
      maxMatches: options.maxMatches
    })
  }

  async analyzeLog(sessionId: string, templateId: string, options: { maxBytes?: number } = {}) {
    const template = this.templates?.get(templateId) as DeviceTemplate | undefined
    if (!template) throw new Error(`Template not found: ${templateId}`)
    const tail = await this.readLogTail(sessionId, {
      maxBytes: options.maxBytes ?? 1024 * 1024,
      maxLines: 10_000
    })
    return analyzeLogLines(sessionId, templateId, tail.lines, template, tail.truncated)
  }

  async summarizeLog(sessionId: string, options: { maxBytes?: number } = {}) {
    const tail = await this.readLogTail(sessionId, {
      maxBytes: options.maxBytes ?? 1024 * 1024,
      maxLines: 10_000
    })
    return summarizeLogLines(sessionId, tail.lines, tail.truncated)
  }

  async findLogAnomalies(sessionId: string, options: { maxBytes?: number } = {}) {
    const tail = await this.readLogTail(sessionId, {
      maxBytes: options.maxBytes ?? 1024 * 1024,
      maxLines: 10_000
    })
    return findLogAnomalies(sessionId, tail.lines, tail.truncated)
  }

  async compareLogs(leftSessionId: string, rightSessionId: string, options: { maxBytes?: number } = {}) {
    const [left, right] = await Promise.all([
      this.readLogTail(leftSessionId, { maxBytes: options.maxBytes ?? 512 * 1024, maxLines: 10_000 }),
      this.readLogTail(rightSessionId, { maxBytes: options.maxBytes ?? 512 * 1024, maxLines: 10_000 })
    ])
    return compareLogLines(
      leftSessionId,
      rightSessionId,
      left.lines,
      right.lines,
      left.truncated || right.truncated
    )
  }

  async listTemplates() {
    return this.templates?.list() ?? []
  }

  async getTemplate(id: string) {
    return this.templates?.get(id)
  }

  async sendSession(sessionId: string, command: string, options?: { encoding?: McpSendEncoding }) {
    this.ensureCloseListenerBound()
    const decoded = decodeMcpCommand(command, options?.encoding ?? 'utf8')
    return this.enqueueSessionOp(sessionId, async () => {
      return IpcConnector.getInstance().sendMcpSession(sessionId, decoded.payload, {
        raw: decoded.raw,
        source: decoded.source,
        displayCommand: decoded.displayCommand,
        byteLength: decoded.byteLength,
        isHex: decoded.isHex
      })
    })
  }

  async sendSessionAndWait(
    sessionId: string,
    command: string,
    wait: { type: 'literal' | 'regex'; pattern: string; timeoutMs: number },
    options?: { encoding?: McpSendEncoding }
  ) {
    this.ensureCloseListenerBound()
    const decoded = decodeMcpCommand(command, options?.encoding ?? 'utf8')
    const matcher = wait.type === 'regex' ? new RegExp(wait.pattern) : null

    return this.enqueueSessionOp(sessionId, async () => {
      const connector = IpcConnector.getInstance() as Partial<IpcConnector> & IpcConnector
      const hasCursorApi =
        typeof connector.getMcpReceiveCursor === 'function' &&
        typeof connector.readMcpSessionSince === 'function'
      const startCursor = hasCursorApi ? connector.getMcpReceiveCursor(sessionId) : 0

      const started = await connector.sendMcpSession(sessionId, decoded.payload, {
        raw: decoded.raw,
        source: decoded.source,
        displayCommand: decoded.displayCommand,
        byteLength: decoded.byteLength,
        isHex: decoded.isHex
      })
      if ((started as { success?: boolean })?.success === false) return started

      const deadline = Date.now() + Math.min(Math.max(wait.timeoutMs, 1), 120_000)
      let latestLines: string[] = []

      while (Date.now() <= deadline) {
        if (typeof connector.hasMcpSession === 'function' && !connector.hasMcpSession(sessionId)) {
          return {
            success: false,
            closed: true,
            message: `Session closed while waiting: ${sessionId}`,
            response: latestLines
          }
        }

        let result: { lines: string[] }
        try {
          result = hasCursorApi
            ? connector.readMcpSessionSince(sessionId, startCursor, 500)
            : await this.readSession(sessionId, { maxLines: 500 })
        } catch {
          return {
            success: false,
            closed: true,
            message: `Session closed while waiting: ${sessionId}`,
            response: latestLines
          }
        }

        latestLines = result.lines
        const index = latestLines.findIndex((line) =>
          matcher ? matcher.test(line) : line.includes(wait.pattern)
        )
        if (index >= 0) {
          return { success: true, response: latestLines.slice(index), matchedLine: latestLines[index] }
        }

        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        const waiter = this.waitWithAbort(sessionId, Math.min(50, remaining))
        const outcome = await waiter.promise
        if (outcome === 'aborted') {
          return {
            success: false,
            closed: true,
            message: `Session closed while waiting: ${sessionId}`,
            response: latestLines
          }
        }
      }

      try {
        latestLines = hasCursorApi
          ? connector.readMcpSessionSince(sessionId, startCursor, 500).lines
          : (await this.readSession(sessionId, { maxLines: 500 })).lines
      } catch {
        // 会话可能在最后一次检查前已关闭
      }

      return {
        success: false,
        timeout: true,
        response: latestLines
      }
    })
  }

  async runTemplateCommand(sessionId: string, templateId: string, commandId: string, ownerId: string) {
    const template = this.templates?.get(templateId)
    const command = template?.commands.find((item) => item.id === commandId)
    if (!command) throw new Error(`Template command not found: ${templateId}/${commandId}`)
    this.leases.assertOwner(sessionId, ownerId)
    const text = applyLineEnding(command.text, command.lineEnding)
    if (command.wait) return this.sendSessionAndWait(sessionId, text, command.wait)
    return this.sendSession(sessionId, text)
  }

  async stopSession(sessionId: string) {
    this.ensureCloseListenerBound()
    const session = (await this.listSessions()).find((item) => item.sessionId === sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    const result = await IpcConnector.getInstance().stopMcpSession(sessionId)
    this.handleSessionClosed(sessionId)
    return result
  }

  async startSessionPort(
    port: string,
    baudRate?: number,
    ownerId?: string,
    options?: { receiveHex?: boolean }
  ) {
    const normalizedPort = normalizeComPortName(port)
    const existing = (await this.listSessions()).find(
      (session) =>
        session.endpoint &&
        normalizeComPortName(session.endpoint) === normalizedPort &&
        session.state !== 'closed'
    )
    if (existing) {
      throw new Error(`Port already in use by session ${existing.sessionId} (owner=${existing.owner})`)
    }
    return IpcConnector.getInstance().startMcpSerialSession(normalizedPort, baudRate, ownerId, options)
  }

  async startSavedSession(connectionId: number, ownerId?: string) {
    return IpcConnector.getInstance().startMcpSavedSession(connectionId, ownerId)
  }

  async uploadSessionFile(sessionId: string, localFilePath: string, remoteFileName: string, ownerId: string) {
    this.leases.assertOwner(sessionId, ownerId)
    return IpcConnector.getInstance().uploadMcpSessionFile(sessionId, localFilePath, remoteFileName)
  }

  async acquireWriteLease(sessionId: string, ownerId: string, ttlMs?: number) {
    this.ensureCloseListenerBound()
    if (!(await this.listSessions()).some((session) => session.sessionId === sessionId)) {
      throw new Error(`Session not found: ${sessionId}`)
    }
    return this.leases.acquire(sessionId, ownerId, ttlMs)
  }

  async releaseWriteLease(sessionId: string, ownerId: string) {
    this.leases.release(sessionId, ownerId)
  }

  assertWriteLease(sessionId: string, ownerId: string) {
    this.leases.assertOwner(sessionId, ownerId)
  }

  clearWriteLease(sessionId: string): void {
    this.leases.clear(sessionId)
  }

  clearAllLeases(): void {
    this.leases.clearAll()
  }
}
