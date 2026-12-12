// 将本轮测试通过的包复制到单独目录。历史版本留在 Cargo 输出目录，避免 CI 意外上传旧产物。
import {
  mkdtempSync,
  symlinkSync,
  rmSync,
  renameSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

// 直接从经过回归的 .app 制作拖放安装镜像。不启动 Finder，不覆盖用户的应用目录。
function macInstaller(dir, product, output) {
  const tmp = mkdtempSync(join(dir, '.dmg-'))
  try {
    const source = join(tmp, 'src')
    mkdirSync(source)
    execFileSync('/usr/bin/ditto', ['--norsrc', product, join(source, 'SuperConnectX.app')])
    symlinkSync('/Applications', join(source, 'Applications'))
    const image = join(tmp, 'installer.dmg')
    execFileSync('/usr/bin/hdiutil', [
      'create',
      '-quiet',
      '-fs',
      'HFS+',
      '-volname',
      'SuperConnectX',
      '-srcfolder',
      source,
      '-format',
      'UDZO',
      image
    ])
    execFileSync('/usr/bin/hdiutil', ['verify', '-quiet', image])
    renameSync(image, output)
    console.log('已校验安装镜像', output)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
export function stage(cwd, product) {
  const version = JSON.parse(readFileSync(join(cwd, '../../package.json'), 'utf8')).version
  const dir = join(cwd, 'target/distribution')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, 'SuperConnectX-v' + version + '-' + process.platform + '-' + process.arch)
  const output = dest + { darwin: '.zip', win32: '.exe', linux: '.deb' }[process.platform]
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', product, output])
    execFileSync('/usr/bin/unzip', ['-tq', output])
    macInstaller(dir, product, dest + '.dmg')
    // Tauri 更新器使用含单个 .app 的 tar.gz。与手动安装包来自同一份已验收程序。
    const archive = dest + '.app.tar.gz'
    execFileSync(
      '/usr/bin/tar',
      ['-czf', archive, '-C', join(product, '..'), 'SuperConnectX.app'],
      { env: { ...process.env, COPYFILE_DISABLE: '1' } }
    )
    const list = execFileSync('/usr/bin/tar', ['-tzf', archive], { encoding: 'utf8' })
      .trim()
      .split('\n')
    assert(
      list.every((item) => item.startsWith('SuperConnectX.app/')) &&
        list.includes('SuperConnectX.app/Contents/MacOS/superconnectx') &&
        list.includes('SuperConnectX.app/Contents/MacOS/cx')
    )
  } else copyFileSync(product, output)
  console.log('已验证产物', output)
}

export function findProduct(cwd, format, started) {
  const dir = join(cwd, 'target/release/bundle', format === 'app' ? 'macos' : format)
  if (format === 'app') return join(dir, 'SuperConnectX.app')
  const ext = format === 'deb' ? '.deb' : '.exe'
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(ext))
    .map((name) => join(dir, name))
    .filter((file) => {
      const stat = statSync(file)
      return stat.size > 0 && stat.mtimeMs >= started - 1000
    })
  assert.equal(files.length, 1, '未找到唯一的新打包文件')
  return files[0]
}
