import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = process.argv[2] === 'terminal' ? 'terminal' : 'capture'
const cwd = fileURLToPath(new URL(`../native/${project}/`, import.meta.url))
const name = 'scx-' + project + (process.platform === 'win32' ? '.exe' : '')
execFileSync('cargo', ['build', '--locked', '--release', '--target-dir', 'target'], { cwd, stdio: 'inherit' })
// 仅将可执行文件放入打包目录，避免一起分发 Cargo 的中间产物。
const dest = resolve(cwd, 'target/dist', name)
mkdirSync(resolve(cwd, 'target/dist'), { recursive: true })
const tmp = dest + '.tmp-' + process.pid
copyFileSync(resolve(cwd, 'target/release', name), tmp)
if (process.platform !== 'win32') chmodSync(tmp, 0o755)
renameSync(tmp, dest)
execFileSync(dest, ['--version'], { stdio: 'inherit' })
