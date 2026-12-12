// 仅由有权限的维护者显式执行。只创建缺少的环境和密钥，绝不自动替换现有公钥。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { keyDir, repository, parseRemote } from './update-config.mjs'

const repo = repository({ SCX_UPDATE_REPO: process.argv[2] })
const remote = parseRemote(
  execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
)
assert(
  process.argv.length === 3 && process.argv[2] === repo && remote === repo,
  '请显式指定与 origin 一致的 owner/repo'
)
assert(!process.env.CI, '只能在本地初始化签名')
const env = 'scx-release'
const api = 'repos/' + repo
const gh = (args, input) =>
  execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const request = (path, body, method = 'POST') =>
  JSON.parse(
    gh(
      ['api', api + path, ...(body ? ['-X', method, '--input', '-'] : [])],
      body ? JSON.stringify(body) : undefined
    )
  )
assert(request('').permissions.admin, '需要仓库管理权限')
const envPath = '/environments/' + env
if (!request('/environments?per_page=100').environments.some((e) => e.name.toLowerCase() === env)) {
  request(
    envPath,
    { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } },
    'PUT'
  )
}
const policy = request(envPath).deployment_branch_policy
assert(
  policy?.custom_branch_policies && !policy.protected_branches,
  '已有环境的发布策略不匹配，停止'
)
const list = () => request(envPath + '/deployment-branch-policies?per_page=100')
if (list().total_count === 0)
  request(envPath + '/deployment-branch-policies', { name: 'v*', type: 'tag' })
const rules = list()
assert(
  rules.total_count === 1 &&
    rules.branch_policies[0].name === 'v*' &&
    rules.branch_policies[0].type === 'tag',
  '发布环境须仅允许 v* 标签'
)
const vars = () =>
  JSON.parse(gh(['variable', 'list', '-R', repo, '--json', 'name,value'])).find(
    (x) => x.name === 'SCX_UPDATER_PUBLIC_KEY'
  )
const secrets = () =>
  JSON.parse(gh(['secret', 'list', '-R', repo, '--env', env, '--json', 'name'])).map((x) => x.name)
const dir = keyDir(repo)
const key = join(dir, 'updater.key')
const pass = key + '.password'
const names = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']
const initial = vars()
const present = secrets()
if (!existsSync(key)) {
  assert(
    !initial && names.every((n) => !present.includes(n)),
    '已有远端配置，请从安全备份恢复原密钥'
  )
  process.umask(0o077)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  assert(!existsSync(key + '.pub') && !existsSync(pass), '已有本地凭据，停止')
  const password = randomBytes(36).toString('base64url')
  // 不把签名材料输出到终端或 CI 日志。
  writeFileSync(pass, password, { flag: 'wx', mode: 0o600 })
  const { spawnSync } = await import('node:child_process')
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/@tauri-apps/cli/tauri.js',
      'signer',
      'generate',
      '-w',
      key,
      '--ci',
      '-p',
      password
    ],
    { stdio: 'ignore' }
  )
  assert(result.status === 0, '生成失败，请检查本地 Tauri CLI')
  chmodSync(key, 0o600)
}
const pub = readFileSync(key + '.pub', 'utf8').trim()
assert(!initial || initial.value === pub, '已有不同的远端公钥，停止')
assert(initial || names.every((n) => !present.includes(n)), '已有未匹配的远端凭据，停止')
if (!initial) gh(['variable', 'set', 'SCX_UPDATER_PUBLIC_KEY', '-R', repo], pub)
for (const [i, file] of [key, pass].entries()) {
  if (!present.includes(names[i]))
    gh(['secret', 'set', names[i], '-R', repo, '--env', env], readFileSync(file, 'utf8').trim())
}
const saved = secrets()
assert(vars()?.value === pub && names.every((n) => saved.includes(n)), '远端配置不完整')
console.log({
  repository: repo,
  environment: env,
  tag: 'v*',
  directory: dir,
  publicFingerprint: createHash('sha256').update(pub).digest('hex').slice(0, 16),
  configured: true
})
