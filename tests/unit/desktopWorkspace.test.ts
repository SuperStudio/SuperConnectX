import { expect, it } from 'vitest'
import { splitRatio, workspaceState } from '../../native/desktop/ui/workspaceState.js'

const tools = { doc: '帮助', commands: '命令' }
const serial = {
  endpoint: { kind: 'serial', name: '/dev/cu.example', baud: 115200 },
  history: 0,
  interactive: true
}
const ssh = {
  endpoint: {
    kind: 'ssh',
    host: 'example.invalid',
    port: 22,
    user: 'demo',
    useKey: true,
    pin: 'private',
    password: 'private',
    path: 'private'
  },
  session: 12,
  active: true,
  draft: 'private',
  fixed: true,
  fontSize: 16,
  wrap: false
}
it('往返重建保持顺序、分屏和显示偏好，去掉会话身份、密码、密钥及草稿', () => {
  const layout = workspaceState(
    {
      tabs: [ssh, serial, { tool: 'doc' }],
      selected: 2,
      previous: 1,
      pinned: 0,
      direction: 'column',
      ratio: 0.65
    },
    tools
  )
  expect(layout).toMatchObject({
    selected: 2,
    previous: 1,
    pinned: 0,
    direction: 'column',
    ratio: 0.65
  })
  expect(layout?.tabs[0]).toEqual({
    endpoint: { kind: 'ssh', host: 'example.invalid', port: 22, user: 'demo', useKey: true },
    fixed: true,
    label: '',
    history: undefined,
    fontSize: 16,
    interactive: false,
    wrap: false
  })
  expect(layout?.tabs[1]).toMatchObject(serial)
  const saved = JSON.stringify(layout)
  expect(saved).not.toContain('private')
  expect(workspaceState(JSON.parse(saved), tools)).toEqual(layout)
})
it('无效标签和越界布局不能恢复为新的连接', () => {
  const parse = (tabs: unknown[]) =>
    workspaceState({ tabs, selected: 42, pinned: 1, previous: 1 }, tools)
  for (const tabs of [
    [null],
    [{ endpoint: { kind: 'constructor' } }],
    [{ tool: 'unknown' }],
    [{ tool: 'doc' }, { tool: 'doc' }],
    Array(33).fill(serial),
    Array(35).fill(serial)
  ])
    expect(parse(tabs)).toBeNull()
  for (const count of [8, 9, 11, 32])
    expect(parse(Array(count).fill(serial))?.tabs).toHaveLength(count)
  expect(workspaceState(null, tools)).toBeNull()
  expect(parse([serial, { tool: 'commands' }])).toMatchObject({
    selected: 0,
    pinned: -1,
    previous: -1,
    direction: 'row',
    ratio: 0.5
  })
  const layout = parse([
    { label: '串口', endpoint: { kind: 'serial', name: { password: 'private' } } },
    { tool: 'doc' }
  ])
  expect(layout?.tabs[0]).toMatchObject({ endpoint: { kind: 'serial' }, label: '串口' })
  expect(JSON.stringify(layout)).not.toContain('private')
  expect(splitRatio(-1)).toBe(0.2)
  expect(splitRatio(2)).toBe(0.8)
  expect(splitRatio(NaN)).toBe(0.5)
})

it('只恢复受限的终端字体名称', () => {
  const keep = (fontFamily: string) =>
    workspaceState({ tabs: [{ ...serial, fontFamily }] }, tools)?.tabs[0].fontFamily
  expect(keep("'Menlo', monospace")).toBe("'Menlo', monospace")
  expect(keep('url(bad)')).toBeUndefined()
})

it('日志行编辑保留原始字节、时间和行号，不允许插入伪造的新行', async () => {
  const { editRow } = await import('../../native/desktop/ui/journalEdit')
  const row = { seq: 2, text: 'RX', time: '10:11' }
  editRow(row, 'note\r\n<b>')
  expect(row).toEqual({ seq: 2, text: 'RX', time: '10:11', edited: 'note <b>' })
})
