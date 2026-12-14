import catalog from './crc.json'
// 浏览器直接使用纯 TypeScript 实现，旧宿主可注入原有的长帧加速器。
interface Accelerator {
  checksum?(input: Uint8Array, mode: 'xor' | 'sum8' | 'sum16'): number
  crcUpdate?(input: Uint8Array, table: BigUint64Array, initial: bigint, width: number, reflected: boolean): bigint
}
let getNativeCodec: () => Accelerator | null = () => null
export function setAccelerator(load: () => Accelerator | null): void {
  getNativeCodec = load
}

/**
 * ITLDG.DataCheck 校验引擎
 * 从 C# 源码完整移植，包含 100+ 种 CRC 算法 + BCC/LRC/Checksum
 *
 * 原始项目: https://github.com/itldg/ITLDG.DataCheck
 * CRC 引擎参考: https://github.com/meetanthony/crcphp
 */

// ============================================================
// 工具函数
// ============================================================

/** 十六进制字符串 -> Uint8Array (如 "010304" -> [0x01,0x03,0x04]) */
function hexToBytes(hex: string): Uint8Array {
  hex = hex.replace(/\s/g, '')
  if (hex.length % 2 !== 0) hex = '0' + hex
  const len = hex.length / 2
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/** Uint8Array -> 十六进制字符串 (大写) */
function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16).toUpperCase()
    hex += h.length === 1 ? '0' + h : h
  }
  return hex
}

/** Uint8Array -> ASCII 字符串 */
function bytesToAscii(bytes: Uint8Array): string {
  let str = ''
  for (let i = 0; i < bytes.length; i++) {
    str += String.fromCharCode(bytes[i])
  }
  return str
}

/** BigInt 按指定位宽反转 */
function reverseBits(value: bigint, bitLength: number): bigint {
  let result = 0n
  for (let i = bitLength - 1; i >= 0; i--) {
    result |= (value & 1n) << BigInt(i)
    value >>= 1n
  }
  return result
}

// ============================================================
// CRC 引擎 (移植自 C# CRC.Crc 类)
// ============================================================

interface CrcParams {
  name: string
  hashSize: number
  poly: bigint
  init: bigint
  refIn: boolean
  refOut: boolean
  xorOut: bigint
  /** 额外处理: 'swap16'=交换两字节, 'none'=无 */
  extra?: 'swap16' | 'none'
}

class CrcEngine {
  private mask: bigint
  private table = new BigUint64Array(256)
  private nativeFailed = false
  params: CrcParams

  constructor(params: CrcParams) {
    this.params = params
    this.mask = (1n << BigInt(params.hashSize)) - 1n
    this._buildTable()
  }

  private _buildTable(): void {
    for (let i = 0; i < 256; i++) {
      this.table[i] = this._buildTableEntry(i)
    }
  }

  private _buildTableEntry(index: number): bigint {
    let r = BigInt(index)
    if (this.params.refIn) {
      r = reverseBits(r, this.params.hashSize)
    } else if (this.params.hashSize > 8) {
      r <<= BigInt(this.params.hashSize - 8)
    }
    const lastBit = 1n << BigInt(this.params.hashSize - 1)
    for (let i = 0; i < 8; i++) {
      if ((r & lastBit) !== 0n) {
        r = ((r << 1n) ^ this.params.poly) & this.mask
      } else {
        r = (r << 1n) & this.mask
      }
    }
    if (this.params.refIn) {
      r = reverseBits(r, this.params.hashSize)
    }
    return r & this.mask
  }

  /** 计算 CRC */
  compute(data: Uint8Array): bigint {
    let currentValue = this.params.refIn
      ? reverseBits(this.params.init, this.params.hashSize)
      : this.params.init

    currentValue = this.update(data, currentValue)

    if (this.params.refIn !== this.params.refOut) {
      currentValue = reverseBits(currentValue, this.params.hashSize)
    }

    return (currentValue ^ this.params.xorOut) & this.mask
  }

  private update(data: Uint8Array, currentValue: bigint): bigint {
    if (!this.nativeFailed && data.length >= 64) {
      const update = getNativeCodec()?.crcUpdate
      if (update) {
        try {
          return update(data, this.table, currentValue, this.params.hashSize, this.params.refIn)
        } catch (error) {
          this.nativeFailed = true
          console.warn('Native CRC failed, retrying in TypeScript', error)
        }
      }
    }

    if (this.params.refIn) {
      for (let i = 0; i < data.length; i++) {
        const idx = Number((currentValue ^ BigInt(data[i])) & 0xFFn)
        currentValue = (this.table[idx] ^ (currentValue >> 8n)) & this.mask
      }
    } else {
      const toRight = BigInt(Math.max(this.params.hashSize - 8, 0))
      for (let i = 0; i < data.length; i++) {
        const idx = Number(((currentValue >> toRight) ^ BigInt(data[i])) & 0xFFn)
        currentValue = (this.table[idx] ^ (currentValue << 8n)) & this.mask
      }
    }

    return currentValue
  }
}

// ============================================================
// 非CRC算法实现 (BCC, LRC, Checksum)
// ============================================================

type ChecksumMode = 'xor' | 'sum8' | 'sum16'

function checksum(data: Uint8Array, mode: ChecksumMode): number {
  // 短指令留在 JS，长帧共享 Rust 计算核心。差值与字节序由下方统一处理。
  if (data.length >= 1024) {
    const native = getNativeCodec()?.checksum
    if (native) {
      try {
        return native(data, mode)
      } catch (error) {
        console.warn('Rust 校验失败，使用 TypeScript 重算', error)
      }
    }
  }
  let value = 0
  if (mode === 'xor') {
    for (let i = 0; i < data.length; i++) value ^= data[i]
    return value
  }
  for (let i = 0; i < data.length; i++) value += data[i]
  if (mode === 'sum8') return value & 0xff
  // 保留旧版进位回卷语义，正的 65535 倍数返回 0xffff。
  return value === 0 ? 0 : (value - 1) % 65535 + 1
}

function computeBCC(data: Uint8Array): Uint8Array {
  return Uint8Array.of(checksum(data, 'xor'))
}

function computeLRC(data: Uint8Array): Uint8Array {
  return Uint8Array.of(-checksum(data, 'sum8'))
}

function computeAllAdd(data: Uint8Array): Uint8Array {
  return Uint8Array.of(checksum(data, 'sum8'))
}

function computeCheckSum65535(data: Uint8Array): Uint8Array {
  const sum = checksum(data, 'sum16')
  return Uint8Array.of(sum >> 8, sum)
}

function computeCheckSum65535Diff(data: Uint8Array): Uint8Array {
  const diff = 0x10000 - checksum(data, 'sum16')
  return Uint8Array.of(diff >> 8, diff)
}

/** 大端 BigInt -> 字节数组 (指定字节数) */
function bigintToBytes(value: bigint, byteLen: number): Uint8Array {
  const bytes = new Uint8Array(byteLen)
  for (let i = byteLen - 1; i >= 0; i--) {
    bytes[i] = Number(value & 0xFFn)
    value >>= 8n
  }
  return bytes
}

// ============================================================
// 所有算法注册表 (参数来自 C# 源码逐行提取)
// ============================================================

interface Algorithm {
  name: string
  type: 'crc' | 'native'
  /** 对输入数据计算校验，返回字节数组 */
  compute: (data: Uint8Array) => Uint8Array
  /** 返回结果的详细信息 */
  resultDetails?: (result: Uint8Array) => { name: string; value: string; type: string }[]
}

/** CRC 参数表 */
// 与 cx 共用十六进制字符串，避免 64 位参数经过 JS Number 丢失精度。
const CRC_PARAMS: CrcParams[] = catalog.map(row => ({
  ...row,
  poly: BigInt(row.poly),
  init: BigInt(row.init),
  xorOut: BigInt(row.xorOut),
  extra: row.extra === 'swap16' ? 'swap16' : 'none'
}))

/** 构建算法注册表 */
function buildAlgorithmRegistry(): Map<string, Algorithm> {
  const map = new Map<string, Algorithm>()

  // ---- CRC 算法 ----
  for (const params of CRC_PARAMS) {
    let engine: CrcEngine | undefined
    const byteLen = Math.ceil(params.hashSize / 8)

    map.set(params.name, {
      name: params.name,
      type: 'crc',
      compute: (data: Uint8Array): Uint8Array => {
        engine ??= new CrcEngine(params)
        const result = engine.compute(data)
        const bytes = bigintToBytes(result, byteLen)
        // 特殊处理 MODBUS-LE (小端字节序)
        if (params.extra === 'swap16' && bytes.length === 2) {
          return new Uint8Array([bytes[1], bytes[0]])
        }
        return bytes
      }
    })
  }

  // ---- 非CRC算法 (1字节) ----
  const native1byte: [string, (d: Uint8Array) => Uint8Array][] = [
    ['BCC(异或校验)', computeBCC],
    ['LRC(纵向冗余校验)', computeLRC],
    ['累加和校验', computeAllAdd],
    ['累加和校验( 0x100 - Sum 的差值)', computeLRC],
  ]
  for (const [name, fn] of native1byte) {
    map.set(name, { name, type: 'native', compute: fn })
  }

  // ---- 非CRC算法 (2字节) ----
  const native2byte: [string, (d: Uint8Array) => Uint8Array][] = [
    ['累加和校验(最大65535)', computeCheckSum65535],
    ['累加和校验( 0x10000 - Sum 的差值)', computeCheckSum65535Diff],
  ]
  for (const [name, fn] of native2byte) {
    map.set(name, { name, type: 'native', compute: fn })
  }

  return map
}

// ============================================================
// 导出 API
// ============================================================

const registry = buildAlgorithmRegistry()

export interface PluginInfo {
  name: string
  type: string // 'crc' | 'native'
}

export interface CheckResultDetail {
  resultName: string
  resultValue: string
  resultType: string
}

export interface CheckDataResult {
  plugin: string
  hexResult: string
  details: CheckResultDetail[]
}

/** 获取所有算法列表 */
export function getPlugins(): PluginInfo[] {
  const result: PluginInfo[] = []
  registry.forEach((algo, name) => {
    result.push({ name, type: algo.type })
  })
  return result
}

/** 用指定算法计算校验值 */
export function checkData(pluginName: string, hexData: string): CheckDataResult {
  const algo = registry.get(pluginName)
  if (!algo) {
    throw new Error(`未知算法: ${pluginName}`)
  }

  const dataBytes = hexToBytes(hexData)
  const resultBytes = algo.compute(dataBytes)
  const hexResult = bytesToHex(resultBytes)

  // 构建详细信息 (模仿 C# ByteResultToCheckResult)
  const details: CheckResultDetail[] = []
  details.push({ resultName: '校验结果 HEX', resultValue: hexResult, resultType: 'hex' })

  // HEX -> ASCII
  const ascii = bytesToAscii(resultBytes)
  details.push({ resultName: '校验结果 HEX2ASCII', resultValue: ascii, resultType: 'hex' })

  // 十进制值
  try {
    const dec = BigInt('0x' + hexResult).toString(10)
    details.push({ resultName: '校验结果 Dec', resultValue: dec, resultType: 'dec' })
  } catch {
    // ignore
  }

  return { plugin: pluginName, hexResult, details }
}
