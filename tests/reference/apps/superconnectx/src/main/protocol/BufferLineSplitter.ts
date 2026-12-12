/**
 * Buffer 行分割器
 * 在原始 Buffer 中查找换行符再解码，彻底避免多字节字符被 data 事件分割导致数据损坏
 */
import * as iconv from 'iconv-lite'
import { getNativeCodec, type NativeCodec } from '../utils/NativeCodec.ts'

/** Node.js 原生支持的 Buffer 编码 */
const NATIVE_ENCODINGS = new Set([
  'ascii', 'utf8', 'utf-8', 'utf16le', 'ucs2', 'ucs-2',
  'base64', 'base64url', 'latin1', 'binary', 'hex'
])

export interface LineSplitResult {
  /** 合并后的行文本（用 \n 拼接） */
  data: string
  /** 日志用的行文本（用 \n 拼接） */
  log: string
  /** 合并后总的行数 */
  count: number
  /** 剩余的未完成字节 */
  remainder: Buffer
}

export class BufferLineSplitter {
  private encoding: string
  private receiveHex: boolean

  private codec: NativeCodec | null

  constructor(encoding: string = 'utf8', receiveHex: boolean = false, codec = getNativeCodec()) {
    this.codec = codec
    this.encoding = encoding
    this.receiveHex = receiveHex
  }

  private disableCodec(error: unknown): void {
    console.warn('Rust codec failed, retrying this batch in TypeScript', error)
    this.codec = null
  }

  updateEncoding(encoding: string): void {
    this.encoding = encoding
  }

  updateReceiveHex(receiveHex: boolean): void {
    this.receiveHex = receiveHex
  }

  /**
   * 将整个 Buffer 解码为字符串（不分行）。
   * 用于空闲超时刷新等场景。
   */
  decodeFull(buffer: Buffer): string {
    return this.decodeBuffer(buffer, 0, buffer.length)
  }

  /**
   * 解码可安全输出的完整字符，并返回需要留到下一批的残缺字节。
   * 用于 Telnet 超长无换行数据的有界刷新。
   */
  decodeCompletePrefix(buffer: Buffer): { text: string; remainder: Buffer } {
    if (this.receiveHex || buffer.length === 0) {
      return { text: this.decodeFull(buffer), remainder: Buffer.alloc(0) }
    }

    const encoding = this.encoding.toLowerCase().replace(/_/g, '-')
    let splitAt = buffer.length

    if (['utf8', 'utf-8'].includes(encoding)) {
      splitAt = this.getUtf8CompleteLength(buffer)
    } else if (['utf16le', 'utf-16le', 'ucs2', 'ucs-2'].includes(encoding)) {
      splitAt = this.getUtf16CompleteLength(buffer, true)
    } else if (['utf16be', 'utf-16be'].includes(encoding)) {
      splitAt = this.getUtf16CompleteLength(buffer, false)
    } else if (encoding === 'gb18030') {
      splitAt = this.getGb18030CompleteLength(buffer)
    } else if (['gbk', 'cp936'].includes(encoding)) {
      splitAt = this.getDbcsCompleteLength(buffer, (byte) => byte >= 0x81 && byte <= 0xfe)
    } else if (['gb2312', 'euc-cn'].includes(encoding)) {
      splitAt = this.getDbcsCompleteLength(buffer, (byte) => byte >= 0xa1 && byte <= 0xf7)
    } else if (['big5', 'big-5', 'cp950'].includes(encoding)) {
      splitAt = this.getDbcsCompleteLength(buffer, (byte) => byte >= 0x81 && byte <= 0xfe)
    } else if (['shift-jis', 'shiftjis', 'sjis', 'cp932'].includes(encoding)) {
      splitAt = this.getDbcsCompleteLength(
        buffer,
        (byte) => (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc)
      )
    } else if (['euc-kr', 'euckr', 'cp949'].includes(encoding)) {
      splitAt = this.getDbcsCompleteLength(buffer, (byte) => byte >= 0x81 && byte <= 0xfe)
    }

    return {
      text: this.decodeBuffer(buffer, 0, splitAt),
      // Buffer.subarray() 会继续引用整个大 Buffer，复制后才能真正释放它。
      remainder: Buffer.from(buffer.subarray(splitAt))
    }
  }

  private getUtf8CompleteLength(buffer: Buffer): number {
    let sequenceStart = buffer.length - 1
    while (sequenceStart >= 0 && (buffer[sequenceStart] & 0xc0) === 0x80) {
      sequenceStart--
    }

    if (sequenceStart < 0) {
      // 全部是孤立的 continuation byte，属于非法 UTF-8；直接按替代字符输出，
      // 不能把异常输入永久留在有界缓冲区中。
      return buffer.length
    }

    const leadByte = buffer[sequenceStart]
    const expectedLength = leadByte < 0x80 ? 1
      : (leadByte & 0xe0) === 0xc0 ? 2
        : (leadByte & 0xf0) === 0xe0 ? 3
          : (leadByte & 0xf8) === 0xf0 ? 4
            : 1
    const completeLength = buffer.length - sequenceStart
    return completeLength < expectedLength ? sequenceStart : buffer.length
  }

  private getUtf16CompleteLength(buffer: Buffer, littleEndian: boolean): number {
    let length = buffer.length - (buffer.length % 2)
    if (length < 2) return 0

    const lastCodeUnit = littleEndian
      ? buffer.readUInt16LE(length - 2)
      : buffer.readUInt16BE(length - 2)
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      length -= 2
    }
    return length
  }

  private getDbcsCompleteLength(buffer: Buffer, isLeadByte: (byte: number) => boolean): number {
    let offset = 0
    while (offset < buffer.length) {
      if (!isLeadByte(buffer[offset])) {
        offset++
      } else if (offset + 1 >= buffer.length) {
        return offset
      } else {
        offset += 2
      }
    }
    return offset
  }

  private getGb18030CompleteLength(buffer: Buffer): number {
    let offset = 0
    while (offset < buffer.length) {
      const first = buffer[offset]
      if (first <= 0x7f || first === 0x80 || first === 0xff) {
        offset++
        continue
      }
      if (first < 0x81 || first > 0xfe) {
        offset++
        continue
      }
      if (offset + 1 >= buffer.length) return offset

      const second = buffer[offset + 1]
      if (second >= 0x30 && second <= 0x39) {
        if (offset + 3 >= buffer.length) return offset
        offset += 4
      } else {
        offset += 2
      }
    }
    return offset
  }

  /** 收发日志共用同一套格式化逻辑，按实际传输的字节输出。 */
  formatHex(buffer: Buffer): string {
    if (this.codec && buffer.length >= 32) {
      try {
        return this.codec.hex(buffer)
      } catch (error) {
        this.disableCodec(error)
      }
    }
    let hex = ''
    for (const byte of buffer) {
      hex += byte.toString(16).padStart(2, '0').toUpperCase() + ' '
    }
    return hex.trimEnd()
  }

  private decodeBuffer(buffer: Buffer, start: number, end: number): string {
    if (this.receiveHex) {
      return this.formatHex(start === 0 && end === buffer.length ? buffer : buffer.subarray(start, end))
    }

    // STR 模式：按 encoding 解码
    if (NATIVE_ENCODINGS.has(this.encoding)) {
      return buffer.toString(this.encoding as BufferEncoding, start, end)
    }
    try {
      return iconv.decode(buffer.subarray(start, end), this.encoding)
    } catch {
      return buffer.toString('latin1', start, end)
    }
  }

  /**
   * 从 Buffer 中提取所有完整的行
   * 支持 \r\n、\r、\n 三种换行符
   * HEX 模式下不做行切割，直接输出整个 buffer 的 hex（换行符也是有效数据）
   */
  split(buffer: Buffer): LineSplitResult {
    if (!buffer || buffer.length === 0) {
      return { data: '', log: '', count: 0, remainder: Buffer.alloc(0) }
    }

    // HEX 模式：不切割行，整个 buffer 直接转 hex，包含换行符字节
    if (this.receiveHex) {
      const hexData = this.decodeBuffer(buffer, 0, buffer.length)
      return {
        data: hexData,
        log: hexData,
        count: hexData ? 1 : 0,
        remainder: Buffer.alloc(0)
      }
    }

    // 其他编码保留原解码行为，小包跳过 Node-API 调用。
    if (this.codec && buffer.length >= 512 && (this.encoding === 'utf8' || this.encoding === 'utf-8')) {
      try {
        const { data, count, consumed } = this.codec.split(buffer)
        const remainder = consumed === buffer.length ? Buffer.alloc(0) : buffer.subarray(consumed)
        return { data, log: data, count, remainder }
      } catch (error) {
        this.disableCodec(error)
      }
    }

    const normalizedEncoding = this.encoding.toLowerCase().replace(/_/g, '-')
    if (['utf16le', 'utf-16le', 'ucs2', 'ucs-2'].includes(normalizedEncoding)) {
      return this.splitUtf16(buffer, true)
    }
    if (['utf16be', 'utf-16be'].includes(normalizedEncoding)) {
      return this.splitUtf16(buffer, false)
    }

    const CR = 0x0d
    const LF = 0x0a
    const dataLines: string[] = []
    let offset = 0
    // 分别缓存两种换行符的位置，避免每行都从头查找不存在的分隔符。
    let cr = buffer.indexOf(CR)
    let lf = buffer.indexOf(LF)
    while (cr !== -1 || lf !== -1) {
      const pos = cr === -1 || (lf !== -1 && lf < cr) ? lf : cr
      // 末尾的 CR 可能和下一批的 LF 配对，先留在余量中。
      if (pos === cr && pos + 1 === buffer.length) break
      const line = this.decodeBuffer(buffer, offset, pos)
      if (line) dataLines.push(line)
      offset = pos + (pos === cr && lf === pos + 1 ? 2 : 1)
      if (cr !== -1 && cr < offset) cr = buffer.indexOf(CR, offset)
      if (lf !== -1 && lf < offset) lf = buffer.indexOf(LF, offset)
    }

    const data = dataLines.join('\n')
    return {
      data,
      log: data,
      count: dataLines.length,
      remainder: offset === buffer.length ? Buffer.alloc(0) : offset === 0 ? buffer : buffer.subarray(offset)
    }
  }

  private splitUtf16(buffer: Buffer, littleEndian: boolean): LineSplitResult {
    if (buffer.length >= 512 && this.codec?.splitUtf16) {
      try {
        const { data, count, consumed } = this.codec.splitUtf16(
          buffer, littleEndian, !NATIVE_ENCODINGS.has(this.encoding)
        )
        // 复制残留字节，与原路径一致，避免小尾包引用整批内存。
        return { data, log: data, count, remainder: Buffer.from(buffer.subarray(consumed)) }
      } catch (error) {
        this.disableCodec(error)
      }
    }
    const dataLines: string[] = []
    const logLines: string[] = []
    const completeLength = buffer.length - (buffer.length % 2)
    let offset = 0

    for (let pos = 0; pos < completeLength; pos += 2) {
      const codeUnit = littleEndian ? buffer.readUInt16LE(pos) : buffer.readUInt16BE(pos)
      if (codeUnit !== 0x0d && codeUnit !== 0x0a) continue

      const line = this.decodeBuffer(buffer, offset, pos)
      if (line) {
        dataLines.push(line)
        logLines.push(this.toLogLine(line))
      }

      if (codeUnit === 0x0d && pos + 3 < completeLength) {
        const next = littleEndian ? buffer.readUInt16LE(pos + 2) : buffer.readUInt16BE(pos + 2)
        if (next === 0x0a) pos += 2
      }
      offset = pos + 2
    }

    return {
      data: dataLines.join('\n'),
      log: logLines.join('\n'),
      count: dataLines.length,
      remainder: Buffer.from(buffer.subarray(offset))
    }
  }

  /** 将一行文本转换为日志格式（HEX 模式下 line 已经是 hex 字符串，原样返回） */
  toLogLine(line: string): string {
    if (!this.receiveHex) return line
    // HEX 模式下 decodeBuffer 已经输出 hex 字符串，直接返回即可
    return line
  }

  /** 生成时间戳：YYYY-MM-DD HH:mm:ss.mmm */
  static timestamp(): string {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`
  }
}
