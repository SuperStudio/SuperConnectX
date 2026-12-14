import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createMcpServer,
  McpLoopbackServer,
  WriteLeaseManager,
  TemplateRegistry,
  searchLogLines,
  summarizeLogLines,
  MemoryAuditSink,
  mapErrorToMcp,
  mcpToolResult,
  buildAuditEvent,
  shouldAuditTool,
  summarizeCommand
} from '../dist/index.js'

test('exports server core and loopback transport with desktop-parity guards', async () => {
  const facade = {
    listSerialPorts: async () => [],
    listSessions: async () => [],
    readLogTail: async () => ({ sessionId: 'x', lines: [], truncated: false })
  }
  assert.ok(createMcpServer(facade))
  const server = new McpLoopbackServer(facade, 'test-token')
  assert.equal(server.status.enabled, false)
  const started = await server.start(32191)
  assert.equal(started.endpoint, 'http://127.0.0.1:32191/mcp')
  assert.equal(server.getClientConfig().token, 'test-token')
  assert.equal(server.status.enabled, true)
  assert.notEqual(server.rotateToken('rotated'), 'test-token')
  await server.close()
  assert.equal(server.status.enabled, false)
})

test('tool results include meta.requestId and source', () => {
  const payload = mcpToolResult({ ok: true, truncated: true }, { requestId: 'req-1' })
  const body = JSON.parse(payload.content[0].text)
  assert.deepEqual(body.data, { ok: true, truncated: true })
  assert.equal(body.meta.requestId, 'req-1')
  assert.equal(body.meta.truncated, true)
  assert.equal(body.meta.source, 'superconnectx')
})

test('write tools emit audit events with command summary only', async () => {
  assert.equal(shouldAuditTool('session_send'), true)
  assert.equal(shouldAuditTool('log_tail'), false)
  assert.equal(summarizeCommand('password=secret-value AT+OK'), 'password=[REDACTED] AT+OK')
  const event = buildAuditEvent({
    requestId: 'req-audit',
    tool: 'session_send',
    args: { sessionId: 's1', ownerId: 'ai-1', command: 'password=secret-value AT+OK' },
    result: 'ok'
  })
  assert.equal(event.summary, 'password=[REDACTED] AT+OK')
  assert.equal(event.sessionId, 's1')
  assert.equal(event.ownerId, 'ai-1')
  assert.equal(mapErrorToMcp(new Error('Write lease required: s1')).code, 'SESSION_WRITE_LOCKED')
  assert.equal(mapErrorToMcp(new Error('Cannot stop user-owned session: s1')).code, 'PERMISSION_DENIED')

  const audit = new MemoryAuditSink()
  audit.write(event)
  assert.equal(audit.events.length, 1)
  assert.ok(createMcpServer(
    {
      listSerialPorts: async () => [],
      listSessions: async () => [],
      readLogTail: async () => ({ sessionId: 's1', lines: [], truncated: false })
    },
    { read: true, write: true, destructive: false, export: false },
    { audit }
  ))
})

test('write lease manager enforces exclusive ownership', () => {
  const leases = new WriteLeaseManager()
  const lease = leases.acquire('s1', 'a', 10_000)
  assert.equal(lease.ownerId, 'a')
  assert.throws(() => leases.acquire('s1', 'b'), /another client/)
  leases.assertOwner('s1', 'a')
  leases.release('s1', 'a')
  assert.throws(() => leases.assertOwner('s1', 'a'), /required/)
})

test('template registry validates and skips invalid files', async () => {
  const registry = new TemplateRegistry()
  const template = {
    id: 'demo.device',
    version: 1,
    name: 'Demo',
    connectionTypes: ['serial'],
    permissions: { defaultMode: 'read-only', allowWrite: false },
    commands: [{ id: 'version', label: 'Version', text: 'version', risk: 'read' }],
    logEvents: [{ id: 'error', level: 'error', pattern: 'error', summary: 'error' }]
  }
  registry.register(template)
  assert.equal(registry.get('demo.device')?.name, 'Demo')
  registry.register({ commands: ['version', { command: 'status', expect: 'ok' }] }, 'short.device')
  assert.equal(registry.get('short.device')?.commands[1]?.wait?.pattern, 'ok')
  assert.throws(() => registry.register({ ...template, id: '../evil' }))
})

test('log helpers summarize and search evidence', () => {
  const lines = ['boot ok', 'token=secret-value', 'error timeout', 'done']
  const summary = summarizeLogLines('s1', lines)
  assert.equal(summary.counts.error, 1)
  const search = searchLogLines('s1', lines, 'timeout')
  assert.equal(search.matches.length, 1)
  assert.equal(search.matches[0].lineNumber, 3)
})

test('binary commands keep their encoding across SDK calls and stay out of audit summaries', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const audit = new MemoryAuditSink()
  const sent = []
  const facade = {
    assertWriteLease(id, owner) {
      assert.deepEqual([id, owner], ['s', 'test'])
    },
    async sendSession(...args) { sent.push(args); return { success: true } },
    async sendSessionAndWait(...args) { sent.push(args); return { success: true } }
  }
  const server = createMcpServer(facade, { read: true, write: true }, { audit })
  const client = new Client({ name: 'encoding-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const wait = { type: 'literal', pattern: 'OK', timeoutMs: 100 }
  try {
    await server.connect(a)
    await client.connect(b)
    for (const [name, args] of [
      ['session_send', { encoding: 'hex', command: '00FF' }],
      ['session_send_and_wait', { encoding: 'base64', command: 'AP8=', wait }]
    ]) {
      const reply = await client.callTool({ name, arguments: { ...args, sessionId: 's', ownerId: 'test' } })
      assert.ok(!reply.isError)
    }
    assert.deepEqual(sent, [['s', '00FF', { encoding: 'hex' }], ['s', 'AP8=', wait, { encoding: 'base64' }]])
    assert.deepEqual(audit.events.map(event => event.summary), ['[binary:hex]', '[binary:base64]'])
  } finally {
    await client.close()
    await server.close()
  }
})

test('standalone CLI waits only for fresh input and rejects invalid writes', async () => {
  const { NativeMcpFacade } = await import('../dist/native-facade.js')
  const { EventEmitter } = await import('node:events')
  const facade = new NativeMcpFacade()
  const port = new EventEmitter()
  const writes = []
  port.write = (value, callback) => {
    writes.push(value)
    if (value === 'STALL') return
    if (value === 'NOW') {
      port.emit('data', Buffer.from('O'))
      port.emit('data', Buffer.from('K\r\n'))
    }
    callback()
  }
  facade.sessions.set('s', { port, lines: ['old OK'], info: {} })
  const wait = { type: 'literal', pattern: 'OK', timeoutMs: 50 }
  const send = (text, options = wait) => facade.sendSessionAndWait('s', text, options)
  await assert.rejects(send('INVALID', { ...wait, type: 'regex', pattern: '[' }), /regex/)
  const slow = send('SLOW')
  await assert.rejects(send('BUSY'), /busy/)
  assert.deepEqual((await slow).response, [])
  assert.equal((await send('NOW')).matchedLine, 'OK')
  assert.deepEqual(writes, ['SLOW', 'NOW'])
  assert.equal((await send('STALL')).timeout, true)
  assert.equal(port.listenerCount('data'), 0)
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const server = createMcpServer(facade, {read:true,write:true,export:true,destructive:true})
  const client = new Client({ name:'tools', version:'1' })
  const [a,b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  try {
    const names = (await client.listTools()).tools.map(t=>t.name)
    assert(names.includes('session_send'))
    for(const name of ['session_start_saved','session_upload_file']){
      assert(!names.includes(name))
      assert((await client.callTool({ name, arguments: {} })).isError)
    }
  } finally {
    await client.close()
    await server.close()
  }
})
