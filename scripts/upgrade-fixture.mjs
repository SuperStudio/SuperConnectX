// 仅测试时临时生成密钥。私钥不进入测试程序、产物、日志或 Git。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sign } from './sign-updates.mjs'
export function fixtureKeys() {
  const dir = mkdtempSync(join(tmpdir(), 'scx-fixture-key-'))
  try {
    const file = join(dir, 'test')
    execFileSync(
      process.execPath,
      ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'generate', '--ci', '-w', file],
      { stdio: 'ignore' }
    )
    return {
      key: readFileSync(file + '.pub', 'utf8').trim(),
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY: readFileSync(file, 'utf8').trim(),
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ''
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
export function upgradeFixture(dir, repo) {
  const { key, env } = fixtureKeys()
  const [target, suffix] =
    process.platform === 'darwin'
      ? process.arch === 'arm64'
        ? ['darwin-aarch64', 'darwin-arm64.app.tar.gz']
        : ['darwin-x86_64', 'darwin-x64.app.tar.gz']
      : process.platform === 'linux'
        ? ['linux-x86_64', 'linux-x64.deb']
        : ['windows-x86_64', 'win32-x64.exe']
  const name = 'SuperConnectX-v99.0.0-' + suffix
  const path = join(dir, name)
  const bytes = Buffer.from('SCX verified update fixture')
  writeFileSync(path, bytes)
  const signature = sign(path, '99.0.0', env)
  const entry = {
    size: bytes.length,
    signature,
    url: 'https://github.com/' + repo + '/releases/download/v99.0.0/' + name
  }
  writeFileSync(
    join(dir, 'upgrade-test.json'),
    JSON.stringify({ key, manifest: { version: '99.0.0', platforms: { [target]: entry } } })
  )
}
