import { computed, ref, watch } from 'vue'
import { connectionState, stateText } from './connectionState'
import { canonical, lookup } from './serialPreferences'
import {
  serialPickerPorts,
  serialPortTypes
} from '../../../apps/superconnectx/src/shared/SerialPortType'
import { portsMonitor, portLabel } from './serialPorts'
import { DEFAULT_TERMINAL_HISTORY } from '../../../apps/superconnectx/src/shared/TerminalHistory'

// 会话与协议的表单状态，以及只依赖状态的展示派生值。
// 这里不执行 Tauri 调用：连接生命周期在 terminalConnection.js，串口参数在 terminalSerial.js。
export function createTerminalSession({ props, preferences }) {
  const kind = ref('loop'),
    name = ref(''),
    host = ref('127.0.0.1'),
    telnetEncoding = ref('utf8'),
    port = ref(23),
    networkLog = ref(false),
    record = ref(false)
  const id = ref(0),
    busy = ref(false),
    closing = ref(false),
    error = ref(''),
    failed = ref(false),
    history = ref(DEFAULT_TERMINAL_HISTORY)
  const credential = ref('once'),
    user = ref(''),
    useKey = ref(false),
    password = ref(''),
    pin = ref('')
  const devices = portsMonitor.devices
  const ports = computed(() => devices.value.map((p) => p.path))
  const currentDevice = computed(() => devices.value.find((p) => p.path === name.value))
  const visibleDevices = computed(() =>
    serialPickerPorts(devices.value, preferences.value.visiblePortTypes ?? serialPortTypes, name.value)
  )
  const serialPath = computed(() => (kind.value === 'serial' ? name.value : null))
  const phase = computed(() =>
    connectionState({
      closing: closing.value,
      session: id.value,
      busy: busy.value,
      path: serialPath.value,
      scanned: portsMonitor.scanned.value,
      present: !!currentDevice.value,
      occupied: props.occupied,
      failed: failed.value
    })
  )
  const address = computed(() => {
    if (kind.value === 'serial') return name.value ? portLabel(name.value) : '串口'
    if (kind.value === 'loop') return '本机回环'
    return kind.value.toUpperCase() + ' ' + host.value + ':' + port.value
  })
  // 建连可能早于父标签刷新。按当前实际端口查备注，避免沿用上一标签的名称。
  const portRemark = computed(() =>
    serialPath.value ? (lookup(props.remarks ?? {}, serialPath.value) ?? '') : ''
  )
  const description = computed(() => {
    if (!serialPath.value) return ''
    const device = currentDevice.value
    const friendly = preferences.value.showSerialPortFriendlyName && device?.friendlyName
    return [portRemark.value, friendly].filter(Boolean).join(' · ')
  })
  const summary = computed(() =>
    [serialPath.value || address.value, description.value, stateText[phase.value]]
      .filter(Boolean)
      .join(' · ')
  )
  // 启动时先恢复离线布局，再枚举设备。只纠正同一个设备的旧别名，绝不跳到别的端口。
  const stopSerialAlias = watch([devices, busy], () => {
    if (serialPath.value && !id.value && !busy.value) {
      name.value = canonical(name.value, devices.value)
    }
  })
  const stopHistory = watch(
    () => props.defaultHistory,
    (limit) => {
      if (!id.value && limit !== undefined) history.value = limit
    },
    { immediate: true }
  )
  function dispose() {
    stopSerialAlias()
    stopHistory()
  }
  return {
    kind,
    name,
    host,
    telnetEncoding,
    port,
    networkLog,
    record,
    id,
    busy,
    closing,
    error,
    failed,
    history,
    credential,
    user,
    useKey,
    password,
    pin,
    devices,
    ports,
    currentDevice,
    visibleDevices,
    serialPath,
    phase,
    address,
    portRemark,
    description,
    summary,
    dispose
  }
}
