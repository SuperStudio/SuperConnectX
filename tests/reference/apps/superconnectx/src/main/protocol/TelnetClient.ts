import { Telnet } from 'telnet-client'
import BaseClient, { ILogger, SendOptions } from './BaseClient'
import ConnectionInfo from './ConnectionInfo'
import { BufferLineSplitter } from './BufferLineSplitter'
import * as iconv from 'iconv-lite'
import { looksLikePasswordPrompt, maskSensitiveInput, SENSITIVE_MASK, SENSITIVE_WINDOW_MS } from '../utils/SensitiveInput'

const DEFAULT_TELNET_PORT = 23
const DEFAULT_TIMOUT_MS = 10 * 1000
const DEFAULT_TERMINAL_TYPE = 'vt100' /* cmd 中默认常用 vt100 */
const READ_INTERVAL_MS = 10 // 固定10ms读取间隔
const MAX_BUFFER_BYTES = 1024 * 1024 // 无换行输出也必须有上限，避免接收缓冲区无限增长

interface TelnetConnectionInfo {
  host: string
  port: number
  encoding: string
}

interface TelnetConnection {
  connection: Telnet
  buffer: Buffer
  timer: NodeJS.Timeout | null
  onData: any
  onClose: any
  onLog: any
  terminalMode: boolean
  splitter: BufferLineSplitter
}

export default class TelnetClient extends BaseClient {
  telnetConnections = new Map<string, Telnet>()
  connectionInfos = new Map<string, TelnetConnectionInfo>()
  telnetConnectionData = new Map<string, TelnetConnection>()
  /**
   * 敏感输入窗口：远端刚打印过密码提示时，记录窗口截止时间（sessionId -> 时间戳）。
   * 窗口内的用户输入不落明文日志（可能是交互式密码）。
   */
  private sensitiveWindowUntil = new Map<string, number>()

  /**
   * 日志/回显用的输入脱敏：命中凭据特征或处于密码输入窗口内时返回掩码。
   */
  private maskForLog(sessionId: string, command: string): string {
    const until = this.sensitiveWindowUntil.get(sessionId)
    if (until !== undefined) {
      if (Date.now() <= until) return SENSITIVE_MASK
      this.sensitiveWindowUntil.delete(sessionId)
    }
    return maskSensitiveInput(command)
  }

  constructor(logger?: ILogger) {
    super(logger)
  }

  // 处理缓冲区数据，按行分割并添加时间戳
  private processBuffer(sessionId: string): void {
    try {
      const connData = this.telnetConnectionData.get(sessionId)
      if (!connData) return

      const { buffer, splitter, onData, onLog } = connData
      if (!buffer || buffer.length === 0) return

      if (connData.terminalMode) {
        // 交互式提示符经常没有换行。只暂存残缺的多字节字符，原样保留 CR/LF 和 VT 序列。
        const { text, remainder } = splitter.decodeCompletePrefix(buffer)
        connData.buffer = remainder
        if (text) {
          if (looksLikePasswordPrompt(text)) {
            this.sensitiveWindowUntil.set(sessionId, Date.now() + SENSITIVE_WINDOW_MS)
          }
          const timestamp = BufferLineSplitter.timestamp()
          onData?.({ data: text, timestamp })
          onLog?.(text, timestamp)
        }
        return
      }

      const result = splitter.split(buffer)
      connData.buffer = result.remainder

      if (result.count > 0) {
        // 远端要求输入密码 -> 打开敏感窗口，后续输入日志只记掩码
        if (looksLikePasswordPrompt(result.log)) {
          this.sensitiveWindowUntil.set(sessionId, Date.now() + SENSITIVE_WINDOW_MS)
        }
        const timestamp = BufferLineSplitter.timestamp()
        onData?.({ data: result.data, timestamp })
        onLog?.(result.log, timestamp)
      }

      // 某些设备会持续发送不带换行符的内容（如用 \b 刷进度条）。此时 split()
      // 会一直保留 remainder，且数据永远到不了渲染进程（没有完整行），
      // 终端的显示上限清空机制无法覆盖，必须有界刷新，否则 Buffer 随运行时间无限增长。
      if (connData.buffer.length > MAX_BUFFER_BYTES) {
        const timestamp = BufferLineSplitter.timestamp()
        const flushed = splitter.decodeCompletePrefix(connData.buffer)
        connData.buffer = flushed.remainder
        if (flushed.text) {
          if (looksLikePasswordPrompt(flushed.text)) {
            this.sensitiveWindowUntil.set(sessionId, Date.now() + SENSITIVE_WINDOW_MS)
          }
          onData?.({ data: flushed.text, timestamp })
          onLog?.(flushed.text, timestamp)
        }
      }
    } catch (err: any) {
      this.logger.error(`processBuffer error: ${err?.message || err}`)
    }
  }

  async start(info: ConnectionInfo, onData: any, onClose: any, onLog: any): Promise<object> {
    const host = info.host
    const port = info.port
    const sessionId = info.sessionId
    const connection = new Telnet()
    try {
      const params = {
        host: host,
        port: port || DEFAULT_TELNET_PORT,
        timeout: DEFAULT_TIMOUT_MS,
        negotiationMandatory: false, // 禁用强制协议协商（很多服务器不支持）
        echoLines: 0, // 禁用回声（避免重复输出）
        terminalType: DEFAULT_TERMINAL_TYPE,
        stripShellPrompt: false // 不剥离shell提示符（避免干扰连接）
      }

      this.logger.info(`start to connect: ${host}:${port} (session: ${sessionId})`)
      this.logger.debug(JSON.stringify(params))

      await connection.connect(params)
      this.telnetConnections.set(sessionId, connection)
      const encoding = info.encoding || 'utf8'
      this.connectionInfos.set(sessionId, { host, port: port || DEFAULT_TELNET_PORT, encoding })

      // 存储连接数据对象
      const connData: TelnetConnection = {
        connection,
        buffer: Buffer.alloc(0),
        timer: null,
        onData,
        onClose,
        onLog,
        terminalMode: info.terminalMode === true,
        splitter: new BufferLineSplitter(encoding, false)
      }
      this.telnetConnectionData.set(sessionId, connData)

      // 收集原始 Buffer 数据到缓冲区
      connection.on('data', (data) => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
        connData.buffer = Buffer.concat([connData.buffer, chunk])
      })

      // 使用固定间隔处理数据
      connData.timer = setInterval(() => {
        this.processBuffer(sessionId)
      }, READ_INTERVAL_MS)

      connection.on('close', () => {
        this.logger.info(`telnet connection closed: ${host}:${port}`)
        if (connData.timer) {
          clearInterval(connData.timer)
          connData.timer = null
        }
        // 关闭前输出缓冲区中剩余的数据
        if (connData.buffer && connData.buffer.length > 0) {
          const timestamp = BufferLineSplitter.timestamp()
          const remainingStr = connData.splitter.decodeFull(connData.buffer)
          connData.onData?.({ data: remainingStr, timestamp })
          connData.onLog?.(remainingStr, timestamp)
          connData.buffer = Buffer.alloc(0)
        }
        this.telnetConnections.delete(sessionId)
        this.connectionInfos.delete(sessionId)
        this.telnetConnectionData.delete(sessionId)
        this.sensitiveWindowUntil.delete(sessionId)
        onClose?.()
      })

      this.logger.info(`connect ok`)
      return { success: true, message: 'Connected successfully', connId: sessionId }
    } catch (error) {
      this.logger.error('telnet connect failed', { host, port, sessionId, error })
      return {
        success: false,
        message: error instanceof Error ? error.message : '连接失败'
      }
    }
  }

  async send(connId: string, command: string, onComplete: any, options?: SendOptions): Promise<object> {
    const connection = this.telnetConnections.get(connId)
    if (!connection) {
      return { success: false, message: 'Connection does not exist' }
    }

    try {
      // 日志时间戳由主线程按 GUI 开关统一添加/省略
      // 脱敏：命令本身携带凭据或处于密码输入窗口内时只记掩码
      const loggedCommand = options?.raw ? SENSITIVE_MASK : this.maskForLog(connId, command)
      const dataStr = `SEND >>>>>>>>>> ${loggedCommand}`
      const encoding = this.connectionInfos.get(connId)?.encoding || 'utf8'
      if (options?.raw) {
        // telnet-client.send 会补结束符并等待回显。终端按键只等写入完成，不记录按键明文。
        const socket = connection.getSocket()
        if (!socket?.writable) return { success: false, message: 'Telnet disconnected' }
        const bytes = iconv.encode(command, encoding)
        // Telnet 数据中的 0xff 必须双写，避免被对端识别为协议指令。
        const payload = bytes.includes(255)
          ? Buffer.from(bytes.toString('latin1').replace(/\xff/g, '\xff\xff'), 'latin1')
          : bytes
        await new Promise<void>((resolve, reject) => {
          socket.write(payload, error => error ? reject(error) : resolve())
        })
      } else {
        await connection.send(iconv.encode(command + '\n', encoding))
      }
      onComplete?.(dataStr)

      this.logger.info(`send command: ${loggedCommand}`)
      return { success: true }
    } catch (error) {
      this.logger.error('telnet send failed', { connId, command: options?.raw ? SENSITIVE_MASK : this.maskForLog(connId, command), error })
      return {
        success: false,
        message: error instanceof Error ? error.message : '发送命令失败'
      }
    }
  }

  async disconnect(connId: string): Promise<object> {
    const connection = this.telnetConnections.get(connId)
    const info = this.connectionInfos.get(connId)
    const connData = this.telnetConnectionData.get(connId)
    if (connection) {
      this.logger.info(`disconnect: ${info?.host}:${info?.port}`)

      // 停止定时器
      if (connData?.timer) {
        clearInterval(connData.timer)
        connData.timer = null
      }

      // 主动断开前移除 close 事件监听器，防止触发 onClose 回调导致重连
      connection.removeAllListeners('close')
      connection.destroy()
      this.telnetConnections.delete(connId)
      this.connectionInfos.delete(connId)
      this.telnetConnectionData.delete(connId)
      this.sensitiveWindowUntil.delete(connId)
    } else {
      this.logger.warn('not find connId for disconnect', { connId })
    }
    return { success: true }
  }

  async updateConfig(connId: string, config: any): Promise<object> {
    const state = this.telnetConnectionData.get(connId)
    if (state && typeof config?.terminalMode === 'boolean') {
      state.terminalMode = config.terminalMode
      return { success: true }
    }
    // Telnet 连接不支持运行时参数热更新（host/port 无法动态变更）
    // receiveHex 和 logTimestamp 的切换在主线程 / Worker 的 onData/onLog 回调中处理
    return { success: true, message: 'No config to update for Telnet' }
  }
}
