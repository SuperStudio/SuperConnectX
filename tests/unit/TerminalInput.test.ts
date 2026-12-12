import { describe, expect, it } from 'vitest'
import {
  terminalKey,
  terminalPaste
} from '../../apps/superconnectx/src/renderer/src/features/terminal/TerminalInput'

function key(key: string, options: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return { key, ...options } as KeyboardEvent
}
describe('桌面终端共享输入规则', () => {
  it('区分应用光标、控制键和输入法', () => {
    expect(terminalKey(key('ArrowLeft'), true)).toBe('\x1bOD')
    expect(terminalKey(key('ArrowLeft'), false)).toBe('\x1b[D')
    expect(terminalKey(key('c', { ctrlKey: true }), false)).toBe('\x03')
    expect(terminalKey(key('c', { ctrlKey: true, shiftKey: true }), false)).toBeUndefined()
    expect(terminalKey(key('Enter', { isComposing: true }), false)).toBeUndefined()
  })
  it('粘贴模式清理转义并保留中文', () => {
    expect(terminalPaste('中\r\n文', false)).toBe('中\r文')
    expect(terminalPaste('中\x1b[201~\u009b文', true)).toBe('\x1b[200~中[201~文\x1b[201~')
  })
})
