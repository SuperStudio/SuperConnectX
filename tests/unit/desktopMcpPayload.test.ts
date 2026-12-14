import { afterEach, expect, it, vi } from 'vitest'
import { mapErrorToMcp } from '../../packages/superconnectx-mcp/src/result'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function bridge(mode = 'write', allowExport = false) {
  vi.resetModules()
  const invoke = vi.fn().mockResolvedValue([0, 'OK'])
  vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
  const { dispatcher } = await import('../../native/desktop/ui/mcpTools.js')
  const dispatch = dispatcher(
    { list: () => [{ sessionId: '7' }, { sessionId: '8' }], testing: () => true },
    mode,
    allowExport
  )
  async function call(name: string, args = {}, client = 'owner') {
    const result = await dispatch(
      {
        method: 'tools/call',
        client,
        request: 'test',
        params: {
          name,
          arguments: name === 'session_list' ? {} : { sessionId: '7', ownerId: 'user', ...args }
        }
      },
      () => true
    )
    return JSON.parse(result.content[0].text).data
  }
  return { invoke, call }
}

it.each([
  ['hex', '00 fF'],
  ['base64', 'AP8=']
])('MCP %s 原样传递 NUL 和 FF，等待应答也不转码', async (encoding, command) => {
  const { call, invoke } = await bridge()
  await call('session_acquire_write_lease')
  expect((await call('session_send', { encoding, command })).success).toBe(true)
  expect(invoke).toHaveBeenCalledWith('session_send', { id: 7, data: [0, 255] })
  const wait = { type: 'literal', pattern: 'OK', timeoutMs: 100 }
  expect((await call('session_send_and_wait', { encoding, command, wait })).matchedLine).toBe('OK')
  expect(invoke).toHaveBeenCalledWith('mcp_wait', {
    id: 7,
    data: [0, 255],
    regex: false,
    pattern: 'OK',
    timeoutMs: 100
  })
})

it('非法编码、无租约、跨客户端和只读请求均不写设备', async () => {
  const { call, invoke } = await bridge()
  const args = { encoding: 'hex', command: '00' }
  expect((await call('session_send', args)).error.code).toBe('SESSION_WRITE_LOCKED')
  await call('session_acquire_write_lease')
  expect((await call('session_send', args, 'other')).error.code).toBe('SESSION_WRITE_LOCKED')
  for (const [encoding, command] of [
    ['hex', '0'],
    ['hex', 'xx'],
    ['hex', ' '],
    ['base64', 'A==='],
    ['base64', 'AB=='],
    ['unknown', 'xx']
  ]) {
    expect((await call('session_send', { encoding, command })).error).toMatchObject({
      code: 'INVALID_INPUT',
      retryable: false
    })
  }
  expect(invoke).not.toHaveBeenCalled()
  const read = await bridge('read-only')
  expect((await read.call('session_send', args)).error.code).toBe('PERMISSION_DENIED')
  expect(read.invoke).not.toHaveBeenCalled()
})

it('MCP 默认文本与显式 utf8 保留文本脱敏路径', async () => {
  const { call, invoke } = await bridge()
  await call('session_acquire_write_lease')
  for (const encoding of [undefined, 'utf8']) {
    await call('session_send', { encoding, command: '中文' })
    expect(invoke).toHaveBeenLastCalledWith('session_send', { id: 7, text: '中文' })
  }
  expect(invoke).toHaveBeenCalledTimes(2)
  for (const msg of ['Invalid hex payload', 'Invalid base64 payload', 'Invalid baud rate'])
    expect(mapErrorToMcp(new Error(msg))).toMatchObject({ code: 'INVALID_INPUT', retryable: false })
})

it('等待回复期间同一会话的写入排队，出队时必须仍有租约', async () => {
  const { call, invoke } = await bridge()
  await call('session_acquire_write_lease')
  let finish!: (result: unknown) => void
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const first = call('session_send_and_wait', {
    command: 'one',
    wait: { type: 'literal', pattern: 'OK', timeoutMs: 100 }
  })
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  const next = call('session_send', { command: 'two' })
  await call('session_release_write_lease')
  expect(invoke).toHaveBeenCalledTimes(1)
  finish([0, 'OK'])
  expect((await first).matchedLine).toBe('OK')
  expect((await next).error.code).toBe('SESSION_WRITE_LOCKED')
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('FTP 上传需要完整权限、导出授权和 FTP 会话租约', async () => {
  const args = { sessionId: 'ftp-1', localFilePath: '/tmp/test', remoteFileName: 'test' }
  for (const mode of ['write', 'full']) {
    const off = await bridge(mode, mode === 'write')
    expect((await off.call('session_upload_file', args)).error.code).toBe('PERMISSION_DENIED')
    expect(off.invoke).not.toHaveBeenCalled()
  }
  const { call, invoke } = await bridge('full', true)
  invoke.mockResolvedValueOnce('ftp-1')
  expect(await call('session_list')).toContainEqual(expect.objectContaining({ sessionId: 'ftp-1' }))
  expect((await call('session_upload_file', args)).error.code).toBe('SESSION_WRITE_LOCKED')
  await call('session_acquire_write_lease', { sessionId: 'ftp-1' })
  invoke.mockResolvedValueOnce('one-time')
  await call('session_upload_file', args)
  expect(invoke).toHaveBeenCalledWith('ftp_authorize', args)
  expect(invoke).toHaveBeenLastCalledWith('ftp_export', { ticket: 'one-time' })
  invoke.mockImplementationOnce(async () => {
    await call('session_release_write_lease', { sessionId: 'ftp-1' })
    return 'revoked'
  })
  expect((await call('session_upload_file', args)).error.code).toBe('SESSION_WRITE_LOCKED')
  expect(invoke).not.toHaveBeenCalledWith('ftp_export', { ticket: 'revoked' })
  invoke.mockResolvedValueOnce(null)
  await call('session_list')
  expect((await call('session_upload_file', args)).error.code).toBe('SESSION_NOT_FOUND')
})

it('同一会话严格按到达顺序发送，前一条失败后继续，其他会话无需等待', async () => {
  const { call, invoke } = await bridge()
  await call('session_acquire_write_lease')
  await call('session_acquire_write_lease', { sessionId: '8' })
  let fail!: (e: Error) => void
  let start!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  invoke.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject
        start()
      })
  )
  const first = call('session_send', { command: 'first' })
  await started
  const second = call('session_send', { command: 'second' })
  const third = call('session_send', { command: 'third' })
  const other = await call('session_send', { sessionId: '8', command: 'other' })
  expect(other.success).toBe(true)
  expect(invoke.mock.calls.map(([, payload]) => payload.text)).toEqual(['first', 'other'])
  fail(new Error('fixture failure'))
  expect((await first).error.code).toBe('INTERNAL_ERROR')
  expect((await second).success).toBe(true)
  expect((await third).success).toBe(true)
  expect(invoke.mock.calls.map(([, payload]) => payload.text)).toEqual([
    'first',
    'other',
    'second',
    'third'
  ])
})
