// 只推送已经提交的版本。测试与打包由标签流水线负责，绝不删除或覆盖旧标签。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { repository, parseRemote } from './update-config.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const tag = 'v' + JSON.parse(readFileSync('package.json', 'utf8')).version
const ref = 'refs/tags/' + tag
git('check-ref-format', ref)
assert.equal(
  readFileSync('latest.md', 'utf8').split(/\r?\n/)[0].trim(),
  '# ' + tag,
  'latest.md 与版本号不匹配'
)
const commit = git('rev-parse', 'HEAD')
const dirty = !!git('status', '--porcelain')
const exists = !!git('tag', '--list', tag)
// 发布指向与构建源一致的仓库，避免 origin 是私人 fork 时意外向另一端打标签。
const repo = repository()
const remote = git('remote')
  .split(/\r?\n/)
  .find((r) => parseRemote(git('remote', 'get-url', '--push', r)) === repo)
assert(remote, '请为 ' + repo + ' 配置推送远端')
console.log({ tag, commit, dirty, exists, repo, remote })
if (process.argv[2] === '--dry-run') process.exit(0)
assert.equal(process.argv.length, 2, '只支持 --dry-run')
assert(!dirty, '请先提交要发布的更改')
assert(!exists, '本地已有该版本标签，请检查版本号')
execFileSync('git', ['push', remote, commit + ':' + ref], { stdio: 'inherit' })
