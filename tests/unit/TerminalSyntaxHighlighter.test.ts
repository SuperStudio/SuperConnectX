import { describe, it, expect } from 'vitest'
import {
  parseCssColorToRgb,
  compileTerminalHighlightRules,
  TerminalSyntaxHighlighter
} from '@/renderer/src/features/terminal/terminalSyntaxHighlighter'

describe('TerminalSyntaxHighlighter', () => {
  it('parseCssColorToRgb 正确解析 #RGB、#RRGGBB、#RRGGBBAA 与 rgb()', () => {
    expect(parseCssColorToRgb('#f0a')).toEqual([255, 0, 170])
    expect(parseCssColorToRgb('#ff5555')).toEqual([255, 85, 85])
    expect(parseCssColorToRgb('#10203080')).toEqual([16, 32, 48])
    expect(parseCssColorToRgb('rgb(10, 20, 30)')).toEqual([10, 20, 30])
    expect(parseCssColorToRgb('rgba(10, 20, 30, 0.5)')).toEqual([10, 20, 30])
    expect(parseCssColorToRgb('invalid')).toBeNull()
  })

  it('compileTerminalHighlightRules 过滤退化正则与无样式规则', () => {
    const compiled = compileTerminalHighlightRules([
      { pattern: '|ERROR', matchType: 'regex', foreground: '#ff0000' },
      { pattern: 'WARN', matchType: 'keyword' },
      { pattern: 'ERROR, FAIL', matchType: 'keyword', foreground: '#ff0000', bold: true }
    ])
    expect(compiled).toHaveLength(1)
  })

  it('对普通纯文本按规则注入 24-bit ANSI TrueColor 与精准关闭码', () => {
    const hl = new TerminalSyntaxHighlighter()
    hl.setRules([
      { pattern: 'ERROR', matchType: 'keyword', caseSensitive: true, foreground: '#ff0000', bold: true },
      { pattern: 'success', matchType: 'keyword', caseSensitive: false, foreground: '#00ff00' }
    ])

    const out = hl.transform('[ERROR] init status: success\r\n')
    expect(out).toBe('[\x1b[38;2;255;0;0;1mERROR\x1b[39;22m] init status: \x1b[38;2;0;255;0msuccess\x1b[39m\r\n')
  })

  it('尊重远端自带 ANSI 颜色，仅在远端重置颜色后恢复规则着色', () => {
    const hl = new TerminalSyntaxHighlighter()
    hl.setRules([{ pattern: 'ERROR', matchType: 'keyword', foreground: '#ff0000' }])

    const coloredByRemote = '\x1b[36m[ERROR] remote cyan\x1b[m [ERROR] plain\r\n'
    const out = hl.transform(coloredByRemote)
    expect(out).toBe('\x1b[36m[ERROR] remote cyan\x1b[m [\x1b[38;2;255;0;0mERROR\x1b[39m] plain\r\n')
  })

  it('跨 chunk 截断的 ANSI 转义序列完整保留不损坏', () => {
    const hl = new TerminalSyntaxHighlighter()
    hl.setRules([{ pattern: 'ERROR', matchType: 'keyword', foreground: '#ff0000' }])

    const part1 = hl.transform('a \x1b[3')
    const part2 = hl.transform('2mERROR\x1b[0m ERROR')
    expect(part1 + part2).toBe('a \x1b[32mERROR\x1b[0m \x1b[38;2;255;0;0mERROR\x1b[39m')
  })

  it('重叠匹配按先到先得与规则顺序消解，不产生嵌套破坏序列', () => {
    const hl = new TerminalSyntaxHighlighter()
    hl.setRules([
      { pattern: 'ERROR_CODE', matchType: 'keyword', foreground: '#ff0000' },
      { pattern: 'ERROR', matchType: 'keyword', foreground: '#00ff00' }
    ])

    const out = hl.transform('got ERROR_CODE here')
    expect(out).toBe('got \x1b[38;2;255;0;0mERROR_CODE\x1b[39m here')
  })

  it('observeOnly 透传原样输出并保持远端颜色状态同步', () => {
    const hl = new TerminalSyntaxHighlighter()
    hl.setRules([{ pattern: 'ERROR', matchType: 'keyword', foreground: '#ff0000' }])

    expect(hl.observeOnly('\x1b[31mERROR')).toBe('\x1b[31mERROR')
    // 远端颜色尚未重置，继续避让
    expect(hl.transform(' ERROR\x1b[0m ERROR')).toBe(' ERROR\x1b[0m \x1b[38;2;255;0;0mERROR\x1b[39m')
  })
})
