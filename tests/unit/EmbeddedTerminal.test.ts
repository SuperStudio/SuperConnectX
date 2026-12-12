import { describe, expect, it, vi } from 'vitest'
import { embeddedTerminal } from '@/preload/embeddedTerminal'
import * as native from '@/main/utils/NativeCodec'

describe('内嵌终端隔离接口', () => {
  it('缺少插件或加载旧版接口时停止初始化', () => {
    const load = vi.spyOn(native, 'getNativeCodec')
    try {
      load.mockReturnValueOnce(null)
      expect(embeddedTerminal.open()).toBeNull()
      load.mockReturnValueOnce({ EmbeddedTerminal: class {} } as unknown as native.NativeCodec)
      expect(embeddedTerminal.open()).toBeNull()
    } finally {
      load.mockRestore()
    }
  })
  it.skipIf(!native.getNativeCodec()?.EmbeddedTerminal)(
    '只销毁当前标签，关闭后不能再访问网格',
    () => {
      const first = embeddedTerminal.open()!
      const second = embeddedTerminal.open()!
      try {
        first.resize(12, 2)
        first.write('one\r\ntwo\r\n')
        first.write(new TextEncoder().encode('三'))
        first.scroll(1)
        expect(first.renderFrame()).toMatchObject({ text: 'onetwo', offset: 1 })
        expect(first.text(-1, -1)).toContain('三')
        first.clear()
        expect(first.renderFrame().text).toBe('')
        first.dispose()
        first.dispose()
        expect(() => first.write('stale')).toThrow('终端已关闭')
        expect(() => first.renderFrame()).toThrow('终端已关闭')
        second.write('ok')
        expect(second.renderFrame().text).toBe('ok')
      } finally {
        first.dispose()
        second.dispose()
      }
    }
  )
})
