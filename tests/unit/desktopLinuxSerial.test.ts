import { expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test.runIf(process.platform !== 'win32')('deb 串口授权只在配置时写入，升级保留，卸载清理', () => {
  const root = mkdtempSync(join(tmpdir(), 'scx-udev-'))
  try {
    const { bundle } = JSON.parse(readFileSync('native/desktop/tauri.linux.conf.json', 'utf8'))
    const deb = bundle.linux.deb
    const rule = join(root, '70-superconnectx-serial.rules')
    const calls = join(root, 'calls')
    writeFileSync(join(root, 'udevadm'), '#!/bin/sh\necho "$*" >> "' + calls + '"\n', {
      mode: 0o755
    })
    const run = (script: string, action: string) => {
      const body = readFileSync(join('native/desktop', script), 'utf8')
      expect(body).toContain('/etc/udev/rules.d')
      execFileSync('/bin/sh', ['-c', body.replaceAll('/etc/udev/rules.d', root), 'test', action], {
        env: { PATH: root + ':/usr/bin:/bin' },
        stdio: 'pipe'
      })
    }
    run(deb.postInstallScript, 'configure')
    const data = readFileSync(rule, 'utf8')
    expect(data.trim().split('\n')).toEqual(
      ['ttyUSB', 'ttyACM', 'ttyAMA', 'rfcomm', 'ttyS'].map(
        (name) => 'SUBSYSTEM=="tty", KERNEL=="' + name + '[0-9]*", TAG+="uaccess"'
      )
    )
    expect(readFileSync(calls, 'utf8')).toContain('trigger --subsystem-match=tty')
    run(deb.postRemoveScript, 'upgrade')
    expect(readFileSync(rule, 'utf8')).toBe(data)
    run(deb.postInstallScript, 'configure')
    expect(readFileSync(rule, 'utf8')).toBe(data)
    run(deb.postRemoveScript, 'remove')
    expect(existsSync(rule)).toBe(false)
    run(deb.postRemoveScript, 'purge')
    // 离线安装保留规则，交互修复必须把刷新失败传回桌面。
    writeFileSync(join(root, 'udevadm'), '#!/bin/sh\nexit 1\n')
    run(deb.postInstallScript, 'configure')
    expect(readFileSync(rule, 'utf8')).toBe(data)
    expect(() => run(deb.postInstallScript, 'repair')).toThrow('无法刷新串口权限')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
