import { SerialPort } from 'serialport'
import BaseClient, { ILogger } from './BaseClient'
import ConnectionInfo from './ConnectionInfo'
import { BufferLineSplitter } from './BufferLineSplitter'
import * as iconv from 'iconv-lite'
import { SensitiveInputTracker } from '../utils/SensitiveInput'
import { TerminalLogNormalizer } from '../../shared/terminal/TerminalLogNormalizer'

const TERMINAL_LOG_IDLE_FLUSH_MS = 150

const DEFAULT_BAUD_RATE = 9600
const DEFAULT_DATA_BITS = 8
const DEFAULT_STOP_BITS = 1
const DEFAULT_PARITY = 'none' as const
const DEFAULT_ENCODING = 'utf8'
const READ_INTERVAL_MS = 10 // 固定10ms读取间隔
const FLUSH_TIMEOUT_MS = 100 // 空闲超时：buffer 中有数据但超过此时间无新数据到达，强制刷新
const DEFAULT_PACKET_TIMEOUT_MS = 50 // 默认分包超时：无换行数据停留超过该时长即强制输出
const MAX_PACKET_TIMEOUT_MS = 60000 // 分包超时上限，防止误填超大值导致长时间无输出
const MAX_BUFFER_BYTES = 1024 * 1024 // 无换行输出也必须有上限，避免接收缓冲区无限增长
const CLOSE_TIMEOUT_MS = 5000

interface SerialConnection {
  port: SerialPort
  buffer: Buffer
  timer: NodeJS.Timeout | null
  flushTimer: NodeJS.Timeout | null
  lastDataTime: number
  /** 未成行数据首次进入 buffer 的时间戳，0 表示当前没有待刷新数据 */
  pendingSince: number
  /** 分包超时（ms），0 表示禁用部分行停留刷新 */
  packetTimeout: number
  writeTimeout: number
  encoding: string
  flowControl: 'none' | 'hardware' | 'software'
  dtr: boolean
  rts: boolean
  onData: any
  onClose: any
  onLog: any
  receiveHex: boolean
  /** 终端模式：true 时接收链路整段解码下发（不拆行、保留 \r），与日志视图的按行分割区分 */
  terminalMode: boolean
  /** 会话 ID（serialConnections 的 key），供接收侧密码窗口使用 */
  sessionId: string
  splitter: BufferLineSplitter
}

export default class ComClient extends BaseClient {
  serialConnections = new Map<string, SerialConnection>()
  private readonly sensitiveTracker = new SensitiveInputTracker()
  private readonly terminalLogStates = new Map<string, { normalizer: TerminalLogNormalizer; timer: NodeJS.Timeout | null }>()

  constructor(logger?: ILogger) {
    super(logger)
  }

  private getTerminalLogState(sessionId: string): { normalizer: TerminalLogNormalizer; timer: NodeJS.Timeout | null } {
    let state = this.terminalLogStates.get(sessionId)
    if (!state) {
      state = { normalizer: new TerminalLogNormalizer(), timer: null }
      this.terminalLogStates.set(sessionId, state)
    }
    return state
  }

  private emitTerminalLogChunk(connection: SerialConnection, text: string, timestamp: string): void {
    const state = this.getTerminalLogState(connection.sessionId)
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    const lines = state.normalizer.push(text)
    for (const line of lines) {
      connection.onLog?.(line, timestamp)
    }
    if (state.normalizer.hasPending()) {
      state.timer = setTimeout(() => {
        state.timer = null
        const pending = state.normalizer.flush()
        if (pending !== null) {
          connection.onLog?.(pending, BufferLineSplitter.timestamp())
        }
      }, TERMINAL_LOG_IDLE_FLUSH_MS)
    }
  }

  private flushTerminalLog(sessionId: string, onLog?: any, clearState = false): void {
    const state = this.terminalLogStates.get(sessionId)
    if (!state) return
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    const pending = state.normalizer.flush()
    if (pending !== null) {
      onLog?.(pending, BufferLineSplitter.timestamp())
    }
    if (clearState) {
      this.terminalLogStates.delete(sessionId)
    }
  }

  /**
   * 通过 SerialPort.set() 显式置位 DTR/RTS 控制线。
   * serialport v13 构造函数选项不包含 dtr/rts，必须在端口打开后调用 set() 才会下发控制线状态
   * （Windows USB CDC 设备依赖 SET_CONTROL_LINE_STATE 激活通信端点）。
   */
  private applyControlSignals(port: SerialPort, dtr: boolean, rts: boolean): Promise<void> {
    if (typeof (port as any).set !== 'function') {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      port.set({ dtr, rts }, (err?: Error | null) => {
        if (err) {
          this.logger.warn(`serial port set control signals failed (dtr=${dtr}, rts=${rts}): ${err.message}`)
        }
        resolve()
      })
    })
  }

  /**
   * 校验并归一化分包超时配置：
   * - undefined / null / 非数字 / 负数 / NaN → 默认 50ms
   * - 0 → 禁用部分行停留刷新（仅按换行符/空闲刷新输出）
   * - 超过上限 → 收敛到上限
   */
  private normalizePacketTimeout(value: number | undefined | null): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return DEFAULT_PACKET_TIMEOUT_MS
    }
    return Math.min(Math.floor(value), MAX_PACKET_TIMEOUT_MS)
  }

  /**
   * 把 buffer 中"已完整可解码"的前缀立即输出，尾部残缺的多字节字符留在 buffer 中等待后续拼接。
   * 用于：无换行数据的定时刷新、缓冲区上限刷新、重开端口前抢救未显示数据。
   * @returns 刷新后仍需保留的字节
   */
  private flushCompletePrefix(connection: SerialConnection, reason: string): Buffer {
    const { buffer, splitter, onData, onLog } = connection
    if (!buffer || buffer.length === 0) return Buffer.alloc(0)

    const flushed = splitter.decodeCompletePrefix(buffer)
    connection.buffer = flushed.remainder
    if (flushed.text) {
      this.sensitiveTracker.onReceive(connection.sessionId, flushed.text)
      const timestamp = BufferLineSplitter.timestamp()
      onData?.({ data: flushed.text, timestamp })
      onLog?.(splitter.toLogLine(flushed.text), timestamp)
    }
    this.logger.info(`serial ${reason} flush: ${flushed.text.length} chars`)
    return flushed.remainder
  }

  // 处理缓冲区数据，按行分割并添加时间戳
  private processBuffer(connection: SerialConnection): void {
    try {
      const { buffer, splitter, onData, onLog } = connection
      if (!buffer || buffer.length === 0) {
        // 没有待刷新数据，重置停留计时
        connection.pendingSince = 0
        return
      }

      // 终端模式：整段解码下发（保留 \r 与空行，不拆行），日志模式：按行分割
      let data: string
      let log: string
      let count: number
      if (connection.terminalMode) {
        const flushed = splitter.decodeCompletePrefix(buffer)
        data = flushed.text
        log = flushed.text
        count = flushed.text ? 1 : 0
        connection.buffer = flushed.remainder
      } else {
        const result = splitter.split(buffer)
        data = result.data
        log = result.log
        count = result.count
        connection.buffer = result.remainder
      }

      if (count > 0) {
        this.sensitiveTracker.onReceive(connection.sessionId, data)
        const timestamp = BufferLineSplitter.timestamp()
        onData?.({ data, timestamp })
        if (connection.terminalMode) {
          this.emitTerminalLogChunk(connection, data, timestamp)
        } else {
          onLog?.(log, timestamp)
        }
      }

      const now = Date.now()

      // 部分行停留超时（分包超时）：设备持续发送不带换行符的内容时（如 \b 刷进度条、
      // 二进制帧、只有首行带换行的日志流），lastDataTime 会被不断刷新，空闲刷新永不触发，
      // 数据会一直压在 buffer 里不显示，用户会误以为死机或丢日志。
      // 这里按"停留时长"兜底，保证连续流也能在分包超时内显示；超时配 0 时禁用该行为，
      // 退回"仅按换行符/空闲刷新输出"的原始语义。
      // 终端模式下 buffer 只留不完整多字节，由 decodeCompletePrefix 处理，不做定时强制刷新
      if (!connection.terminalMode && connection.buffer.length > 0) {
        if (connection.pendingSince === 0) {
          connection.pendingSince = now
        } else if (
          connection.packetTimeout > 0 &&
          now - connection.pendingSince >= connection.packetTimeout
        ) {
          this.flushCompletePrefix(connection, 'pending')
          connection.pendingSince = connection.buffer.length > 0 ? now : 0
        }
      } else {
        connection.pendingSince = 0
      }

      // 兜底上限：即使上面的定时刷新被跳过，Buffer 也必须有界，否则随运行时间无限增长。
      if (!connection.terminalMode && connection.buffer.length > MAX_BUFFER_BYTES) {
        this.flushCompletePrefix(connection, 'buffer cap')
        connection.pendingSince = connection.buffer.length > 0 ? now : 0
      }
    } catch (err: any) {
      this.logger.error(`processBuffer error: ${err?.message || err}`)
    }
  }

  /**
   * 空闲超时检查：如果 buffer 中有未完成的数据，
   * 且距离上次收到新数据超过 FLUSH_TIMEOUT_MS，则强制刷新
   */
  private checkFlushBuffer(connection: SerialConnection): void {
    if (!connection.buffer || connection.buffer.length === 0) return
    // 终端模式下 buffer 只留不完整多字节，由 decodeCompletePrefix 处理；
    // 强制 decodeFull 会把不完整多字节解成替换字符（U+FFFD），故跳过
    if (connection.terminalMode) return
    const elapsed = Date.now() - connection.lastDataTime
    if (elapsed < FLUSH_TIMEOUT_MS) return

    const { buffer, splitter, onData, onLog } = connection
    const timestamp = BufferLineSplitter.timestamp()
    const remainingStr = splitter.decodeFull(buffer)
    connection.buffer = Buffer.alloc(0)
    connection.lastDataTime = Date.now()
    connection.pendingSince = 0

    this.sensitiveTracker.onReceive(connection.sessionId, remainingStr)
    this.logger.info(`serial idle flush: ${buffer.length} bytes after ${elapsed}ms idle`)
    onData?.({ data: remainingStr, timestamp })
    onLog?.(splitter.toLogLine(remainingStr), timestamp)
  }

  async start(info: ConnectionInfo, onData: any, onClose: any, onLog: any): Promise<object> {
    const comName = info.comName
    const baudRate = info.baudRate || DEFAULT_BAUD_RATE
    const dataBits = info.dataBits || DEFAULT_DATA_BITS
    const stopBits = info.stopBits || DEFAULT_STOP_BITS
    const parity = info.parity || DEFAULT_PARITY
    const encoding = (typeof info.encoding === 'string' && info.encoding.length > 0) ? info.encoding : DEFAULT_ENCODING
    const readTimeout = info.readTimeout || 0
    const writeTimeout = info.writeTimeout || 0
    const packetTimeout = this.normalizePacketTimeout(info.packetTimeout)
    const sessionId = info.sessionId

    if (!comName) {
      return { success: false, message: 'COM port name cannot be empty' }
    }

    try {
      this.logger.info(`start to connect serial port: ${comName} @ ${baudRate} (session: ${sessionId})`)
      this.logger.debug(`dataBits: ${dataBits}, stopBits: ${stopBits}, parity: ${parity}, encoding: ${encoding}, readTimeout: ${readTimeout}`)

      // 获取流控制配置
      const flowControl = info.flowControl || 'none'
      const rtscts = flowControl === 'hardware'
      const dsrdtr = flowControl === 'hardware'
      const xon = flowControl === 'software'
      const xoff = flowControl === 'software'
      const rtsInitial = info.rts !== undefined ? info.rts : true
      const dtrInitial = info.dtr !== undefined ? info.dtr : true

      const port = new SerialPort({
        path: comName,
        baudRate: baudRate,
        dataBits: dataBits,
        stopBits: stopBits,
        parity: parity,
        autoOpen: false,
        rtscts: rtscts,
        dsrdtr: dsrdtr,
        xon: xon,
        xoff: xoff,
        rts: rtsInitial,
        dtr: dtrInitial,
        timeout: readTimeout
      })

      return new Promise((resolve, reject) => {
        port.once('open', () => {
          this.logger.info(`serial port opened successfully`)

          const connection: SerialConnection = {
            port,
            buffer: Buffer.alloc(0),
            timer: null,
            flushTimer: null,
            lastDataTime: Date.now(),
            pendingSince: 0,
            packetTimeout: packetTimeout,
            writeTimeout: writeTimeout,
            encoding: encoding,
            flowControl: flowControl,
            dtr: dtrInitial,
            rts: rtsInitial,
            onData: onData,
            onClose: onClose,
            onLog: onLog,
            receiveHex: info.receiveHex === true,
            terminalMode: info.terminalMode === true,
            sessionId: sessionId,
            splitter: new BufferLineSplitter(encoding, info.receiveHex === true)
          }
          this.serialConnections.set(sessionId, connection)

          // 收集原始 Buffer 数据到缓冲区（不在 data 事件中 toString，避免多字节字符被分割）
          port.on('data', (data: Buffer) => {
            try {
              connection.buffer = Buffer.concat([connection.buffer, data])
              connection.lastDataTime = Date.now()
            } catch (err: any) {
              this.logger.error(`serial data concat error: ${err?.message || err}`)
            }
          })

          // 使用固定间隔处理数据
          connection.timer = setInterval(() => {
            this.processBuffer(connection)
          }, READ_INTERVAL_MS)

          // 空闲超时刷新：如果 buffer 中有数据但长时间无新数据，强制刷新剩余数据
          connection.flushTimer = setInterval(() => {
            this.checkFlushBuffer(connection)
          }, FLUSH_TIMEOUT_MS)

          port.on('close', () => {
            this.logger.info(`serial port closed: ${comName}`)
            if (connection.timer) {
              clearInterval(connection.timer)
              connection.timer = null
            }
            if (connection.flushTimer) {
              clearInterval(connection.flushTimer)
              connection.flushTimer = null
            }
            // 关闭前输出缓冲区中剩余的数据
            if (connection.buffer && connection.buffer.length > 0) {
              const timestamp = BufferLineSplitter.timestamp()
              const remainingStr = connection.splitter.decodeFull(connection.buffer)
              this.sensitiveTracker.onReceive(connection.sessionId, remainingStr)
              connection.onData?.({ data: remainingStr, timestamp })
              if (connection.terminalMode) {
                this.emitTerminalLogChunk(connection, remainingStr, timestamp)
              } else {
                connection.onLog?.(connection.splitter.toLogLine(remainingStr), timestamp)
              }
              connection.buffer = Buffer.alloc(0)
            }
            this.flushTerminalLog(sessionId, connection.onLog, true)
            this.serialConnections.delete(sessionId)
            this.sensitiveTracker.clear(sessionId)
            connection.onClose?.()
          })

          port.on('error', (err: Error) => {
            this.logger.error(`serial port error: ${err.message}`)
          })

          void this.applyControlSignals(port, dtrInitial, rtsInitial).finally(() => {
            resolve({ success: true, message: 'Connected successfully', connId: sessionId })
          })
        })

        port.once('error', (err: Error) => {
          this.logger.error(`serial port open failed: ${err.message}`)
          reject(this.wrapOpenError(err, comName))
        })

        port.open((err: Error | null) => {
          if (err) {
            this.logger.error(`serial port open error: ${err.message}`)
            reject(this.wrapOpenError(err, comName))
          }
        })
      })
    } catch (error) {
      this.logger.error('serial connect failed', { comName, baudRate, sessionId, error })
      return {
        success: false,
        message: error instanceof Error ? error.message : '连接失败',
        // 错误码透传给渲染进程（如 Linux EACCES），用于展示「修复权限」入口
        code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined
      }
    }
  }

  private wrapOpenError(error: Error, comName: string): Error {
    if (process.platform === 'linux' && /EACCES|permission denied|权限不够/i.test(error.message)) {
      const wrapped = new Error(`没有访问 ${comName} 的权限。请重新插拔设备；若问题仍存在，请注销并重新登录后重试。`)
      ;(wrapped as NodeJS.ErrnoException).code = 'EACCES'
      return wrapped
    }
    return error.message ? error : new Error('打开串口失败')
  }

  async send(connId: string, command: string, onComplete: any, options?: { raw?: boolean; source?: 'hex' | 'text' }): Promise<object> {
    const connection = this.serialConnections.get(connId)
    if (!connection) {
      return { success: false, message: 'Connection does not exist' }
    }

    try {
      // HEX 载荷（source='hex'）是二进制字符串，日志转 hex；其余走智能脱敏（密码窗口/凭据特征）
      const isHexPayload = options?.source === 'hex'
      const logCommand = isHexPayload
        ? Array.from({ length: command.length }, (_, i) => command.charCodeAt(i).toString(16).padStart(2, '0')).join(' ').toUpperCase()
        : this.sensitiveTracker.maskForLog(connId, command, options?.raw === true)
      // 日志时间戳由主线程按 GUI 开关统一添加/省略，这里不再写死（旧实现带 UTC 时间，易误解）
      const dataStr = `SEND >>>>>>>>>> ${logCommand}`

      // 检测是否为 HEX 模式发送的二进制数据（包含 0x80-0xFF 范围的字节）
      // 这类数据不能经过 UTF-8 等文本编码，必须作为原始字节直接写入串口

      // Node.js 原生 Buffer 编码集有限（utf8/ascii/latin1 等），不支持 gb2312/gbk/gb18030/big5 等
      // 对于非原生编码，使用 iconv-lite 先将字符串转为 Buffer 再写入串口
      const encoding = connection.encoding || DEFAULT_ENCODING
      const nativeEncodings = new Set(['ascii', 'utf8', 'utf-8', 'utf16le', 'ucs2', 'ucs-2', 'base64', 'base64url', 'latin1', 'binary', 'hex'])

      return new Promise((resolve) => {
        let writeData: Buffer | string
        let writeEncoding: BufferEncoding | undefined
        if (isHexPayload) {
          // HEX 载荷：直接构造 Buffer，逐字节写入，完全绕过字符编码层
          const buf = Buffer.alloc(command.length)
          for (let i = 0; i < command.length; i++) {
            buf[i] = command.charCodeAt(i) & 0xff
          }
          writeData = buf
          writeEncoding = undefined // Buffer 模式不需要 encoding 参数
        } else if (nativeEncodings.has(encoding)) {
          writeData = command
          writeEncoding = encoding as BufferEncoding
        } else {
          try {
            writeData = iconv.encode(command, encoding)
            writeEncoding = undefined // Buffer 模式下不需要 encoding 参数
          } catch (encodeErr: any) {
            this.logger.error(`iconv encode failed for ${encoding}: ${encodeErr?.message || encodeErr}`)
            resolve({ success: false, message: `编码转换失败 (${encoding}): ${encodeErr?.message || encodeErr}` })
            return
          }
        }

        connection.port.write(writeData, writeEncoding, (err: Error | null | undefined) => {
          if (err) {
            this.logger.error(`serial write error: ${err.message}`)
            resolve({ success: false, message: err.message })
            return
          }
          onComplete?.(dataStr)
          this.logger.info(`send command: ${logCommand}`)
          resolve({ success: true })
        })
      })
    } catch (error) {
      this.logger.error('serial send failed', { connId, command: this.sensitiveTracker.maskForLog(connId, command, options?.raw === true), error })
      return {
        success: false,
        message: error instanceof Error ? error.message : '发送命令失败'
      }
    }
  }

  async disconnect(connId: string): Promise<object> {
    const connection = this.serialConnections.get(connId)
    if (connection) {
      this.logger.info(`disconnect serial port: ${connection.port.path}`)

      // 停止定时器
      if (connection.timer) {
        clearInterval(connection.timer)
        connection.timer = null
      }
      if (connection.flushTimer) {
        clearInterval(connection.flushTimer)
        connection.flushTimer = null
      }

      // 断开前刷新缓冲区中剩余的数据
      if (connection.buffer && connection.buffer.length > 0) {
        const timestamp = BufferLineSplitter.timestamp()
        const remainingStr = connection.splitter.decodeFull(connection.buffer)
        connection.onData?.({ data: remainingStr, timestamp })
        if (connection.terminalMode) {
          this.emitTerminalLogChunk(connection, remainingStr, timestamp)
        } else {
          connection.onLog?.(connection.splitter.toLogLine(remainingStr), timestamp)
        }
        connection.buffer = Buffer.alloc(0)
      }
      this.flushTerminalLog(connId, connection.onLog, true)

      // 先屏蔽主动关闭期间的上层回调；保留底层 close 监听器，
      // 以便超时后晚到的关闭事件仍能清理连接状态。
      const savedOnClose = connection.onClose
      connection.onClose = undefined

      const closeError = await new Promise<Error | null>((resolve) => {
        let settled = false
        const finish = (error: Error | null) => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          resolve(error)
        }
        const timeout = setTimeout(
          () => finish(new Error(`Timed out closing serial port after ${CLOSE_TIMEOUT_MS}ms`)),
          CLOSE_TIMEOUT_MS
        )
        if (!connection.port.isOpen) {
          finish(null)
          return
        }
        connection.port.close((err: Error | null) => finish(err))
      })

      if (closeError) {
        connection.onClose = savedOnClose
        this.logger.error(`serial port close error: ${closeError.message}`)
        return { success: false, message: closeError.message }
      }

      this.serialConnections.delete(connId)
      this.sensitiveTracker.clear(connId)
      // close 回调完成后锁和文件描述符才真正释放，此时再通知上层。
      savedOnClose?.()
    } else {
      this.logger.warn('not find connId for disconnect', { connId })
    }
    return { success: true }
  }

  async updateConfig(connId: string, config: {
    baudRate?: number
    dataBits?: number
    stopBits?: number
    parity?: string
    encoding?: string
    readTimeout?: number
    writeTimeout?: number
    packetTimeout?: number
    rts?: boolean
    dtr?: boolean
    flowControl?: 'none' | 'hardware' | 'software'
    receiveHex?: boolean
    terminalMode?: boolean
  }): Promise<object> {

    // 分包超时只影响缓冲刷新节奏，与端口硬件参数无关，
    // 单独更新时直接改写，避免不必要的重开端口（重开会复位设备）
    if (config.packetTimeout !== undefined) {
      const connection = this.serialConnections.get(connId)
      if (connection) {
        connection.packetTimeout = this.normalizePacketTimeout(config.packetTimeout)
        this.logger.info(`update serial packetTimeout: ${connection.packetTimeout}, sessionId: ${connId}`)
        return { success: true, message: 'Updated successfully' }
      }
      return { success: false, message: 'Connection does not exist' }
    }

    // 动态更新 receiveHex 参数
    if (config.receiveHex !== undefined) {
      const connection = this.serialConnections.get(connId)
      if (connection) {
        connection.receiveHex = config.receiveHex
        connection.splitter.updateReceiveHex(config.receiveHex)
        this.logger.info(`update serial receiveHex: ${config.receiveHex}, sessionId: ${connId}`)
        return { success: true, message: 'Updated successfully' }
      }
      return { success: false, message: 'Connection does not exist' }
    }

    // 动态更新终端模式（接收链路整段解码 / 按行分割的切换，不重开端口）
    if (config.terminalMode !== undefined) {
      const connection = this.serialConnections.get(connId)
      if (connection) {
        const nextMode = config.terminalMode === true
        if (connection.terminalMode && !nextMode) {
          this.flushTerminalLog(connId, connection.onLog, true)
        }
        connection.terminalMode = nextMode
        this.logger.info(`update serial terminalMode: ${connection.terminalMode}, sessionId: ${connId}`)
        return { success: true, message: 'Updated successfully' }
      }
      return { success: false, message: 'Connection does not exist' }
    }

    // 仅更新 DTR/RTS 控制线时直接通过 port.set() 热生效，不重开端口
    const hasReopenParam =
      config.baudRate !== undefined ||
      config.dataBits !== undefined ||
      config.stopBits !== undefined ||
      config.parity !== undefined ||
      config.encoding !== undefined ||
      config.readTimeout !== undefined ||
      config.writeTimeout !== undefined ||
      config.flowControl !== undefined

    if (!hasReopenParam && (config.dtr !== undefined || config.rts !== undefined)) {
      const connection = this.serialConnections.get(connId)
      if (!connection) {
        return { success: false, message: 'Connection does not exist' }
      }
      if (config.dtr !== undefined) connection.dtr = config.dtr
      if (config.rts !== undefined) connection.rts = config.rts
      await this.applyControlSignals(connection.port, connection.dtr, connection.rts)
      this.logger.info(`update serial control signals: dtr=${connection.dtr}, rts=${connection.rts}, sessionId: ${connId}`)
      return { success: true, message: 'Updated successfully' }
    }

    const connection = this.serialConnections.get(connId)
    if (!connection) {
      return { success: false, message: 'Connection does not exist' }
    }

    const port = connection.port
    const comName = port.path

    // 更新配置
    const newBaudRate = config.baudRate || DEFAULT_BAUD_RATE
    const newDataBits = config.dataBits || DEFAULT_DATA_BITS
    const newStopBits = config.stopBits || DEFAULT_STOP_BITS
    const newParity = config.parity || DEFAULT_PARITY
    const newEncoding = config.encoding || connection.encoding || DEFAULT_ENCODING
    const newFlowControl = config.flowControl || connection.flowControl || 'none'
    const newRts = config.rts !== undefined ? config.rts : connection.rts
    const newDtr = config.dtr !== undefined ? config.dtr : connection.dtr

    this.logger.info(`update serial config: ${comName} @ ${newBaudRate}, dataBits: ${newDataBits}, stopBits: ${newStopBits}, parity: ${newParity}, encoding: ${newEncoding}, flowControl: ${newFlowControl}, rts: ${newRts}, dtr: ${newDtr}`)

    return new Promise((resolve) => {
      // 保存回调
      const savedOnData = connection.onData
      const savedOnClose = connection.onClose

      // 停止定时器
      if (connection.timer) {
        clearInterval(connection.timer)
        connection.timer = null
      }

      // 移除原来的事件监听器，避免触发 onClose
      port.removeAllListeners('close')
      port.removeAllListeners('error')
      port.removeAllListeners('data')

      // 关闭当前端口
      port.close((err: Error | null) => {
        if (err) {
          this.logger.error(`close port error: ${err.message}`)
        }

        // 重新打开新配置的端口
        const newPort = new SerialPort({
          path: comName,
          baudRate: newBaudRate,
          dataBits: newDataBits,
          stopBits: newStopBits,
          parity: newParity,
          autoOpen: false,
          rtscts: newFlowControl === 'hardware',
          dsrdtr: newFlowControl === 'hardware',
          xon: newFlowControl === 'software',
          xoff: newFlowControl === 'software',
          rts: newRts,
          dtr: newDtr
        })

        newPort.once('open', () => {
          this.logger.info(`serial port reopened successfully with new config`)

          // 重开端口前先把旧缓冲区中未显示的数据抢救输出，残缺字节衔接到新连接，
          // 避免改波特率/编码时静默丢弃已接收但未成行的数据
          const carried = this.flushCompletePrefix(connection, 'config update')

          // 更新连接信息
          const newConnection: SerialConnection = {
            port: newPort,
            buffer: carried,
            timer: null,
            flushTimer: null,
            lastDataTime: Date.now(),
            pendingSince: 0,
            packetTimeout:
              config.packetTimeout !== undefined
                ? this.normalizePacketTimeout(config.packetTimeout)
                : connection.packetTimeout,
            writeTimeout: config.writeTimeout ?? connection.writeTimeout,
            encoding: newEncoding,
            flowControl: newFlowControl,
            dtr: newDtr,
            rts: newRts,
            onData: savedOnData,
            onClose: savedOnClose,
            onLog: connection.onLog,
            receiveHex: connection.receiveHex,
            terminalMode: connection.terminalMode,
            sessionId: connection.sessionId,
            splitter: new BufferLineSplitter(newEncoding, connection.receiveHex)
          }
          this.serialConnections.set(connId, newConnection)

          // 收集数据到缓冲区（Buffer 累积，避免多字节字符被分割）
          newPort.on('data', (data: Buffer) => {
            try {
              newConnection.buffer = Buffer.concat([newConnection.buffer, data])
              newConnection.lastDataTime = Date.now()
            } catch (err: any) {
              this.logger.error(`serial data concat error: ${err?.message || err}`)
            }
          })

          // 重新启动数据收集定时器
          newConnection.timer = setInterval(() => {
            this.processBuffer(newConnection)
          }, READ_INTERVAL_MS)

          // 空闲超时刷新
          newConnection.flushTimer = setInterval(() => {
            this.checkFlushBuffer(newConnection)
          }, FLUSH_TIMEOUT_MS)

          newPort.on('close', () => {
            this.logger.info(`serial port closed after update: ${comName}`)
            if (newConnection.timer) {
              clearInterval(newConnection.timer)
              newConnection.timer = null
            }
            if (newConnection.flushTimer) {
              clearInterval(newConnection.flushTimer)
              newConnection.flushTimer = null
            }
            this.serialConnections.delete(connId)
            this.sensitiveTracker.clear(connId)
          })

          newPort.on('error', (err: Error) => {
            this.logger.error(`serial port error after update: ${err.message}`)
          })

          void this.applyControlSignals(newPort, newDtr, newRts).finally(() => {
            resolve({ success: true, message: 'Configuration updated successfully' })
          })
        })

        newPort.once('error', (err: Error) => {
          this.logger.error(`reopen port error: ${err.message}`)
          // 尝试恢复原来的连接
          this.reopenPort(connId, connection)
          resolve({ success: false, message: err.message || '更新配置失败' })
        })

        newPort.open((err: Error | null) => {
          if (err) {
            this.logger.error(`open port error: ${err.message}`)
            this.reopenPort(connId, connection)
            resolve({ success: false, message: err.message || '打开串口失败' })
          }
        })
      })
    })
  }

  private reopenPort(connId: string, oldConnection: SerialConnection): void {
    const port = oldConnection.port
    const comName = port.path
    const baudRate = port.baudRate
    const encoding = oldConnection.encoding || DEFAULT_ENCODING

    const recoveryPort = new SerialPort({
      path: comName,
      baudRate: baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      autoOpen: false,
      rtscts: oldConnection.flowControl === 'hardware',
      dsrdtr: oldConnection.flowControl === 'hardware',
      xon: oldConnection.flowControl === 'software',
      xoff: oldConnection.flowControl === 'software'
    })

    recoveryPort.open((err: Error | null) => {
      if (!err) {
        // 恢复前先把旧缓冲区中未显示的数据抢救输出，残缺字节衔接到新连接
        const carried = this.flushCompletePrefix(oldConnection, 'reopen')

        const newConnection: SerialConnection = {
          port: recoveryPort,
          buffer: carried,
          timer: null,
          flushTimer: null,
          lastDataTime: Date.now(),
          pendingSince: 0,
          packetTimeout: oldConnection.packetTimeout,
          writeTimeout: oldConnection.writeTimeout,
          encoding: encoding,
          flowControl: oldConnection.flowControl,
          dtr: oldConnection.dtr,
          rts: oldConnection.rts,
          onData: oldConnection.onData,
          onClose: oldConnection.onClose,
          onLog: oldConnection.onLog,
          receiveHex: oldConnection.receiveHex,
          terminalMode: oldConnection.terminalMode,
          sessionId: oldConnection.sessionId,
          splitter: new BufferLineSplitter(encoding, oldConnection.receiveHex)
        }
        this.serialConnections.set(connId, newConnection)
        void this.applyControlSignals(recoveryPort, oldConnection.dtr, oldConnection.rts)

        // 收集数据到缓冲区（Buffer 累积，避免多字节字符被分割）
        recoveryPort.on('data', (data: Buffer) => {
          try {
            newConnection.buffer = Buffer.concat([newConnection.buffer, data])
            newConnection.lastDataTime = Date.now()
          } catch (err: any) {
            this.logger.error(`serial data concat error: ${err?.message || err}`)
          }
        })

        newConnection.timer = setInterval(() => {
          this.processBuffer(newConnection)
        }, READ_INTERVAL_MS)

        // 空闲超时刷新
        newConnection.flushTimer = setInterval(() => {
          this.checkFlushBuffer(newConnection)
        }, FLUSH_TIMEOUT_MS)

        recoveryPort.on('close', () => {
          if (newConnection.timer) {
            clearInterval(newConnection.timer)
            newConnection.timer = null
          }
          if (newConnection.flushTimer) {
            clearInterval(newConnection.flushTimer)
            newConnection.flushTimer = null
          }
          this.serialConnections.delete(connId)
          this.sensitiveTracker.clear(connId)
        })

        this.logger.info(`serial port recovered: ${comName} @ ${baudRate}`)
      } else {
        this.logger.error(`cannot recover serial port: ${err.message}`)
      }
    })
  }

  setReceiveHex(connId: string, receiveHex: boolean): void {
    const connection = this.serialConnections.get(connId)
    if (connection) {
      connection.receiveHex = receiveHex
      connection.splitter.updateReceiveHex(receiveHex)
      this.logger.info(`setReceiveHex: ${receiveHex} for sessionId: ${connId}`)
    }
  }
}
