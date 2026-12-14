// 手动操作必须显式选择发布。推送标签则由版本号唯一决定通道。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicKey, repository } from './update-config.mjs'

export const systems = ['macos-15', 'macos-15-intel', 'ubuntu-24.04', 'windows-2022']
export function plan(version, ref, event, choice, key) {
  assert(
    /^2\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version),
    '需要 2.x 版本号'
  )
  const tag = 'v' + version
  const tagged = ref.startsWith('refs/tags/')
  if (tagged) assert.equal(ref, 'refs/tags/' + tag, '标签与 package.json 不匹配')
  else
    assert(event === 'workflow_dispatch' && ref.startsWith('refs/heads/'), '请选择分支或版本标签')
  const channel = version.includes('-') ? 'prerelease' : 'release'
  const mode = event === 'push' ? channel : choice || 'build'
  assert(mode === 'build' || mode === channel, '发布类型与版本号不匹配')
  assert(mode !== 'release' || key, '正式版必须配置升级公钥')
  const signed = mode !== 'build' && !!key
  // 分支无权读取签名环境。转交标签运行后，由该次运行完成 CI 和发布。
  const delegate = signed && !tagged
  const fingerprint = createHash('sha256').update(key).digest('hex')
  return { mode, tag, signed, delegate, fingerprint }
}

export function reusable(run, repo, sha, artifacts, fingerprint) {
  if (
    run.path !== '.github/workflows/ci.yml' ||
    run.event !== 'push' ||
    run.head_sha !== sha ||
    run.head_repository?.full_name !== repo ||
    run.status !== 'completed' ||
    run.conclusion !== 'success'
  )
    return false
  const names = artifacts.filter((a) => !a.expired && a.size_in_bytes > 0).map((a) => a.name)
  return systems.every((os) =>
    ['cli', 'desktop'].every(
      (type) => names.filter((n) => n === type + '-' + os + '-' + fingerprint).length === 1
    )
  )
}

function previous(repo, sha, key) {
  const api = (path) =>
    JSON.parse(
      execFileSync('gh', ['api', 'repos/' + repo + '/actions/' + path], { encoding: 'utf8' })
    )
  const runs = api(
    'workflows/ci.yml/runs?event=push&status=success&head_sha=' + sha + '&per_page=10'
  )
  for (const run of runs.workflow_runs) {
    const { artifacts } = api('runs/' + run.id + '/artifacts?per_page=100')
    if (reusable(run, repo, sha, artifacts, key)) return run.id
  }
  return ''
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const env = process.env
  const repo = repository()
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const result = plan(version, env.GITHUB_REF, env.GITHUB_EVENT_NAME, env.MODE, publicKey(repo))
  let source = ''
  if (result.mode !== 'build' && !result.delegate && env.REUSE_CI !== 'false') {
    try {
      source = previous(repo, env.GITHUB_SHA, result.fingerprint)
    } catch {
      console.log('::warning::无法确认历史 CI，重新构建全部目标')
    }
  }
  for (const [name, value] of Object.entries({ ...result, source })) {
    appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n')
  }
  console.log(
    result.mode,
    result.tag,
    result.delegate ? '转交标签运行' : source ? '复用 CI ' + source : '运行完整 CI'
  )
}
