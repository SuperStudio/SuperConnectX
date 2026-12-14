import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { plan, reusable, systems } from './release-plan.mjs'
import { prepare, verifyPackage, cliFiles, preview, releaseNotes } from './sign-updates.mjs'
import { parseRemote, repository } from './update-config.mjs'
import { fixtureKeys } from './upgrade-fixture.mjs'

test('本地默认上游，CI 和显式指定的独立发行源各自隔离', () => {
  assert.equal(repository({}), 'SuperStudio/SuperConnectX')
  assert.equal(repository({ GITHUB_REPOSITORY: 'owner/fork' }), 'owner/fork')
  assert.equal(
    repository({ SCX_UPDATE_REPO: 'owner/demo', GITHUB_REPOSITORY: 'owner/fork' }),
    'owner/demo'
  )
  assert.throws(() => repository({ SCX_UPDATE_REPO: 'https://invalid/repo' }))
})
test('更新源按当前仓库解析，拒绝非 GitHub 路径', () => {
  assert.equal(
    parseRemote('git@github.com:SuperStudio/SuperConnectX.git'),
    'SuperStudio/SuperConnectX'
  )
  assert.equal(parseRemote('https://github.com/example/repo.git'), 'example/repo')
  assert.equal(parseRemote('https://example.com/owner/repo'), undefined)
})
for (const version of ['2.0.0-45', '2.0.0'])
  test(version + ' 临时密钥为四种平台签名，验证不同仓库、错包和降级保护', () => {
    const cli = mkdtempSync(join(tmpdir(), 'scx-cli-'))
    const dir = mkdtempSync(join(tmpdir(), 'scx-updater-'))
    try {
      const { key, env } = fixtureKeys()
      const repo = 'owner/Example'
      assert.throws(() => prepare(dir, version, repo, key, env, ''))
      for (const suffix of [
        'win32-x64.exe',
        'linux-x64.deb',
        'win32-x64-portable.zip',
        'linux-x64-portable.tar.gz',
        ...['arm64', 'x64'].flatMap((arch) =>
          ['zip', 'dmg', 'app.tar.gz'].map((s) => 'darwin-' + arch + '.' + s)
        )
      ]) {
        writeFileSync(join(dir, 'SuperConnectX-v' + version + '-' + suffix), 'test ' + suffix)
      }
      const publish = () => prepare(dir, version, repo, key, env, '测试说明', cli)
      const names = cliFiles(version)
      for (const name of names.slice(1)) writeFileSync(join(cli, name), 'test ' + name)
      assert.throws(publish, /独立 CLI/)
      const wrong = join(cli, cliFiles('1.0.0')[0])
      writeFileSync(wrong, 'old')
      assert.throws(publish, /独立 CLI/)
      rmSync(wrong)
      writeFileSync(join(cli, names[0]), '')
      assert.throws(publish, /CLI 归档/)
      writeFileSync(join(cli, names[0]), 'test')
      // 同一组样本验证无签名分支，清单只能有安装附件和命令行包。
      if (version.includes('-')) {
        preview(dir, version, cli)
        const listing = readdirSync(dir)
        assert.equal(listing.length, 15)
        assert(!listing.some((name) => name.startsWith('latest') || name.endsWith('.sig')))
        const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8')
        assert.equal(sums.trim().split('\n').length, 14)
        for (const name of listing.filter((n) => n !== 'SHA256SUMS')) {
          const digest = createHash('sha256')
            .update(readFileSync(join(dir, name)))
            .digest('hex')
          assert(sums.includes(digest + '  ' + name + '\n'))
        }
        const notes = releaseNotes(repo, version, '# 测试\n更新内容', false)
        assert.match(notes, /未签名预发布版/)
        assert(notes.includes('更新内容'))
        const links = [...notes.matchAll(/\]\((https:[^)]+)\)/g)].map((m) => m[1])
        assert.deepEqual(
          links.sort(),
          listing
            .filter((n) => !n.endsWith('.app.tar.gz'))
            .map((n) => 'https://github.com/' + repo + '/releases/download/v' + version + '/' + n)
            .sort()
        )
        for (const file of [...names, 'SHA256SUMS']) rmSync(join(dir, file))
      } else assert.throws(() => preview(dir, version, cli), /仅允许预发布/)
      assert.throws(() => prepare(dir, version, repo, key, {}, '说明', cli), /缺少/)
      assert.doesNotMatch(releaseNotes(repo, version, '# 测试', true), /未签名/)
      const result = publish()
      for (const name of names) {
        const bytes = readFileSync(join(dir, name))
        const signature = readFileSync(join(dir, name + '.sig'), 'utf8')
        verifyPackage(bytes, key, signature, version, name)
        assert.throws(() => verifyPackage(bytes, key, signature, version, name.replace('-cli', '')))
      }
      assert(!JSON.stringify(result).includes('-cli.'))
      assert(!JSON.stringify(result).includes('-portable.'))
      assert.equal(Object.keys(result.platforms).length, 4)
      const { url, signature } = result.platforms['darwin-aarch64']
      assert(url.startsWith('https://github.com/owner/Example/releases/download/v' + version + '/'))
      const name = url.split('/').at(-1)
      const bytes = readFileSync(join(dir, name))
      assert.throws(() => verifyPackage(bytes, key, signature, '3.0.0', name))
      assert.throws(() => verifyPackage(bytes, key, signature, version, name + '-other'))
      assert.throws(() => verifyPackage(Buffer.from('bad'), key, signature, version, name))
      const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8')
      assert(!sums.includes('SHA256SUMS'))
      assert.equal(sums.trim().split('\n').length, version.includes('-') ? 23 : 26)
      for (const [channel, expected] of Object.entries({
        'latest.yml': ['win32-x64.exe'],
        'latest-mac.yml': ['darwin-arm64.zip', 'darwin-x64.zip'],
        'latest-linux.yml': ['linux-x64.deb']
      })) {
        const path = join(dir, channel)
        if (version.includes('-')) {
          assert.throws(() => readFileSync(path), { code: 'ENOENT' })
          continue
        }
        const raw = readFileSync(path)
        assert(
          sums.includes(createHash('sha256').update(raw).digest('hex') + '  ' + channel + '\n')
        )
        const feed = JSON.parse(raw)
        assert.equal(feed.version, version)
        assert.equal(feed.releaseDate, result.pub_date)
        assert.deepEqual(
          feed.files,
          expected.map((suffix) => {
            const url = 'SuperConnectX-v' + version + '-' + suffix
            const data = Buffer.from('test ' + suffix)
            return {
              url,
              size: data.length,
              sha512: createHash('sha512').update(data).digest('base64')
            }
          })
        )
        assert.equal(feed.path, feed.files[0].url)
        assert.equal(feed.sha512, feed.files[0].sha512)
      }
    } finally {
      rmSync(cli, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

test('手动默认仅构建，版本限制通道，签名只能在匹配的标签上执行', () => {
  const branch = 'refs/heads/master-rust'
  const manual = (mode, key = '', version = '2.0.0-11') =>
    plan(version, branch, 'workflow_dispatch', mode, key)
  assert.equal(manual().mode, 'build')
  assert.equal(manual('build', 'pub').delegate, false)
  assert.equal(manual('prerelease').signed, false)
  assert.equal(manual('prerelease', 'pub').delegate, true)
  assert.equal(manual('release', 'pub', '2.0.0').delegate, true)
  assert.throws(() => manual('release', 'pub'), /发布类型/)
  assert.throws(() => manual('release', '', '2.0.0'), /公钥/)
  assert.throws(() => manual('prerelease', '', '2.0.0'), /发布类型/)
  assert.throws(() => plan('2.0.0', 'refs/tags/v2.0.1', 'push', '', 'pub'), /不匹配/)
  assert.throws(() => plan('2.0.0', 'refs/tags/v2.0.0', 'push', '', ''), /公钥/)
  assert.equal(plan('2.0.0-11', 'refs/tags/v2.0.0-11', 'push', '', '').mode, 'prerelease')
  const tag = plan('2.0.0', 'refs/tags/v2.0.0', 'workflow_dispatch', 'release', 'pub')
  assert(tag.signed && !tag.delegate)
})
test('仅复用本仓库同提交成功的推送 CI，且四端产物完整、有效、公钥相同', () => {
  const repo = 'owner/Example'
  const run = {
    path: '.github/workflows/ci.yml',
    head_repository: { full_name: repo },
    head_sha: 'commit',
    event: 'push',
    status: 'completed',
    conclusion: 'success'
  }
  const artifacts = systems.flatMap((os) =>
    ['desktop', 'cli'].map((type) => ({
      name: type + '-' + os + '-key',
      size_in_bytes: 1,
      expired: false
    }))
  )
  const can = (patch = {}, files = artifacts) =>
    reusable({ ...run, ...patch }, repo, 'commit', files, 'key')
  assert(can())
  for (const patch of [
    { head_sha: 'stale' },
    { head_repository: { full_name: 'fork/demo' } },
    { path: 'other.yml' },
    { event: 'pull_request' },
    { status: 'in_progress' },
    { conclusion: 'failure' }
  ])
    assert(!can(patch))
  assert(!can({}, artifacts.slice(1)))
  for (const patch of [{ expired: true }, { size_in_bytes: 0 }, { name: 'desktop-macos-15-old' }])
    assert(!can({}, [{ ...artifacts[0], ...patch }, ...artifacts.slice(1)]))
})
