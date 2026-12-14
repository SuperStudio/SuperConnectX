import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const number = '(?:0|[1-9][0-9]*)'
const identifier = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
const prerelease = identifier + '(?:\\.' + identifier + ')*'
const electronTag = new RegExp('^v1\\.' + number + '\\.' + number + '(?:-' + prerelease + ')?$')
const shaPattern = /^[0-9a-f]{40}$/
const previewVersion = new RegExp(
  '^(2)\\.(' + number + ')\\.(' + number + ')-(' + prerelease + ')$'
)
const configPath = 'release-rust.json'
const indexRef = 'refs/heads/updates'

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const encodeJson = (value) => JSON.stringify(value, null, 2) + '\n'

export function releaseSource(tag, version, config) {
  assert(electronTag.test(tag) && tag === 'v' + version, '发布标签必须匹配 Electron 版本')
  if (config === undefined) return ''
  assert(
    config && typeof config.commit === 'string' && shaPattern.test(config.commit),
    'Rust 来源须填写完整提交 SHA'
  )
  return config.commit
}

async function api(path) {
  const response = await fetch(
    'https://api.github.com/repos/' + process.env.GITHUB_REPOSITORY + path,
    {
      headers: {
        authorization: 'Bearer ' + process.env.GH_TOKEN,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
      },
      signal: AbortSignal.timeout(20_000)
    }
  )
  assert(response.ok, 'GitHub API ' + response.status + ' ' + path)
  return response.json()
}

export async function findRustRun(repo, commit, fingerprint, reusable, read = api) {
  const query = new URLSearchParams({
    branch: 'master-rust',
    head_sha: commit,
    event: 'push',
    status: 'success',
    per_page: '10'
  })
  const { workflow_runs } = await read('/actions/workflows/ci.yml/runs?' + query)
  for (const run of workflow_runs) {
    if (run.head_branch !== 'master-rust') continue
    const { artifacts } = await read('/actions/runs/' + run.id + '/artifacts?per_page=100')
    if (reusable(run, repo, commit, artifacts, fingerprint)) return run.id
  }
  throw Error('指定的 master-rust 提交缺少成功的四平台 CI 或产物已失效。请检查升级公钥及 CI。')
}

function comparePart(a, b) {
  const numeric = /^\d+$/
  const aNumber = numeric.test(a)
  const bNumber = numeric.test(b)
  if (aNumber !== bNumber) return aNumber ? -1 : 1
  if (aNumber && a.length !== b.length) return Math.sign(a.length - b.length)
  return a < b ? -1 : Number(a > b)
}

export function nextIndex(index, entry) {
  assert(index && typeof index === 'object' && !Array.isArray(index), 'Rust 索引格式错误')
  const parts = (value) => {
    const match = previewVersion.exec(value)
    assert(match, '联合预发布仅允许 Rust 2.x 预览版本')
    return [...match.slice(1, 4), ...match[4].split('.')]
  }
  const incoming = parts(entry.version)
  const previous = index.preview
  if (previous) {
    const current = parts(previous.version)
    // 旧提交可能晚于新版发完。保持索引单调递增；同版本只允许复用已有包。
    for (let i = 0; i < Math.min(incoming.length, current.length); i++) {
      const cmp = comparePart(incoming[i], current[i])
      if (cmp < 0) return index
      if (cmp > 0) return { ...index, preview: entry }
    }
    if (incoming.length < current.length) return index
    if (incoming.length === current.length) {
      assert(
        !previous.sourceCommit || previous.sourceCommit === entry.sourceCommit,
        '相同 Rust 版本对应不同提交，请递增 Rust 版本'
      )
      return index
    }
  }
  return { ...index, preview: entry }
}

export function mergeRustAssets(assets, rustAssets) {
  const names = readdirSync(rustAssets)
  assert(names.length && names.includes('latest.json'), 'Rust 签名附件缺失')
  for (const name of names) {
    assert(!existsSync(join(assets, name)), '附件重名 ' + name)
  }
  for (const name of names) copyFileSync(join(rustAssets, name), join(assets, name))
}

function git(args, options = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  return result
}

function gitValue(args, options) {
  const result = git(args, options)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function indexHead() {
  const result = git(['ls-remote', '--exit-code', 'origin', indexRef])
  if (result.status === 2) return ''
  assert.equal(result.status, 0, result.stderr)
  gitValue(['fetch', '--no-tags', 'origin', indexRef])
  return gitValue(['rev-parse', 'FETCH_HEAD'])
}

function readIndex(head) {
  const exists = head && gitValue(['ls-tree', head, '--', 'rust.json'])
  return exists ? JSON.parse(gitValue(['show', head + ':rust.json'])) : {}
}

function writeIndexTree(parent, index) {
  const dir = mkdtempSync(join(tmpdir(), 'scx-index-'))
  const options = {
    env: {
      ...process.env,
      GIT_INDEX_FILE: join(dir, 'index'),
      GIT_AUTHOR_NAME: 'github-actions[bot]',
      GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'github-actions[bot]',
      GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com'
    }
  }
  try {
    // 使用独立 Git 索引，首次建立分支和并发重试都不会改动主线工作区。
    gitValue(['read-tree', parent || '--empty'], options)
    const blob = gitValue(['hash-object', '-w', '--stdin'], {
      ...options,
      input: encodeJson(index)
    })
    gitValue(['update-index', '--add', '--cacheinfo', '100644,' + blob + ',rust.json'], options)
    const tree = gitValue(['write-tree'], options)
    return gitValue(
      ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Update Rust preview index'],
      options
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function publishIndex(entry, read = api) {
  const release = await read('/releases/tags/' + encodeURIComponent(entry.releaseTag))
  assert(
    release.draft === false && release.prerelease === true && release.published_at,
    '联合预发布尚未公开'
  )
  const assetsList = await read('/releases/' + release.id + '/assets?per_page=100')
  const filenames = new Set(
    assetsList
      .filter((asset) => asset.state === 'uploaded' && asset.size > 0)
      .map((asset) => asset.name)
  )
  assert(
    entry.assets.includes('latest.json') && entry.assets.every((name) => filenames.has(name)),
    '联合 Release 缺失签名附件'
  )
  const { assets, ...candidate } = entry
  candidate.releaseDate = release.published_at
  let head = indexHead()
  for (let attempt = 0; attempt < 3; attempt++) {
    const index = readIndex(head)
    const next = nextIndex(index, candidate)
    if (next === index) return
    assert(Buffer.byteLength(encodeJson(next)) <= 64 * 1024, 'Rust 索引超过客户端读取上限')
    const commit = writeIndexTree(head, next)
    const push = git(['push', 'origin', commit + ':' + indexRef])
    if (push.status === 0) return
    const latest = indexHead()
    assert.notEqual(head, latest, push.stderr)
    head = latest
  }
  throw Error('Rust 索引多次并发更新，请重试索引任务')
}

async function main(command) {
  const {
    GITHUB_REF_NAME: tag,
    GITHUB_REPOSITORY: repo,
    GITHUB_OUTPUT: output,
    RUST_COMMIT: commit
  } = process.env
  const rust = 'rust-source'
  if (command === 'source') {
    const config = existsSync(configPath) ? readJson(configPath) : undefined
    appendFileSync(
      output,
      'commit=' + releaseSource(tag, readJson('package.json').version, config) + '\n'
    )
  } else if (command === 'plan') {
    const version = readJson(join(rust, 'package.json')).version
    assert(previewVersion.test(version), '联合预发布必须选用 Rust 2.x 预览版')
    const { publicKey } = await import('../rust-source/scripts/update-config.mjs')
    const { reusable } = await import('../rust-source/scripts/release-plan.mjs')
    const key = publicKey(repo)
    assert(key, '请配置仓库变量 SCX_UPDATER_PUBLIC_KEY，再重新运行 Rust CI')
    const fingerprint = createHash('sha256').update(key).digest('hex')
    const run = await findRustRun(repo, commit, fingerprint, reusable)
    nextIndex(readIndex(indexHead()), { version, releaseTag: tag, sourceCommit: commit })
    appendFileSync(output, 'run=' + run + '\nfingerprint=' + fingerprint + '\n')
  } else if (command === 'sign') {
    const { publicKey } = await import('../rust-source/scripts/update-config.mjs')
    const { prepare, releaseNotes } = await import('../rust-source/scripts/sign-updates.mjs')
    const key = publicKey(repo)
    assert(
      key && createHash('sha256').update(key).digest('hex') === process.env.RUST_KEY_FINGERPRINT,
      '签名公钥已变动，请重新运行 Rust CI'
    )
    assert.equal(gitValue(['-C', rust, 'rev-parse', 'HEAD']), commit)
    const version = readJson(join(rust, 'package.json')).version
    const notes = readFileSync(join(rust, 'latest.md'), 'utf8')
    const [heading, ...body] = notes.split(/\r?\n/)
    assert.equal(heading, '# v' + version, 'Rust 发布说明和源码版本不匹配')
    const assets = resolve('rust-assets')
    const cli = resolve('rust-cli')
    const entryPath = resolve('rust-entry.json')
    const notesPath = resolve('rust-notes.md')
    process.chdir(rust)
    prepare(assets, version, repo, key, process.env, notes, cli, tag)
    unlinkSync(join(assets, 'SHA256SUMS')) // 最终发布步骤统一计算两套附件的校验和。
    const entry = {
      version,
      releaseTag: tag,
      sourceCommit: commit,
      releaseNotes: body.join('\n').trim().slice(0, 8000),
      assets: readdirSync(assets)
    }
    writeFileSync(entryPath, encodeJson(entry))
    const rustNotes = releaseNotes(repo, version, notes, true, tag)
      .split(/\r?\n/)
      .slice(1)
      .join('\n')
    writeFileSync(
      notesPath,
      '## Rust ' + version + ' 预览版\n\n来源提交 `' + commit + '`\n' + rustNotes
    )
  } else if (command === 'merge') {
    mergeRustAssets('release-assets', 'rust-assets')
    const electronNotes = readFileSync('latest.md', 'utf8')
    const rustNotes = readFileSync('rust-meta/rust-notes.md', 'utf8')
    const entry = readJson('rust-meta/rust-entry.json')
    assert.equal(entry.releaseTag, tag)
    assert(previewVersion.test(entry.version), 'Rust 预览版元数据无效')
    appendFileSync(output, 'version=' + entry.version + '\n')
    writeFileSync('release-notes.md', electronNotes.trimEnd() + '\n\n' + rustNotes)
  } else if (command === 'publish-index') {
    const entry = readJson('rust-meta/rust-entry.json')
    assert.equal(entry.releaseTag, tag)
    assert.equal(entry.sourceCommit, commit)
    await publishIndex(entry)
  } else {
    throw Error('未知联合发布步骤 ' + command)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main(process.argv[2])
}
