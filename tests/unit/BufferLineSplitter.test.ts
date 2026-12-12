import { describe, it, expect } from 'vitest'
import * as iconv from 'iconv-lite'
import { BufferLineSplitter } from '@/main/protocol/BufferLineSplitter'

describe('BufferLineSplitter', () => {
  describe('split - CRLF (\\r\\n)', () => {
    const splitter = new BufferLineSplitter()

    it('单行 CRLF', () => {
      const buf = Buffer.from('hello world\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('hello world')
      expect(result.log).toBe('hello world')
      expect(result.count).toBe(1)
      expect(result.remainder.length).toBe(0)
    })

    it('多行 CRLF', () => {
      const buf = Buffer.from('line1\r\nline2\r\nline3\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('line1\nline2\nline3')
      expect(result.count).toBe(3)
      expect(result.remainder.length).toBe(0)
    })

    it('未完成的 CRLF（仅 \\r）', () => {
      const buf = Buffer.from('incomplete\r')
      const result = splitter.split(buf)
      expect(result.data).toBe('')
      expect(result.count).toBe(0)
      expect(result.remainder.toString()).toBe('incomplete\r')
    })

    it('空 Buffer', () => {
      const result = splitter.split(Buffer.alloc(0))
      expect(result.data).toBe('')
      expect(result.log).toBe('')
      expect(result.count).toBe(0)
      expect(result.remainder.length).toBe(0)
    })
  })

  describe('split - LF (\\n)', () => {
    const splitter = new BufferLineSplitter()

    it('单行 LF', () => {
      const buf = Buffer.from('hello\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('hello')
      expect(result.count).toBe(1)
    })

    it('多行 LF', () => {
      const buf = Buffer.from('a\nb\nc\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('a\nb\nc')
      expect(result.count).toBe(3)
    })

    it('LF + 剩余数据', () => {
      const buf = Buffer.from('line1\nline2\nunfinished')
      const result = splitter.split(buf)
      expect(result.data).toBe('line1\nline2')
      expect(result.count).toBe(2)
      expect(result.remainder.toString()).toBe('unfinished')
    })
  })

  describe('split - CR (\\r)', () => {
    const splitter = new BufferLineSplitter()

    it('单独的 CR（非末尾）', () => {
      // "line1\rline2\r" — 第二个 \r 在末尾，被保留为 remainder
      // 只有 "line1" 作为完整行返回
      const buf = Buffer.from('line1\rline2\r')
      const result = splitter.split(buf)
      expect(result.data).toBe('line1')
      expect(result.count).toBe(1)
      expect(result.remainder.toString()).toBe('line2\r')
    })

    it('CR 后面有非 LF 字符且不在末尾', () => {
      // "hello\rworld\rx" — 第二个 \r 后还有 'x'，两个 CR 都作为行分隔符
      const buf = Buffer.from('hello\rworld\rx')
      const result = splitter.split(buf)
      expect(result.data).toBe('hello\nworld')
      expect(result.count).toBe(2)
      expect(result.remainder.toString()).toBe('x')
    })
  })

  describe('split - 混合换行符', () => {
    const splitter = new BufferLineSplitter()

    it('CRLF 和 LF 混合', () => {
      // 使用显式字节序列: a=0x61, CR=0x0D, LF=0x0A, b=0x62, LF=0x0A, c=0x63, CR=0x0D, LF=0x0A
      const buf = Buffer.from([0x61, 0x0D, 0x0A, 0x62, 0x0A, 0x63, 0x0D, 0x0A])
      const result = splitter.split(buf)
      expect(result.data).toBe('a\nb\nc')
      expect(result.count).toBe(3)
      expect(result.remainder.length).toBe(0)
    })

    it('CRLF 和 CR 混合', () => {
      const buf = Buffer.from('a\r\nb\rc\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('a\nb\nc')
      expect(result.count).toBe(3)
    })
  })

  describe('split - 分片处理 (remainder)', () => {
    const splitter = new BufferLineSplitter()

    it('分片后重组', () => {
      const part1 = Buffer.from('hello\r\nworld\r')
      const r1 = splitter.split(part1)
      expect(r1.data).toBe('hello')
      expect(r1.remainder.toString()).toBe('world\r')

      const part2 = Buffer.from('\nfoo\r\n')
      const r2 = splitter.split(Buffer.concat([r1.remainder, part2]))
      expect(r2.data).toBe('world\nfoo')
      expect(r2.count).toBe(2)
    })

    it('空行过滤', () => {
      const buf = Buffer.from('\r\n\r\nhello\r\n\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('hello')
      expect(result.count).toBe(1)
    })
  })

  describe('toLogLine - hex 模式', () => {
    it('hex 模式关闭时原样返回', () => {
      const s = new BufferLineSplitter('utf8', false)
      expect(s.toLogLine('ABC')).toBe('ABC')
    })

    it('hex 模式开启时原样返回（decodeBuffer 已输出 hex）', () => {
      const s = new BufferLineSplitter('utf8', true)
      // HEX 转换已下沉到 decodeBuffer()，toLogLine 直接返回 hex 字符串原值
      expect(s.toLogLine('41 42 43')).toBe('41 42 43')
    })

    it('hex 模式单字符原样返回', () => {
      const s = new BufferLineSplitter('utf8', true)
      expect(s.toLogLine('21')).toBe('21')
    })

    it('hex 模式中文字符 hex 原样返回', () => {
      const s = new BufferLineSplitter('utf8', true)
      // decodeBuffer 已输出 hex，toLogLine 直接返回
      expect(s.toLogLine('4e2d')).toBe('4e2d')
    })
  })

  describe('updateEncoding / updateReceiveHex', () => {
    it('updateEncoding 更新编码', () => {
      const splitter = new BufferLineSplitter()
      splitter.updateEncoding('ascii')
      const buf = Buffer.from('test\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('test')
    })

    it('updateReceiveHex 切换 hex 模式', () => {
      const splitter = new BufferLineSplitter()
      splitter.updateReceiveHex(true)
      // HEX 模式下 toLogLine 原样返回（decodeBuffer 已输出 hex）
      expect(splitter.toLogLine('41 42')).toBe('41 42')
      splitter.updateReceiveHex(false)
      expect(splitter.toLogLine('AB')).toBe('AB')
    })
  })

  describe('decodeCompletePrefix', () => {
    it('完整 UTF-8 内容全部输出', () => {
      const splitter = new BufferLineSplitter('utf8')
      const result = splitter.decodeCompletePrefix(Buffer.from('abc你好'))

      expect(result.text).toBe('abc你好')
      expect(result.remainder.length).toBe(0)
    })

    it('保留跨批次的 UTF-8 残缺字符', () => {
      const splitter = new BufferLineSplitter('utf8')
      const encoded = Buffer.from('abc中')
      const first = splitter.decodeCompletePrefix(encoded.subarray(0, encoded.length - 1))

      expect(first.text).toBe('abc')
      expect(first.remainder).toEqual(encoded.subarray(3, encoded.length - 1))

      const second = splitter.decodeCompletePrefix(
        Buffer.concat([first.remainder, encoded.subarray(encoded.length - 1)])
      )
      expect(second.text).toBe('中')
      expect(second.remainder.length).toBe(0)
    })

    it('保留四字节 UTF-8 字符的残缺尾部', () => {
      const splitter = new BufferLineSplitter('utf-8')
      const encoded = Buffer.from('x😀')
      const result = splitter.decodeCompletePrefix(encoded.subarray(0, encoded.length - 1))

      expect(result.text).toBe('x')
      expect(result.remainder.length).toBe(3)
    })

    it('非法 continuation byte 不会永久滞留', () => {
      const splitter = new BufferLineSplitter('utf8')
      const result = splitter.decodeCompletePrefix(Buffer.from([0x80, 0x80, 0x80]))

      expect(result.text).not.toBe('')
      expect(result.remainder.length).toBe(0)
    })

    it.each([
      ['1 字节 ASCII', 'A'],
      ['2 字节字符', 'é'],
      ['3 字节字符', '中'],
      ['4 字节 Emoji', '😀'],
      ['Unicode 最大码点', String.fromCodePoint(0x10ffff)]
    ])('%s 在每个字节边界都可无损重组', (_name, character) => {
      const splitter = new BufferLineSplitter('utf8')
      const encoded = Buffer.from(`prefix${character}`)
      const characterStart = Buffer.byteLength('prefix')

      for (let splitAt = characterStart; splitAt <= encoded.length; splitAt++) {
        const first = splitter.decodeCompletePrefix(encoded.subarray(0, splitAt))
        const second = splitter.decodeCompletePrefix(
          Buffer.concat([first.remainder, encoded.subarray(splitAt)])
        )

        expect(first.text + second.text).toBe(`prefix${character}`)
        expect(second.remainder.length).toBe(0)
      }
    })

    it.each([
      ['组合字符', 'e\u0301'],
      ['生僻字', '𠮷'],
      ['ZWJ Emoji', '👨‍👩‍👧‍👦'],
      ['旗帜 Emoji', '🇨🇳'],
      ['多语言文本', '中文 العربية हिन्दी 日本語 한글']
    ])('%s 跨任意字节边界后内容不变', (_name, text) => {
      const splitter = new BufferLineSplitter('utf8')
      const encoded = Buffer.from(text)

      for (let splitAt = 0; splitAt <= encoded.length; splitAt++) {
        const first = splitter.decodeCompletePrefix(encoded.subarray(0, splitAt))
        const second = splitter.decodeCompletePrefix(
          Buffer.concat([first.remainder, encoded.subarray(splitAt)])
        )

        expect(first.text + second.text).toBe(text)
        expect(second.remainder.length).toBe(0)
      }
    })

    it.each([
      ['gb2312', '中文测试'],
      ['gbk', '中文€测试'],
      ['gb18030', '中文😀测试'],
      ['big5', '繁體中文'],
      ['shift-jis', '日本語テスト'],
      ['euc-kr', '한국어 테스트'],
      ['utf16le', '中文😀test'],
      ['utf16be', '中文😀test']
    ])('%s 在每个字节边界都可无损重组', (encoding, text) => {
      const splitter = new BufferLineSplitter(encoding)
      const encoded = iconv.encode(text, encoding)

      for (let splitAt = 0; splitAt <= encoded.length; splitAt++) {
        const first = splitter.decodeCompletePrefix(encoded.subarray(0, splitAt))
        const second = splitter.decodeCompletePrefix(
          Buffer.concat([first.remainder, encoded.subarray(splitAt)])
        )

        expect(first.text + second.text).toBe(text)
        expect(second.remainder.length).toBe(0)
      }
    })

    it.each([
      ['ascii', 'ASCII test'],
      ['latin1', 'café'],
      ['latin2', 'Zażółć'],
      ['koi8-r', 'Русский'],
      ['windows-1251', 'Русский'],
      ['windows-1252', 'café €'],
      ['iso-8859-5', 'Русский']
    ])('%s 单字节编码可完整输出', (encoding, text) => {
      const splitter = new BufferLineSplitter(encoding)
      const result = splitter.decodeCompletePrefix(iconv.encode(text, encoding))

      expect(result.text).toBe(text)
      expect(result.remainder.length).toBe(0)
    })
  })

  describe('split - UTF-16 换行', () => {
    it.each(['utf16le', 'utf16be'])('%s 正确解析 CRLF 和 LF', (encoding) => {
      const splitter = new BufferLineSplitter(encoding)
      const result = splitter.split(iconv.encode('第一行\r\n第二行\n', encoding))

      expect(result.data).toBe('第一行\n第二行')
      expect(result.count).toBe(2)
      expect(result.remainder.length).toBe(0)
    })
  })

  describe('timestamp', () => {
    it('生成 YYYY-MM-DD HH:mm:ss.mmm 格式', () => {
      const ts = BufferLineSplitter.timestamp()
      // 格式校验
      expect(ts).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/)
    })

    it('毫秒部分为 3 位', () => {
      const ts = BufferLineSplitter.timestamp()
      const ms = ts.split('.')[1]
      expect(ms.length).toBe(3)
    })
  })

  describe('split - 编码测试', () => {
    it('ascii 编码', () => {
      const splitter = new BufferLineSplitter('ascii')
      const buf = Buffer.from('test\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('test')
    })

    it('utf8 编码 - 中文', () => {
      const splitter = new BufferLineSplitter('utf8')
      const buf = Buffer.from('你好\r\n')
      const result = splitter.split(buf)
      expect(result.data).toBe('你好')
    })
  })
})

it.each(['utf16le', 'utf-16le', 'ucs2', 'utf16be', 'utf-16be'])('%s 大批次与回退路径保持一致', encoding => {
  const ref = new BufferLineSplitter(encoding, false, null)
  const fast = new BufferLineSplitter(encoding)
  const input = Buffer.from('前'.repeat(260) + '\r\n\ufeff中文😀\n\ufeff\r\ud800\n\u0a01\r尾', 'utf16le')
  if (encoding.endsWith('be')) input.swap16()
  for (let i = 511; i <= input.length; i++) {
    const part = input.subarray(0, i)
    expect(fast.split(part)).toEqual(ref.split(part))
  }
})
