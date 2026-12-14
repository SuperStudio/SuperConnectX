// 通过已安装的 SDK 连接隐藏桌面进程，不能用独立服务替代新版桌面桥接测试。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const load = createRequire(new URL('../packages/superconnectx-mcp/package.json', import.meta.url))
const { Client } = load('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = load('@modelcontextprotocol/sdk/client/streamableHttp.js')

export async function checkDesktopMcp(dir, child, pty, cx) {
  const toolCounts = {}
  let previous
  const encodings = []
  for (const phase of ['read', 'write', 'rotate', 'full', 'upload']) {
    const file = join(dir, 'lab-' + phase + '.json')
    while (!existsSync(file)) {
      if (child.exitCode != null || child.signalCode) throw Error('隐藏进程未完成 MCP ' + phase)
      await delay(25)
    }
    const { port, token } = JSON.parse(readFileSync(file, 'utf8'))
    const endpoint = new URL('http://127.0.0.1:' + port + '/mcp')
    const headers = { Authorization: 'Bearer ' + token }
    async function post(extra) {
      return (
        await fetch(endpoint, {
          method: 'POST',
          headers: extra,
          body: '{}',
          signal: AbortSignal.timeout(2500)
        })
      ).status
    }
    if (previous) assert.equal(await post(previous), 401)
    previous = headers
    assert.equal(await post({}), 401)
    assert.equal(await post({ ...headers, Origin: 'https://example.invalid' }), 403)
    async function connect() {
      const client = new Client({ name: 'desktop-ci', version: '1.0.0' })
      await client.connect(
        new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } })
      )
      return client
    }
    const client = await connect()
    const call = (name, args = {}, who = client) => who.callTool({ name, arguments: args })
    const value = async (...args) => {
      const result = await call(...args)
      assert.ok(
        !result.isError,
        'MCP 工具失败 ' + args[0] + ' ' + result.content[0].text.slice(0, 150)
      )
      return JSON.parse(result.content[0].text).data
    }
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name)
      toolCounts[phase] = tools.length
      assert.equal(tools.length, { read: 11, write: 18, rotate: 18, full: 19, upload: 20 }[phase])
      assert.equal(tools.includes('session_send'), phase !== 'read')
      assert.equal(tools.includes('session_start_saved'), phase !== 'read')
      assert.equal(tools.includes('session_stop'), phase === 'full' || phase === 'upload')
      assert.equal(tools.includes('session_upload_file'), phase === 'upload')
      if (phase === 'upload') {
        const [ftp] = await value('session_list')
        assert.equal(ftp.connectionType, 'ftp')
        const lease = { sessionId: ftp.sessionId, ownerId: 'upload-ci' }
        const args = { ...lease, localFilePath: join(dir, 'upload.bin'), remoteFileName: 'mcp.bin' }
        assert.ok((await call('session_upload_file', args)).isError)
        await value('session_acquire_write_lease', lease)
        assert.ok(
          (
            await call('session_upload_file', {
              ...args,
              localFilePath: join(dir, 'different.bin')
            })
          ).isError
        )
        assert.ok((await value('session_upload_file', args)).success)
        assert.ok((await value('session_release_write_lease', lease)).released)
        writeFileSync(join(dir, 'lab-upload.ok'), 'ok')
        continue
      }
      const [session] = await value('session_list')
      assert.equal(session.connectionType, 'loop')
      const { sessionId } = session
      if (cx && ['read', 'write'].includes(phase)) {
        const gui = async (...args) =>
          JSON.parse(
            (
              await promisify(execFile)(
                cx,
                ['--config-dir', dir, 'gui', '--port', String(port), '--json', ...args],
                { env: { ...process.env, SCX_MCP_TOKEN: token }, timeout: 10000 }
              )
            ).stdout
          )
        assert.equal((await gui('ls'))[0].sessionId, sessionId)
        assert.ok(Array.isArray((await gui('read', sessionId)).lines))
        if (phase === 'read') await assert.rejects(gui('send', sessionId, 'denied'), { code: 4 })
        else assert.ok((await gui('send', sessionId, 'cx-loopback\r\n')).success)
      }
      const who = { sessionId, ownerId: 'suite' }
      const send = { ...who, command: 'not-allowed' }
      assert.ok((await call('session_send', send)).isError)
      if (phase === 'full') {
        await value('session_acquire_write_lease', who)
        assert.ok((await call('session_stop', who)).isError)
        assert.equal((await value('session_list'))[0].sessionId, sessionId)
        const connectionId = JSON.parse(readFileSync(join(dir, 'profiles.json'), 'utf8')).find(
          (p) => p.endpoint.kind === 'loop'
        ).id
        assert.ok(Number.isSafeInteger(connectionId))
        const ai = await value('session_start_saved', { connectionId, ownerId: 'suite' })
        assert.equal(ai.owner, 'ai')
        const target = { sessionId: ai.sessionId, ownerId: 'suite' }
        await value('session_acquire_write_lease', target)
        assert.ok((await call('session_stop', target)).isError)
        assert.ok((await value('session_stop', { ...target, confirm: true })).success)
        assert.equal((await value('session_list')).length, 1)
        if (pty) {
          // 仅在枚举结果精确匹配本次独占 PTY 时才能按 COM 别名打开和发送。
          const ports = await value('serial_list_ports')
          assert.deepEqual(
            ports.map((p) => [p.path, p.displayName]),
            [[pty, 'COM1']]
          )
          const serial = await value('session_start_port', {
            port: 'com1',
            ownerId: 'suite',
            baudRate: 115200
          })
          assert.equal(serial.endpoint, pty)
          const lease = { sessionId: serial.sessionId, ownerId: 'suite' }
          await value('session_acquire_write_lease', lease)
          const sent = await value('session_run_template_command', {
            ...lease,
            templateId: 'generic.serial',
            commandId: 'version'
          })
          assert.ok(sent.success)
          const reply = await value('session_send_and_wait', {
            ...lease,
            command: 'TEMP=25\r\n',
            wait: { type: 'regex', pattern: 'TEMP=[0-9]+', timeoutMs: 1500 }
          })
          assert.ok(reply.success)
          assert.ok((await value('session_stop', { ...lease, confirm: true })).success)
        }
        assert.ok((await value('session_stop', { ...who, confirm: true })).success)
        assert.deepEqual(await value('session_list'), [])
      }
      if (phase === 'read') {
        const ports = await value('serial_list_ports')
        if (process.platform !== 'win32') assert.equal(ports[0].displayName, 'COM1')
        assert.equal((await value('template_get', { id: 'generic.serial' })).id, 'generic.serial')
        assert.ok((await call('session_acquire_write_lease', who)).isError)
      }
      if (phase === 'write') {
        const second = await connect()
        try {
          await value('session_acquire_write_lease', who)
          assert.ok((await call('session_send', send, second)).isError)
          for (const [encoding, command] of [
            ['hex', '48 45 58 0D 0A'],
            ['base64', 'QjY0DQo=']
          ]) {
            const pattern = encoding === 'hex' ? 'HEX' : 'B64'
            const response = await value('session_send_and_wait', {
              ...who,
              encoding,
              command,
              wait: { type: 'literal', pattern, timeoutMs: 1500 }
            })
            assert.ok(response.success && response.matchedLine.includes(pattern))
            encodings.push(encoding)
          }
          const bad = await call('session_send', { ...who, encoding: 'hex', command: '0' })
          assert.ok(bad.isError)
          assert.equal(JSON.parse(bad.content[0].text).data.error.code, 'INVALID_INPUT')
          const command = 'error token=fixture-only\r\nnext line\r\n'
          const reply = await value('session_send_and_wait', {
            ...who,
            command,
            wait: { type: 'literal', pattern: 'error', timeoutMs: 1500 }
          })
          assert.ok(reply.success && !JSON.stringify(reply).includes('fixture-only'))
          assert.match(reply.matchedLine, /error/)
          const noMatch = await value('session_send_and_wait', {
            ...who,
            command: 'OK\r\n',
            wait: { type: 'literal', pattern: 'error', timeoutMs: 120 }
          })
          assert.ok(noMatch.timeout && !noMatch.success)
          for (const name of [
            'log_tail',
            'session_read',
            'log_search',
            'log_summarize',
            'log_find_anomalies',
            'log_analyze',
            'log_compare'
          ]) {
            const input =
              name === 'log_compare'
                ? { leftSessionId: sessionId, rightSessionId: sessionId }
                : { sessionId }
            if (name === 'log_search') input.query = 'error'
            if (name === 'log_analyze') input.templateId = 'generic.serial'
            const result = await value(name, input)
            assert.ok(!JSON.stringify(result).includes('fixture-only'))
            if (name === 'session_read') assert.ok(result.lines.join('\n').includes('REDACTED'))
            if (name === 'log_analyze') assert.equal(result.events[0].eventId, 'error')
          }
          assert.ok((await value('session_release_write_lease', who)).released)
          assert.ok((await call('session_send', send)).isError)
        } finally {
          await second.close()
        }
      }
    } finally {
      await client.close()
    }
    writeFileSync(join(dir, 'lab-' + phase + '.ok'), 'ok')
  }
  console.log('桌面 MCP 客户端只读、写租约、日志脱敏、模板、令牌轮换和 FTP 上传通过')
  return { toolCounts, encodings, serialAliasTested: !!pty }
}
