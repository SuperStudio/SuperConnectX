// 更新源和信任公钥由构建仓库决定。PR 和上游构建无需读取贡献者电脑上的密钥。
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export function parseRemote(url) {
  const pair =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/.exec(
      url
    )?.[1]
  return pair?.replace(/\.git$/, '')
}
// 本机克隆的 origin 常为个人 fork。默认源固定为上游，不因贡献者远端不同而改变信任链。
export function repository(env = process.env) {
  const name = env.SCX_UPDATE_REPO || env.GITHUB_REPOSITORY || 'SuperStudio/SuperConnectX'
  assert(/^[a-zA-Z0-9][\w-]*\/[\w-][\w.-]*$/.test(name), '更新源须为 GitHub 的 owner/repo')
  return name
}
export function keyDir(repo) {
  return join(homedir(), '.config', 'superconnectx-release', repo.toLowerCase())
}
export function publicKey(repo) {
  const file = join(keyDir(repo), 'updater.key.pub')
  const key =
    process.env.SCX_UPDATER_PUBLIC_KEY?.trim() ||
    (!process.env.CI && existsSync(file) ? readFileSync(file, 'utf8').trim() : '')
  if (key) {
    const pub = Buffer.from(key, 'base64').toString('utf8')
    assert(
      /^untrusted comment: minisign public key: [a-fA-F0-9]+\r?\n[A-Za-z0-9+/=]+\s*$/.test(pub) &&
        Buffer.from(pub.split('\n')[1], 'base64').length === 42,
      '升级公钥格式错误'
    )
  }
  return key
}
