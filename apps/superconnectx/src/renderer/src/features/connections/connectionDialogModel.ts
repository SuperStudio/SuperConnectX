/**
 * 连接配置对话框的纯模型：协议默认值、编辑/新建表单、白名单提交载荷与校验。
 * 组件只绑定响应式字段和弹窗生命周期，避免模板逻辑继续膨胀。
 */
import { isRecord } from '../../../../shared/json'
import { serialParams } from './serialForm'

export const ftpOps = ['get', 'put', 'delete', 'rename']

export const protocols = {
  serial: '串口',
  telnet: 'Telnet',
  ssh: 'SSH',
  ftp: 'FTP',
  tcp: 'TCP',
  udp: 'UDP',
  loop: '回环'
} as const

export type ConnectionDialogKind = keyof typeof protocols
export type SerialConnectionParams = ReturnType<typeof serialParams>

export interface ConnectionDialogFormValues {
  kind: ConnectionDialogKind
  label: string
  name: string
  host: string
  encoding: string
  user: string
  pin: string
  useKey: boolean
  port: number | string
  baud: number | string
  history: number
  ftpMode: string
  permissions: string[]
  serialOptions: SerialConnectionParams
}

export interface EditableConnectionEndpoint extends Partial<SerialConnectionParams> {
  kind?: string
  name?: string
  baud?: number
  encoding?: string
  host?: string
  port?: number
  user?: string
  pin?: string
  ftpMode?: string
  permissions?: string[]
  useKey?: boolean
}

export interface EditableConnectionProfile {
  id?: number
  label: string
  history?: number
  endpoint: EditableConnectionEndpoint
}

export interface EditableConnectionDialogState extends ConnectionDialogFormValues {
  connectionId?: number
  original: string
}

export interface ConnectionSubmissionForm extends ConnectionDialogFormValues {
  original: string
}

export interface ConnectionSubmission {
  original: string
  profile: {
    label: string
    endpoint: Record<string, unknown>
    history: number
  }
}

export type ConnectionSubmissionResult =
  | { ok: true; submission: ConnectionSubmission }
  | { ok: false; error: string }

/** 只在用户未自定义名称或名称仍是上一次自动建议时跟随串口选择更新。 */
export function shouldReplaceSuggestedLabel(label: string, suggested: string): boolean {
  return !label.trim() || label === suggested
}

export function resolveConnectionKind(protocol: unknown): ConnectionDialogKind {
  if (typeof protocol === 'string' && Object.hasOwn(protocols, protocol)) {
    return protocol as ConnectionDialogKind
  }
  return 'serial'
}

/** 切换协议标签时只改新连接默认端口；编辑旧连接时调用方由 original 阻止覆盖已有端口。 */
export function defaultPortForKind(
  kind: ConnectionDialogKind,
  ftpMode: string = 'client'
): number | string {
  if (kind === 'ftp') return ftpMode === 'client' ? 21 : 2121
  if (kind === 'ssh') return 22
  if (kind === 'telnet') return 23
  return ''
}

export function createNewConnectionForm(
  protocol: unknown,
  defaultHistory: number
): ConnectionDialogFormValues {
  const kind = resolveConnectionKind(protocol)
  return {
    kind,
    label: '',
    name: '',
    host: '',
    encoding: 'utf8',
    user: '',
    pin: '',
    useKey: false,
    port: defaultPortForKind(kind, 'client'),
    baud: 9600,
    history: defaultHistory,
    ftpMode: 'client',
    permissions: [...ftpOps],
    serialOptions: serialParams()
  }
}

/** 没有 endpoint 的旧对象不能打开编辑页；endpoint 缺失或非对象时静默忽略。 */
export function isEditableConnectionProfile(value: unknown): value is EditableConnectionProfile {
  if (!value || typeof value !== 'object' || !('endpoint' in value)) return false
  const endpoint = (value as { endpoint?: unknown }).endpoint
  return isRecord(endpoint)
}

export function createConnectionEditState(
  profile: EditableConnectionProfile,
  defaultHistory: number
): EditableConnectionDialogState {
  const endpoint = profile.endpoint
  const base = createNewConnectionForm(endpoint.kind, defaultHistory)
  return {
    ...base,
    connectionId: profile.id,
    original: profile.label,
    label: profile.label,
    history: profile.history ?? defaultHistory,
    serialOptions: endpoint.kind === 'serial' ? serialParams(endpoint) : serialParams(),
    name: endpoint.name ?? '',
    baud: endpoint.baud ?? 9600,
    encoding: endpoint.kind === 'telnet' ? (endpoint.encoding ?? 'utf8') : 'utf8',
    host: endpoint.host ?? '',
    port: endpoint.port ?? '',
    ftpMode: endpoint.ftpMode ?? 'client',
    permissions: [...(endpoint.permissions ?? ftpOps)],
    user: endpoint.user ?? '',
    pin: endpoint.pin ?? '',
    useKey: !!endpoint.useKey
  }
}

/**
 * 按协议白名单构造参数，切换标签不会把其他协议的表单字段或凭据保存到磁盘。
 * 校验顺序与文案保持旧版：名称 → 串口/主机端口 → SSH 用户名。
 */
export function buildConnectionSubmission(
  form: ConnectionSubmissionForm,
  t: (key: string) => string
): ConnectionSubmissionResult {
  if (!form.label.trim()) {
    return { ok: false, error: t('dialog.pleaseEnterName') }
  }
  const endpoint: Record<string, unknown> = { kind: form.kind }
  if (form.kind === 'serial') {
    if (
      !form.name ||
      !Number.isInteger(+form.baud) ||
      +form.baud < 1 ||
      +form.baud > 4294967295
    ) {
      return { ok: false, error: '请选择串口并填写有效波特率' }
    }
    Object.assign(endpoint, form.serialOptions, { name: form.name, baud: +form.baud })
  } else if (form.kind !== 'loop') {
    if (
      !form.host.trim() ||
      !Number.isInteger(+form.port) ||
      +form.port < 1 ||
      +form.port > 65535
    ) {
      return { ok: false, error: '请填写主机和有效端口' }
    }
    Object.assign(endpoint, { host: form.host.trim(), port: +form.port })
    if (form.kind === 'ftp') {
      Object.assign(endpoint, {
        user: form.user.trim(),
        ftpMode: form.ftpMode,
        permissions: [...form.permissions]
      })
    }
    if (form.kind === 'telnet') endpoint.encoding = form.encoding
    if (form.kind === 'ssh') {
      if (!form.user.trim()) {
        return { ok: false, error: t('dialog.pleaseEnterUsername') }
      }
      Object.assign(endpoint, {
        user: form.user.trim(),
        pin: form.pin.trim(),
        useKey: form.useKey
      })
    }
  }
  return {
    ok: true,
    submission: {
      original: form.original,
      profile: {
        label: form.label.trim(),
        endpoint,
        history: form.history
      }
    }
  }
}

/** 隐藏的 WebView 可能暂停动画帧，关闭时必须同步释放遮罩，避免挡住下一次点击。 */
export function resolveDialogAnimate(documentHidden: boolean): boolean {
  return !documentHidden
}
