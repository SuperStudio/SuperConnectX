/**
 * ConnectionStateManager - 连接状态管理
 *
 * 职责：
 * 1. 管理 4 个状态 Map（receiveHex, logTimestamp, connectionType, ftpMode）
 * 2. 提供统一的关闭清理方法，消除 IpcConnector 中 4 处重复代码
 */
import { BrowserWindow } from 'electron'
import ProtocolLogger from '../../utils/ProtocolLogger'
import type { SessionSummary } from '../../../shared/mcp/McpTypes'

export default class ConnectionStateManager {
  private receiveHexMap = new Map<string, boolean>()
  private logTimestampMap = new Map<string, boolean>()
  private connectionTypeMap = new Map<string, string>()
  private ftpModeMap = new Map<string, string>()
  private sessionInfoMap = new Map<string, SessionSummary>()
  private receiveBufferMap = new Map<string, Array<{ seq: number; data: string }>>()
  private receiveSeqMap = new Map<string, number>()
  private closeListeners = new Set<(sessionId: string) => void>()

  // 外部依赖（由 IpcConnector 注入）
  private windows: { mainWindow?: BrowserWindow | null } = { mainWindow: undefined }
  private logger: ProtocolLogger | null = null

  init(
    winRef: { mainWindow?: BrowserWindow | null },
    _logger: ProtocolLogger
  ): void {
    this.windows = winRef
    this.logger = _logger
  }

  // ============ Map 操作 ============

  setReceiveHex(sessionId: string, value: boolean): void {
    this.receiveHexMap.set(sessionId, value)
  }

  getReceiveHex(sessionId: string): boolean {
    return this.receiveHexMap.get(sessionId) ?? false
  }

  setLogTimestamp(sessionId: string, value: boolean): void {
    this.logTimestampMap.set(sessionId, value)
  }

  getLogTimestamp(sessionId: string): boolean {
    return this.logTimestampMap.get(sessionId) ?? true
  }

  setConnectionType(sessionId: string, value: string): void {
    this.connectionTypeMap.set(sessionId, value)
  }

  getConnectionType(sessionId: string): string | undefined {
    return this.connectionTypeMap.get(sessionId)
  }

  setSessionInfo(info: SessionSummary): void {
    this.sessionInfoMap.set(info.sessionId, { ...info })
    if (!this.receiveBufferMap.has(info.sessionId)) this.receiveBufferMap.set(info.sessionId, [])
    if (!this.receiveSeqMap.has(info.sessionId)) this.receiveSeqMap.set(info.sessionId, 0)
  }

  updateSessionState(sessionId: string, state: SessionSummary['state']): void {
    const current = this.sessionInfoMap.get(sessionId)
    if (current) this.sessionInfoMap.set(sessionId, { ...current, state })
  }

  hasSession(sessionId: string): boolean {
    return this.sessionInfoMap.has(sessionId)
  }

  onSessionClosed(listener: (sessionId: string) => void): () => void {
    this.closeListeners.add(listener)
    return () => {
      this.closeListeners.delete(listener)
    }
  }

  listSessions(): SessionSummary[] {
    return Array.from(this.sessionInfoMap.values(), (session) => ({ ...session }))
  }

  setFtpMode(sessionId: string, value: string): void {
    this.ftpModeMap.set(sessionId, value)
  }

  getFtpMode(sessionId: string): string | undefined {
    return this.ftpModeMap.get(sessionId)
  }

  isFtpServerMode(sessionId: string): boolean {
    return this.ftpModeMap.get(sessionId) === 'server'
  }

  // ============ 统一清理 ============

  /**
   * 连接关闭时的统一清理逻辑（4 处重复代码的合并）
   */
  cleanupOnClose(sessionId: string): void {
    const id = String(sessionId)
    this.logger?.flushConnLog(id)
    this.receiveHexMap.delete(id)
    this.logTimestampMap.delete(id)
    this.connectionTypeMap.delete(id)
    this.ftpModeMap.delete(id)
    this.sessionInfoMap.delete(id)
    this.receiveBufferMap.delete(id)
    this.receiveSeqMap.delete(id)

    for (const listener of this.closeListeners) {
      try {
        listener(id)
      } catch {
        // 单个监听异常不影响其余关闭清理
      }
    }

    // 通知渲染进程
    const wc = this.windows.mainWindow?.webContents
    if (wc && !wc.isDestroyed()) {
      wc.send('on-connect-close', sessionId)
    }
  }

  /**
   * 建连失败时的静默状态回收（未真正打开连接，不向渲染进程广播断开事件）
   */
  removeFailedSession(sessionId: string): void {
    const id = String(sessionId)
    this.receiveHexMap.delete(id)
    this.logTimestampMap.delete(id)
    this.connectionTypeMap.delete(id)
    this.ftpModeMap.delete(id)
    this.sessionInfoMap.delete(id)
    this.receiveBufferMap.delete(id)
    this.receiveSeqMap.delete(id)
  }

  /**
   * 构建日志内容（带时间戳控制）
   */
  buildLogContent(sessionId: string, logStr: string, timestamp: string): string {
    const showTimestamp = this.getLogTimestamp(sessionId)
    return showTimestamp && timestamp ? `[${timestamp}] ${logStr}` : logStr
  }

  /**
   * 发送数据到渲染进程
   */
  sendDataToRenderer(sessionId: string, data: string, timestamp: string, isHex: boolean): void {
    const id = String(sessionId)
    const buffer = this.receiveBufferMap.get(id) ?? []
    const nextSeq = (this.receiveSeqMap.get(id) ?? 0) + 1
    this.receiveSeqMap.set(id, nextSeq)
    buffer.push({ seq: nextSeq, data })
    if (buffer.length > 2_000) buffer.splice(0, buffer.length - 2_000)
    this.receiveBufferMap.set(id, buffer)
    const wc = this.windows.mainWindow?.webContents
    if (!wc || wc.isDestroyed()) return
    wc.send('on-recv-data', {
      connId: sessionId,
      data,
      timestamp,
      isHex
    })
  }

  getReceiveCursor(sessionId: string): number {
    return this.receiveSeqMap.get(String(sessionId)) ?? 0
  }

  readSession(sessionId: string, maxLines = 500): { sessionId: string; lines: string[]; truncated: boolean } {
    const buffer = this.receiveBufferMap.get(String(sessionId))
    if (!buffer) throw new Error(`Session not found: ${sessionId}`)
    const slice = buffer.slice(-Math.min(Math.max(maxLines, 1), 2_000))
    return { sessionId, lines: slice.map((entry) => entry.data), truncated: slice.length < buffer.length }
  }

  readSessionSince(
    sessionId: string,
    afterCursor: number,
    maxLines = 500
  ): { sessionId: string; lines: string[]; truncated: boolean; cursor: number } {
    const id = String(sessionId)
    const buffer = this.receiveBufferMap.get(id)
    if (!buffer) throw new Error(`Session not found: ${sessionId}`)
    const newer = buffer.filter((entry) => entry.seq > afterCursor)
    const limit = Math.min(Math.max(maxLines, 1), 2_000)
    const slice = newer.slice(-limit)
    const cursor = slice.length > 0 ? slice[slice.length - 1].seq : Math.max(afterCursor, this.receiveSeqMap.get(id) ?? 0)
    return { sessionId, lines: slice.map((entry) => entry.data), truncated: slice.length < newer.length, cursor }
  }

}
