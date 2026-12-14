import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { checkData, getPlugins } from '../../apps/superconnectx/src/core/DataCheckEngine'
import { buildHex, sendOptions } from '../../native/desktop/ui/terminalActions.js'

const cx = resolve('native/cx/target/release', process.platform === 'win32' ? 'cx.exe' : 'cx')
const commands = [
  { command: 'AT' },
  { command: '中文', hexMode: false, appendNewline: false, appendCrc: true },
  { command: '00 FF', hexMode: true },
  { command: '01 03 00 00 00 02', hexMode: true, appendCrc: true },
  { command: '31 32 33', hexMode: true, appendNewline: true, appendCrc: true }
].map((row, i) => ({ ...row, id: i + 1, seqNum: i + 1, name: String(i), groupId: 1 }))

it.each(getPlugins().map(({ name }) => name))(
  'cx run 与桌面预设逐字节一致 %s',
  (crcMethod) => {
    const dir = mkdtempSync(join(tmpdir(), 'scx-parity-'))
    try {
      const groups = [{ groupId: 1, name: 'demo', connectionType: 'com' }]
      writeFileSync(join(dir, 'commands.json'), JSON.stringify({ groups, commands }))
      for (const [lineEnding, tail] of Object.entries({ CR: '\r', LF: '\n', CRLF: '\r\n' })) {
        const autoNewline = lineEnding !== 'CR'
        const ports = { COM7: { lineEnding, autoNewline, crcMethod } }
        writeFileSync(join(dir, 'serial-preferences.json'), JSON.stringify({ version: 1, ports }))
        const output = execFileSync(cx, ['--config-dir', dir, 'run', 'COM7', 'demo', '--dry-run'], {
          encoding: 'utf8',
          timeout: 10000
        })
        const expected = commands.map((row) => {
          const options = sendOptions(row, false, autoNewline, true)
          if (options.hex)
            return buildHex(
              row.command,
              options.newline ? lineEnding : '',
              options.crc ? crcMethod : '',
              checkData
            )!.bytes.toUpperCase()
          return Buffer.from(row.command + (options.newline ? tail : ''))
            .toString('hex')
            .toUpperCase()
        })
        expect(
          output
            .trim()
            .split(/\r?\n/)
            .map((line) => line.replaceAll(' ', ''))
        ).toEqual(expected)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  35000
)
