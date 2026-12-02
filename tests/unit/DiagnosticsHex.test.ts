import { describe, it, expect } from 'vitest'
import {
  stripWhitespace,
  isValidHex,
  hexToUint8Array,
  uint8ArrayToHex,
  hexToSpacedHex,
  uint8ArrayToBinaryString,
  hexToBinaryString,
  binaryStringToSpacedHex,
  lineEndingToChars,
  lineEndingToHex,
  resolvePresetEditOptions,
  resolvePresetSendOptions
} from '@/renderer/src/features/diagnostics/hex'

describe('diagnostics/hex 纯工具', () => {
  it('stripWhitespace 去除空格与换行', () => {
    expect(stripWhitespace('A B\nC\r\nD\tE')).toBe('ABCDE')
    expect(stripWhitespace('')).toBe('')
  })

  it('isValidHex 校验合法性（允许成对字节）', () => {
    expect(isValidHex('01 0a FF')).toBe(true)
    expect(isValidHex('010A')).toBe(true)
    expect(isValidHex('abc')).toBe(false) // 奇数长度
    expect(isValidHex('0G')).toBe(false) // 非法字符
    expect(isValidHex('')).toBe(true)
  })

  it('hexToUint8Array 正确解析并自动去空白', () => {
    const bytes = hexToUint8Array('01 0a FF 10')
    expect(Array.from(bytes)).toEqual([0x01, 0x0a, 0xff, 0x10])
  })

  it('uint8ArrayToHex 输出大写 HEX', () => {
    expect(uint8ArrayToHex(new Uint8Array([0x0a, 0x00, 0xff, 0x10]))).toBe('0A00FF10')
    expect(uint8ArrayToHex(new Uint8Array([0x0a, 0xff]), false)).toBe('0aff')
  })

  it('hex 与 bytes 往返一致', () => {
    const hex = 'DEADBEEF0011'
    const bytes = hexToUint8Array(hex)
    expect(uint8ArrayToHex(bytes)).toBe(hex.toUpperCase())
  })

  it('hexToSpacedHex 按字节空格分隔且保留大小写', () => {
    expect(hexToSpacedHex('0a 0B FF')).toBe('0a 0B FF')
    expect(hexToSpacedHex('0a0Bff')).toBe('0a 0B ff')
    expect(hexToSpacedHex('')).toBe('')
  })

  it('uint8ArrayToBinaryString 每字节映射一个 char code', () => {
    const binary = uint8ArrayToBinaryString(new Uint8Array([0x41, 0x42, 0x00, 0xff]))
    expect(binary.length).toBe(4)
    expect(binary.charCodeAt(0)).toBe(0x41)
    expect(binary.charCodeAt(3)).toBe(0xff)
  })

  it('hexToBinaryString 与 hex → bytes → binary 等价', () => {
    const hex = '0102FF'
    expect(hexToBinaryString(hex)).toBe(uint8ArrayToBinaryString(hexToUint8Array(hex)))
    expect(hexToBinaryString('414243')).toBe('ABC')
  })

  it('binaryStringToSpacedHex 转为大写空格分隔 HEX', () => {
    expect(binaryStringToSpacedHex('\xa0\x01\x05\xa6')).toBe('A0 01 05 A6')
  })

  it('lineEndingToChars 与 lineEndingToHex 映射三种换行样式', () => {
    expect(lineEndingToChars('CRLF')).toBe('\r\n')
    expect(lineEndingToChars('CR')).toBe('\r')
    expect(lineEndingToChars('LF')).toBe('\n')
    expect(lineEndingToHex('CRLF')).toBe('0D0A')
    expect(lineEndingToHex('CR')).toBe('0D')
    expect(lineEndingToHex('LF')).toBe('0A')
  })

  it('resolvePresetSendOptions：历史 HEX 预置命令不受底部 CRLF/CRC 污染', () => {
    expect(
      resolvePresetSendOptions({}, { hexMode: true, autoNewline: true, crcEnabled: true })
    ).toEqual({
      hexMode: true,
      appendNewline: false,
      appendCrc: false
    })
  })

  it('resolvePresetSendOptions：历史文本预置命令沿用底部 autoNewline', () => {
    expect(
      resolvePresetSendOptions({}, { hexMode: false, autoNewline: true, crcEnabled: true })
    ).toEqual({
      hexMode: false,
      appendNewline: true,
      appendCrc: false
    })
  })

  it('resolvePresetSendOptions：命令显式配置优先于底部手动栏开关', () => {
    expect(
      resolvePresetSendOptions(
        { hexMode: true, appendNewline: false, appendCrc: true },
        { hexMode: false, autoNewline: true, crcEnabled: false }
      )
    ).toEqual({
      hexMode: true,
      appendNewline: false,
      appendCrc: true
    })
  })

  it('resolvePresetSendOptions：非 HEX 命令即使残存 appendCrc=true 也不附加 CRC', () => {
    expect(
      resolvePresetSendOptions(
        { hexMode: false, appendNewline: true, appendCrc: true },
        { hexMode: true, autoNewline: false, crcEnabled: true }
      )
    ).toEqual({
      hexMode: false,
      appendNewline: true,
      appendCrc: false
    })
  })

  it('resolvePresetEditOptions：两处编辑入口统一口径，不随底部开关漂移', () => {
    expect(resolvePresetEditOptions({})).toEqual({
      hexMode: false,
      appendNewline: true,
      appendCrc: false
    })
    expect(resolvePresetEditOptions({ hexMode: true })).toEqual({
      hexMode: true,
      appendNewline: false,
      appendCrc: false
    })
    expect(resolvePresetEditOptions({ hexMode: true, appendNewline: true, appendCrc: true })).toEqual({
      hexMode: true,
      appendNewline: true,
      appendCrc: true
    })
    expect(resolvePresetEditOptions({ hexMode: false, appendNewline: false, appendCrc: true })).toEqual({
      hexMode: false,
      appendNewline: false,
      appendCrc: false
    })
  })
})
