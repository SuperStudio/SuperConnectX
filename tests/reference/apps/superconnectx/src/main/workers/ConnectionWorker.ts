/**
 * ConnectionWorker - 在独立的 Worker Thread 中运行单个协议连接
 *
 * 设计原则：1 Connection = 1 Worker
 * - 每个 Worker 只负责一个连接（sessionId）
 * - 拥有独立的协议客户端实例（TelnetClient / ComClient / SshClient）
 * - 数据接收、Buffer 处理、HEX 转换全部在独立线程中完成
 * - 通过 parentPort 与主线程通信，只回传已处理好的数据
 *
 * 注意：Worker 中不能直接访问 Electron API（webContents 等），
 * 所有需要 Electron API 的操作都回传主线程处理。
 * Electron 相关路径（如 known_hosts 目录）由主进程通过 workerData 注入。
 */
import type { MainToWorkerMessage as WorkerMessage, WorkerToMainMessage } from '../pool/WorkerPool'
import { parentPort, workerData } from 'worker_threads'
import type BaseClient from '../protocol/BaseClient'

// ===================== Worker 内部状态 =====================

// 当前连接的唯一客户端实例（每个 Worker 只有一个连接）
let client: BaseClient | null = null
let currentSessionId: string = ''
let currentConnectionType: string = ''
let receiveHex: boolean = false

/**
 * 将响应发送回主线程
 */
function postResponse(resp: WorkerToMainMessage): void {
  parentPort?.postMessage(resp)
}

/**
 * 创建协议客户端实例（每个 Worker 只有一个，按 connectionType 创建）
 * 传入 console 作为 logger，避免 Worker 中引入 Electron 依赖
 */
async function getOrCreateClient(connectionType: string): Promise<BaseClient | null> {
  if (client) {
    // 如果连接类型相同，复用实例
    if (currentConnectionType === connectionType) return client
    // 如果类型不同，先销毁旧实例再创建新的（理论上不应该发生）
    client = null
  }

  // 每个 Worker 拥有独立 V8 实例，只加载当前协议，避免串口、SSH 依赖重复常驻。
  switch (connectionType) {
    case 'telnet': {
      const { default: TelnetClient } = await import('../protocol/TelnetClient')
      client = new TelnetClient(console)
      break
    }
    case 'com': {
      const { default: ComClient } = await import('../protocol/ComClient')
      client = new ComClient(console)
      break
    }
    case 'ssh': {
      const { default: SshClient } = await import('../protocol/SshClient')
      client = new SshClient(console, { knownHostsDir: (workerData as any)?.knownHostsDir })
      break
    }
    default:
      return null
  }

  currentConnectionType = connectionType
  return client
}

// ===================== 消息处理器 =====================

/**
 * 处理启动连接
 */
async function handleStart(msg: WorkerMessage): Promise<void> {
  const { sessionId, connInfo, connectionType } = msg
  if (!connInfo || !connectionType) {
    postResponse({
      type: 'start-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: 'Missing connInfo or connectionType'
    })
    return
  }

  // 如果已有连接，先断开
  if (client && currentSessionId) {
    try {
      await client.disconnect(currentSessionId)
    } catch { /* ignore */ }
  }

  try {
    // 加载失败也要返回同一个 requestId，避免主线程一直等待连接超时。
    const c = await getOrCreateClient(connectionType)
    if (!c) throw new Error(`Unknown connection type: ${connectionType}`)
    currentSessionId = sessionId
    receiveHex = connInfo.receiveHex === true

    // SSH、Telnet 和 COM 的接收显示文本与日志文本一致。
    // 接收只发一次消息，发送命令仍使用独立的日志消息。
    const result = await c.start(
      connInfo,
      // onData 回调：数据到达时回传主线程
      // HEX 转换已下沉到 BufferLineSplitter.decodeBuffer() 中完成，此处不再重复转换
      (dataObj: { data: string; timestamp: string }) => {
        postResponse({
          type: 'data',
          sessionId,
          displayData: dataObj.data,
          timestamp: dataObj.timestamp,
          logDisplayData: true,
          isHex: receiveHex
        })
      },
      // onClose 回调
      () => {
        postResponse({ type: 'close', sessionId })
      },
      undefined
    )

    postResponse({
      type: 'start-result',
      sessionId,
      requestId: msg.requestId,
      success: (result as any)?.success ?? false,
      message: (result as any)?.message ?? '',
      connId: sessionId
    })
  } catch (err: any) {
    postResponse({
      type: 'start-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: err?.message || 'Connection failed'
    })
  }
}

/**
 * 处理发送数据
 */
async function handleSend(msg: WorkerMessage): Promise<void> {
  const { sessionId, command } = msg
  if (!client || !command) {
    postResponse({
      type: 'send-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: 'Not connected or missing command'
    })
    return
  }

  try {
    const result = await client.send(sessionId, command, (dataStr: string) => {
      postResponse({ type: 'log', sessionId, logStr: dataStr })
    }, { raw: msg.raw === true })

    postResponse({
      type: 'send-result',
      sessionId,
      requestId: msg.requestId,
      success: (result as any)?.success ?? false,
      message: (result as any)?.message ?? ''
    })
  } catch (err: any) {
    postResponse({
      type: 'send-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: err?.message || 'Send failed'
    })
  }
}

/**
 * 处理断开连接
 */
async function handleStop(msg: WorkerMessage): Promise<void> {
  const { sessionId } = msg

  if (client) {
    try {
      await client.disconnect(sessionId)
    } catch { /* ignore */ }
  }

  postResponse({
    type: 'stop-result',
    sessionId,
    requestId: msg.requestId,
    success: true
  })
}

/**
 * 处理更新配置
 */
async function handleUpdateConfig(msg: WorkerMessage): Promise<void> {
  const { sessionId, config } = msg
  if (!config) {
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: 'Missing config'
    })
    return
  }

  // 动态切换 receiveHex
  if (config.receiveHex !== undefined) {
    receiveHex = config.receiveHex === true || config.receiveHex === 'true'
    client?.setReceiveHex(sessionId, receiveHex)
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: true,
      message: 'Updated successfully'
    })
    return
  }

  // 动态切换 logTimestamp（在主线程 IpcConnector.logTimestampMap 中处理，Worker 只透传日志数据）
  if (config.logTimestamp !== undefined) {
    // logTimestamp 的实际拼接在主线程回调中完成，此处只确认配置更新
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: true,
      message: 'Updated successfully'
    })
    return
  }

  // 其他配置更新
  if (!client) {
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: 'Not connected'
    })
    return
  }

  try {
    const result = await client.updateConfig(sessionId, config)
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: (result as any)?.success ?? false,
      message: (result as any)?.message ?? ''
    })
  } catch (err: any) {
    postResponse({
      type: 'update-config-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: err?.message || 'Update config failed'
    })
  }
}

/**
 * 处理终端窗口尺寸同步（PTY resize）
 * 未 connected 或协议不支持时静默成功，避免渲染层 resize 风暴刷出错误提示
 */
async function handleResize(msg: WorkerMessage): Promise<void> {
  const { sessionId, rows, cols } = msg
  if (!client || !rows || !cols) {
    postResponse({
      type: 'resize-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: 'Not connected or missing rows/cols'
    })
    return
  }

  try {
    const result = await client.setWindowSize(sessionId, rows, cols)
    postResponse({
      type: 'resize-result',
      sessionId,
      requestId: msg.requestId,
      success: (result as any)?.success ?? false,
      message: (result as any)?.message ?? ''
    })
  } catch (err: any) {
    postResponse({
      type: 'resize-result',
      sessionId,
      requestId: msg.requestId,
      success: false,
      message: err?.message || 'Resize failed'
    })
  }
}

// ===================== 消息路由 =====================

parentPort?.on('message', async (msg: WorkerMessage) => {
  switch (msg.type) {
    case 'start':
      await handleStart(msg)
      break
    case 'send':
      await handleSend(msg)
      break
    case 'resize':
      await handleResize(msg)
      break
    case 'stop':
      await handleStop(msg)
      break
    case 'update-config':
      await handleUpdateConfig(msg)
      break
    case 'shutdown':
      // 清理连接（不调用 process.exit，让主线程通过 terminate() 回收）
      if (client) {
        try { await client.disconnect(currentSessionId) } catch { /* ignore */ }
      }
      // Worker 会在主线程调用 terminate() 后自动退出
      break
  }
})

// 通知主线程 Worker 已就绪
parentPort?.postMessage({ type: 'ready', sessionId: workerData?.sessionId || '' })
