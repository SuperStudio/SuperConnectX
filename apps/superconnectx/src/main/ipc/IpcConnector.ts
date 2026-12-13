/**
 * IpcConnector - IPC 连接协调器（瘦身后）
 *
 * 职责：
 * 1. 注册所有 IPC Handler
 * 2. 根据连接类型路由到 Worker / Direct / FTP 连接器
 * 3. 不包含具体的连接逻辑
 */
import { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import logger from './IpcAppLogger'
import ProtocolLogger from '../utils/ProtocolLogger'
import SettingsStorage from '../storage/SettingsStorage'
import ConnectionStorage from '../storage/ConnectionStorage'
import ComSettingsStorage from '../storage/ComSettingsStorage'
import WorkerConnector from './connectors/WorkerConnector'
import DirectConnector from './connectors/DirectConnector'
import FtpConnector from './connectors/FtpConnector'
import ConnectionStateManager from './connectors/ConnectionStateManager'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { getAppDataDir } from '../utils/AppDir'
import IpcSerialPort from './IpcSerialPort'
import type { SessionSummary } from '../../shared/mcp/McpTypes'

export default class IpcConnector {
  private static sInstance: IpcConnector

  private stateManager: ConnectionStateManager
  private workerConnector: WorkerConnector
  private directConnector: DirectConnector
  private ftpConnector: FtpConnector

  private settingsStorage: SettingsStorage
  private connectionStorage: ConnectionStorage
  private comSettingsStorage: ComSettingsStorage
  private windows!: { mainWindow?: BrowserWindow | null }
  private _logger: ProtocolLogger | null = null
  private logSplitEnabled = true
  private logSplitSize = 20
  private readonly mcpConnections = new Map<string, any>()

  // 是否启用 Worker 模式（可通过设置切换，默认启用）
  private useWorkerMode: boolean = true

  constructor() {
    this.settingsStorage = new SettingsStorage()
    this.connectionStorage = new ConnectionStorage()
    this.comSettingsStorage = new ComSettingsStorage()

    this.stateManager = new ConnectionStateManager()
    this.workerConnector = new WorkerConnector()
    this.directConnector = new DirectConnector(this.stateManager)
    this.ftpConnector = new FtpConnector(this.stateManager)
    this.stateManager.onSessionClosed((sessionId) => {
      this.mcpConnections.delete(sessionId)
    })
  }

  static getInstance(): IpcConnector {
    if (IpcConnector.sInstance == null) {
      IpcConnector.sInstance = new IpcConnector()
    }
    return IpcConnector.sInstance
  }

  init(_logger: ProtocolLogger, winRef: { mainWindow?: BrowserWindow | null }): void {
    this.windows = winRef
    this._logger = _logger

    // 初始化子模块
    this.stateManager.init(winRef, _logger)
    this.directConnector.init(winRef, _logger)
    this.ftpConnector.init(winRef, _logger)

    // 设置 Worker 池回调（Worker 模式下的数据/日志/关闭路由）
    this.workerConnector.setCallbacks(
      (sessionId: string, displayData: string, timestamp: string, isHex: boolean) => {
        this.stateManager.sendDataToRenderer(sessionId, displayData, timestamp, isHex)
      },
      (sessionId: string, logStr: string, timestamp: string) => {
        if (!this._logger) return
        // 跟随 GUI 的日志时间戳开关：关闭时不再由日志器补时间戳。
        // Worker 模式下发送日志可能不带 timestamp，需要时在这里补本地时间。
        const showTimestamp = this.stateManager.getLogTimestamp(sessionId)
        const effectiveTimestamp = timestamp || (showTimestamp ? this._logger.getTimeStamp() : '')
        const finalLog = this.stateManager.buildLogContent(sessionId, logStr, effectiveTimestamp)
        this._logger.appendToConnLog(finalLog, sessionId, showTimestamp)
      },
      (sessionId: string) => {
        this.stateManager.cleanupOnClose(sessionId)
        // 同步清理 ftpClients（若存在）
        // FTP cleanup 由 ftpConnector 内部管理，此处通过 stateManager 统一通知即可
      }
    )

    // 设置日志分片回调
    _logger.setLogSplitCallback((connId, oldFileName, newFileName) => {
      this.windows.mainWindow?.webContents.send('on-log-split', {
        connId, oldFileName, newFileName
      })
    })

    // 根据设置更新日志配置
    this.applyLogSettings()

    // ============ 注册 IPC Handler ============
    this.registerIpcHandlers()

    logger.info(`init IpcConnector done (Worker mode: ${this.useWorkerMode})`)
  }

  /**
   * 解析日志文件名/目录模板中 %R 占位符对应的备注名。
   * 渲染层传入的 conn.remark 为快速路径；若某条建连路径漏传（通过 id 建连、
   * MCP 串口会话、MCP 保存会话等），按连接类型从持久化设置兜底读取，
   * 确保 %R 不会解析为空。串口备注的唯一权威来源是 ComSettingsStorage。
   */
  private resolveConnRemark(conn: any): string {
    if (!conn) return ''
    // 串口备注的唯一权威来源是 ComSettingsStorage：始终读取最新值，
    // 避免渲染层缓存的旧 remark 覆盖用户刚修改的备注（%R 因此失效）。
    if (conn.connectionType === 'com' && conn.comName) {
      try {
        const saved = this.comSettingsStorage.getSettings(conn.comName)?.remark
        if (saved) return saved
      } catch {
        // 读取失败时降级到连接对象携带的 remark
      }
    }
    return typeof conn.remark === 'string' ? conn.remark : ''
  }

  // ============ IPC Handler 注册 ============

  private registerIpcHandlers(): void {
    const _logger = this._logger!

    // start-connect
    ipcMain.handle('start-connect', async (_, conn: any) => {
      logger.info(`start connect: ${conn.name} (type: ${conn.connectionType})`)
      const debugConn = { ...conn }
      if (debugConn.password) debugConn.password = '***'
      logger.debug(JSON.stringify(debugConn))
      _logger.createConnLogFile(String(conn.sessionId), conn.name, this.resolveConnRemark(conn))
      this.initConnectionState(conn)
      this.mcpConnections.set(String(conn.sessionId), conn)
      const result = await this.routeStart(conn)
      this.updateSessionStateFromResult(conn.sessionId, result)
      return result
    })

    // start-connect-by-id（从存储中解密密码）
    ipcMain.handle('start-connect-by-id', async (_, { id, sessionId, extraFields }: { id: number; sessionId: string | number; extraFields?: any }) => {
      logger.info(`start connect by id: ${id}, sessionId: ${sessionId}`)
      const storedConn = this.connectionStorage.getByIdWithPassword(id)
      if (!storedConn) {
        logger.error(`connection not found for id: ${id}`)
        return { success: false, message: `连接不存在 (id: ${id})` }
      }
      // sessionId 统一为 string（ProtocolLogger 的 Map key 都是 string 类型）
      const normalizedSessionId = String(sessionId)
      const conn = { ...(extraFields || {}), ...storedConn, sessionId: normalizedSessionId }
      if (storedConn.password) {
        conn.password = storedConn.password
      }
      // 通过 id 建连时，storedConn 通常不含 remark；按 comName 从串口设置兜底读取，
      // 保证 %R 占位符在每条建连路径都能解析出备注名。
      const effectiveRemark = this.resolveConnRemark(conn)
      conn.remark = effectiveRemark
      const debugConn = { ...conn }
      if (debugConn.password) debugConn.password = '***'
      logger.debug(`start-connect-by-id conn: ${JSON.stringify(debugConn)}`)
      _logger.createConnLogFile(normalizedSessionId, conn.name, effectiveRemark)
      this.initConnectionState(conn)
      this.mcpConnections.set(normalizedSessionId, conn)
      const result = await this.routeStart(conn)
      this.updateSessionStateFromResult(normalizedSessionId, result)
      return result
    })

    // send-data（options.raw=true 时原样发送，用于终端模式下的按键字节与控制字符）
    ipcMain.handle(
      'send-data',
      async (_, { conn, command, options }: { conn: any; command: string; options?: { raw?: boolean; source?: 'hex' | 'text' } }) => {
        return this.routeSend(conn, command, options)
      }
    )

    // resize-terminal：将渲染层终端的可视行列同步给远端 PTY
    ipcMain.handle(
      'resize-terminal',
      async (_, { conn, rows, cols }: { conn: any; rows: number; cols: number }) => {
        return this.routeResize(conn, rows, cols)
      }
    )

    // upload-file
    ipcMain.handle('upload-file', async (_, { conn, localFilePath, remoteFileName }: { conn: any; localFilePath: string; remoteFileName: string }) => {
      if (conn.connectionType !== 'ftp') {
        return { success: false, message: 'File upload only supported for FTP connections' }
      }
      return this.ftpConnector.uploadFile(conn, localFilePath, remoteFileName)
    })

    // stop-connect
    ipcMain.handle('stop-connect', async (_, conn: any) => {
      const result = await this.routeStop(conn)
      this.mcpConnections.delete(String(conn?.sessionId))
      return result
    })

    // update-connect
    ipcMain.handle('update-connect', async (_, { conn, config }: { conn: any; config: any }) => {
      const connLabel = conn.comName || conn.host || conn.name || conn.sessionId
      logger.info(`update connect config: ${connLabel}, sessionId: ${conn.sessionId}`)

      if (config.receiveHex !== undefined) {
        const isHex = config.receiveHex === true || config.receiveHex === 'true'
        this.stateManager.setReceiveHex(conn.sessionId, isHex)
        return this.routeUpdate(conn, { receiveHex: isHex })
      }

      if (config.logTimestamp !== undefined) {
        const showTimestamp = config.logTimestamp === true || config.logTimestamp === 'true'
        this.stateManager.setLogTimestamp(conn.sessionId, showTimestamp)
        logger.info(`update logTimestamp: ${showTimestamp} for sessionId: ${conn.sessionId}`)
        if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
          return this.workerConnector.updateConnectionConfig(conn, { logTimestamp: showTimestamp })
        }
        return { success: true, message: 'Updated successfully' }
      }

      return this.routeUpdate(conn, config)
    })

    // 日志相关 IPC
    ipcMain.handle('open-connect-log', async (_, sessionId: string, mode: 'folder' | 'file' = 'folder') => {
      logger.info(`open log (mode=${mode}): ${sessionId}`)
      if (sessionId) {
        return await _logger.openConnLog(sessionId, mode)
      }
      return await _logger.openLogDir()
    })

    ipcMain.handle('get-log-file-path', async (_, sessionId: string) => {
      return await _logger.getLogFilePath(sessionId)
    })

    ipcMain.handle('copy-log-file', async (_event, { sessionId, destPath, hours }: { sessionId: string; destPath: string; hours?: number }) => {
      // 通过事件发送进度
      const sendProgress = (percent: number) => {
        if (this.windows.mainWindow && !this.windows.mainWindow.isDestroyed()) {
          this.windows.mainWindow.webContents.send('copy-log-progress', { sessionId, percent })
        }
      }
      return await _logger.copyLogFile(sessionId, destPath, sendProgress, { hours })
    })

    ipcMain.handle('rotate-log-file', async (_, sessionId: string) => {
      return await _logger.rotateLogFile(sessionId)
    })

    ipcMain.handle('write-to-log', async (_, { sessionId, content }: { sessionId: string; content: string }) => {
      const showTimestamp = this.stateManager.getLogTimestamp(String(sessionId))
      _logger.appendToConnLog(content, sessionId, showTimestamp)
      return { success: true }
    })

    // 手动清理日志
    ipcMain.handle('cleanup-logs', async () => {
      return _logger.manualCleanup()
    })

    // Worker 模式开关
    ipcMain.handle('get-worker-pool-status', async () => {
      return this.workerConnector.getStatus()
    })

    ipcMain.handle('set-worker-mode', async (_, enabled: boolean) => {
      this.useWorkerMode = enabled
      logger.info(`Worker mode ${enabled ? 'enabled' : 'disabled'}`)
      return { success: true }
    })
  }

  // ============ 路由方法 ============

  private routeStart(conn: any): Promise<object> | object {
    if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
      return this.workerConnector.startConnection(conn)
    }
    if (conn.connectionType === 'ftp') {
      return this.ftpConnector.startConnection(conn, this.workerConnector.buildConnectInfo(conn))
    }
    return this.directConnector.startConnection(conn, this.workerConnector.buildConnectInfo(conn))
  }

  private routeSend(conn: any, command: string, options?: { raw?: boolean; source?: 'hex' | 'text' }): Promise<object> | object {
    if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
      return this.workerConnector.sendData(conn, command, options)
    }
    if (conn.connectionType === 'ftp') {
      return this.ftpConnector.sendData(conn, command)
    }
    return this.directConnector.sendData(conn, command, options)
  }

  /** 终端尺寸同步路由：与建连/发送走同一套 worker / direct 分派规则 */
  private routeResize(conn: any, rows: number, cols: number): Promise<object> | object {
    if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
      return this.workerConnector.resizeTerminal(conn, rows, cols)
    }
    if (conn.connectionType === 'ftp') {
      return { success: true, message: 'Resize not supported for FTP' }
    }
    return this.directConnector.resizeTerminal(conn, rows, cols)
  }

  private routeStop(conn: any): Promise<object> | object {
    // 手动断开时标记该连接下次重连会创建新的日志文件，同时保留旧日志记录，
    // 保证断开后仍可通过"打开日志所在文件夹/打开日志文件"访问日志。
    // 自动重连（连接失败自动重试）不经过 stop-connect，不会触发此处，因此日志文件会被复用，避免 0KB 空文件堆积
    if (conn?.sessionId != null) {
      this._logger?.markConnLogRotate(String(conn.sessionId))
    }
    if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
      return this.workerConnector.stopConnection(conn)
    }
    if (conn.connectionType === 'ftp') {
      return this.ftpConnector.stopConnection(conn)
    }
    return this.directConnector.stopConnection(conn)
  }

  private routeUpdate(conn: any, config: any): Promise<object> | object {
    if (this.workerConnector.shouldUseWorker(conn, this.useWorkerMode)) {
      return this.workerConnector.updateConnectionConfig(conn, config)
    }
    if (conn.connectionType === 'ftp') {
      return this.ftpConnector.updateConnectionConfig(conn, config)
    }
    return this.directConnector.updateConnectionConfig(conn, config)
  }

  // ============ 状态初始化 ============

  private initConnectionState(conn: any): void {
    const sessionId = conn.sessionId
    const receiveHex = conn.receiveHex === true || conn.receiveHex === 'true'
    this.stateManager.setReceiveHex(sessionId, receiveHex)
    const logTimestamp = conn.logTimestamp !== undefined
      ? (conn.logTimestamp === true || conn.logTimestamp === 'true')
      : true
    this.stateManager.setLogTimestamp(sessionId, logTimestamp)
    this.stateManager.setConnectionType(sessionId, conn.connectionType)
    this.stateManager.setSessionInfo({
      sessionId: String(sessionId),
      connectionType: String(conn.connectionType || 'unknown'),
      name: typeof conn.name === 'string' ? conn.name : undefined,
      endpoint: this.connectionEndpoint(conn),
      owner: conn.owner === 'ai' ? 'ai' : 'user',
      state: 'connecting'
    })
    if (conn.connectionType === 'ftp' && conn.ftpMode) {
      this.stateManager.setFtpMode(sessionId, conn.ftpMode)
    }
  }


  private connectionEndpoint(conn: any): string | undefined {
    if (typeof conn.comName === 'string' && conn.comName.length > 0) return conn.comName
    if (typeof conn.host === 'string' && conn.host.length > 0) {
      return conn.port ? `${conn.host}:${conn.port}` : conn.host
    }
    return undefined
  }

  private updateSessionStateFromResult(sessionId: string, result: object): void {
    const success = (result as { success?: boolean } | undefined)?.success
    if (success !== false) this.stateManager.updateSessionState(String(sessionId), 'connected')
  }

  /** Read-only bridge for MCP and other in-process adapters. */
  listMcpSessions(): SessionSummary[] {
    return this.stateManager.listSessions()
  }

  hasMcpSession(sessionId: string): boolean {
    return this.stateManager.hasSession(String(sessionId))
  }

  onMcpSessionClosed(listener: (sessionId: string) => void): () => void {
    return this.stateManager.onSessionClosed(listener)
  }

  getMcpReceiveCursor(sessionId: string): number {
    return this.stateManager.getReceiveCursor(String(sessionId))
  }

  readMcpSession(sessionId: string, maxLines = 500): { sessionId: string; lines: string[]; truncated: boolean } {
    return this.stateManager.readSession(sessionId, maxLines)
  }

  readMcpSessionSince(
    sessionId: string,
    afterCursor: number,
    maxLines = 500
  ): { sessionId: string; lines: string[]; truncated: boolean; cursor: number } {
    return this.stateManager.readSessionSince(sessionId, afterCursor, maxLines)
  }

  async getMcpLogFilePath(sessionId: string): Promise<{ success: boolean; filePath?: string; message?: string }> {
    if (!this._logger) return { success: false, message: 'Protocol logger is not initialized' }
    return this._logger.getLogFilePath(sessionId)
  }

  async sendMcpSession(
    sessionId: string,
    command: string,
    options?: {
      raw?: boolean
      source?: 'hex' | 'text'
      displayCommand?: string
      byteLength?: number
      isHex?: boolean
    }
  ): Promise<object> {
    const id = String(sessionId)
    const conn = this.mcpConnections.get(id)
    if (!conn || !this.stateManager.listSessions().some((session) => session.sessionId === id)) {
      this.mcpConnections.delete(id)
      return { success: false, message: `Session not found: ${sessionId}` }
    }
    const sendOptions =
      options?.raw !== undefined || options?.source !== undefined
        ? { raw: options.raw, source: options.source }
        : undefined
    const result = await this.routeSend(conn, command, sendOptions)
    if ((result as { success?: boolean } | undefined)?.success !== false) {
      const wc = this.windows?.mainWindow?.webContents
      if (wc && !wc.isDestroyed()) {
        const now = new Date()
        const timestamp =
          this._logger?.getTimeStamp() ||
          `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`
        wc.send('on-mcp-tx', {
          sessionId: id,
          displayCommand: options?.displayCommand ?? command,
          byteLength: options?.byteLength ?? Buffer.byteLength(command, 'utf8'),
          timestamp,
          isHex: Boolean(options?.isHex)
        })
      }
    }
    return result
  }

  async stopMcpSession(sessionId: string): Promise<object> {
    const id = String(sessionId)
    const conn = this.mcpConnections.get(id)
    if (!conn) return { success: false, message: `Session not found: ${sessionId}` }
    const result = await this.routeStop(conn)
    this.mcpConnections.delete(id)
    // Telnet/SSH 主动断开前会移除 close 监听，这里补齐 stateManager 清理与 GUI 断开事件同步
    if (this.stateManager.hasSession(id)) {
      this.stateManager.cleanupOnClose(id)
    }
    return result
  }

  async uploadMcpSessionFile(sessionId: string, localFilePath: string, remoteFileName: string): Promise<object> {
    const conn = this.mcpConnections.get(String(sessionId))
    if (!conn) return { success: false, message: `Session not found: ${sessionId}` }
    if (conn.connectionType !== 'ftp') return { success: false, message: 'File upload only supported for FTP sessions' }
    return this.ftpConnector.uploadFile(conn, localFilePath, remoteFileName)
  }

  async startMcpSerialSession(
    port: string,
    baudRate?: number,
    ownerId = 'mcp',
    options?: { receiveHex?: boolean }
  ): Promise<object> {
    const available = await IpcSerialPort.getInstance().listSerialPorts(false) as Array<{ path?: string }>
    const trimmedPort = port.trim()
    const isWindowsCom = process.platform === 'win32' || /^com\d+$/i.test(trimmedPort)
    const matched = available.find((item) =>
      isWindowsCom
        ? item.path?.toUpperCase() === trimmedPort.toUpperCase()
        : item.path === trimmedPort
    )
    if (!matched?.path) return { success: false, message: `Serial port is not available: ${port}` }
    const resolvedPort = matched.path
    const saved = this.comSettingsStorage.getSettings(resolvedPort)
    const effectiveBaudRate = baudRate ?? saved?.baudRate ?? 115200
    if (!Number.isInteger(effectiveBaudRate) || effectiveBaudRate < 1 || effectiveBaudRate > 4_000_000) {
      return { success: false, message: 'Invalid baud rate' }
    }
    const effectiveEncoding = saved?.encoding || 'utf8'
    const effectiveReceiveHex =
      options?.receiveHex !== undefined ? options.receiveHex : saved?.hexDisplayMode === true
    const effectiveTerminalMode =
      !effectiveReceiveHex &&
      saved?.terminalMode === true &&
      effectiveEncoding !== 'utf16le' &&
      effectiveEncoding !== 'utf16be'
    const effectiveLogTimestamp = saved?.showTimestamp !== undefined ? saved.showTimestamp : true
    const effectiveRemark = saved?.remark || ''

    const sessionId = `mcp-${randomUUID()}`
    const conn = {
      sessionId,
      owner: 'ai',
      ownerId,
      name: resolvedPort,
      remark: effectiveRemark,
      connectionType: 'com',
      comName: resolvedPort,
      baudRate: effectiveBaudRate,
      dataBits: saved?.dataBits ?? 8,
      stopBits: saved?.stopBits ?? 1,
      parity: saved?.parity ?? 'none',
      encoding: effectiveEncoding,
      readTimeout: saved?.readTimeout ?? 0,
      writeTimeout: saved?.writeTimeout ?? 0,
      ...(saved?.packetTimeout !== undefined ? { packetTimeout: saved.packetTimeout } : {}),
      flowControl: saved?.flowControl ?? 'none',
      ...(saved?.dtr !== undefined ? { dtr: saved.dtr } : {}),
      ...(saved?.rts !== undefined ? { rts: saved.rts } : {}),
      receiveHex: effectiveReceiveHex,
      terminalMode: effectiveTerminalMode,
      logTimestamp: effectiveLogTimestamp
    }
    this._logger?.createConnLogFile(sessionId, resolvedPort, effectiveRemark)
    this.initConnectionState(conn)
    this.mcpConnections.set(sessionId, conn)
    const result = await this.routeStart(conn)
    const succeeded = (result as { success?: boolean } | undefined)?.success !== false
    if (!succeeded) {
      this.mcpConnections.delete(sessionId)
      this.stateManager.removeFailedSession(sessionId)
      return { ...result, sessionId }
    }
    this.updateSessionStateFromResult(sessionId, result)
    const wc = this.windows?.mainWindow?.webContents
    if (wc && !wc.isDestroyed()) {
      wc.send('on-mcp-session-started', {
        sessionId,
        connectionType: 'com',
        comName: resolvedPort,
        baudRate: effectiveBaudRate,
        name: resolvedPort,
        owner: 'ai'
      })
    }
    return { ...result, sessionId }
  }

  async startMcpSavedSession(connectionId: number, ownerId = 'mcp'): Promise<object> {
    const storedConn = this.connectionStorage.getByIdWithPassword(connectionId)
    if (!storedConn) return { success: false, message: `Connection not found: ${connectionId}` }
    const sessionId = `mcp-${randomUUID()}`
    const conn = { ...storedConn, sessionId, owner: 'ai', ownerId }
    this._logger?.createConnLogFile(sessionId, conn.name || String(connectionId), this.resolveConnRemark(conn))
    this.initConnectionState(conn)
    this.mcpConnections.set(sessionId, conn)
    const result = await this.routeStart(conn)
    const succeeded = (result as { success?: boolean } | undefined)?.success !== false
    if (!succeeded) {
      this.mcpConnections.delete(sessionId)
      this.stateManager.removeFailedSession(sessionId)
      return { ...result, sessionId }
    }
    this.updateSessionStateFromResult(sessionId, result)
    return { ...result, sessionId }
  }

  // ============ 日志设置应用 ============

  private applyLogSettings(): void {
    const _logger = this._logger!
    const settings = this.settingsStorage.getSettings()
    this.logSplitEnabled = settings.logSplit !== false
    this.logSplitSize = settings.logSplitSize ?? 20
    _logger.setLogSplitSize(this.logSplitEnabled ? this.logSplitSize : 0)
    _logger.setEnableLogStorage(settings.enableLogStorage === true)

    if (!settings.logPath) {
      const defaultLogPath = path.join(getAppDataDir(), 'logs')
      settings.logPath = defaultLogPath
      this.settingsStorage.saveSettings({ logPath: defaultLogPath })
    }
    _logger.setLogDir(settings.logPath)

    if (settings.logFileName) {
      _logger.setLogFileName(settings.logFileName)
    }

    // 日志清理设置
    _logger.setMaxLogAgeDays(settings.maxLogAgeDays ?? 0)
    _logger.setMaxLogCount(settings.maxLogCount ?? 0)

    // 日志落盘间隔（0 = 立即写入，默认 10s）
    _logger.setBatchWriteIntervalMs(settings.logWriteInterval ?? 10 * 1000)
  }

  // ============ 对外接口 ============

  applySettings(settings: { logSplit?: boolean; logSplitSize?: number; enableLogStorage?: boolean; logPath?: string; logFileName?: string; maxLogAgeDays?: number; maxLogCount?: number; logWriteInterval?: number }): void {
    if ((settings.logSplit !== undefined || settings.logSplitSize !== undefined) && this._logger) {
      if (settings.logSplit !== undefined) this.logSplitEnabled = settings.logSplit
      if (settings.logSplitSize !== undefined) this.logSplitSize = settings.logSplitSize
      this._logger.setLogSplitSize(this.logSplitEnabled ? this.logSplitSize : 0)
    }
    if (settings.enableLogStorage !== undefined && this._logger) {
      this._logger.setEnableLogStorage(settings.enableLogStorage)
    }
    if (settings.logPath !== undefined && this._logger) {
      this._logger.setLogDir(settings.logPath)
    }
    if (settings.logFileName !== undefined && this._logger) {
      this._logger.setLogFileName(settings.logFileName)
    }
    if (settings.maxLogAgeDays !== undefined && this._logger) {
      this._logger.setMaxLogAgeDays(settings.maxLogAgeDays)
    }
    if (settings.maxLogCount !== undefined && this._logger) {
      this._logger.setMaxLogCount(settings.maxLogCount)
    }
    if (settings.logWriteInterval !== undefined && this._logger) {
      this._logger.setBatchWriteIntervalMs(settings.logWriteInterval)
    }
  }

  /**
   * 应用退出时清理所有连接
   */
  async cleanup(): Promise<void> {
    await this.ftpConnector.cleanup()
    await this.directConnector.cleanup()
    await this.workerConnector.shutdown()
  }
}
