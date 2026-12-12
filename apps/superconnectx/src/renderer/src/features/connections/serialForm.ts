import { encodings } from './encodings'

// 新建连接、编辑和终端底栏使用同一份可选值。数字字段保持数值类型，避免 Rust 反序列化时拒绝字符串。
export const serialDefaults = {
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  flowControl: 'none',
  readTimeout: 0,
  writeTimeout: 0,
  packetTimeout: 50,
  dtr: null as boolean | null,
  rts: null as boolean | null,
  encoding: 'utf8',
  hexDisplayMode: false
}
export const portFields = [
  { key: 'encoding', label: '编码', values: encodings },
  { key: 'dataBits', label: '数据位', values: { 5: '5', 6: '6', 7: '7', 8: '8' } },
  {
    key: 'parity',
    label: '校验位',
    values: { none: '无', even: '偶校验', odd: '奇校验', mark: 'Mark', space: 'Space' }
  },
  { key: 'stopBits', label: '停止位', values: { 1: '1', '1.5': '1.5', 2: '2' } }
] as const
export const flowOptions = { none: '无', hardware: '硬件 (RTS/CTS)', software: '软件 (XON/XOFF)' }
export const timeoutFields = [
  { key: 'readTimeout', label: '打开超时' },
  { key: 'writeTimeout', label: '写超时' },
  { key: 'packetTimeout', label: '分包超时' }
] as const
export const controlLines = ['dtr', 'rts'] as const
// 数字字符串键不会按插入顺序枚举，明确保证 1.5 位于 1 与 2 之间。
export function serialChoices(field: (typeof portFields)[number]) {
  const keys = field.key === 'stopBits' ? ['1', '1.5', '2'] : Object.keys(field.values)
  return keys.map((key) => ({ key, label: (field.values as Record<string, string>)[key] }))
}

export function serialParams(source: Partial<typeof serialDefaults> = {}): typeof serialDefaults {
  return {
    readTimeout: source.readTimeout ?? 0,
    writeTimeout: source.writeTimeout ?? 0,
    packetTimeout: source.packetTimeout ?? 50,
    dtr: source.dtr ?? null,
    rts: source.rts ?? null,
    encoding: source.encoding ?? serialDefaults.encoding,
    dataBits: source.dataBits ?? serialDefaults.dataBits,
    parity: source.parity ?? serialDefaults.parity,
    stopBits: source.stopBits ?? serialDefaults.stopBits,
    flowControl: source.flowControl ?? serialDefaults.flowControl,
    hexDisplayMode: source.hexDisplayMode ?? serialDefaults.hexDisplayMode
  }
}

// 拒绝小数、指数及混有其他字符的输入，避免 parseInt 静默截断后连错速率。
export function parseBaud(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const text = String(value).trim()
  const n = Number(text)
  return /^[0-9]+$/.test(text) && n >= 1 && n <= 4294967295 ? n : undefined
}
export function mergeRates(rates: number[], extra: unknown[]): number[] {
  return [
    ...new Set([...rates, ...extra].map(parseBaud).filter((n): n is number => n !== undefined))
  ].sort((a, b) => a - b)
}
