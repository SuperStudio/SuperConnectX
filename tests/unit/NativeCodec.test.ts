import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { getNativeCodec } from '@/main/utils/NativeCodec'
import { BufferLineSplitter } from '@/main/protocol/BufferLineSplitter'

const binary = resolve('apps/superconnectx/out/native', `scx-codec-${process.platform}-${process.arch}.node`)
const enabled = existsSync(binary) && process.env.SCX_DISABLE_RUST !== '1'

describe('native codec routing', () => {
  it('keeps small packets and legacy encodings in TypeScript', () => {
    const codec = { split: vi.fn(), hex: vi.fn() }
    const text = new BufferLineSplitter('utf8', false, codec)
    expect(text.split(Buffer.from('ok\n')).data).toBe('ok')
    text.updateEncoding('gbk')
    expect(text.split(Buffer.from('x'.repeat(512) + '\n')).count).toBe(1)
    text.updateReceiveHex(true)
    expect(text.split(Buffer.from([255])).data).toBe('FF')
    expect(codec.split).not.toHaveBeenCalled()
    expect(codec.hex).not.toHaveBeenCalled()
  })

  it.each([true, false])('retries the same batch once and disables a throwing codec (hex=%s)', hex => {
    const fail = vi.fn(() => { throw new Error('native error') })
    const splitter = new BufferLineSplitter('utf8', hex, { split: fail, hex: fail })
    const input = Buffer.from('中文\r\n'.repeat(100) + 'tail')
    const expected = new BufferLineSplitter('utf8', hex, null).split(input)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(splitter.split(input)).toEqual(expected)
      expect(splitter.split(input)).toEqual(expected)
      expect(fail).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('loads the host binary when built and honors the opt-out', () => {
    expect(Boolean(getNativeCodec())).toBe(enabled)
  })

  it.skipIf(!enabled)('matches TypeScript on offset buffers, invalid UTF-8, partial CRLF and every hex byte', () => {
    const text = new BufferLineSplitter('utf-8')
    const reference = new BufferLineSplitter('utf-8', false, null)
    const bytes = Buffer.from(Array.from({ length: 1024 }, (_, i) => i & 255))
    const input = Buffer.concat([bytes, Buffer.from('中文\r\n😀\n\r\n尾\r')])
    for (let end = 1024; end <= input.length; end++) {
      const slice = input.subarray(7, end)
      expect(text.split(slice)).toEqual(reference.split(slice))
    }
    text.updateReceiveHex(true)
    reference.updateReceiveHex(true)
    expect(text.split(bytes)).toEqual(reference.split(bytes))
  })
})
