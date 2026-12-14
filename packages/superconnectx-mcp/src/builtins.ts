// 只依赖协议类型和 Zod。独立服务和桌面端共用参数、工具说明及写租约校验。
import { z } from 'zod'
import type { McpFacade } from './types.js'
export { z }
const lease = (facade: McpFacade, sessionId: string, ownerId: string) => {
  if (!facade.assertWriteLease) throw new Error('Write lease required')
  facade.assertWriteLease(sessionId, ownerId)
}

type ToolConfig = {
  title: string
  description: string
  inputSchema?: z.ZodRawShape
  annotations?: Record<string, boolean>
}
export function registerBuiltins(
  facade: McpFacade,
  register: (name: string, config: ToolConfig, handler: (args: any) => Promise<unknown>) => void
): void {
  register(
    'serial_list_ports',
    {
      title: 'List serial ports',
      description: 'List available serial ports.',
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async () => facade.listSerialPorts()
  )
  register(
    'session_list',
    {
      title: 'List sessions',
      description: 'List active SuperConnectX sessions.',
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async () => facade.listSessions()
  )
  register(
    'session_read',
    {
      title: 'Read session buffer',
      description: 'Read bounded session output.',
      inputSchema: {
        sessionId: z.string().min(1),
        maxLines: z.number().int().min(1).max(2000).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, maxLines }) => facade.readSession?.(sessionId, { maxLines })
  )
  register(
    'log_tail',
    {
      title: 'Tail log',
      description: 'Read a bounded log tail.',
      inputSchema: {
        sessionId: z.string().min(1),
        maxBytes: z.number().int().min(1).max(1048576).optional(),
        maxLines: z.number().int().min(1).max(10000).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, maxBytes, maxLines }) =>
      facade.readLogTail(sessionId, { maxBytes, maxLines })
  )
  register(
    'log_search',
    {
      title: 'Search log',
      description: 'Search bounded log evidence.',
      inputSchema: {
        sessionId: z.string().min(1),
        query: z.string().min(1).max(512),
        maxBytes: z.number().int().min(1).max(1048576).optional(),
        maxMatches: z.number().int().min(1).max(2000).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, query, maxBytes, maxMatches }) =>
      facade.searchLogs?.(sessionId, query, { maxBytes, maxMatches })
  )
  register(
    'template_list',
    {
      title: 'List templates',
      description: 'List loaded device templates.',
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async () => (await facade.listTemplates?.()) ?? []
  )
  register(
    'template_get',
    {
      title: 'Get template',
      description: 'Get a device template.',
      inputSchema: { id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/) },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ id }) => (await facade.getTemplate?.(id)) ?? null
  )
  register(
    'log_analyze',
    {
      title: 'Analyze log',
      description: 'Analyze log with a declarative template.',
      inputSchema: {
        sessionId: z.string().min(1),
        templateId: z.string().min(1),
        maxBytes: z.number().int().min(1).max(1048576).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, templateId, maxBytes }) =>
      facade.analyzeLog?.(sessionId, templateId, { maxBytes })
  )
  register(
    'log_summarize',
    {
      title: 'Summarize log',
      description: 'Summarize bounded log evidence.',
      inputSchema: {
        sessionId: z.string().min(1),
        maxBytes: z.number().int().min(1).max(1048576).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, maxBytes }) => facade.summarizeLog?.(sessionId, { maxBytes })
  )
  register(
    'log_find_anomalies',
    {
      title: 'Find log anomalies',
      description: 'Find common error, timeout, restart and disconnect evidence.',
      inputSchema: {
        sessionId: z.string().min(1),
        maxBytes: z.number().int().min(1).max(1048576).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ sessionId, maxBytes }) => facade.findLogAnomalies?.(sessionId, { maxBytes })
  )
  register(
    'log_compare',
    {
      title: 'Compare logs',
      description: 'Compare bounded evidence from two sessions.',
      inputSchema: {
        leftSessionId: z.string().min(1),
        rightSessionId: z.string().min(1),
        maxBytes: z.number().int().min(1).max(1048576).optional()
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async ({ leftSessionId, rightSessionId, maxBytes }) =>
      facade.compareLogs?.(leftSessionId, rightSessionId, { maxBytes })
  )
  register(
    'session_start_port',
    {
      title: 'Start serial session',
      description: 'Start an AI-owned serial session.',
      inputSchema: {
        port: z.string().min(1).max(255),
        baudRate: z.number().int().min(1).max(4000000).optional(),
        ownerId: z.string().min(1)
      }
    },
    async ({ port, baudRate, ownerId }) => facade.startSessionPort?.(port, baudRate, ownerId)
  )
  register(
    'session_start_saved',
    {
      title: 'Start saved session',
      description: 'Start an AI-owned saved connection.',
      inputSchema: {
        connectionId: z.number().int().positive(),
        ownerId: z.string().min(1)
      }
    },
    async ({ connectionId, ownerId }) => facade.startSavedSession?.(connectionId, ownerId)
  )
  register(
    'session_acquire_write_lease',
    {
      title: 'Acquire write lease',
      description: 'Acquire a short exclusive write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        ownerId: z.string().min(1),
        ttlMs: z.number().int().min(1000).max(300000).optional()
      }
    },
    async ({ sessionId, ownerId, ttlMs }) => facade.acquireWriteLease?.(sessionId, ownerId, ttlMs)
  )
  register(
    'session_release_write_lease',
    {
      title: 'Release write lease',
      description: 'Release a write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        ownerId: z.string().min(1)
      }
    },
    async ({ sessionId, ownerId }) => {
      await facade.releaseWriteLease?.(sessionId, ownerId)
      return { released: true }
    }
  )
  register(
    'session_send',
    {
      title: 'Send command',
      description: 'Send a command with a write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        command: z.string().min(1).max(4096),
        encoding: z.enum(['utf8', 'hex', 'base64']).optional(),
        ownerId: z.string().min(1)
      }
    },
    async ({ sessionId, command, ownerId, encoding }) => {
      lease(facade, sessionId, ownerId)
      return facade.sendSession?.(sessionId, command, encoding ? { encoding } : undefined)
    }
  )
  register(
    'session_send_and_wait',
    {
      title: 'Send and wait',
      description: 'Send a command and wait for bounded literal or regex evidence.',
      inputSchema: {
        sessionId: z.string().min(1),
        command: z.string().min(1).max(4096),
        encoding: z.enum(['utf8', 'hex', 'base64']).optional(),
        ownerId: z.string().min(1),
        wait: z.object({
          type: z.enum(['literal', 'regex']),
          pattern: z.string().min(1).max(512),
          timeoutMs: z.number().int().min(1).max(120000)
        })
      }
    },
    async ({ sessionId, command, ownerId, wait, encoding }) => {
      lease(facade, sessionId, ownerId)
      return facade.sendSessionAndWait?.(
        sessionId,
        command,
        wait,
        encoding ? { encoding } : undefined
      )
    }
  )
  register(
    'session_run_template_command',
    {
      title: 'Run template command',
      description: 'Run a declarative template command with a write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        templateId: z.string().min(1),
        commandId: z.string().min(1),
        ownerId: z.string().min(1)
      }
    },
    async ({ sessionId, templateId, commandId, ownerId }) => {
      lease(facade, sessionId, ownerId)
      return facade.runTemplateCommand?.(sessionId, templateId, commandId, ownerId)
    }
  )
  register(
    'session_upload_file',
    {
      title: 'Upload file',
      description: 'Upload a file to an FTP session with a write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        localFilePath: z.string().min(1),
        remoteFileName: z.string().min(1),
        ownerId: z.string().min(1)
      },
      annotations: { destructiveHint: true }
    },
    async ({ sessionId, localFilePath, remoteFileName, ownerId }) => {
      lease(facade, sessionId, ownerId)
      return facade.uploadSessionFile?.(sessionId, localFilePath, remoteFileName, ownerId)
    }
  )
  register(
    'session_stop',
    {
      title: 'Stop session',
      description: 'Stop a session with explicit confirmation and a write lease.',
      inputSchema: {
        sessionId: z.string().min(1),
        ownerId: z.string().min(1),
        confirm: z.literal(true)
      },
      annotations: { destructiveHint: true }
    },
    async ({ sessionId, ownerId, confirm }) => {
      if (!confirm) throw new Error('Explicit confirmation required')
      lease(facade, sessionId, ownerId)
      return facade.stopSession?.(sessionId)
    }
  )
}
