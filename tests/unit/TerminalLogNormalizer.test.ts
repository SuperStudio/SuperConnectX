import { describe, expect, it } from 'vitest'
import {
  TerminalLogNormalizer,
  computeXtermScrollback,
  MIN_XTERM_SCROLLBACK,
  MAX_XTERM_SCROLLBACK
} from '../../apps/superconnectx/src/shared/terminal/TerminalLogNormalizer'

describe('computeXtermScrollback', () => {
  it('computes scrollback lines from maxDisplayText MB with sensible bounds', () => {
    expect(computeXtermScrollback(30)).toBe(120_000)
    expect(computeXtermScrollback(10)).toBe(40_000)
    expect(computeXtermScrollback(1)).toBe(MIN_XTERM_SCROLLBACK)
    expect(computeXtermScrollback(100)).toBe(MAX_XTERM_SCROLLBACK)
    expect(computeXtermScrollback(undefined)).toBe(120_000)
    expect(computeXtermScrollback(0)).toBe(120_000)
  })
})

describe('TerminalLogNormalizer', () => {
  it('strips ANSI CSI sequences including sequences split across chunks', () => {
    const normalizer = new TerminalLogNormalizer()
    expect(normalizer.push('\x1b[1;3')).toEqual([])
    expect(normalizer.push('2mhello \x1b[0mworld\r\n')).toEqual(['hello world'])
  })

  it('strips OSC title sequences terminated by BEL or ST', () => {
    const normalizer = new TerminalLogNormalizer()
    expect(normalizer.push('\x1b]0;root@board: ~\x07root@board:~# ls\r\n')).toEqual(['root@board:~# ls'])
    expect(normalizer.push('\x1b]2;title\x1b\\done\n')).toEqual(['done'])
  })

  it('settles carriage-return overwrite and CSI K line erase semantics', () => {
    const normalizer = new TerminalLogNormalizer()
    expect(normalizer.push('progress 10%\rprogress 50%\rprogress 100%\r\n')).toEqual(['progress 100%'])
    expect(normalizer.push('very long previous line\rshort\x1b[K\n')).toEqual(['short'])
    expect(normalizer.push('erase all\x1b[2Kfresh\n')).toEqual(['fresh'])
  })

  it('handles backspace editing cleanly and preserves CJK text', () => {
    const normalizer = new TerminalLogNormalizer()
    expect(normalizer.push('helo\b \blo 世界\r\n')).toEqual(['hello 世界'])
    expect(normalizer.push('ab\b \b\r\n')).toEqual(['a'])
  })

  it('flushes non-newline interactive prompts and resets cleanly', () => {
    const normalizer = new TerminalLogNormalizer()
    expect(normalizer.push('root@board:~# ')).toEqual([])
    expect(normalizer.hasPending()).toBe(true)
    expect(normalizer.flush()).toBe('root@board:~# ')
    expect(normalizer.hasPending()).toBe(false)
    expect(normalizer.flush()).toBeNull()

    normalizer.push('\x1b[31mpending')
    normalizer.reset()
    expect(normalizer.hasPending()).toBe(false)
    expect(normalizer.push('after reset\n')).toEqual(['after reset'])
  })
})
