import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
// 每轮生成临时 SSH 主机密钥和 Electron 导出样本。只在本机测试进程中使用。
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createWriteStream, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import ssh2 from 'ssh2'
import archiver from 'archiver'

export async function fixtures() {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    format: 'pem',
    type: 'pkcs1'
  })
  const pin =
    'SHA256:' +
    createHash('sha256')
      .update(ssh2.utils.parseKey(key).getPublicSSH())
      .digest('base64')
      .replace(/=+$/, '')
  const pair = ssh2.utils.generateKeyPairSync('ed25519', {
    passphrase: 'loopback',
    cipher: 'aes256-ctr',
    rounds: 4
  })
  const clientKey = ssh2.utils.parseKey(pair.public)
  let keyAuth = 0
  let auth = 0,
    pty = false
  const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'lab' && ctx.password === 'loopback') {
        auth++
        ctx.accept()
      } else if (
        ctx.method === 'publickey' &&
        ctx.username === 'lab' &&
        ctx.key.data.equals(clientKey.getPublicSSH())
      ) {
        if (ctx.signature) {
          if (clientKey.verify(ctx.blob, ctx.signature) !== true) return ctx.reject()
          keyAuth++
        }
        ctx.accept()
      } else ctx.reject(['password', 'publickey'])
    })
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (ok, _, info) => {
          pty = info.cols > 0 && info.rows > 0
          ok?.()
        })
        session.on('window-change', (ok) => ok?.())
        session.on('shell', (open) => {
          const stream = open()
          stream.on('error', () => {})
          stream.on('data', (data) => stream.write(data))
        })
      })
    )
  })
  const dir = mkdtempSync(join(tmpdir(), 'scx-lab-'))
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  try {
    writeFileSync(join(dir, 'client.key'), pair.private, { mode: 0o600 })
    // 模拟实际 userdata 和导出包两种格式。故意让旧版密码、草稿和会话字段混入样本。
    const legacy = join(dir, 'userdata')
    mkdirSync(legacy)
    const data = {
      connections: {
        connections: [
          { name: '测试端口', connectionType: 'com', comName: 'duplicate', baudRate: 230400 },
          {
            name: '本机导入',
            connectionType: 'ssh',
            host: 'localhost',
            port: 22,
            username: 'test',
            password: 'discard-me',
            privateKeyPath: 'discard-me'
          }
        ]
      },
      cmdGroups: { groups: [{ groupId: 133, connectionType: 'com', name: '测试命令组' }] },
      commands: {
        commands: [
          {
            id: 1,
            groupId: 133,
            name: '查询',
            command: 'AT+TEST',
            hexMode: false,
            appendNewline: true,
            appendCrc: false
          },
          { id: 2, groupId: 133, name: '测试', command: 'AT+LOCAL' }
        ]
      },
      'app-settings': {
        session: {
          tabs: [
            {
              id: 'legacy',
              connectionType: 'com',
              comName: '/dev/tty.usbserial-SCX12345',
              baudRate: 230400,
              commandInput: 'discard-me',
              wasConnected: true,
              sessionId: 'discard-me'
            },
            { id: 'other', connectionType: 'ssh', password: 'discard-me' }
          ],
          pinnedTabIds: ['legacy'],
          activeTabId: 'legacy'
        }
      }
    }
    for (const [name, value] of Object.entries(data)) {
      writeFileSync(join(legacy, name + '.json'), JSON.stringify(value))
    }
    const archive = archiver('zip')
    const file = createWriteStream(join(dir, 'fixture.zip'))
    const closed = once(file, 'close')
    archive.pipe(file)
    archive.append(
      JSON.stringify({
        type: 'connections',
        data: [
          {
            name: '测试端口',
            connectionType: 'com',
            comName: 'fixture',
            baudRate: 115200,
            password: 'discard-me'
          },
          { name: '测试端口', connectionType: 'com', comName: 'duplicate', baudRate: 115200 },
          { name: '不支持', connectionType: 'ftp' }
        ]
      }),
      { name: 'connections.json' }
    )
    for (const [type, data] of Object.entries({
      commandGroups: [{ groupId: 42, name: '测试命令组', connectionType: 'com' }],
      commands: [{ id: 88, groupId: 42, name: '查询', command: 'AT', seqNum: 1, delay: 0 }]
    }))
      archive.append(JSON.stringify({ type, data }), { name: type + '.json' })
    await archive.finalize()
    await closed
  } catch (e) {
    cleanup()
    throw e
  }
  return {
    ...ftpFixture(dir),
    server,
    pin,
    dir,
    cleanup,
    check() {
      for (const name of ['profiles.json', 'commands.json']) {
        if (readFileSync(join(dir, name), 'utf8').includes('discard-me'))
          throw Error('迁移写入了敏感字段')
      }
      // 从磁盘独立核对内容，防止清屏、断线或分卷只留下最后一屏。
      const rows = readFileSync(join(dir, 'session.log'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((row) => row.replace(/^\[[^\]]+\] /, ''))
      const long = '串口<b>原文</b>' + '0123456789'.repeat(64)
      const expected = [long, 'AT+TEST', 'AT+TEST', '在线中文'].flatMap((text) => [
        'SEND>>>>>>>>>>>>> ' + text,
        text
      ])
      expected.splice(6, 0, 'SEND>>>>>>>>>>>>> 41 0D 0A', 'A')
      if (rows.length !== expected.length || rows.some((row, i) => row !== expected[i]))
        throw Error(
          '串口分卷导出内容、顺序或发送次数错误 ' +
            JSON.stringify(rows.map((row) => row.slice(0, 30)))
        )
      if (auth !== 1 || keyAuth !== 1 || !pty) throw Error('SSH 主机校验、认证次数或终端分配异常')
    }
  }
}

// 只在回环地址提供本轮的二进制样本。故意返回一次 426，验证中断不会留下成品。
function ftpFixture(dir) {
  const sample = Buffer.from(Array.from({ length: 65536 }, (_, i) => i % 256))
  writeFileSync(join(dir, 'upload.bin'), sample)
  let uploaded, mcpUploaded
  const ftp = createServer((control) => {
    const reply = (line) => control.write(line + '\r\n')
    let listener,
      stream,
      cwd = '/'
    control.on('close', () => listener?.close())
    control.on('error', () => {})
    reply('220 Local fixture')
    createInterface({ input: control }).on('line', async (line) => {
      const [cmd, arg] = line.split(' ')
      switch (cmd) {
        case 'USER':
          reply('331 Password')
          break
        case 'PASS':
          reply('230 OK')
          break
        case 'TYPE':
          reply('200 OK')
          break
        case 'PWD':
          reply('257 "' + cwd + '"')
          break
        case 'CWD':
          cwd = arg === '..' ? '/' : '/logs'
          reply('250 OK')
          break
        case 'PASV': {
          listener = createServer()
          stream = once(listener, 'connection')
          listener.listen(0, '127.0.0.1')
          await once(listener, 'listening')
          const port = listener.address().port
          reply('227 Passive (127,0,0,1,' + (port >> 8) + ',' + (port & 255) + ')')
          break
        }
        case 'LIST':
        case 'RETR':
        case 'STOR': {
          const [socket] = await stream
          listener.close()
          reply('150 Data')
          if (cmd === 'LIST')
            socket.end(
              'drwxr-xr-x 1 user group 0 Jan 01 2025 logs\r\n-rw-r--r-- 1 user group 65536 Jan 01 2025 sample.bin\r\n' +
                (uploaded ? '-rw-r--r-- 1 user group 65536 Jan 01 2025 upload.bin\r\n' : '')
            )
          else if (cmd === 'STOR') {
            const chunks = []
            for await (const part of socket) chunks.push(part)
            if (arg === 'mcp.bin') mcpUploaded = Buffer.concat(chunks)
            else uploaded = Buffer.concat(chunks)
          } else if (arg === 'broken.bin') {
            socket.end(sample.subarray(0, 10))
            reply('426 Transfer aborted')
            return
          } else socket.end(sample)
          reply('226 Done')
          break
        }
        case 'QUIT':
          control.end('221 Bye\r\n')
          break
        default:
          reply('502 Unsupported')
      }
    })
  })
  return {
    ftp,
    checkFtp() {
      if (
        !mcpUploaded?.equals(sample) ||
        !uploaded?.equals(sample) ||
        !readFileSync(join(dir, 'sample.bin')).equals(sample) ||
        existsSync(join(dir, 'broken.bin'))
      )
        throw Error('FTP 文件校验失败')
    }
  }
}
