import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { McpFacade, McpPermissionPolicy } from './types.js'
import { DEFAULT_MCP_PERMISSION_POLICY } from './types.js'
import { buildAuditEvent, shouldAuditTool, type McpAuditSink } from './audit.js'
import { createRequestId, mapErrorToMcp, mcpErrorResult, mcpToolResult } from './result.js'
import type { DeveloperComponent } from './developer-profile.js'

import { registerBuiltins } from './builtins.js'
const WRITE = new Set([
  'sendSession',
  'sendSessionAndWait',
  'runTemplateCommand',
  'startSessionPort',
  'startSavedSession',
  'acquireWriteLease',
  'releaseWriteLease'
])
const DESTRUCTIVE = new Set(['stopSession'])
const EXPORT = new Set(['uploadSessionFile'])

export interface CreateMcpServerOptions {
  audit?: McpAuditSink
  components?: DeveloperComponent[]
}

function applyPolicy(facade: McpFacade, policy: McpPermissionPolicy): McpFacade {
  return new Proxy(facade, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      const name = String(property)
      const permission = WRITE.has(name)
        ? 'write'
        : DESTRUCTIVE.has(name)
          ? 'destructive'
          : EXPORT.has(name)
            ? 'export'
            : undefined
      if (!permission || policy[permission]) return value.bind(target)
      return () => {
        throw new Error(`MCP permission denied: ${permission}`)
      }
    }
  }) as McpFacade
}

function toolMethod(name: string): string {
  const methods: Record<string, string> = {
    session_send: 'sendSession',
    session_send_and_wait: 'sendSessionAndWait',
    session_run_template_command: 'runTemplateCommand',
    session_start_port: 'startSessionPort',
    session_start_saved: 'startSavedSession',
    session_acquire_write_lease: 'acquireWriteLease',
    session_release_write_lease: 'releaseWriteLease',
    session_stop: 'stopSession',
    session_upload_file: 'uploadSessionFile'
  }
  return methods[name] ?? name
}

function wrapTool(
  tool: string,
  audit: McpAuditSink | undefined,
  handler: (args: any) => Promise<unknown>
) {
  return async (args: any = {}) => {
    const requestId = createRequestId()
    try {
      const data = await handler(args)
      if (shouldAuditTool(tool) && audit) {
        void audit.write(
          buildAuditEvent({
            requestId,
            tool,
            args,
            result: 'ok'
          })
        )
      }
      return mcpToolResult(data, { requestId })
    } catch (error) {
      const mapped = mapErrorToMcp(error)
      if (shouldAuditTool(tool) && audit) {
        void audit.write(
          buildAuditEvent({
            requestId,
            tool,
            args,
            result: 'error',
            code: mapped.code,
            message: mapped.message
          })
        )
      }
      return mcpErrorResult(mapped, { requestId })
    }
  }
}

export function createMcpServer(
  facade: McpFacade,
  policy: McpPermissionPolicy = DEFAULT_MCP_PERMISSION_POLICY,
  options: CreateMcpServerOptions = {}
): McpServer {
  const effectivePolicy = { ...DEFAULT_MCP_PERMISSION_POLICY, ...policy }
  facade = applyPolicy(facade, effectivePolicy)
  const audit = options.audit
  const server = new McpServer({ name: 'superconnectx-mcp', version: '0.1.0' })
  const originalRegisterTool = server.registerTool.bind(server)
  server.registerTool = ((name: string, config: any, handler: any) => {
    const method = toolMethod(name)
    const permission = WRITE.has(method)
      ? 'write'
      : DESTRUCTIVE.has(method)
        ? 'destructive'
        : EXPORT.has(method)
          ? 'export'
          : undefined
    if (permission && !effectivePolicy[permission]) return server
    if (method === 'startSavedSession' && !facade.startSavedSession) return server
    if (method === 'uploadSessionFile' && !facade.uploadSessionFile) return server
    return originalRegisterTool(name as never, config, handler)
  }) as typeof server.registerTool

  registerBuiltins(facade, (name, config, handler) => {
    server.registerTool(name, config, wrapTool(name, audit, handler))
  })
  for (const component of options.components ?? []) {
    if (component.type !== 'tool' && component.type !== 'parser') continue
    server.registerTool(
      `component_${component.id.replace(/[^a-z0-9_]/g, '_')}`,
      {
        title: component.id,
        description: `Developer ${component.type} component.`,
        inputSchema: { input: z.record(z.string(), z.unknown()).optional() },
        annotations: { readOnlyHint: component.risk === 'read' }
      },
      wrapTool(`component.${component.id}`, audit, async ({ input }) => {
        const imported = await import(pathToFileURL(component.path).href)
        const run = imported.default ?? imported.run
        if (typeof run !== 'function')
          throw new Error(`Component has no default function: ${component.id}`)
        return await run({ facade, input: input ?? {}, component })
      })
    )
  }
  return server
}
