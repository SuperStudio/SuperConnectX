// 签名只在发布作业执行。用独立的 Node 加密实现复核 Tauri 签名和受保护的版本号。
import assert from 'node:assert/strict'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync, lstatSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { plan } from './release-plan.mjs'
import { repository, publicKey } from './update-config.mjs'

const targets = {
  'darwin-aarch64': 'darwin-arm64.app.tar.gz',
  'darwin-x86_64': 'darwin-x64.app.tar.gz',
  'windows-x86_64': 'win32-x64.exe',
  'linux-x86_64': 'linux-x64.deb'
}
const suffixes = [
  'darwin-arm64.dmg',
  'darwin-x64.dmg',
  'darwin-arm64.zip',
  'darwin-x64.zip',
  'win32-x64-portable.zip',
  'linux-x64-portable.tar.gz',
  ...Object.values(targets)
]
export function verifyPackage(data, pub, signature, version, filename) {
  const decoded = (text) => Buffer.from(text, 'base64').toString('utf8').trim().split(/\r?\n/)
  const key = Buffer.from(decoded(pub)[1], 'base64')
  const [, line, comment, last] = decoded(signature)
  const raw = Buffer.from(line, 'base64')
  assert(
    raw.length === 74 &&
      raw.subarray(0, 2).toString() === 'ED' &&
      key.length === 42 &&
      raw.subarray(2, 10).equals(key.subarray(2, 10)),
    '签名与构建公钥不匹配'
  )
  const verifier = createPublicKey({
    type: 'spki',
    format: 'der',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)])
  })
  const body = raw.subarray(10)
  assert(
    verify(null, createHash('blake2b512').update(data).digest(), verifier, body),
    '文件签名校验失败'
  )
  assert(comment.startsWith('trusted comment: '))
  const trusted = comment.slice('trusted comment: '.length)
  assert(
    verify(
      null,
      Buffer.concat([body, Buffer.from(trusted)]),
      verifier,
      Buffer.from(last, 'base64')
    ),
    '签名附注校验失败'
  )
  assert(
    trusted.split('\t').includes('version:' + version) &&
      trusted.split('\t').includes('file:' + filename),
    '签名与发布版本或文件名不符'
  )
}
export function sign(file, version, env) {
  const child = spawnSync(
    process.execPath,
    ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', '--app-version', version, file],
    { env, stdio: 'ignore' }
  )
  assert.equal(child.status, 0, 'Tauri 签名失败，请核对发布环境中的密钥与口令')
  return readFileSync(file + '.sig', 'utf8').trim()
}
// 独立 CLI 不进入桌面 latest.json，防止安装器错误选择同平台的命令行归档。
export function cliFiles(version) {
  return [
    'darwin-arm64-cli.tar.gz',
    'darwin-x64-cli.tar.gz',
    'linux-x64-cli.tar.gz',
    'win32-x64-cli.zip'
  ]
    .map((s) => 'SuperConnectX-v' + version + '-' + s)
    .sort()
}
function validateAssets(dir, version, cliDir) {
  const prefix = 'SuperConnectX-v' + version + '-'
  const files = readdirSync(dir).sort()
  assert.deepEqual(files, suffixes.map((s) => prefix + s).sort(), '缺失平台产物或混入了旧文件')
  for (const file of files) {
    const st = lstatSync(join(dir, file))
    assert(st.isFile() && st.size > 0 && st.size <= 256 * 1024 * 1024, '发布文件无效 ' + file)
  }
  const cli = cliFiles(version)
  assert.deepEqual(readdirSync(cliDir).sort(), cli, '独立 CLI 附件缺失或版本不符')
  for (const file of cli) {
    const stat = lstatSync(join(cliDir, file))
    assert(stat.isFile() && stat.size > 0 && stat.size <= 64 * 1024 * 1024, 'CLI 归档大小无效')
  }
  return cli
}

// 未配置公钥的测试包只允许手动安装，不能产生任何自动更新元数据。
export function preview(dir, version, cliDir) {
  assert(/^2\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(version), '无签名发布仅允许预发布版本')
  const cli = validateAssets(dir, version, cliDir)
  for (const name of cli) copyFileSync(join(cliDir, name), join(dir, name))
  checksums(dir)
}

export function releaseNotes(repo, version, notes, signed) {
  const base = 'https://github.com/' + repo + '/releases/download/v' + version + '/'
  const link = (label, suffix) =>
    '[' + label + '](' + base + 'SuperConnectX-v' + version + '-' + suffix + ')'
  const rows = [
    ['macOS Apple Silicon', 'darwin-arm64', 'dmg', 'zip'],
    ['macOS Intel', 'darwin-x64', 'dmg', 'zip'],
    ['Windows x64', 'win32-x64', 'exe', 'portable.zip'],
    ['Linux x64', 'linux-x64', 'deb', 'portable.tar.gz']
  ]
  const table = rows.map(([platform, target, installer, archive]) => {
    const cli = target === 'win32-x64' ? 'zip' : 'tar.gz'
    return (
      '| ' +
      [
        platform,
        link(installer.toUpperCase(), target + '.' + installer),
        link(
          archive === 'zip' ? '应用 ZIP' : '免安装版',
          target + (archive === 'zip' ? '.' : '-') + archive
        ),
        link('cx', target + '-cli.' + cli)
      ].join(' | ') +
      ' |'
    )
  })
  const [title, ...body] = notes.split(/\r?\n/)
  return [
    title,
    '',
    ...(signed ? [] : ['> **未签名预发布版**。请手动下载安装。此版本不提供自动更新清单。', '']),
    '## 下载',
    '',
    '| 系统 | 安装包 | 压缩包 | 独立命令行 |',
    '| --- | --- | --- | --- |',
    ...table,
    '',
    '桌面版已包含 cx。下载后可核对 [SHA256SUMS](' + base + 'SHA256SUMS)。',
    ...body
  ].join('\n')
}

export function prepare(dir, version, repo, key, env, notes, cliDir) {
  assert(key && env.TAURI_SIGNING_PRIVATE_KEY, '缺少升级公钥或环境签名密钥')
  const prefix = 'SuperConnectX-v' + version + '-'
  const cli = validateAssets(dir, version, cliDir)
  const platforms = {}
  for (const [target, suffix] of Object.entries(targets)) {
    const name = prefix + suffix
    const file = join(dir, name)
    const signature = sign(file, version, env)
    const bytes = readFileSync(file)
    verifyPackage(bytes, key, signature, version, name)
    platforms[target] = {
      signature,
      url: 'https://github.com/' + repo + '/releases/download/v' + version + '/' + name,
      size: bytes.length
    }
  }
  const manifest = { version, notes, pub_date: new Date().toISOString(), platforms }
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
  for (const file of cli) {
    const target = join(dir, file)
    copyFileSync(join(cliDir, file), target)
    const signature = sign(target, version, env)
    verifyPackage(readFileSync(target), key, signature, version, file)
  }
  // Electron 1.x 的稳定通道通过 js-yaml 读取，JSON 是其可解析的子集。
  if (/^2\.\d+\.\d+$/.test(version)) {
    const channels = {
      'latest.yml': ['win32-x64.exe'],
      'latest-mac.yml': ['darwin-arm64.zip', 'darwin-x64.zip'],
      'latest-linux.yml': ['linux-x64.deb']
    }
    for (const [channel, suffixes] of Object.entries(channels)) {
      const files = suffixes.map((suffix) => {
        const url = prefix + suffix
        const bytes = readFileSync(join(dir, url))
        return {
          url,
          size: bytes.length,
          sha512: createHash('sha512').update(bytes).digest('base64')
        }
      })
      const feed = {
        version,
        files,
        path: files[0].url,
        sha512: files[0].sha512,
        releaseDate: manifest.pub_date,
        releaseNotes: '升级前请备份 1.x 数据。macOS 请解压后手动替换应用。Linux 仅支持 deb。'
      }
      writeFileSync(join(dir, channel), JSON.stringify(feed, null, 2) + '\n')
    }
  }
  checksums(dir)
  return manifest
}

function checksums(dir) {
  const sums = readdirSync(dir)
    .filter((file) => file !== 'SHA256SUMS')
    .sort()
    .map(
      (file) =>
        createHash('sha256')
          .update(readFileSync(join(dir, file)))
          .digest('hex') +
        '  ' +
        file +
        '\n'
    )
    .join('')
  writeFileSync(join(dir, 'SHA256SUMS'), sums)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const repo = repository()
  const key = publicKey(repo)
  const { GITHUB_REF, GITHUB_EVENT_NAME, MODE, TAG, EXPECTED_KEY } = process.env
  const result = plan(version, GITHUB_REF, GITHUB_EVENT_NAME, MODE, key)
  const unsigned = process.argv[2] === '--unsigned-preview'
  assert.equal(result.fingerprint, EXPECTED_KEY, '构建后公钥已改变，请重新构建')
  assert.equal(result.tag, TAG)
  assert.equal(result.mode, MODE)
  assert(
    result.mode !== 'build' && !result.delegate && result.signed === !unsigned,
    '发布模式与签名配置不符'
  )
  assert.equal(repo, process.env.GITHUB_REPOSITORY)
  const notes = readFileSync('latest.md', 'utf8')
  assert.equal(notes.split(/\r?\n/)[0], '# v' + version)
  if (unsigned) preview('release-assets', version, 'cli-assets')
  else prepare('release-assets', version, repo, key, process.env, notes, 'cli-assets')
  writeFileSync('release-notes.md', releaseNotes(repo, version, notes, !unsigned))
  console.log(unsigned ? '未签名测试包与校验和已生成' : '四个平台升级签名、文件名和版本均已核验')
}
