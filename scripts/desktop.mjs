// 唯一桌面入口。只有显式 run 才能打开可见窗口。
import { build } from 'vite'
import { createRequire } from 'node:module'
import vue from '@vitejs/plugin-vue'
import { createServer } from 'node:net'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, relative, resolve } from 'node:path'
import {
  cpSync,
  existsSync,
  realpathSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  statSync,
  mkdtempSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { stage, findProduct } from './distribution.mjs'
import { repository, publicKey } from './update-config.mjs'
const repo = repository()
const repoUrl = 'https://github.com/' + repo
process.env.SCX_UPDATE_REPO = repo
process.env.SCX_UPDATER_PUBLIC_KEY = publicKey(repo)
console.log('更新源', repo, process.env.SCX_UPDATER_PUBLIC_KEY ? '已配置验签' : '仅手动安装')

const cwd = fileURLToPath(new URL('../native/desktop/', import.meta.url))
const mode = process.argv[2] || 'build'
if (!['build', 'test', 'run', 'package', 'linux-compat'].includes(mode))
  throw Error('请选择 build、test、package、linux-compat 或 run')
if (process.argv[3] && process.argv[3] !== process.platform) throw Error('请在目标操作系统执行打包')
const manifest = createRequire(import.meta.url)('../package.json')
await build({
  configFile: false,
  define: {
    __SCX_VERSION__: JSON.stringify(manifest.version),
    __APP_BUILD_DATE__: JSON.stringify(
      new Date(
        process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now()
      )
        .toISOString()
        .slice(0, 10)
    ),
    __APP_WIKI_URL__: JSON.stringify(manifest.app_config.WikiUrl),
    __APP_ISSUES_URL__: JSON.stringify(repoUrl + '/issues'),
    __APP_REPOSITORY_URL__: JSON.stringify(repoUrl),
    __APP_JOIN_GROUP_URL__: JSON.stringify(manifest.app_config.JoinGroupUrl),
    __APP_CONTRIBUTORS__: JSON.stringify(manifest.contributors)
  },
  root: join(cwd, 'ui'),
  base: './',
  resolve: {
    alias: {
      '@superx/foundation': join(cwd, '../../packages/foundation/src'),
      '@superx/shared': join(cwd, '../../packages/shared/src'),
      '@renderer': join(cwd, '../../apps/superconnectx/src/renderer/src')
    }
  },
  plugins: [
    vue(),
    {
      name: 'desktop-boundary',
      // 检查实际参与打包的模块树，防止旧宿主通过间接引用混进 WebView。
      generateBundle() {
        const used = new Set()
        const root = resolve(cwd, '../..')
        for (const id of this.getModuleIds()) {
          const file = id.replaceAll('\\', '/')
          const source = relative(root, file.split('?')[0]).replaceAll('\\', '/')
          if (/^(apps|packages|native)\//.test(source) && !source.includes('/node_modules/'))
            used.add(source)
          if (
            source.startsWith('tests/') ||
            file.includes('/legacy/electron/') ||
            file.includes('/node_modules/electron/')
          )
            this.error('桌面包引用了测试或已废弃宿主 ' + file)
        }
        const reports = join(root, 'tests/report')
        mkdirSync(reports, { recursive: true })
        writeFileSync(
          join(reports, 'desktop-modules.json'),
          JSON.stringify([...used].sort(), null, 2) + '\n'
        )
      }
    }
  ],
  build: { outDir: join(cwd, 'dist'), emptyOutDir: true }
})
// 体积分开计量。Vite 产物会压缩嵌入 Rust 可执行文件，不能把两项相加当成下载大小。
const dist = join(cwd, 'dist')
const assets = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
if (assets.some((f) => /^(ts|css|html)\.worker[-.]/.test(f.name)))
  throw Error('桌面包引入了未使用的编辑器语言服务')
if (!assets.some((f) => /^json\.worker[-.]/.test(f.name))) throw Error('缺少 JSON 编辑服务')
const uiBytes = assets.reduce((n, f) => n + statSync(join(f.parentPath, f.name)).size, 0)
console.log('内嵌界面资源（压缩前）', uiBytes, 'bytes')
const options = { cwd, stdio: 'inherit' }
// 跨发行版复测必须运行下载的程序，不允许在 24.04 上重编译待测的 22.04 附件。
const replayDeb = mode === 'linux-compat'
if (replayDeb && process.platform !== 'linux') throw Error('需要 Linux')
if (!replayDeb) execFileSync('cargo', ['build', '--release', '--locked', '-j', '3'], options)
let app = join(
  cwd,
  'target',
  'release',
  'superconnectx' + (process.platform === 'win32' ? '.exe' : '')
)
if (replayDeb) app = join(cwd, 'target/compat/usr/bin/superconnectx')
const executableBytes = statSync(app).size
console.log('桌面可执行文件', executableBytes, 'bytes')
let product, unpacked, testedCli
if (mode === 'package') {
  const started = Date.now()
  const format = { darwin: 'app', win32: 'nsis', linux: 'deb' }[process.platform]
  if (!format) throw Error('当前平台不支持打包')
  // 本地回归可以隔离打包，避免覆盖仍在运行的 macOS 应用。
  let bundleDir = cwd
  if (format === 'app' && process.env.SCX_ISOLATED_BUNDLE === '1') {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'scx-package-')))
    process.once('exit', () => rmSync(root, { recursive: true, force: true }))
    bundleDir = join(root, 'native/desktop')
    mkdirSync(join(bundleDir, 'target/release'), { recursive: true })
    for (const path of [
      'src',
      'Cargo.toml',
      'Cargo.lock',
      'build.rs',
      'tauri.conf.json',
      'dist',
      '../../package.json',
      '../../apps/superconnectx/build',
      'target/release/superconnectx'
    ]) {
      cpSync(join(cwd, path), join(bundleDir, path), { recursive: true })
    }
    for (const name of ['terminal-core', 'log-engine', 'cx'])
      symlinkSync(join(cwd, '..', name), join(bundleDir, '..', name))
  }
  // 打包前准备同次验收的 cx，不能在应用签名后补文件。独立附件和完整包必须逐字节一致。
  const cli = (action, path) =>
    execFileSync(
      process.platform === 'win32' ? 'python' : 'python3',
      ['-B', join(cwd, '../../scripts/python/cx_release.py'), action, path],
      options
    )
  cli('prepare', bundleDir)
  const sidecar = join(bundleDir, 'target/sidecar')
  const binaries = readdirSync(sidecar).filter(
    (name) =>
      name.startsWith(process.arch === 'arm64' ? 'cx-aarch64-' : 'cx-x86_64-') &&
      name.includes({ darwin: 'apple-darwin', win32: 'windows', linux: 'linux' }[process.platform])
  )
  if (binaries.length !== 1) throw Error('无法确定当前打包的 cx')
  testedCli = join(sidecar, binaries[0])
  execFileSync(
    process.execPath,
    [
      join(cwd, '../../node_modules/@tauri-apps/cli/tauri.js'),
      'bundle',
      '--config',
      JSON.stringify({ bundle: { externalBin: ['target/sidecar/cx'] } }),
      '--bundles',
      format,
      '--no-sign',
      ...(format === 'deb' ? [] : ['--no-binary-patching'])
    ],
    { ...options, cwd: bundleDir }
  )
  product = findProduct(bundleDir, format, started)
  // macOS 和 Linux 直接验证包内程序，不安装到系统。Windows 不自动执行安装向导。
  if (format === 'app') app = join(product, 'Contents/MacOS/superconnectx')
  if (format === 'deb') {
    unpacked = mkdtempSync(join(tmpdir(), 'scx-deb-'))
    process.once('exit', () => rmSync(unpacked, { force: true, recursive: true }))
    execFileSync('dpkg-deb', ['-x', product, unpacked], options)
    // 只解包检查维护脚本，不能在 CI 宿主写入系统规则。
    const control = join(unpacked, 'DEBIAN')
    execFileSync('dpkg-deb', ['-e', product, control], options)
    for (const hook of ['postinst', 'postrm']) {
      const file = join(control, hook)
      if (
        !(statSync(file).mode & 0o111) ||
        !readFileSync(file).equals(readFileSync(join(bundleDir, 'src/linux-serial.sh')))
      )
        throw Error('deb 串口权限脚本缺失或不可执行 ' + hook)
    }
    app = join(unpacked, 'usr/bin/superconnectx')
  }
  cli(
    'bundled',
    format === 'nsis'
      ? product
      : format === 'deb'
        ? join(unpacked, 'usr/bin/cx')
        : join(product, 'Contents/MacOS/cx')
  )
}
if (replayDeb) testedCli = join(cwd, 'target/compat/usr/bin/cx')
if (mode === 'test' || mode === 'package' || replayDeb) {
  const start = performance.now()
  // Unix 走真实 serialport 驱动，Windows 无 PTY，使用 Rust 内存回环。
  // 首字节为 NUL 的连接用于模拟设备主动断线，正常回显批次以 ANSI 转义开头。
  const tcp = createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', (chunk) => {
      if (chunk[0] === 0) socket.end()
      else {
        socket.write(chunk)
        socket.pipe(socket)
      }
    })
  })
  const udp = createSocket('udp4')
  udp.on('message', (data, remote) => udp.send(data, remote.port, remote.address))
  // 分片和协商响应由 Rust 单测覆盖。这里先核对真实 TCP 连接的 WILL ECHO 应答。
  const telnet = createServer((socket) => {
    socket.write(Buffer.from([255, 251, 1]))
    // 客户端首包可能先于协商响应，收齐响应再回送用户字节。
    let prefix = Buffer.alloc(0)
    let negotiated = false
    socket.on('data', (chunk) => {
      if (negotiated) {
        socket.write(chunk)
        return
      }
      prefix = Buffer.concat([prefix, chunk])
      const at = prefix.indexOf(Buffer.from([255, 253, 1]))
      if (at < 0) return
      negotiated = true
      socket.write(Buffer.concat([prefix.subarray(0, at), prefix.subarray(at + 3)]))
    })
  })
  const { fixtures } = await import('./tauri-fixtures.mjs')
  const fixture = await fixtures()
  const { upgradeFixture } = await import('./upgrade-fixture.mjs')
  upgradeFixture(fixture.dir, repo)
  let echo, replay, mcp
  // 报告只含阶段和数值统计，日志内容、临时密钥及测试路径不上传。
  const checks = []
  let phase = '准备回环环境'
  let since = start
  function finishPhase(next) {
    const now = performance.now()
    checks.push({ name: phase, durationMs: Math.round(now - since) })
    since = now
    phase = next
  }
  try {
    const env = { ...process.env, SCX_LAB_PIN: fixture.pin, SCX_LAB_TEMP: fixture.dir }
    for (const [kind, server] of Object.entries({
      TCP: tcp,
      UDP: udp,
      TELNET: telnet,
      SSH: fixture.server,
      FTP: fixture.ftp
    })) {
      const ready = once(server, 'listening')
      if (server === udp) udp.bind(0, '127.0.0.1')
      else server.listen(0, '127.0.0.1')
      await ready
      env['SCX_LAB_' + kind] = String(server.address().port)
    }
    if (process.platform !== 'win32') {
      echo = spawn('python3', [join(cwd, '../../scripts/python/serial_echo.py')], {
        stdio: ['pipe', 'pipe', 'inherit']
      })
      const lines = createInterface({ input: echo.stdout })
      const [path] = await Promise.race([
        once(lines, 'line'),
        once(echo, 'exit').then(() => {
          throw Error('伪串口启动失败')
        })
      ])
      env.SCX_LAB_PTY = path
    }
    finishPhase('隐藏窗口终端、工作区和协议回归')
    const { checkDesktopMcp } = await import('./desktop-mcp.mjs')
    const child = spawn(app, ['--smoke'], { ...options, env, timeout: 90000, windowsHide: true })
    const [smokeResult, mcpResult] = await Promise.allSettled([
      once(child, 'exit'),
      checkDesktopMcp(
        fixture.dir,
        child,
        process.platform === 'win32' ? undefined : env.SCX_LAB_PTY,
        testedCli
      )
    ])
    if (smokeResult.status === 'rejected') throw smokeResult.reason
    // WebView 断言失败会连带终止 MCP，优先报告最先失败的断言。
    const failure = join(fixture.dir, 'smoke-failure.json')
    if (existsSync(failure))
      throw Error('窗口回归失败 ' + JSON.parse(readFileSync(failure, 'utf8')))
    if (mcpResult.status === 'rejected') throw mcpResult.reason
    mcp = mcpResult.value
    const [code, signal] = smokeResult.value
    if (code !== 0) throw Error('隐藏窗口测试失败 ' + (signal || code))
    replay = JSON.parse(readFileSync(join(fixture.dir, 'journal-replay.json'), 'utf8'))
    console.log('串口日志回放', replay)
    // 不用绝对耗时卡住不同规格的 CI，只约束数据量和实际挂载的行数。
    if (
      replay.rows !== 12000 ||
      replay.batchSize !== 80 ||
      !(replay.mounted > 0 && replay.mounted <= 384)
    )
      throw Error('日志回放数量错误或渲染节点超出视口预算')
    finishPhase('核对串口分卷与 SSH 认证')
    fixture.check()
    finishPhase('核对 FTP 文件与中断清理')
    fixture.checkFtp()
    finishPhase('重启并读取持久化配置')
    // 第二次启动仅检查持久化结果，避免复用同一进程的内存状态。
    // Linux 在 Xvfb 中要重新启动 GTK 和 WebKit 子进程，单独约束这次冷启动。
    const restoreTimeout = process.platform === 'linux' ? 60000 : 15000
    try {
      execFileSync(app, ['--smoke', '--restore'], {
        ...options,
        env,
        timeout: restoreTimeout,
        windowsHide: true
      })
    } catch (error) {
      if (existsSync(failure))
        throw Error('配置恢复失败 ' + JSON.parse(readFileSync(failure, 'utf8')))
      if (error.code === 'ETIMEDOUT')
        throw Error(phase + '超时，限制 ' + restoreTimeout + ' ms', { cause: error })
      throw error
    }
    finishPhase(null)
    console.log('重启并读取持久化配置通过，用时', checks.at(-1).durationMs, 'ms')
  } finally {
    fixture.ftp.close()
    fixture.server.close()
    fixture.cleanup()
    echo?.stdin.end()
    tcp.close()
    telnet.close()
    udp.close()
    const reports = join(cwd, '../../tests/report')
    mkdirSync(reports, { recursive: true })
    writeFileSync(
      join(reports, 'desktop-smoke.json'),
      JSON.stringify(
        {
          version: manifest.version,
          platform: process.platform,
          arch: process.arch,
          mode,
          serial: process.platform === 'win32' ? 'loop' : 'pty',
          checks,
          uiBytes,
          executableBytes,
          replay,
          mcp,
          failedPhase: phase
        },
        null,
        2
      ) + '\n'
    )
  }
  console.log(
    '隐藏窗口回归通过，系统菜单资源、在线串口参数、索引检索、八路隔离、多协议回显、后台断线、命令循环、画布、分卷导出和启动退出总计',
    Math.round(performance.now() - start),
    'ms'
  )
  if (product) {
    stage(cwd, product)
    if (process.platform !== 'darwin')
      execFileSync(
        process.platform === 'win32' ? 'python' : 'python3',
        ['-B', join(cwd, '../../scripts/python/portable.py'), cwd, app],
        options
      )
  }
} else if (mode === 'run') execFileSync(app, [], options)
