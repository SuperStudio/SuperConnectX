import { expect, it } from 'vitest'
import {
  alignedSplitBottom,
  splitEndpoint,
  splitPartner,
  splitRatio,
  workspaceState
} from '../../native/desktop/ui/workspaceState.js'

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

it('分屏归属按位置往返，旧布局保留左侧，损坏的分组不隐藏标签', () => {
  const input = { tabs: [serial, ssh, { tool: 'doc' }], selected: 0, pinned: 2 }
  const saved = workspaceState({ ...input, secondary: [1, 2] }, tools)
  expect(saved).toMatchObject({ selected: 0, pinned: 2, secondary: [1, 2] })
  expect(workspaceState(JSON.parse(JSON.stringify(saved)), tools)).toEqual(saved)
  expect(JSON.stringify(saved)).not.toContain('private')
  expect(workspaceState({ ...input, pinned: 1 }, tools)?.secondary).toEqual([0, 2])
  for (const secondary of [[1], [0, 2], [1, 2, 99], [2, 2], ['2'], []]) {
    expect(workspaceState({ ...input, secondary }, tools)).toMatchObject({
      pinned: -1, secondary: []
    })
  }
})

it('命令页按协议校验和去重，旧页默认串口，六个协议不占终端名额', () => {
  const parse = (tabs: unknown[]) => workspaceState({ tabs }, tools)
  const commands = (protocol: unknown) => ({ tool: 'commands', protocol, draft: 'private' })
  const legacy = { tool: 'commands' }
  const editors = [legacy, ...['ssh', 'tcp', 'udp', 'telnet', 'loop'].map(commands)]
  const layout = parse([...editors, { tool: 'doc' }, ...Array(32).fill(serial)])
  expect(layout?.tabs).toHaveLength(39)
  expect(layout?.tabs[0]).toEqual({ tool: 'commands', protocol: 'com', fixed: false })
  expect(layout?.tabs[1]).toEqual({ tool: 'commands', protocol: 'ssh', fixed: false })
  expect(JSON.stringify(layout)).not.toContain('private')
  expect(parse([legacy, commands('com')])).toBeNull()
  expect(parse([commands('ssh'), commands('ssh')])).toBeNull()
  for (const invalid of ['ftp', 'constructor', 'SSH', '', null, ['ssh']])
    expect(parse([commands(invalid)])).toBeNull()
  expect(workspaceState({ tabs: [legacy] }, { doc: '帮助' })).toBeNull()
})

it('工具页仅保存同栏终端的返回位置，越界、跨栏和工具页目标被忽略', () => {
  const parse = (returnTo: unknown) =>
    workspaceState({
      tabs: [serial, ssh, { tool: 'doc', returnTo }, { tool: 'commands' }],
      selected: 2, pinned: 1, secondary: [1]
    }, tools)
  expect(parse(0)?.tabs[2]).toEqual({ tool: 'doc', fixed: false, returnTo: 0 })
  for (const invalid of [1, 2, 3, 4, -1, '0', null])
    expect(parse(invalid)?.tabs[2]).toEqual({ tool: 'doc', fixed: false })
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

it('分屏优先复用已连接标签，其次离线标签，没有其他标签时交给工作区新建占位', () => {
  const first = { key: 1, connected: true, locked: true }
  const offline = { key: 2, connected: false, locked: false }
  const busy = { key: 3, connected: false, locked: true }
  const connected = { key: 4, connected: true, locked: true }
  expect(splitPartner([first, offline, busy, connected], 1)).toBe(connected)
  expect(splitPartner([first, offline, busy], 1)).toBe(busy)
  expect(splitPartner([first, offline], 1)).toBe(offline)
  expect(splitPartner([first], 1)).toBeNull()
})

it('分屏占位按当前协议构造，串口和回环落到空端口串口占位', () => {
  expect(splitEndpoint('ssh')).toEqual({ kind: 'ssh' })
  expect(splitEndpoint('telnet')).toEqual({ kind: 'telnet' })
  expect(splitEndpoint('tcp')).toEqual({ kind: 'tcp' })
  expect(splitEndpoint('udp')).toEqual({ kind: 'udp' })
  for (const kind of ['com', 'loop', undefined]) {
    expect(splitEndpoint(kind)).toEqual({ kind: 'serial', name: '' })
  }
})

it('分屏底栏取最大需求高度并受最矮面板的可用高度限制', () => {
  expect(alignedSplitBottom([{ desired: 187, max: 488 }, { desired: 252, max: 488 }])).toBe(
    252
  )
  expect(alignedSplitBottom([{ desired: 187.2, max: 488 }, { desired: 252.1, max: 488 }])).toBe(
    253
  )
  // 可用高度向下取整，需求高度向上取整，避免对齐后反而超出面板。
  expect(alignedSplitBottom([{ desired: 187.2, max: 200.9 }, { desired: 252.1, max: 200.1 }]))
    .toBe(200)
  // 任一可见面板无底栏内容或可用空间时交回自动布局，不把某一侧压成 0 高。
  for (const items of [
    [],
    null,
    [{ desired: 0, max: 488 }, { desired: 252, max: 488 }],
    [{ desired: 187, max: 0 }, { desired: 252, max: 488 }],
    [{ desired: 187, max: 120 }, { desired: 252, max: 0 }],
    [{ desired: null, max: 488 }]
  ])
    expect(alignedSplitBottom(items as never)).toBeNull()
})

it('底栏拖动高度随工作区保存，非法值回退自动高度', () => {
  const make = (bottomHeight: unknown) =>
    workspaceState({ tabs: [{ ...serial, bottomHeight }] }, tools)?.tabs[0]
  expect(make(184)).toMatchObject({ bottomHeight: 184 })
  expect(make(184.6)).toMatchObject({ bottomHeight: 185 })
  expect(make(9000)).toMatchObject({ bottomHeight: 3000 })
  for (const value of [0, -1, NaN, Infinity, '184', null])
    expect(make(value)).not.toHaveProperty('bottomHeight')
})

it('工作区保留每个连接的回滚档位，含自动档和 3,000 行默认档', () => {
  const make = (history: unknown) =>
    workspaceState({ tabs: [{ ...serial, history }] }, tools)?.tabs[0].history
  for (const tier of [-1, 0, 1000, 3000, 10000]) expect(make(tier)).toBe(tier)
  for (const value of [500, 20000, '3000', null, undefined]) expect(make(value)).toBeUndefined()
})
