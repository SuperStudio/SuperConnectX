import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const cwd = resolve(root, 'native/codec')
const library = {
  darwin: 'libscx_codec.dylib',
  linux: 'libscx_codec.so',
  win32: 'scx_codec.dll'
}[process.platform]
if (!library) throw new Error('Unsupported native platform: ' + process.platform)
execFileSync('cargo', ['build', '--locked', '--release', '--target-dir', 'target'], { cwd, stdio: 'inherit' })
const dir = resolve(root, 'apps/superconnectx/out/native')
mkdirSync(dir, { recursive: true })
const output = resolve(dir, `scx-codec-${process.platform}-${process.arch}.node`)
// 先复制再替换，避免就地覆盖运行中的 Electron 已映射的动态库。
const temp = output + '.tmp-' + process.pid
copyFileSync(resolve(cwd, 'target/release', library), temp)
renameSync(temp, output)
const codec = createRequire(import.meta.url)(output)
assert.equal(codec.hex(Buffer.from([0, 13, 255])), '00 0D FF')
assert.deepEqual(codec.split(Buffer.from('中文\r\nok\n尾')), { data: '中文\nok', count: 2, consumed: 11 })
const table = new BigUint64Array(256)
table[0x12] = 0x8000000000000001n
assert.equal(codec.crcUpdate(Buffer.from([0x12]), table, 0n, 64, true), table[0x12])
console.log('Verified', output)
