import type { McpSendEncoding } from './types.js'

// WebView 与 Node 共用。文本继续走会话编码和脱敏，二进制只传原始字节。
export function binaryPayload(command: string, encoding: McpSendEncoding = 'utf8') {
  if (encoding === 'utf8') return undefined
  if (encoding === 'hex') {
    const raw = command.replace(/\s/g, '')
    if (!/^(?:[0-9a-f]{2})+$/i.test(raw)) throw new Error('Invalid hex payload')
    return Uint8Array.from(raw.match(/../g)!, (pair) => parseInt(pair, 16))
  }
  if (encoding !== 'base64') throw new Error('Unsupported encoding')
  const raw = command.replace(/\s/g, '')
  if (!raw || raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw))
    throw new Error('Invalid base64 payload')
  const decoded = atob(raw)
  if (btoa(decoded) !== raw) throw new Error('Invalid base64 payload')
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0))
}
