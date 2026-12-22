// 离线测试不读真实串口，不改用户配置。原生模块和独立程序由 npm run test:native 先编译。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, appendFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { crc32 } from 'node:zlib'

const root = fileURLToPath(new URL('../', import.meta.url))
const windows = process.platform === 'win32'
const bin = resolve(root, 'native/capture/target/dist', windows ? 'scx-capture.exe' : 'scx-capture')
const dir = mkdtempSync(join(tmpdir(), 'scx-native-'))
const path = name => join(dir, name)

function run(args, input, failure = false) {
  const result = spawnSync(bin, args, { input, cwd: dir, encoding: 'utf8', timeout: 15000 })
  if (result.error) throw result.error
  assert.equal(result.signal, null)
  if (failure) {
    assert.equal(result.status, 1, args.join(' '))
    return result.stderr
  }
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

try {
  // 在每个发布平台验证实际 Node-API 模块，避免误用 TypeScript 回退而让测试通过。
  const codec = createRequire(import.meta.url)(resolve(root,
    `apps/superconnectx/out/native/scx-codec-${process.platform}-${process.arch}.node`))
  // 每个内嵌标签只有一个独立网格。按字节分片验证 UTF-8、转义序列、颜色和光标应答。
  // 自定义回滚容量必须经 Node-API 传入共享内核。
  const compact=new codec.EmbeddedTerminal(1000)
  compact.writeText('history\r\n'.repeat(2000))
  compact.scroll(10000)
  assert.equal(compact.renderFrame().offset,1000)
  compact.dispose()
  // 自动回滚偏好由共享内核换算，resize 变宽后按新列宽收紧并裁剪历史。
  const budgeted = new codec.EmbeddedTerminal()
  budgeted.setScrollback(-1, 30)
  budgeted.resize(100, 30)
  assert.equal(budgeted.historyLimit(), 10000)
  budgeted.resize(512, 30)
  const wideLimit = budgeted.historyLimit()
  assert.ok(wideLimit >= 1000 && wideLimit < 10000)
  budgeted.writeText('history\r\n'.repeat(11000))
  budgeted.scroll(100000)
  assert.equal(budgeted.renderFrame().offset, wideLimit)
  budgeted.resize(20, 30)
  assert.equal(budgeted.historyLimit(), 10000)
  budgeted.setScrollback(1000, 30)
  assert.equal(budgeted.historyLimit(), 1000)
  budgeted.setScrollback(3000, 30)
  assert.equal(budgeted.historyLimit(), 3000)
  assert.throws(() => budgeted.setScrollback(500, 30))
  budgeted.dispose()
  const term = new codec.EmbeddedTerminal()
  const other = new codec.EmbeddedTerminal()
  term.resize(60, 8)
  let reply = ''
  for (const byte of Buffer.from('\x1b[31m中A\x1b[6n')) {
    reply += term.write(Buffer.from([byte])).reply
  }
  assert.equal(reply, '\x1b[1;4R')
  assert.equal(term.text(0, 2), '中A')
  assert.equal(other.text(0, 2).trim(), '')
  const frame = term.renderFrame()
  assert.equal(frame.text, '中A')
  assert.deepEqual([...frame.spans.slice(0, 7)], [0, 0, 2, 1, 257, 0, 1])
  const state = term.write(Buffer.from('\x1b[?1h\x1b[?2004h\x1b[?1049h\x1b[Halt'))
  assert.ok(state.appCursor && state.bracketed && state.alternate)
  assert.equal(term.text(0, 2), 'alt')
  term.write(Buffer.from('\x1b[?1049l'))
  assert.equal(term.text(0, 2), '中A')
  term.write(Buffer.from('\r\nline'.repeat(100)))
  term.scroll(5)
  assert.equal(term.renderFrame().offset, 5)
  term.clear()
  assert.equal(term.text(-1, -1).trim(), '')
  term.writeText('中文🚀\x00ok')
  assert.equal(term.text(-1, -1).trim(), '中文🚀ok')
  term.dispose()
  term.dispose()
  assert.equal(term.text(-1, -1).trim(), '')
  const input = Buffer.from(Array.from({ length: 65536 }, (_, i) => i & 255))
  assert.equal(codec.hex(input), input.toString('hex').toUpperCase().match(/../g).join(' '))
  // 分别验证两种字节序、BOM 策略、未完成的尾字节和校验回卷边界。
  const wide = Buffer.from('\ufeff中😀\r\n尾', 'utf16le')
  assert.deepEqual(codec.splitUtf16(wide, true, false), { data: '\ufeff中😀', count: 1, consumed: 12 })
  assert.deepEqual(codec.splitUtf16(wide.swap16().subarray(0, 13), false, true),
    { data: '中😀', count: 1, consumed: 12 })
  assert.equal(codec.checksum(Buffer.alloc(1028, 255), 'sum16'), 65535)
  assert.equal(codec.checksum(Buffer.alloc(1024), 'sum16'), 0)
  assert.equal(codec.checksum(Buffer.from([255, 8]), 'sum8'), 7)
  assert.equal(codec.checksum(Buffer.from([255, 8]), 'xor'), 247)
  const table = BigUint64Array.from({ length: 256 }, (_, value) => {
    for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
    return BigInt(value >>> 0)
  })
  assert.equal(codec.crcUpdate(input, table, 0xffffffffn, 32, true) ^ 0xffffffffn, BigInt(crc32(input)))

  const record = ['record', '--port', '-', '--output', '原始.bin']
  assert.deepEqual(run([...record, '--split-bytes', '16384', '--max-bytes', '49152'], input),
    [{ bytes: 49152, files: 3 }])
  const bytes = Buffer.concat(['', '.1', '.2'].map(suffix => readFileSync(path('原始.bin' + suffix))))
  assert.deepEqual(bytes, input.subarray(0, 49152))
  assert.ok(!existsSync(path('原始.bin.3')))
  run(record, input, true)
  assert.deepEqual(readFileSync(path('原始.bin')), input.subarray(0, 16384))
  writeFileSync(path('occupied.1'), '保存原件')
  run(['record', '--port', '-', '--output', 'occupied', '--split-bytes', '10'], input, true)
  assert.equal(readFileSync(path('occupied.1'), 'utf8'), '保存原件')

  // 多块、跨缓冲区长行、空行、中文和无结尾换行；索引结果须与顺序扫描完全一致。
  const lines = ['开始', '', ...Array.from({ length: 18000 }, (_, i) =>
    i % 3500 ? 'normal-output-' + i : '异常😀 ERROR ' + i), 'x'.repeat(150000) + 'long', 'ERROR 尾行']
  const log = lines.join('\r\n')
  writeFileSync(path('日志.log'), log)
  const index = ['index', '日志.log', '--output', '日志.idx']
  const indexed = ['--index', '日志.idx']
  assert.deepEqual(run(index), [{ lines: lines.length, bytes: Buffer.byteLength(log) }])
  run(index, undefined, true)
  for (const query of ['ERROR', '异常😀', 'x', 'no-match', 'long', '尾行', 'rm']) {
    const search = ['search', '日志.log', query, '--from-line', '3000', '--limit', '5']
    const plain = run(search)
    assert.deepEqual(run([...search, ...indexed]), plain)
    const expected = lines.flatMap((text, i) => i >= 2999 && text.includes(query) ? [i + 1] : []).slice(0, 5)
    assert.deepEqual(plain.map(hit => hit.line), expected)
    for (const hit of plain) {
      assert.equal(hit.text, lines[hit.line - 1])
      assert.equal(hit.offset, Buffer.byteLength(lines.slice(0, hit.line - 1).join('\r\n')) + 2)
    }
  }
  const search = ['search', '日志.log', 'ERROR', ...indexed]
  const good = readFileSync(path('日志.idx'))
  const bad = Buffer.from(good)
  bad[bad.length - 1] ^= 1
  writeFileSync(path('日志.idx'), bad)
  assert.match(run(search, undefined, true), /损坏/)
  writeFileSync(path('日志.idx'), good.subarray(0, 12))
  assert.match(run(search, undefined, true), /不完整/)
  writeFileSync(path('日志.idx'), good)
  appendFileSync(path('日志.log'), '\nERROR new')
  assert.match(run(search, undefined, true), /已过期/)
  assert.equal(run(['search', '日志.log', 'ERROR']).at(-1).text, 'ERROR new')
  // 空文件不产生虚构行，超长行失败时不能发布半成品索引。
  writeFileSync(path('empty.log'), '')
  assert.deepEqual(run(['index', 'empty.log', '--output', 'empty.idx']), [{ lines: 0, bytes: 0 }])
  assert.deepEqual(run(['search', 'empty.log', 'x', '--index', 'empty.idx']), [])
  writeFileSync(path('large.log'), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
  assert.match(run(['index', 'large.log', '--output', 'large.idx'], undefined, true), /8 MiB/)
  assert.ok(!existsSync(path('large.idx')))
  console.log('Rust 编解码、原始采集、分片保护、索引搜索与异常处理通过')
  if (!windows) execFileSync('python3', [resolve(root, 'scripts/python/test_capture_pty.py'), bin],
    { stdio: 'inherit', timeout: 35000 })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
