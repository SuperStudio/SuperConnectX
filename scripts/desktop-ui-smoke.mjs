// 隐藏窗口 UI 回归编排。脚本生成临时回环、伪串口和升级样本，启动真实 WebView 进程，
// 核对 DOM 断言、本机串口会话、日志回放、重启恢复和报告；打包脚本和单独调试入口共用这一份流程。
import { createServer } from 'node:net'
import { createSocket } from 'node:dgram'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { repository } from './update-config.mjs'

function closeQuietly(resource) {
  try {
    resource?.close?.()
  } catch {
    // 清理失败不应覆盖真正的回归错误。
  }
}

function distBytes(dir) {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + statSync(join(entry.parentPath, entry.name)).size, 0)
}

export async function runDesktopUiSmoke({
  cwd,
  app,
  mode = 'test',
  testedCli,
  manifest,
  uiBytes,
  executableBytes
}) {
  if (!existsSync(app)) throw Error('未找到桌面可执行文件 ' + app)
  // 单独执行 --mode loop 可在 Unix 重放 Windows 无 PTY 路径。打包和常规测试保留各平台原来的驱动覆盖。
  const loop = process.platform === 'win32' || mode === 'loop'
  const repo = repository()
  const options = { cwd, stdio: 'inherit' }
  const start = performance.now()
  const checks = []
  // 阶段：准备回环/TCP/UDP/TELNET/SSH/FTP 夹具与伪串口
  //     → 启动 --smoke 并并行跑 本机串口会话 检查
  //     → 若窗口写入 smoke-failure.json 先抛窗口断言错误，否则检查退出码与 本机串口会话
  //     → 校验日志回放数量 → 核对 SSH 认证和 FTP 临时文件
  //     → --restore 冷启动读取持久化配置 → 写 report 并释放资源。
  // finally 负责关闭端口和伪串口并清理临时目录；清理异常不得覆盖真正的回归错误。
  let phase = '准备回环环境'
  let since = start
  let tcp, udp, telnet, fixture, echo, replay, sessions, cliEcho, cliSession
  const cx = (...args) =>
    execFileSync(testedCli, ['--config-dir', fixture.dir, ...args], {
      encoding: 'utf8',
      timeout: 8000
    })
  const newEcho = () =>
    spawn('python3', [join(cwd, '../../scripts/python/serial_echo.py')], {
      stdio: ['pipe', 'pipe', 'inherit']
    })
  async function echoPath(process) {
    const lines = createInterface({ input: process.stdout })
    const [path] = await Promise.race([
      once(lines, 'line'),
      once(process, 'exit').then(() => {
        throw Error('伪串口启动失败')
      })
    ])
    return path
  }
  function finishPhase(next) {
    const now = performance.now()
    checks.push({ name: phase, durationMs: Math.round(now - since) })
    since = now
    phase = next
  }
  try {
    // Unix 走真实 serialport 驱动，Windows 无 PTY，使用 Rust 内存回环。
    // 首字节为 NUL 的连接用于模拟设备主动断线，正常回显批次以 ANSI 转义开头。
    tcp = createServer((socket) => {
      socket.on('error', () => {})
      socket.once('data', (chunk) => {
        if (chunk[0] === 0) socket.end()
        else {
          socket.write(chunk)
          socket.pipe(socket)
        }
      })
    })
    udp = createSocket('udp4')
    udp.on('message', (data, remote) => udp.send(data, remote.port, remote.address))
    // 分片和协商响应由 Rust 单测覆盖。这里先核对真实 TCP 连接的 WILL ECHO 应答。
    telnet = createServer((socket) => {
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
    fixture = await fixtures()
    const { upgradeFixture } = await import('./upgrade-fixture.mjs')
    upgradeFixture(fixture.dir, repo)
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
    delete env.SCX_LAB_CLI
    if (loop) {
      delete env.SCX_LAB_PTY
      env.SCX_LAB_LOOP = '1'
    } else {
      delete env.SCX_LAB_LOOP
      echo = newEcho()
      env.SCX_LAB_PTY = await echoPath(echo)
      if (testedCli) {
        // 第二个 PTY 由独立 cx 独占。WebView 只能从本机会话读取，不能二次开串口。
        cliEcho = newEcho()
        const port = await echoPath(cliEcho)
        cliSession = JSON.parse(cx('open', port, '-d', '--json')).id
        env.SCX_LAB_CLI = cliSession
        cx(
          'send',
          '--session',
          cliSession,
          'CX-READ',
          '--expect',
          'CX-READ',
          '--timeout',
          '3s',
          '--json'
        )
      }
    }
    finishPhase('隐藏窗口终端、工作区和协议回归')
    const { checkDesktopSessions } = await import('./desktop-sessions.mjs')
    const child = spawn(app, ['--smoke'], { ...options, env, timeout: 90000, windowsHide: true })
    const [smokeResult, sessionResult] = await Promise.allSettled([
      once(child, 'exit'),
      cliSession
        ? checkDesktopSessions(fixture.dir, child, env.SCX_LAB_PTY, testedCli)
        : Promise.resolve({ desktopSerial: false, cliBackground: false, encodings: [] })
    ])
    if (smokeResult.status === 'rejected') throw smokeResult.reason
    // WebView 断言失败会连带终止 本机串口会话，优先报告最先失败的断言。
    const failure = join(fixture.dir, 'smoke-failure.json')
    if (existsSync(failure)) {
      const message = JSON.parse(readFileSync(failure, 'utf8'))
      // 客户端断言失败后不会写回执，等待超时是后果，保留最初失败的工具和调用位置。
      if (String(message).includes('未收到 CLI 回执') && sessionResult.status === 'rejected')
        throw sessionResult.reason
      throw Error('窗口回归失败 ' + message)
    }
    if (sessionResult.status === 'rejected') throw sessionResult.reason
    sessions = sessionResult.value
    if (cliSession) {
      if (cx('logs', cliSession, '--tail', '1').trim() !== 'CX-READ')
        throw Error('退出查看后 CLI 会话或回显异常')
      cx('close', cliSession)
      cliSession = undefined
      console.log('独立 cx 后台与桌面只读查看、HEX、退出查看通过')
    }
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
    // 事件循环退出前关闭本轮所有临时端口、键和目录；清理失败不能覆盖 try 中的断言错误。
    closeQuietly(tcp)
    closeQuietly(telnet)
    closeQuietly(udp)
    closeQuietly(fixture?.ftp)
    closeQuietly(fixture?.server)
    if (cliSession) {
      try {
        cx('close', cliSession)
      } catch (e) {
        console.warn('清理临时 CLI 后台失败', e.message)
      }
    }
    try {
      cliEcho?.stdin.end()
      echo?.stdin.end()
    } catch {
      // 伪串口已关闭管道时忽略。
    }
    try {
      fixture?.cleanup()
    } catch {
      // 临时目录已删除时忽略。
    }
    const reports = join(cwd, '../../tests/report')
    mkdirSync(reports, { recursive: true })
    writeFileSync(
      join(reports, mode === 'loop' ? 'desktop-loop.json' : 'desktop-smoke.json'),
      JSON.stringify(
        {
          version: manifest.version,
          platform: process.platform,
          arch: process.arch,
          mode,
          serial: loop ? 'loop' : 'pty',
          checks,
          uiBytes: uiBytes ?? distBytes(join(cwd, 'dist')),
          executableBytes: executableBytes ?? statSync(app).size,
          replay,
          sessions,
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
  return { checks, replay, sessions }
}

const currentFile = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === currentFile) {
  const argument = (name, fallback) => {
    const index = process.argv.indexOf('--' + name)
    if (index < 0) return fallback
    const value = process.argv[index + 1]
    if (!value || value.startsWith('--')) throw Error('缺少 --' + name + ' 参数')
    return value
  }
  const cwd = fileURLToPath(new URL('../native/desktop/', import.meta.url))
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const app = resolve(
    argument(
      'app',
      join(cwd, 'target/release/superconnectx' + (process.platform === 'win32' ? '.exe' : ''))
    )
  )
  await runDesktopUiSmoke({
    cwd,
    app,
    mode: argument('mode', 'test'),
    testedCli: argument('cx', undefined),
    manifest
  })
}
