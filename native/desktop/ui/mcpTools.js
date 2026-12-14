import { binaryPayload } from '../../../packages/superconnectx-mcp/src/payload'
import { registerBuiltins, z } from '../../../packages/superconnectx-mcp/src/builtins'
import { normalizeTemplate } from '../../../packages/superconnectx-mcp/src/template-schema'
import { WriteLeaseManager } from '../../../packages/superconnectx-mcp/src/leases'
import {
  redactSensitiveText,
  searchLogLines,
  compareLogLines,
  summarizeLogLines,
  findLogAnomalies,
  applyLineEnding
} from '../../../packages/superconnectx-mcp/src/log-analysis'
import generic from '../../../resources/mcp/templates/generic-serial.json'
import { portsMonitor } from './serialPorts'

const { invoke } = window.__TAURI__.core
const key = 'scx.mcp.templates'
function templates() {
  const list = JSON.parse(localStorage.getItem(key) || '[]')
  return [generic, ...list.map((value) => normalizeTemplate(value))]
}
export function importTemplate(raw) {
  const value = normalizeTemplate(raw)
  if (value.id === generic.id) throw Error('不能替换内置模板')
  const custom = templates()
    .slice(1)
    .filter((t) => t.id !== value.id)
  localStorage.setItem(key, JSON.stringify([...custom, value]))
  return value
}

const write = new Set([
  'session_start_port',
  'session_start_saved',
  'session_acquire_write_lease',
  'session_release_write_lease',
  'session_send',
  'session_send_and_wait',
  'session_run_template_command'
])
function supported(name, mode, allowExport) {
  if (name === 'session_upload_file') return mode === 'full' && allowExport
  if (name === 'session_stop') return mode === 'full'
  return !write.has(name) || mode !== 'read-only'
}
function result(requestId, data, isError = false) {
  const meta = { source: 'superconnectx', requestId, truncated: !!data?.truncated }
  return { content: [{ type: 'text', text: JSON.stringify({ data, meta }) }], isError }
}

// 每个客户端单独绑定写租约。客户端自报相同的 ownerId 也不能借用别人的会话。
export function dispatcher(workspace, mode, allowExport = false) {
  const pending = new Map()
  let ftpId
  const leases = new WriteLeaseManager()
  const available = () => (workspace.testing() ? [generic] : templates())
  const tools = new Map()
  const schema = []
  const clients = new Map()
  const owner = (client, name) => client + '/' + name
  function facade(client, valid, live) {
    function current(sessionId) {
      if (!valid()) throw Error('MCP 权限已变更')
      if (sessionId === ftpId && ftpId) return ftpId
      const session = workspace.list().find((s) => s.sessionId === sessionId)
      if (!session) throw Error('Session not found')
      return Number(sessionId)
    }
    async function read(sessionId, { maxLines = 500, maxBytes = 65536 } = {}) {
      const [lines, truncated] = await invoke('mcp_read', {
        id: current(sessionId),
        maxLines,
        maxBytes
      })
      return { sessionId, lines: lines.map(redactSensitiveText), truncated }
    }
    const tail = (id, maxBytes = 1048576) => read(id, { maxLines: 10000, maxBytes })
    const getTemplate = (id) => available().find((t) => t.id === id)
    async function send(sessionId, text, wait, options) {
      const id = current(sessionId)
      const bytes = binaryPayload(text, options?.encoding)
      const payload = bytes ? { data: Array.from(bytes) } : { text }
      if (!wait) {
        await invoke('session_send', { id, ...payload })
        return { sessionId, success: true }
      }
      const [row, raw] = await invoke('mcp_wait', {
        id,
        ...payload,
        pattern: wait.pattern,
        regex: wait.type === 'regex',
        timeoutMs: wait.timeoutMs
      })
      const lines = redactSensitiveText(raw).split(/\r?\n/)
      const success = Number.isInteger(row)
      return {
        success,
        timeout: !success,
        response: lines.filter(Boolean),
        matchedLine: success ? lines[row] : undefined
      }
    }
    return {
      listSerialPorts: () => portsMonitor.refresh(),
      async listSessions() {
        const result = workspace.list()
        if (allowExport && mode === 'full') {
          ftpId = await invoke('ftp_session')
          if (ftpId)
            result.push({
              sessionId: ftpId,
              connectionType: 'ftp',
              state: 'connected',
              name: 'FTP',
              owner: 'user'
            })
        }
        return result
      },
      async uploadSessionFile(sessionId, localFilePath, remoteFileName, ownerId) {
        if (!ftpId || current(sessionId) !== ftpId) throw Error('FTP session not found')
        const ticket = await invoke('ftp_authorize', { sessionId, localFilePath, remoteFileName })
        if (!valid() || !(await live())) throw Error('MCP permission denied')
        leases.assertOwner(sessionId, owner(client, ownerId))
        return invoke('ftp_export', { ticket })
      },
      readSession: read,
      readLogTail: read,
      async searchLogs(id, query, { maxBytes, maxMatches }) {
        const { lines, truncated } = await tail(id, maxBytes)
        return searchLogLines(id, lines, query, { maxMatches, truncated })
      },
      async summarizeLog(id, { maxBytes }) {
        const { lines, truncated } = await tail(id, maxBytes)
        return summarizeLogLines(id, lines, truncated)
      },
      async findLogAnomalies(id, { maxBytes }) {
        const { lines, truncated } = await tail(id, maxBytes)
        return findLogAnomalies(id, lines, truncated)
      },
      async compareLogs(left, right, { maxBytes }) {
        const a = await tail(left, maxBytes ?? 524288)
        const b = await tail(right, maxBytes ?? 524288)
        return compareLogLines(left, right, a.lines, b.lines, a.truncated || b.truncated)
      },
      async analyzeLog(sessionId, templateId, { maxBytes }) {
        const template = getTemplate(templateId)
        if (!template) throw Error('Template not found')
        const { lines, truncated } = await tail(sessionId, maxBytes)
        // 外部模板的正则仅由 Rust 的有限状态引擎执行，避免堵住终端界面。
        const [events, limited] = await invoke('mcp_analyze', { lines, rules: template.logEvents })
        return { sessionId, templateId, events, truncated: truncated || limited }
      },
      getTemplate,
      listTemplates: () =>
        available().map(({ id, name, version, description }) => ({
          id,
          name,
          version,
          description
        })),
      acquireWriteLease(sessionId, ownerId, ttl) {
        current(sessionId)
        return { ...leases.acquire(sessionId, owner(client, ownerId), ttl), ownerId }
      },
      releaseWriteLease(sessionId, ownerId) {
        leases.release(sessionId, owner(client, ownerId))
      },
      assertWriteLease(sessionId, ownerId) {
        current(sessionId)
        leases.assertOwner(sessionId, owner(client, ownerId))
      },
      sendSession: (id, text, options) => send(id, text, undefined, options),
      sendSessionAndWait: send,
      async startSessionPort(port, baudRate) {
        const devices = await portsMonitor.refresh()
        const alias = /^com[0-9]+$/i.test(port) ? port.toUpperCase() : port
        const device = devices.find((p) => p.path === alias || p.displayName === alias)
        if (!device || !valid()) throw Error('Port not found')
        return workspace.start(device.path, baudRate, valid)
      },
      async startSavedSession(id) {
        return workspace.startSaved(id, valid)
      },
      async stopSession(sessionId) {
        const id = current(sessionId)
        const stopped = await workspace.stop(id)
        if (stopped) leases.clear(sessionId)
        return { success: stopped }
      },
      async runTemplateCommand(sessionId, templateId, commandId) {
        const template = getTemplate(templateId)
        const command = template?.commands.find((c) => c.id === commandId)
        if (!command) throw Error('Template command not found')
        if (
          command.risk !== 'read' &&
          !(command.risk === 'write' && template.permissions.allowWrite)
        )
          throw Error('Template permission denied')
        const kind = workspace.list().find((s) => s.sessionId === sessionId)?.connectionType
        if (!template.connectionTypes.includes(kind === 'com' ? 'serial' : kind))
          throw Error('Template protocol mismatch')
        return send(sessionId, applyLineEnding(command.text, command.lineEnding), command.wait)
      }
    }
  }
  // 参数定义和工具说明直接复用独立 MCP 包。桌面端不加载 Node、扩展脚本或本地文件导出器。
  registerBuiltins({}, (name, config) => {
    if (!supported(name, mode, allowExport)) return
    const input = z.object(config.inputSchema ?? {}).strict()
    tools.set(name, input)
    schema.push({ ...config, name, inputSchema: z.toJSONSchema(input, { target: 'draft-7' }) })
  })
  return async ({ method, client, request, params }, valid, live = async () => true) => {
    if (method === 'tools/list') return { tools: schema }
    const name = params?.name
    try {
      const input = tools.get(name)
      if (!input) throw Error('MCP permission denied')
      const parsed = input.safeParse(params.arguments ?? {})
      if (!parsed.success) throw Error('Invalid tool arguments')
      // 上传的文件选择窗口会跨越请求超时，必须绑定本次请求的存活检查。
      const upload = name === 'session_upload_file'
      let handlers = upload ? null : clients.get(client)
      if (!handlers) {
        handlers = new Map()
        registerBuiltins(facade(client, valid, live), (id, _config, handler) => {
          if (tools.has(id)) handlers.set(id, handler)
        })
        if (!upload) {
          if (clients.size >= 16) clients.delete(clients.keys().next().value)
          clients.set(client, handlers)
        }
      }
      const call = () => handlers.get(name)(parsed.data)
      let data
      if (
        ['session_send', 'session_send_and_wait', 'session_run_template_command'].includes(name)
      ) {
        // 同一会话串行，出队后再验证 HTTP 请求、当前授权和写租约。失败不阻塞后续命令。
        const key = parsed.data.sessionId
        const job = (pending.get(key) ?? Promise.resolve())
          .catch(() => {})
          .then(async () => {
            if (!valid() || !(await live())) throw Error('MCP permission denied')
            return call()
          })
        pending.set(key, job)
        try {
          data = await job
        } finally {
          if (pending.get(key) === job) pending.delete(key)
        }
      } else data = await call()
      return result(request, data ?? null)
    } catch (e) {
      const message = redactSensitiveText(String(e?.message ?? e)).slice(0, 250)
      const code =
        /invalid (hex|base64|baud rate|mcp port|tool arguments)|unsupported encoding/i.test(message)
          ? 'INVALID_INPUT'
          : /lease/i.test(message)
            ? 'SESSION_WRITE_LOCKED'
            : /permission|owned/i.test(message)
              ? 'PERMISSION_DENIED'
              : /session not found/i.test(message)
                ? 'SESSION_NOT_FOUND'
                : 'INTERNAL_ERROR'
      return result(request, { error: { code, message, retryable: false } }, true)
    }
  }
}
