/**
 * 连接配置对话框的响应式状态与生命周期：表单重置、协议默认端口、串口参数联动、
 * 提交/保存失败/关闭动作，以及端口列表热更新时对选中串口做规范化。
 */
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { canonical, serialName } from '../../../../shared/SerialPortName'
import {
  serialPickerPorts,
  serialPortTypes,
  type SerialPortType
} from '../../../../shared/SerialPortType'
import { DEFAULT_TERMINAL_HISTORY } from '../../../../shared/TerminalHistory'
import {
  buildConnectionSubmission,
  createConnectionEditState,
  createNewConnectionForm,
  defaultPortForKind,
  ftpOps,
  isEditableConnectionProfile,
  resolveDialogAnimate,
  shouldReplaceSuggestedLabel,
  type ConnectionDialogKind,
  type ConnectionSubmission,
  type SerialConnectionParams
} from './connectionDialogModel'
import { serialParams } from './serialForm'

export interface ConnectionDialogProps {
  ports?: SerialPortInfo[]
  rates?: number[]
  saveRates?: (rates: number[]) => Promise<void>
  portLabel?: (path: string) => string
  serialFor?: (path: string) => Partial<SerialConnectionParams> & { baud?: number }
  showFriendlyName?: boolean
  visiblePortTypes?: SerialPortType[]
  defaultHistory?: number
}

export interface UseConnectionDialogOptions {
  props: ConnectionDialogProps
  t: (key: string) => string
  onSubmit: (submission: ConnectionSubmission) => void
}

export function useConnectionDialog(options: UseConnectionDialogOptions) {
  const defaultHistory = (): number => options.props.defaultHistory ?? DEFAULT_TERMINAL_HISTORY
  const resolvePortLabel = (path: string): string =>
    (options.props.portLabel ?? serialName)(path)

  const connectionId = ref<number>()
  const animate = ref(true)
  const visible = ref(false)
  const busy = ref(false)
  const original = ref('')
  const error = ref('')
  const kind = ref<ConnectionDialogKind>('serial')
  const label = ref('')
  const name = ref('')
  const host = ref('')
  const encoding = ref('utf8')
  const user = ref('')
  const pin = ref('')
  const useKey = ref(false)
  const port = ref<number | string>(23)
  const baud = ref<number | string>(9600)
  const history = ref(defaultHistory())
  const serialOptions = ref(serialParams())
  const ftpMode = ref('client')
  const permissions = ref<string[]>([...ftpOps])
  let suggested = ''

  const visiblePorts = computed(() =>
    serialPickerPorts(
      options.props.ports ?? [],
      options.props.visiblePortTypes ?? [...serialPortTypes],
      name.value
    )
  )

  // 端口热插拔后规范化当前选中串口；只在可见的串口表单内生效，不覆盖用户正在编辑的参数。
  const stopPortsWatch = watch(
    () => options.props.ports,
    (ports) => {
      if (visible.value && kind.value === 'serial') {
        name.value = canonical(name.value, ports ?? [])
      }
    }
  )
  if (getCurrentScope()) {
    onScopeDispose(() => stopPortsWatch())
  }

  function switchKind(): void {
    if (!original.value) port.value = defaultPortForKind(kind.value, ftpMode.value)
  }

  // 只在主动选择设备时读取上次使用的参数。热插拔刷新不会覆盖用户正在编辑的值。
  function chooseSerial(): void {
    const value = options.props.serialFor?.(name.value)
    serialOptions.value = serialParams(value)
    baud.value = value?.baud ?? 9600
    if (shouldReplaceSuggestedLabel(label.value, suggested)) {
      suggested = resolvePortLabel(name.value)
      label.value = suggested
    }
  }

  function open(protocol: string | undefined = 'serial'): void {
    // 后台 WebView 可能暂停动画帧，关闭时必须同步释放遮罩，避免挡住下一次点击。
    animate.value = resolveDialogAnimate(typeof document === 'undefined' ? false : document.hidden)
    const form = createNewConnectionForm(protocol, defaultHistory())
    connectionId.value = undefined
    suggested = ''
    serialOptions.value = form.serialOptions
    ftpMode.value = form.ftpMode
    permissions.value = [...form.permissions]
    kind.value = form.kind
    original.value = ''
    label.value = ''
    name.value = ''
    host.value = ''
    user.value = ''
    pin.value = ''
    error.value = ''
    busy.value = false
    useKey.value = false
    encoding.value = form.encoding
    baud.value = form.baud
    port.value = form.port
    history.value = form.history
    switchKind()
    visible.value = true
  }

  function openEdit(value: unknown): void {
    if (!isEditableConnectionProfile(value)) return
    const endpoint = value.endpoint
    open(endpoint.kind)
    const form = createConnectionEditState(value, defaultHistory())
    connectionId.value = form.connectionId
    serialOptions.value = form.serialOptions
    original.value = form.label
    label.value = form.label
    history.value = form.history
    name.value = form.name
    baud.value = form.baud
    encoding.value = form.encoding
    host.value = form.host
    port.value = form.port
    ftpMode.value = form.ftpMode
    permissions.value = [...form.permissions]
    user.value = form.user
    pin.value = form.pin
    useKey.value = form.useKey
  }

  function submit(): void {
    if (busy.value) return
    const result = buildConnectionSubmission(
      {
        kind: kind.value,
        label: label.value,
        name: name.value,
        host: host.value,
        encoding: encoding.value,
        user: user.value,
        pin: pin.value,
        useKey: useKey.value,
        port: port.value,
        baud: baud.value,
        history: history.value,
        ftpMode: ftpMode.value,
        permissions: permissions.value,
        serialOptions: serialOptions.value,
        original: original.value
      },
      options.t
    )
    if (!result.ok) {
      error.value = result.error
      return
    }
    busy.value = true
    options.onSubmit(result.submission)
  }

  function closeOnSuccess(): void {
    busy.value = false
    visible.value = false
  }

  function onSaveError(message: string): void {
    busy.value = false
    error.value = message
  }

  return {
    connectionId,
    animate,
    visible,
    busy,
    original,
    error,
    kind,
    label,
    name,
    host,
    encoding,
    user,
    pin,
    useKey,
    port,
    baud,
    history,
    serialOptions,
    ftpMode,
    permissions,
    visiblePorts,
    switchKind,
    chooseSerial,
    open,
    openEdit,
    submit,
    closeOnSuccess,
    onSaveError
  }
}
