import { expect, it, vi } from 'vitest'
import { decorateTerminal } from '../../native/desktop/ui/terminalSyntax.js'

it('高亮跨软折行匹配，宽字符和远端 ANSI 保持原位，备用屏不处理', async () => {
  const frame = {
    text: 'aBC中D',
    spans: [
      0, 0, 2, 256, 257, 0, 2, 0, 1, 1, 256, 257, 0, 3, 1, 1, 2, 256, 257, 0, 4, 3, 1, 1, 1, 257, 0,
      5
    ],
    wrapped: [0]
  }
  const match = vi.fn().mockResolvedValue([[0, 0, 1, 5]])
  const rules = [{ foreground: '#f00', bold: true }]
  const result = await decorateTerminal(frame, rules, match)
  expect(match).toHaveBeenCalledWith(['aBC中D'])
  expect(result.spans).toEqual([
    0, 0, 1, 256, 257, 0, 1, 1, 0, 1, 0x1ff0000, 257, 1, 2, 0, 1, 1, 0x1ff0000, 257, 1, 3, 1, 1, 2,
    0x1ff0000, 257, 1, 4, 3, 1, 1, 1, 257, 0, 5
  ])
  expect(frame.spans.length).toBe(28)
  await decorateTerminal({ ...frame, alternate: true }, rules, match)
  expect(match).toHaveBeenCalledTimes(1)
})
