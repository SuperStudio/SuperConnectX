import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import ComClient from '@/main/protocol/ComClient'
import ProtocolLogger from '@/main/utils/ProtocolLogger'
import type { MockSerialPort } from '../__mocks__/serialport'

// 模拟多路突发输入。分行器会将 CRLF 转为 LF，因此这里校验规范化后的文本。
it.each([1, 4, 8, 16])('replays %i serial streams while exporting a snapshot', async count => {
  const root = mkdtempSync(join(tmpdir(), 'scx-replay-'))
  const logger = new ProtocolLogger()
  const client = new ComClient()
  logger.setLogDir(root)
  const started = performance.now()
  try {
    const streams = await Promise.all(Array.from({ length: count }, async (_, index) => {
      const id = 'COM' + (index + 1)
      const file = logger.createConnLogFile(id, id)
      const received: string[] = []
      const lines = Array.from({ length: 2048 }, (_, i) => id + '-' + i + '-中文😀-' + 'x'.repeat(32))
      const input = Buffer.from(lines.map((line, i) => line + (i % 2 ? '\r\n' : '\n')).join(''))
      await client.start(
        { sessionId: id, comName: id, host: '', port: 0, username: '', password: '', packetTimeout: 0 },
        ({ data }: { data: string }) => received.push(data),
        () => {},
        (text: string) => logger.appendToConnLog(text, id, false)
      )
      const port = client.serialConnections.get(id)!.port as unknown as MockSerialPort
      return { id, file, input, port, received, lastLine: lines.at(-1)!, expected: lines.join('\n') }
    }))

    const longest = Math.max(...streams.map(s => s.input.length))
    for (let i = 0; i < longest; i += 257) {
      for (const stream of streams) {
        if (i < stream.input.length) stream.port.simulateData(stream.input.subarray(i, i + 257))
      }
    }
    await vi.waitFor(() => expect(streams.every(s => s.received.at(-1)?.endsWith(s.lastLine))).toBe(true), { timeout: 5000, interval: 10 })
    const target = join(root, 'snapshot.log')
    let injected = false
    const result = await logger.copyLogFile(streams[0].id, target, percent => {
      if (injected || percent >= 100) return
      injected = true
      for (const s of streams) s.port.simulateData(s.id + '-after\n')
    })
    expect(result.success && injected).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(streams[0].expected + '\n')
    await vi.waitFor(() => expect(streams.every(s => s.received.at(-1) === s.id + '-after')).toBe(true),
      { timeout: 5000, interval: 10 })
    for (const s of streams) {
      const expected = s.expected + '\n' + s.id + '-after'
      expect(s.received.join('\n')).toBe(expected)
      expect(logger.flushConnLog(s.id)).toBe(true)
      expect(readFileSync(join(root, s.file), 'utf8')).toBe(expected + '\n')
    }
    console.info('Replay', { ports: count, lines: count * 2049, elapsedMs: Math.round(performance.now() - started) })
  } finally {
    for (const id of client.serialConnections.keys()) await client.disconnect(id)
    logger.flush()
    rmSync(root, { recursive: true, force: true })
  }
})
