/**
 * 连接配置对话框拆分模块测试（Node 环境）：
 * 表单默认值、协议白名单提交、校验文案、热更新串口规范化、失败回退与作用域清理。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'
import {
  buildConnectionSubmission,
  createConnectionEditState,
  createNewConnectionForm,
  defaultPortForKind,
  ftpOps,
  isEditableConnectionProfile,
  resolveConnectionKind,
  resolveDialogAnimate,
  shouldReplaceSuggestedLabel
} from '../../apps/superconnectx/src/renderer/src/features/connections/connectionDialogModel'
import {
  useConnectionDialog,
  type ConnectionDialogProps
} from '../../apps/superconnectx/src/renderer/src/features/connections/useConnectionDialog'
import { serialDefaults, serialParams } from '../../apps/superconnectx/src/renderer/src/features/connections/serialForm'
import { serialName } from '../../apps/superconnectx/src/shared/SerialPortName'

afterEach(() => {
  vi.unstubAllGlobals()
})

const t = (key: string): string => `T:${key}`

function form(overrides: Record<string, unknown> = {}) {
  return {
    ...createNewConnectionForm('serial', 3000),
    original: '',
    ...overrides
  }
}

describe('connectionDialogModel', () => {
  it('协议白名单外或原型链属性回退为串口', () => {
    expect(resolveConnectionKind('ftp')).toBe('ftp')
    expect(resolveConnectionKind('loop')).toBe('loop')
    expect(resolveConnectionKind(undefined)).toBe('serial')
    expect(resolveConnectionKind('toString')).toBe('serial')
    expect(resolveConnectionKind('constructor')).toBe('serial')
    expect(resolveConnectionKind(42)).toBe('serial')
  })

  it('按协议给出默认端口，FTP 区分客户端和服务端', () => {
    expect(defaultPortForKind('ftp')).toBe(21)
    expect(defaultPortForKind('ftp', 'client')).toBe(21)
    expect(defaultPortForKind('ftp', 'server')).toBe(2121)
    expect(defaultPortForKind('ssh')).toBe(22)
    expect(defaultPortForKind('telnet')).toBe(23)
    for (const kind of ['serial', 'tcp', 'udp', 'loop'] as const) {
      expect(defaultPortForKind(kind)).toBe('')
    }
  })

  it('新建表单重置全部字段并复制权限和串口参数对象', () => {
    const first = createNewConnectionForm('tcp', 1000)
    expect(first).toMatchObject({
      kind: 'tcp',
      label: '',
      name: '',
      host: '',
      encoding: 'utf8',
      user: '',
      pin: '',
      useKey: false,
      port: '',
      baud: 9600,
      history: 1000,
      ftpMode: 'client',
      permissions: [...ftpOps]
    })
    expect(first.serialOptions).toEqual(serialDefaults)
    first.permissions.push('custom')
    first.serialOptions.dataBits = 5
    const second = createNewConnectionForm('ftp', 2000)
    expect(second.permissions).toEqual(ftpOps)
    expect(second.serialOptions).toEqual(serialDefaults)
    expect(second.port).toBe(21)
    expect(createNewConnectionForm('bad', 3000).kind).toBe('serial')
  })

  it('仅含对象 endpoint 的旧配置可以打开编辑', () => {
    expect(isEditableConnectionProfile({ label: 'x', endpoint: { kind: 'serial' } })).toBe(true)
    for (const value of [null, undefined, 'x', 1, [], {}, { endpoint: null }, { endpoint: [] }, { endpoint: 'x' }]) {
      expect(isEditableConnectionProfile(value)).toBe(false)
    }
  })

  it('编辑串口配置时分离顶层编码和串口参数，保留默认回滚档位', () => {
    const state = createConnectionEditState(
      {
        id: 7,
        label: 'My UART',
        endpoint: {
          kind: 'serial',
          name: 'COM3',
          baud: 115200,
          dataBits: 7,
          stopBits: 1.5,
          parity: 'even',
          flowControl: 'hardware',
          readTimeout: 10,
          writeTimeout: 20,
          packetTimeout: 30,
          dtr: true,
          rts: false,
          encoding: 'gbk',
          hexDisplayMode: true,
          host: 'ignored-host',
          port: 23
        }
      },
      1000
    )
    expect(state).toMatchObject({
      connectionId: 7,
      original: 'My UART',
      label: 'My UART',
      history: 1000,
      kind: 'serial',
      name: 'COM3',
      baud: 115200,
      host: 'ignored-host',
      port: 23,
      encoding: 'utf8',
      ftpMode: 'client',
      useKey: false,
      permissions: [...ftpOps]
    })
    expect(state.serialOptions).toEqual({
      dataBits: 7,
      stopBits: 1.5,
      parity: 'even',
      flowControl: 'hardware',
      readTimeout: 10,
      writeTimeout: 20,
      packetTimeout: 30,
      dtr: true,
      rts: false,
      encoding: 'gbk',
      hexDisplayMode: true
    })
    expect(state.serialOptions).not.toBe(serialParams())
  })

  it('编辑 telnet/FTP 配置读取编码、模式和权限，并复制权限数组', () => {
    const telnet = createConnectionEditState(
      {
        label: 'Telnet',
        history: 2000,
        endpoint: { kind: 'telnet', host: '10.0.0.1', port: 23, encoding: 'gbk' }
      },
      3000
    )
    expect(telnet).toMatchObject({
      label: 'Telnet',
      original: 'Telnet',
      history: 2000,
      kind: 'telnet',
      host: '10.0.0.1',
      port: 23,
      encoding: 'gbk',
      baud: 9600,
      name: '',
      serialOptions: serialDefaults
    })

    const permissions = ['get']
    const ftp = createConnectionEditState(
      {
        label: 'FTP',
        endpoint: {
          kind: 'ftp',
          host: 'ftp.local',
          port: 2121,
          user: 'user',
          ftpMode: 'server',
          permissions
        }
      },
      3000
    )
    expect(ftp).toMatchObject({
      original: 'FTP',
      history: 3000,
      kind: 'ftp',
      host: 'ftp.local',
      port: 2121,
      user: 'user',
      ftpMode: 'server',
      permissions: ['get']
    })
    expect(ftp.permissions).not.toBe(permissions)
    ftp.permissions.push('put')
    expect(permissions).toEqual(['get'])
  })

  it('串口名称随选择更新只在未自定义或仍是上次建议时触发', () => {
    expect(shouldReplaceSuggestedLabel('', 'COM3')).toBe(true)
    expect(shouldReplaceSuggestedLabel('   ', 'COM3')).toBe(true)
    expect(shouldReplaceSuggestedLabel('COM3', 'COM3')).toBe(true)
    expect(shouldReplaceSuggestedLabel('Custom', 'COM3')).toBe(false)
    expect(shouldReplaceSuggestedLabel('COM30', 'COM3')).toBe(false)
  })

  it('隐藏窗口时关闭对话框动画，避免暂停动画帧阻塞遮罩', () => {
    expect(resolveDialogAnimate(true)).toBe(false)
    expect(resolveDialogAnimate(false)).toBe(true)
  })

  it('提交校验顺序和文案保持：名称 → 串口或主机端口 → SSH 用户名', () => {
    expect(buildConnectionSubmission(form({ label: '  ' }), t)).toEqual({
      ok: false,
      error: 'T:dialog.pleaseEnterName'
    })
    expect(buildConnectionSubmission(form({ label: 'A' }), t)).toEqual({
      ok: false,
      error: '请选择串口并填写有效波特率'
    })
    for (const baud of ['', 0, -1, 1.5, 4294967296, 'abc', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        buildConnectionSubmission(form({ label: 'A', name: 'COM3', baud }), t)
      ).toEqual({ ok: false, error: '请选择串口并填写有效波特率' })
    }
    for (const host of ['', '   ']) {
      expect(
        buildConnectionSubmission(form({ kind: 'tcp', label: 'A', host, port: 23 }), t)
      ).toEqual({ ok: false, error: '请填写主机和有效端口' })
    }
    for (const port of ['', 0, 65536, 1.5, 'abc']) {
      expect(
        buildConnectionSubmission(form({ kind: 'udp', label: 'A', host: 'h', port }), t)
      ).toEqual({ ok: false, error: '请填写主机和有效端口' })
    }
    expect(
      buildConnectionSubmission(form({ kind: 'ssh', label: 'A', host: 'h', port: 22, user: ' ' }), t)
    ).toEqual({ ok: false, error: 'T:dialog.pleaseEnterUsername' })
  })

  it('串口提交合并串口参数和白名单字段，边界端口合法', () => {
    const base = form({
      label: '  UART  ',
      original: 'Old UART',
      name: 'COM3',
      baud: '9600',
      host: 'secret-host',
      user: 'secret-user',
      pin: 'secret-pin',
      useKey: true,
      ftpMode: 'server',
      permissions: ['put'],
      serialOptions: serialParams({ dataBits: 7, parity: 'even', encoding: 'gbk' }),
      history: 1000
    })
    const result = buildConnectionSubmission(base, t)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.submission).toEqual({
      original: 'Old UART',
      profile: {
        label: 'UART',
        history: 1000,
        endpoint: {
          kind: 'serial',
          ...serialParams({ dataBits: 7, parity: 'even', encoding: 'gbk' }),
          name: 'COM3',
          baud: 9600
        }
      }
    })
    for (const key of ['host', 'user', 'pin', 'useKey', 'ftpMode', 'permissions']) {
      expect(result.submission.profile.endpoint).not.toHaveProperty(key)
    }
    const min = buildConnectionSubmission(form({ label: 'A', name: 'COM3', baud: 1 }), t)
    const max = buildConnectionSubmission(
      form({ label: 'A', name: 'COM3', baud: 4294967295 }),
      t
    )
    expect(min.ok && min.submission.profile.endpoint.baud).toBe(1)
    expect(max.ok && max.submission.profile.endpoint.baud).toBe(4294967295)
  })

  it('TCP/UDP/回环只提交主机端口或协议类型，不泄漏其他协议字段', () => {
    const tcp = buildConnectionSubmission(
      form({
        kind: 'tcp',
        label: '  TCP  ',
        host: '  host.local  ',
        port: '23',
        encoding: 'gbk',
        user: 'user',
        pin: 'pin',
        useKey: true,
        ftpMode: 'server',
        permissions: ['get']
      }),
      t
    )
    expect(tcp).toEqual({
      ok: true,
      submission: {
        original: '',
        profile: {
          label: 'TCP',
          history: 3000,
          endpoint: { kind: 'tcp', host: 'host.local', port: 23 }
        }
      }
    })

    const udp = buildConnectionSubmission(
      form({ kind: 'udp', label: 'UDP', host: 'h', port: 53 }),
      t
    )
    expect(udp.ok && udp.submission.profile.endpoint).toEqual({
      kind: 'udp',
      host: 'h',
      port: 53
    })

    const loop = buildConnectionSubmission(
      form({
        kind: 'loop',
        label: '  Loop  ',
        host: 'ignored',
        port: 99,
        user: 'ignored',
        permissions: ['get']
      }),
      t
    )
    expect(loop).toEqual({
      ok: true,
      submission: {
        original: '',
        profile: { label: 'Loop', history: 3000, endpoint: { kind: 'loop' } }
      }
    })
  })

  it('FTP/Telnet/SSH 提交各自白名单字段并复制权限', () => {
    const permissions = ['get', 'put']
    const ftp = buildConnectionSubmission(
      form({
        kind: 'ftp',
        label: ' Ftp ',
        host: ' h ',
        port: '2121',
        user: '  user  ',
        ftpMode: 'server',
        permissions,
        pin: 'secret',
        useKey: true,
        encoding: 'gbk'
      }),
      t
    )
    expect(ftp).toEqual({
      ok: true,
      submission: {
        original: '',
        profile: {
          label: 'Ftp',
          history: 3000,
          endpoint: {
            kind: 'ftp',
            host: 'h',
            port: 2121,
            user: 'user',
            ftpMode: 'server',
            permissions: ['get', 'put']
          }
        }
      }
    })
    if (ftp.ok) {
      permissions.push('delete')
      expect(ftp.submission.profile.endpoint.permissions).toEqual(['get', 'put'])
      expect(ftp.submission.profile.endpoint).not.toHaveProperty('pin')
      expect(ftp.submission.profile.endpoint).not.toHaveProperty('useKey')
      expect(ftp.submission.profile.endpoint).not.toHaveProperty('encoding')
    }

    const telnet = buildConnectionSubmission(
      form({
        kind: 'telnet',
        label: 'T',
        host: 'h',
        port: 23,
        encoding: 'gbk',
        user: 'ignored',
        pin: 'ignored',
        useKey: true,
        ftpMode: 'server',
        permissions: ['get']
      }),
      t
    )
    expect(telnet.ok && telnet.submission.profile.endpoint).toEqual({
      kind: 'telnet',
      host: 'h',
      port: 23,
      encoding: 'gbk'
    })

    const ssh = buildConnectionSubmission(
      form({
        kind: 'ssh',
        label: ' S ',
        host: ' h ',
        port: '22',
        user: '  bob  ',
        pin: '  sha256  ',
        useKey: true,
        encoding: 'gbk',
        ftpMode: 'server',
        permissions: ['get']
      }),
      t
    )
    expect(ssh).toEqual({
      ok: true,
      submission: {
        original: '',
        profile: {
          label: 'S',
          history: 3000,
          endpoint: {
            kind: 'ssh',
            host: 'h',
            port: 22,
            user: 'bob',
            pin: 'sha256',
            useKey: true
          }
        }
      }
    })
  })
})

function createDialog(
  propsOverrides: Partial<ConnectionDialogProps> = {},
  extra: { onSubmit?: ReturnType<typeof vi.fn> } = {}
) {
  const props = reactive<ConnectionDialogProps>({
    defaultHistory: 3000,
    ...propsOverrides
  })
  const onSubmit = extra.onSubmit ?? vi.fn()
  const dialog = useConnectionDialog({ props, t, onSubmit })
  return { props, onSubmit, dialog }
}

describe('useConnectionDialog', () => {
  it('open 重置全部表单并按协议设置默认端口', () => {
    const { dialog } = createDialog({ defaultHistory: 1000 })
    expect(dialog.visible.value).toBe(false)
    dialog.open()
    expect(dialog.visible.value).toBe(true)
    expect(dialog.kind.value).toBe('serial')
    expect(dialog.connectionId.value).toBeUndefined()
    expect(dialog.original.value).toBe('')
    expect(dialog.label.value).toBe('')
    expect(dialog.name.value).toBe('')
    expect(dialog.host.value).toBe('')
    expect(dialog.user.value).toBe('')
    expect(dialog.pin.value).toBe('')
    expect(dialog.error.value).toBe('')
    expect(dialog.busy.value).toBe(false)
    expect(dialog.useKey.value).toBe(false)
    expect(dialog.encoding.value).toBe('utf8')
    expect(dialog.baud.value).toBe(9600)
    expect(dialog.history.value).toBe(1000)
    expect(dialog.port.value).toBe('')
    expect(dialog.ftpMode.value).toBe('client')
    expect(dialog.permissions.value).toEqual(ftpOps)
    expect(dialog.permissions.value).not.toBe(ftpOps)
    expect(dialog.serialOptions.value).toEqual(serialDefaults)
    expect(dialog.animate.value).toBe(true)

    dialog.label.value = 'dirty'
    dialog.host.value = 'dirty'
    dialog.user.value = 'dirty'
    dialog.pin.value = 'dirty'
    dialog.useKey.value = true
    dialog.ftpMode.value = 'server'
    dialog.permissions.value.push('custom')
    dialog.error.value = 'old error'
    dialog.busy.value = true
    dialog.open('ftp')
    expect(dialog.kind.value).toBe('ftp')
    expect(dialog.port.value).toBe(21)
    expect(dialog.label.value).toBe('')
    expect(dialog.host.value).toBe('')
    expect(dialog.user.value).toBe('')
    expect(dialog.pin.value).toBe('')
    expect(dialog.error.value).toBe('')
    expect(dialog.busy.value).toBe(false)
    expect(dialog.useKey.value).toBe(false)
    expect(dialog.ftpMode.value).toBe('client')
    expect(dialog.permissions.value).toEqual(ftpOps)
    expect(dialog.serialOptions.value).toEqual(serialDefaults)

    dialog.open('ftp')
    expect(dialog.port.value).toBe(21)
    dialog.open('ssh')
    expect(dialog.port.value).toBe(22)
    dialog.open('telnet')
    expect(dialog.port.value).toBe(23)
    for (const protocol of ['tcp', 'udp', 'loop', 'unknown']) {
      dialog.open(protocol)
      expect(dialog.kind.value).toBe(protocol === 'unknown' ? 'serial' : protocol)
      expect(dialog.port.value).toBe('')
    }
  })

  it('open 根据 document.hidden 同步决定是否播放动画', () => {
    const { dialog } = createDialog()
    vi.stubGlobal('document', { hidden: true })
    dialog.open()
    expect(dialog.animate.value).toBe(false)
    vi.stubGlobal('document', { hidden: false })
    dialog.open()
    expect(dialog.animate.value).toBe(true)
  })

  it('visiblePorts 随端口类型筛选并保留当前已选隐藏设备', () => {
    const { props, dialog } = createDialog({
      ports: [
        { path: 'COM4', type: 'usb' },
        { path: 'COM7', type: 'none' },
        { path: 'COM9', type: 'bluetooth' }
      ],
      visiblePortTypes: ['usb']
    })
    expect(dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM4'])
    dialog.name.value = 'COM7'
    expect(dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM4', 'COM7'])
    dialog.name.value = 'COM9'
    expect(dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM4', 'COM9'])
    props.visiblePortTypes = ['usb', 'bluetooth']
    expect(dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM4', 'COM9'])
    dialog.name.value = ''
    expect(dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM4', 'COM9'])

    const allTypes = createDialog({ ports: [{ path: 'COM7', type: 'none' }] })
    expect(allTypes.dialog.visiblePorts.value.map((port) => port.path)).toEqual(['COM7'])
  })

  it('openEdit 静默忽略非法值且不改变当前弹窗状态', () => {
    const { dialog } = createDialog()
    dialog.open('ssh')
    dialog.label.value = 'keep'
    dialog.host.value = 'host'
    for (const value of [
      null,
      undefined,
      42,
      'text',
      [],
      {},
      { endpoint: null },
      { endpoint: [] },
      { endpoint: 'serial' }
    ]) {
      dialog.openEdit(value)
    }
    expect(dialog.visible.value).toBe(true)
    expect(dialog.kind.value).toBe('ssh')
    expect(dialog.label.value).toBe('keep')
    expect(dialog.host.value).toBe('host')
  })

  it('openEdit 恢复串口配置并清除上一次弹窗的残留错误', () => {
    const { dialog } = createDialog({ defaultHistory: 1000 })
    dialog.open('ftp')
    dialog.submit()
    expect(dialog.error.value).toBe('T:dialog.pleaseEnterName')
    dialog.openEdit({
      id: 7,
      label: 'My UART',
      history: 1000,
      endpoint: {
        kind: 'serial',
        name: 'COM3',
        baud: 115200,
        dataBits: 7,
        stopBits: 1.5,
        parity: 'even',
        flowControl: 'hardware',
        readTimeout: 10,
        writeTimeout: 20,
        packetTimeout: 30,
        dtr: true,
        rts: false,
        encoding: 'gbk',
        hexDisplayMode: true
      }
    })
    expect(dialog.visible.value).toBe(true)
    expect(dialog.error.value).toBe('')
    expect(dialog.connectionId.value).toBe(7)
    expect(dialog.original.value).toBe('My UART')
    expect(dialog.label.value).toBe('My UART')
    expect(dialog.history.value).toBe(1000)
    expect(dialog.kind.value).toBe('serial')
    expect(dialog.name.value).toBe('COM3')
    expect(dialog.baud.value).toBe(115200)
    expect(dialog.port.value).toBe('')
    expect(dialog.encoding.value).toBe('utf8')
    expect(dialog.ftpMode.value).toBe('client')
    expect(dialog.permissions.value).toEqual(ftpOps)
    expect(dialog.serialOptions.value).toEqual({
      dataBits: 7,
      stopBits: 1.5,
      parity: 'even',
      flowControl: 'hardware',
      readTimeout: 10,
      writeTimeout: 20,
      packetTimeout: 30,
      dtr: true,
      rts: false,
      encoding: 'gbk',
      hexDisplayMode: true
    })

    dialog.openEdit({
      label: 'Old serial',
      endpoint: { kind: 'serial', name: 'COM4' }
    })
    expect(dialog.connectionId.value).toBeUndefined()
    expect(dialog.original.value).toBe('Old serial')
    expect(dialog.history.value).toBe(1000)
    expect(dialog.baud.value).toBe(9600)
    expect(dialog.serialOptions.value).toEqual(serialDefaults)
  })

  it('openEdit 恢复 telnet/FTP/SSH 及未知协议回退，并阻止编辑时改默认端口', () => {
    const { dialog } = createDialog({ defaultHistory: 3000 })
    dialog.openEdit({
      label: 'Telnet',
      endpoint: { kind: 'telnet', host: '10.0.0.1', port: 23, encoding: 'gbk' }
    })
    expect(dialog.kind.value).toBe('telnet')
    expect(dialog.encoding.value).toBe('gbk')
    expect(dialog.host.value).toBe('10.0.0.1')
    expect(dialog.port.value).toBe(23)
    expect(dialog.history.value).toBe(3000)

    const permissions = ['get']
    dialog.openEdit({
      label: 'FTP',
      history: 1000,
      endpoint: {
        kind: 'ftp',
        host: 'ftp.local',
        port: 2121,
        user: 'user',
        ftpMode: 'server',
        permissions
      }
    })
    expect(dialog.kind.value).toBe('ftp')
    expect(dialog.ftpMode.value).toBe('server')
    expect(dialog.permissions.value).toEqual(['get'])
    expect(dialog.permissions.value).not.toBe(permissions)
    expect(dialog.user.value).toBe('user')
    expect(dialog.port.value).toBe(2121)
    dialog.kind.value = 'ssh'
    dialog.switchKind()
    expect(dialog.port.value).toBe(2121)

    dialog.openEdit({
      label: 'SSH',
      endpoint: { kind: 'ssh', host: 'h', port: 2222, user: 'bob', pin: 'abc', useKey: true }
    })
    expect(dialog.kind.value).toBe('ssh')
    expect(dialog.user.value).toBe('bob')
    expect(dialog.pin.value).toBe('abc')
    expect(dialog.useKey.value).toBe(true)
    expect(dialog.port.value).toBe(2222)
    expect(dialog.history.value).toBe(3000)

    dialog.openEdit({
      label: 'Legacy',
      endpoint: { kind: 'unknown', host: 'legacy-host' }
    })
    expect(dialog.kind.value).toBe('serial')
    expect(dialog.original.value).toBe('Legacy')
    expect(dialog.host.value).toBe('legacy-host')
    expect(dialog.port.value).toBe('')
  })

  it('switchKind 只在新建时更新默认端口', () => {
    const { dialog } = createDialog()
    dialog.kind.value = 'ftp'
    dialog.ftpMode.value = 'server'
    dialog.switchKind()
    expect(dialog.port.value).toBe(2121)
    dialog.kind.value = 'ssh'
    dialog.switchKind()
    expect(dialog.port.value).toBe(22)
    dialog.kind.value = 'telnet'
    dialog.switchKind()
    expect(dialog.port.value).toBe(23)
    for (const kind of ['serial', 'tcp', 'udp', 'loop'] as const) {
      dialog.kind.value = kind
      dialog.switchKind()
      expect(dialog.port.value).toBe('')
    }
  })

  it('chooseSerial 读取已存参数，只在未自定义或仍是上次建议时更新名称', () => {
    const serialFor = vi.fn((path: string) => {
      if (path === 'COM1') return { dataBits: 7 as const, parity: 'even' as const, baud: 57600 }
      if (path === 'COM2') return { flowControl: 'hardware' as const }
      return undefined
    })
    const portLabel = vi.fn((path: string) => `Label:${path}`)
    const { props, dialog } = createDialog({ serialFor, portLabel })
    dialog.open('serial')
    dialog.label.value = ''
    dialog.name.value = 'COM1'
    dialog.chooseSerial()
    expect(dialog.serialOptions.value).toMatchObject({
      dataBits: 7,
      parity: 'even',
      encoding: 'utf8',
      flowControl: 'none'
    })
    expect(dialog.baud.value).toBe(57600)
    expect(dialog.label.value).toBe('Label:COM1')

    dialog.name.value = 'COM2'
    dialog.chooseSerial()
    expect(dialog.serialOptions.value).toMatchObject({
      dataBits: 8,
      parity: 'none',
      flowControl: 'hardware'
    })
    expect(dialog.baud.value).toBe(9600)
    expect(dialog.label.value).toBe('Label:COM2')

    dialog.label.value = 'Custom'
    dialog.name.value = 'COM1'
    dialog.chooseSerial()
    expect(dialog.label.value).toBe('Custom')
    expect(dialog.baud.value).toBe(57600)

    dialog.label.value = '   '
    dialog.name.value = 'COM2'
    dialog.chooseSerial()
    expect(dialog.label.value).toBe('Label:COM2')

    dialog.open('serial')
    dialog.label.value = 'Label:COM1'
    dialog.name.value = 'COM2'
    dialog.chooseSerial()
    expect(dialog.label.value).toBe('Label:COM1')
    expect(dialog.serialOptions.value).toMatchObject({ flowControl: 'hardware' })
    expect(props.portLabel).toBe(portLabel)
  })

  it('chooseSerial 无已存参数和名称回调时回退默认串口参数与 serialName', () => {
    const { dialog } = createDialog()
    dialog.open('serial')
    dialog.name.value = '/dev/ttyUSB0'
    dialog.chooseSerial()
    expect(dialog.serialOptions.value).toEqual(serialDefaults)
    expect(dialog.baud.value).toBe(9600)
    expect(dialog.label.value).toBe(serialName('/dev/ttyUSB0'))
  })

  it('提交失败更新错误且不进入 busy；成功后防重入并支持关闭和保存失败回退', () => {
    const onSubmit = vi.fn()
    const { dialog } = createDialog({ defaultHistory: 3000 }, { onSubmit })
    dialog.open('serial')
    dialog.submit()
    expect(dialog.error.value).toBe('T:dialog.pleaseEnterName')
    expect(dialog.busy.value).toBe(false)
    expect(onSubmit).not.toHaveBeenCalled()

    dialog.label.value = '  UART  '
    dialog.submit()
    expect(dialog.error.value).toBe('请选择串口并填写有效波特率')
    dialog.name.value = 'COM3'
    dialog.baud.value = '9600'
    dialog.submit()
    expect(dialog.busy.value).toBe(true)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      original: '',
      profile: {
        label: 'UART',
        history: 3000,
        endpoint: {
          kind: 'serial',
          ...serialDefaults,
          name: 'COM3',
          baud: 9600
        }
      }
    })
    dialog.submit()
    expect(onSubmit).toHaveBeenCalledTimes(1)

    dialog.onSaveError('save failed')
    expect(dialog.busy.value).toBe(false)
    expect(dialog.error.value).toBe('save failed')
    expect(dialog.visible.value).toBe(true)
    dialog.submit()
    expect(onSubmit).toHaveBeenCalledTimes(2)

    dialog.closeOnSuccess()
    expect(dialog.busy.value).toBe(false)
    expect(dialog.visible.value).toBe(false)
  })

  it('非串口提交校验和载荷经组合式函数透传', () => {
    const onSubmit = vi.fn()
    const { dialog } = createDialog({}, { onSubmit })
    dialog.open('tcp')
    dialog.label.value = 'T'
    dialog.submit()
    expect(dialog.error.value).toBe('请填写主机和有效端口')
    expect(dialog.busy.value).toBe(false)
    dialog.host.value = ' host '
    dialog.submit()
    expect(dialog.error.value).toBe('请填写主机和有效端口')
    expect(onSubmit).not.toHaveBeenCalled()
    dialog.port.value = '23'
    dialog.submit()
    expect(onSubmit).toHaveBeenLastCalledWith({
      original: '',
      profile: {
        label: 'T',
        history: 3000,
        endpoint: { kind: 'tcp', host: 'host', port: 23 }
      }
    })
    dialog.closeOnSuccess()

    dialog.open('ssh')
    dialog.label.value = 'S'
    dialog.host.value = 'h'
    dialog.submit()
    expect(dialog.error.value).toBe('T:dialog.pleaseEnterUsername')
    dialog.user.value = ' bob '
    dialog.pin.value = ' pin '
    dialog.useKey.value = true
    dialog.submit()
    expect(onSubmit).toHaveBeenLastCalledWith({
      original: '',
      profile: {
        label: 'S',
        history: 3000,
        endpoint: { kind: 'ssh', host: 'h', port: 22, user: 'bob', pin: 'pin', useKey: true }
      }
    })
    dialog.closeOnSuccess()

    dialog.open('ftp')
    dialog.label.value = 'F'
    dialog.host.value = 'h'
    dialog.ftpMode.value = 'server'
    dialog.port.value = 2121
    dialog.user.value = ' u '
    dialog.permissions.value = ['get']
    dialog.submit()
    expect(onSubmit).toHaveBeenLastCalledWith({
      original: '',
      profile: {
        label: 'F',
        history: 3000,
        endpoint: {
          kind: 'ftp',
          host: 'h',
          port: 2121,
          user: 'u',
          ftpMode: 'server',
          permissions: ['get']
        }
      }
    })
    dialog.closeOnSuccess()

    dialog.open('telnet')
    dialog.label.value = 'Tel'
    dialog.host.value = 'h'
    dialog.encoding.value = 'gbk'
    dialog.user.value = 'ignored'
    dialog.submit()
    expect(onSubmit).toHaveBeenLastCalledWith({
      original: '',
      profile: {
        label: 'Tel',
        history: 3000,
        endpoint: { kind: 'telnet', host: 'h', port: 23, encoding: 'gbk' }
      }
    })
    dialog.closeOnSuccess()

    dialog.open('loop')
    dialog.label.value = ' L '
    dialog.host.value = 'ignored'
    dialog.port.value = 99
    dialog.submit()
    expect(onSubmit).toHaveBeenLastCalledWith({
      original: '',
      profile: { label: 'L', history: 3000, endpoint: { kind: 'loop' } }
    })
  })

  it('编辑提交保留 original 并透传修改后的名称和端口', () => {
    const onSubmit = vi.fn()
    const { dialog } = createDialog({}, { onSubmit })
    dialog.openEdit({
      label: 'Old',
      endpoint: { kind: 'ssh', host: 'h', port: 2222, user: 'bob' }
    })
    dialog.label.value = ' New '
    dialog.port.value = '2200'
    dialog.submit()
    expect(onSubmit).toHaveBeenCalledWith({
      original: 'Old',
      profile: {
        label: 'New',
        history: 3000,
        endpoint: { kind: 'ssh', host: 'h', port: 2200, user: 'bob', pin: '', useKey: false }
      }
    })
  })

  it('端口列表热更新时只规范化可见串口表单的选中路径，不覆盖手改参数', async () => {
    const { props, dialog } = createDialog({
      ports: [{ path: '/dev/tty.usb-pair', type: 'usb' }],
      visiblePortTypes: ['usb']
    })
    dialog.open('serial')
    dialog.name.value = '/dev/tty.usb-pair'
    dialog.serialOptions.value.dataBits = 7
    props.ports = [{ path: '/dev/cu.usb-pair', type: 'usb' }]
    await nextTick()
    expect(dialog.name.value).toBe('/dev/cu.usb-pair')
    expect(dialog.serialOptions.value.dataBits).toBe(7)

    dialog.name.value = 'com10'
    props.ports = [{ path: 'COM10', type: 'usb' }]
    await nextTick()
    expect(dialog.name.value).toBe('COM10')

    dialog.closeOnSuccess()
    dialog.name.value = '/dev/tty.usb-pair'
    props.ports = [{ path: '/dev/cu.usb-pair', type: 'usb' }]
    await nextTick()
    expect(dialog.name.value).toBe('/dev/tty.usb-pair')

    dialog.open('tcp')
    dialog.name.value = '/dev/tty.usb-pair'
    props.ports = [{ path: '/dev/cu.usb-pair', type: 'usb' }]
    await nextTick()
    expect(dialog.name.value).toBe('/dev/tty.usb-pair')
  })

  it('作用域销毁后停止端口列表监听', async () => {
    const props = reactive<ConnectionDialogProps>({
      ports: [{ path: '/dev/tty.usb-third', type: 'usb' }],
      defaultHistory: 3000
    })
    const scope = effectScope()
    let dialog!: ReturnType<typeof useConnectionDialog>
    scope.run(() => {
      dialog = useConnectionDialog({ props, t, onSubmit: vi.fn() })
    })
    scope.stop()

    dialog.open('serial')
    dialog.name.value = '/dev/tty.usb-third'
    props.ports = [{ path: '/dev/cu.usb-third', type: 'usb' }]
    await nextTick()
    expect(dialog.name.value).toBe('/dev/tty.usb-third')
  })
})

describe('对话框拆分后的 DOM 与 smoke 标记', () => {
  it('保留连接弹窗、串口字段、波特率、回滚档位和隐藏窗口关闭动画', () => {
    const source = readFileSync(
      resolve(
        'apps/superconnectx/src/renderer/src/features/connections/ConnectionDialog.vue'
      ),
      'utf8'
    )
    for (const marker of [
      'class="connection-dialog"',
      ':transition="animate ? undefined : { name: \'dialog-fade\', css: false }"',
      'aria-label="配置串口"',
      'class="serial-fields"',
      'class="profile-name"',
      'aria-label="终端回滚"',
      'role="alert"',
      'class="btn-primary submit-btn"',
      '<BaudRatePicker',
      'defineExpose({ open, openEdit, closeOnSuccess, onSaveError })'
    ]) {
      expect(source).toContain(marker)
    }
  })
})
