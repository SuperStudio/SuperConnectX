import { resolve } from 'node:path'
import { createRequire } from 'node:module'

export interface NativeCodec {
  EmbeddedTerminal?: new () => import('../../../../../../../apps/superconnectx/src/shared/EmbeddedTerminal').TerminalGrid
  split(input: Buffer): { data: string; count: number; consumed: number }
  splitUtf16?(input: Buffer, little: boolean, stripBom: boolean): { data: string; count: number; consumed: number }
  checksum?(input: Uint8Array, mode: 'xor' | 'sum8' | 'sum16'): number
  hex(input: Buffer): string
  crcUpdate?(input: Uint8Array, table: BigUint64Array, initial: bigint, width: number, reflected: boolean): bigint
}

let cachedCodec: NativeCodec | null | undefined

export function getNativeCodec(): NativeCodec | null {
  if (cachedCodec !== undefined) return cachedCodec
  cachedCodec = null
  if (process.env.SCX_DISABLE_RUST === '1') return null
  // 兼容 Vite 输出的主进程、预加载脚本、公共代码块和 Worker 目录。
  // Vitest 则从 src/main/utils 直接运行源码。
  const dir = typeof __dirname === 'undefined' ? import.meta.dirname : __dirname
  const appDir = resolve(dir, '../../../../../../../apps/superconnectx')
  const file = resolve(appDir, 'out/native', `scx-codec-${process.platform}-${process.arch}.node`)
  try {
    const codec: NativeCodec = createRequire(file)(file)
    if (typeof codec.split !== 'function' || typeof codec.hex !== 'function') throw new Error('Invalid codec')
    cachedCodec = codec
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') {
      console.warn('Rust codec unavailable, using TypeScript', error)
    }
  }
  return cachedCodec
}
