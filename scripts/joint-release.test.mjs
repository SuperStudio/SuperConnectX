import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  findRustRun,
  mergeRustAssets,
  nextIndex,
  publishIndex,
  releaseSource
} from './joint-release.mjs'

const commit = 'a'.repeat(40)
const rust = (version, releaseTag = 'v1.2.17') => ({ version, releaseTag, sourceCommit: commit })

test('Electron tag 匹配时才允许发布，Rust 选择必须固定到完整提交', () => {
  assert.equal(releaseSource('v1.2.17', '1.2.17'), '')
  assert.equal(releaseSource('v1.2.17', '1.2.17', { commit }), commit)
  assert.throws(() => releaseSource('v1.2.18', '1.2.17', { commit }), /Electron/)
  assert.throws(() => releaseSource('v2.0.0-12', '2.0.0-12', { commit }), /Electron/)
  assert.throws(() => releaseSource('v1.2.17', '1.2.17', { commit: 'master-rust' }), /完整提交/)
})

test('只从 master-rust 选择对应提交的成功 CI 和正确的签名产物', async () => {
  const repo = 'owner/repo'
  const fingerprint = 'key-hash'
  const reusable = (run, expectedRepo, expectedCommit, artifacts, key) =>
    run.conclusion === 'success' &&
    run.head_repository.full_name === expectedRepo &&
    run.head_sha === expectedCommit &&
    artifacts[0]?.name === key
  const base = {
    head_branch: 'master-rust',
    head_repository: { full_name: repo },
    head_sha: commit,
    conclusion: 'success'
  }
  const calls = []
  const runList = [
    { ...base, id: 1, head_branch: 'wrong' },
    { ...base, id: 2, conclusion: 'failure' },
    { ...base, id: 3, head_sha: 'b'.repeat(40) },
    { ...base, id: 4 },
    { ...base, id: 5 }
  ]
  const read = async (path) => {
    calls.push(path)
    if (path.includes('/workflows/')) return { workflow_runs: runList }
    return { artifacts: [{ name: path.includes('/5/') ? fingerprint : 'expired-or-wrong-key' }] }
  }
  assert.equal(await findRustRun(repo, commit, fingerprint, reusable, read), 5)
  assert(calls[0].includes('branch=master-rust') && calls[0].includes('head_sha=' + commit))
  assert(!calls.some((path) => path.includes('/runs/1/')))
  runList.pop()
  await assert.rejects(findRustRun(repo, commit, fingerprint, reusable, read), /缺少成功/)
})

test('索引只推进 Rust 预览版本，沿用同版本时保留既有地址', () => {
  const old = { stable: { version: '2.0.0' }, preview: rust('2.1.0-9') }
  assert.equal(nextIndex(old, rust('2.1.0-8')), old)
  assert.equal(nextIndex(old, rust('2.1.0-9', 'v1.2.18')), old)
  assert.throws(() => nextIndex(old, { ...old.preview, sourceCommit: 'b'.repeat(40) }), /不同提交/)
  assert.throws(() => nextIndex(old, rust('2.1.0')), /仅允许/)
  assert.throws(() => nextIndex(old, rust('2.1.0-01')), /仅允许/)
  assert.deepEqual(nextIndex(old, rust('2.1.0-10')), { ...old, preview: rust('2.1.0-10') })
  assert.equal(
    nextIndex({ preview: rust('2.1.0-rc.10') }, rust('2.1.0-rc.2')).preview.version,
    '2.1.0-rc.10'
  )
})

test('合并保留 Electron 清单，附件重名时不会部分写入', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scx-assets-test-'))
  try {
    const electronDir = join(dir, 'electron')
    const rustDir = join(dir, 'rust')
    mkdirSync(electronDir)
    mkdirSync(rustDir)
    writeFileSync(join(electronDir, 'latest-mac.yml'), 'electron')
    writeFileSync(join(rustDir, 'latest.json'), 'rust')
    writeFileSync(join(rustDir, 'latest-mac.yml'), 'wrong')
    assert.throws(() => mergeRustAssets(electronDir, rustDir), /重名/)
    assert.deepEqual(readdirSync(electronDir), ['latest-mac.yml'])
    rmSync(join(rustDir, 'latest-mac.yml'))
    mergeRustAssets(electronDir, rustDir)
    assert.equal(readFileSync(join(electronDir, 'latest-mac.yml'), 'utf8'), 'electron')
    assert.equal(readFileSync(join(electronDir, 'latest.json'), 'utf8'), 'rust')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('只有公开预发布的签名附件齐全才写索引，可创建并继续更新专用分支', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scx-index-test-'))
  const cwd = process.cwd()
  const bare = join(dir, 'remote.git')
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git('init', '--bare', bare)
    mkdirSync(join(dir, 'work'))
    process.chdir(join(dir, 'work'))
    git('init')
    git('remote', 'add', 'origin', bare)
    const entry = { ...rust('2.1.0-9'), assets: ['latest.json', 'scx.sig'] }
    const date = '2026-12-14T00:00:00Z'
    const release = {
      id: 77,
      draft: false,
      prerelease: true,
      published_at: date,
      assets: entry.assets.map((name) => ({ name, size: 1, state: 'uploaded' }))
    }
    await assert.rejects(
      publishIndex(entry, async () => ({ ...release, draft: true })),
      /尚未公开/
    )
    const read = (assets) => async (path) => (path.startsWith('/releases/tags/') ? release : assets)
    await assert.rejects(publishIndex(entry, read([])), /缺失签名附件/)
    assert.equal(git('ls-remote', 'origin', 'refs/heads/updates'), '')
    await publishIndex(entry, read(release.assets))
    const ref = () => git('ls-remote', 'origin', 'refs/heads/updates').split('\t')[0]
    const first = ref()
    assert(first)
    await publishIndex(entry, read(release.assets))
    assert.equal(ref(), first)
    await publishIndex({ ...entry, version: '2.1.0-10' }, read(release.assets))
    const updated = ref()
    assert.notEqual(updated, first)
    assert.equal(git('rev-parse', updated + '^'), first)
    assert.deepEqual(JSON.parse(git('show', updated + ':rust.json')), {
      preview: { ...rust('2.1.0-10'), releaseDate: date }
    })
  } finally {
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
})
