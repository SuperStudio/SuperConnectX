// 隐藏窗口实际打开 PTY 后再启动 CLI。没有共享句柄时绝不能改成直接打开端口。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function checkDesktopSessions(dir, child, pty, cx) {
  const request = async (...args) =>
    JSON.parse(
      (await promisify(execFile)(cx, ['--config-dir', dir, ...args, '--json'], { timeout: 5000 }))
        .stdout
    )
  async function waitFor(phase) {
    const path = join(dir, 'cli-' + phase)
    while (!existsSync(path)) {
      if (child.exitCode != null || child.signalCode)
        throw Error('桌面窗口未到达串口回归阶段 ' + phase)
      await delay(25)
    }
    return () => writeFileSync(path + '.ok', 'ok')
  }
  const resume = await waitFor('opened')
  const rows = await request('ps')
  const desktop = rows.filter((row) => row.owner === 'desktop' && row.target === pty)
  assert.equal(desktop.length, 1, '应当只有桌面持有测试串口')
  const { id, settings } = desktop[0]
  assert.equal(settings.baud, 9600)
  const cmd = ['send', '--session', id, 'CX-DESKTOP']
  const preview = await request(...cmd, '--dry-run')
  assert.equal(preview.hex, '43 58 2D 44 45 53 4B 54 4F 50 0D 0A')
  assert.equal(preview.resolutionSource, 'session')
  assert.equal((await request('logs', id)).next, 0)
  const result = await request(...cmd, '--expect', 'CX-DESKTOP', '--timeout', '2s')
  assert.equal(result.sent, 12)
  assert.equal(Buffer.from(result.base64, 'base64').toString(), 'CX-DESKTOP\r\n')
  const template = await request('log-template')
  template.metrics = [{ name: 'echo', type: 'text', pattern: '^(?P<value>CX-DESKTOP)$' }]
  const file = join(dir, 'live-dashboard.json')
  writeFileSync(file, JSON.stringify(template))
  const dashboard = ['dashboard', '--session', id, '--template', file]
  const reading = await request(...dashboard)
  assert.equal(reading.dashboard[0].metrics[0].value, 'CX-DESKTOP')
  assert.equal(reading.window.next, 12)
  // 实际设备可能回显命令，日志中只能出现来自设备的一份原始字节。
  const raw = Buffer.from([0, 255, 128, 13, 10])
  const binary = await request(
    'send',
    '--session',
    id,
    '00 FF 80 0D 0A',
    '--hex',
    '--timeout',
    '2s'
  )
  assert.deepEqual(Buffer.from(binary.base64, 'base64'), raw)
  const log = await request('logs', id)
  assert.deepEqual(
    Buffer.from(log.base64, 'base64'),
    Buffer.concat([Buffer.from('CX-DESKTOP\r\n'), raw])
  )
  await assert.rejects(request('close', id), { code: 4 })
  resume()
  const finish = await waitFor('closed')
  assert.ok(!(await request('ps')).some((row) => row.id === id))
  await assert.rejects(request('send', '--session', id, 'STALE', '--no-wait'), { code: 3 })
  await assert.rejects(request(...dashboard), { code: 3 })
  finish()
  console.log('桌面自动发布、独立 cx 预演和文本/HEX 收发、关闭后旧 ID 失效通过')
  return { desktopSerial: true, cliBackground: true, encodings: ['text', 'hex'] }
}
