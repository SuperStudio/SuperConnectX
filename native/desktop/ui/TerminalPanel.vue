<script setup>
import { editableLog } from './journalEdit'
import CredentialChoice from './CredentialChoice.vue'
const credential = ref('once')
import { decorateTerminal } from './terminalSyntax'
import { screenSelection } from './terminalSelection'
import { i18n } from '@renderer/locales'
import { ElMessage, ElMessageBox } from 'element-plus'
import SerialLog from './SerialLog.vue'
import { serialOption } from '../../../apps/superconnectx/src/shared/SerialPortName'
import { serialPickerPorts, serialPortTypes } from '../../../apps/superconnectx/src/shared/SerialPortType'
import {
  DEFAULT_TERMINAL_HISTORY,
  TERMINAL_HISTORY_POSITIVE_TIERS
} from '../../../apps/superconnectx/src/shared/TerminalHistory'
import { terminalTheme } from './terminalTheme'
import { connectionState, stateText } from './connectionState'
import { getDefaultTerminalFont, normalizeFontFamily } from '@renderer/utils/FontDetector'
import { terminalFontSize } from './shortcuts'
import {
  createReconnect,
  decodeHistory,
  buildHex,
  sendOptions,
  createLoop,
  nextFrameDelay,
  defaultPort,
  createResizeQueue,
  updateHistory,
  historyMatches
} from './terminalActions'
import { nativeMenu, journalItems, endingItems, fontSizeItems } from './nativeMenu'
import {
  Promotion,
  More,
  Top,
  Bottom,
  ArrowUp,
  ArrowDown,
  Filter,
  Search,
  Document
} from '@element-plus/icons-vue'
import { canonical, lookup, serialDefaults, serialFor, rememberSerial } from './serialPreferences'
import {
  portFields,
  serialParams,
  flowOptions,
  timeoutFields,
  controlLines,
  serialChoices
} from '@renderer/features/connections/serialForm'
import { encodings } from '@renderer/features/connections/encodings'
import { migrateCrcMethod } from '../../../apps/superconnectx/src/renderer/src/features/diagnostics/dataCheck'
import { checkData, getPlugins } from '../../../apps/superconnectx/src/core/DataCheckEngine'
import { preferences, saveBaudRates } from './settings'
import BaudRatePicker from '@renderer/features/connections/BaudRatePicker.vue'
import { portsMonitor, portLabel } from './serialPorts'
import { optionsFor } from './commands'
import { computed, ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { paintFrame } from '../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalCanvas'

import {
  terminalKey,
  terminalPaste
} from '../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalInput'
const keyboard = ref(null),
  history = ref(DEFAULT_TERMINAL_HISTORY)
let appCursor = false,
  bracketed = false
import Profiles from './Profiles.vue'
const profiles = ref(null),
  user = ref(''),
  useKey = ref(false),
  password = ref(''),
  pin = ref('')
const { invoke } = window.__TAURI__.core
const emit = defineEmits([
  'status',
  'commands',
  'sent',
  'label',
  'bottom-size',
  'bottom-resize',
  'bottom-reset'
])
const props = defineProps({
  active: Boolean,
  showBottom: Boolean,
  defaultHistory: Number,
  occupied: Boolean,
  remarks: Object,
  // 分屏时由工作区下发统一高度；未分屏时为 null，继续使用各标签自己的底栏高度。
  alignedBottomHeight: { type: Number, default: null }
})
const canvas = ref(null),
  ports = computed(() => portsMonitor.devices.value.map((p) => p.path)),
  kind = ref('loop'),
  name = ref(''),
  host = ref('127.0.0.1'),
  telnetEncoding = ref('utf8'),
  port = ref(23),
  hex = ref(false),
  baud = ref(9600),
  networkLog = ref(false),
  record = ref(false)
const id = ref(0),
  busy = ref(false),
  closing = ref(false),
  error = ref(''),
  failed = ref(false),
  input = ref(''),
  ending = ref('CRLF')
// HEX 模式先追加行尾，再对实际发送的字节计算校验，预览和发送共用结果。
const methods = getPlugins()
const crcEnabled = ref(false),
  crcMethod = ref('CRC-16/MODBUS')
const hexPacket = (text) =>
  buildHex(
    text,
    newline.value ? ending.value : '',
    crcEnabled.value ? crcMethod.value : '',
    checkData
  )
const payload = computed(() => (hex.value ? hexPacket(input.value) : null))
const fontSize = ref(14)
const defaultFont = getDefaultTerminalFont()
const fontFamily = ref(defaultFont)
const numbered = ref(true)
const devices = portsMonitor.devices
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
watch([devices, busy], () => {
  if (serialPath.value && !id.value && !busy.value) {
    name.value = canonical(name.value, devices.value)
  }
})

const journalView = ref(null),
  interactive = ref(false),
  follow = ref(true),
  timestamp = ref(true),
  filter = ref(false),
  packetTimeout = ref(50)
const logMode = computed(() => kind.value === 'serial' && !interactive.value)
const archived = ref(0),
  logging = ref(false)
let lastSeq = 0,
  epoch = 0
const repeating = ref(''),
  loop = createLoop(() => (repeating.value = ''))
// 串口日志按显示文本查找，交互终端由 Rust 搜索回滚区，避免整屏文本来回传输。
const findOpen = ref(false),
  findInput = ref(null),
  keyword = ref(''),
  whole = ref(false),
  pattern = ref(false),
  sensitive = ref(false)
const currentHit = ref(0),
  hitCount = ref(0)
let findTimer,
  findRevision = 0,
  searchQueue = Promise.resolve(),
  restoreFocus
function showFind() {
  if (!findOpen.value) {
    const selection = window.getSelection()
    const selected = logMode.value
      ? root.value?.querySelector('.journal')?.contains(selection?.anchorNode)
        ? selection.toString()
        : ''
      : drag?.value
    if (selected?.trim() && selected.length <= 256 && !/[\r\n]/.test(selected))
      keyword.value = selected
    clearSelection()
    restoreFocus = document.activeElement
    findOpen.value = true
    if (keyword.value) runFind(0)
  }
  nextTick(() => {
    findInput.value?.focus()
    findInput.value?.select()
  })
}
function scheduleFind() {
  clearTimeout(findTimer)
  findRevision++
  hitCount.value = currentHit.value = 0
  findTimer = setTimeout(() => runFind(0), 100)
}
function runFind(index) {
  clearTimeout(findTimer)
  const revision = ++findRevision
  const session = id.value
  const query = findOpen.value ? keyword.value : ''
  const exact = sensitive.value
  const log = journalView.value
  // 后发请求优先，串行执行保证旧请求不能在清除高亮之后重新选中内容。
  searchQueue = searchQueue
    .then(async () => {
      if (!log) await resizes.ready
      if (revision !== findRevision || session !== id.value) return
      const [current, count] = log
        ? log.find(query, exact, index)
        : session
          ? await invoke('session_find', {
              id: session,
              query,
              sensitive: exact,
              index,
              whole: whole.value,
              pattern: pattern.value
            })
          : [0, 0]
      if (revision !== findRevision) return
      currentHit.value = current
      hitCount.value = count
    })
    .catch((e) => {
      if (revision === findRevision && session === id.value) report(e)
    })
  return searchQueue
}
function navigateFind(delta) {
  return runFind(hitCount.value ? currentHit.value + delta : 0)
}
let returningFromFind = false
function closeFind(focus = true) {
  clearTimeout(findTimer)
  findRevision++
  if (!findOpen.value) return
  findOpen.value = false
  hitCount.value = currentHit.value = 0
  runFind(0)
  if (focus) {
    const target = restoreFocus
    nextTick(() => {
      // 关闭搜索后要保留定位结果，不能触发普通焦点事件的自动滚到底部。
      returningFromFind = true
      if (target?.matches('.journal')) journalView.value?.restoreFocus()
      else if (target && target.isConnected && root.value?.contains(target))
        target.focus({ preventScroll: true })
      else keyboard.value?.focus({ preventScroll: true })
      returningFromFind = false
    })
  }
  restoreFocus = null
}
function toggleSearch(word) {
  if (word) whole.value = !whole.value
  else pattern.value = !pattern.value
  scheduleFind()
}
function matchCase() {
  sensitive.value = !sensitive.value
  runFind(0)
  findInput.value?.focus()
}
function findKey(e) {
  if (e.isComposing) return
  if (e.key === 'Escape') closeFind()
  else if (e.key === 'Enter' || e.key === 'F3') navigateFind(e.shiftKey ? -1 : 1)
  else return
  e.preventDefault()
}
function resetView() {
  closeFind(false)
  lastSeq = 0
  epoch++
  drag = null
  lastPainted = null
  seen = 0
  journalView.value?.reset()
}
watch(logMode, async () => {
  resetView()
  await nextTick()
  if (id.value) {
    await fit()?.catch(report)
    poll()
  }
})
let scrollNotice
function followEnd(value) {
  if (value !== follow.value && preferences.value.autoScrollToast) {
    scrollNotice?.close()
    const duration = preferences.value.notificationDuration
    scrollNotice = ElMessage({
      message: value ? '已恢复自动滚屏' : '已暂停自动滚屏',
      duration,
      showClose: !duration
    })
  }
  follow.value = value
  if (value) journalView.value?.bottom()
}
function forget() {
  const old = archived.value
  if (old) invoke('forget_session', { id: old }).catch(report)
  archived.value = 0
}
const syntaxId = ref(null)
const syntaxRules = computed(
  () => preferences.value.syntaxRuleGroups?.find((group) => group.id === syntaxId.value)?.subRules
)
function journalOptions() {
  const settings = preferences.value
  return {
    enabled: settings.enableLogStorage,
    interactive: interactive.value,
    maxDisplayText: settings.maxDisplayText,
    logFileName: settings.logFileName,
    remark: portRemark.value,
    splitMb: settings.logSplit ? settings.logSplitSize : 0,
    flushMs: settings.logWriteInterval,
    packetMs: packetTimeout.value,
    timestamp: timestamp.value,
    txPrefix: settings.sendDisplayText,
    rxPrefix: settings.recvDisplayText
  }
}
const newline = ref(true),
  params = ref({ ...serialDefaults }),
  more = ref(false),
  wrap = ref(true),
  selectedGroup = ref(null)
const endings = { CRLF: '\r\n', CR: '\r', LF: '\n' }
const root = ref(null),
  bottomEl = ref(null),
  panelHeight = ref(0),
  naturalHeight = ref(0),
  bottomMax = ref(0)
// 分屏时由工作区下发统一高度；未分屏时使用当前标签自己保存的手动高度。
const bottomControlsStyle = computed(() => {
  const height = props.alignedBottomHeight ?? panelHeight.value
  return height > 0 ? { height: Math.round(height) + 'px' } : {}
})
function naturalBottomHeight() {
  const el = bottomEl.value
  if (!el || !el.getClientRects().length) return 0
  // 对齐后的高度会被固定，量自然高度时临时移除高度限制，读取后立即还原，不产生中间绘制。
  const height = el.style.height
  const maxHeight = el.style.maxHeight
  el.style.height = ''
  el.style.maxHeight = 'none'
  const measured = Math.ceil(el.getBoundingClientRect().height)
  el.style.height = height
  el.style.maxHeight = maxHeight
  return measured
}
function bottomAvailable() {
  const el = root.value
  if (!el || !el.getClientRects().length || el.clientHeight <= 0) return 0
  // 与 .bottom-controls 的 max-height: calc(100% - 104px) 保持一致，避免各面板分别截断。
  return Math.max(0, el.clientHeight - 104)
}
function setBottomHeight(height) {
  panelHeight.value =
    Number.isFinite(height) && height > 0 ? Math.min(3000, Math.round(height)) : 0
}
function measureBottom() {
  const desiredNatural = props.showBottom ? naturalBottomHeight() : 0
  const max = props.showBottom ? bottomAvailable() : 0
  if (desiredNatural !== naturalHeight.value) naturalHeight.value = desiredNatural
  if (max !== bottomMax.value) bottomMax.value = max
}
// 分屏拖动时所有可见面板共用同一高度；未分屏仍只调整当前面板。
function resizeBottom(e) {
  const rect = root.value.getBoundingClientRect()
  const height = Math.min(bottomAvailable(), Math.max(80, rect.bottom - e.clientY))
  if (props.alignedBottomHeight !== null) emit('bottom-resize', height)
  else setBottomHeight(height)
}
function resetBottom() {
  if (props.alignedBottomHeight !== null) emit('bottom-reset')
  else setBottomHeight(0)
}
watch(
  [() => (panelHeight.value > 0 ? panelHeight.value : naturalHeight.value), bottomMax],
  ([desired, max]) => emit('bottom-size', { desired, max }),
  { immediate: true }
)
watch(
  [() => props.showBottom, panelHeight],
  () => nextTick(measureBottom)
)
const groupNames = computed(() => [...new Set(presets.value.map((c) => c.groupName))])
const group = computed(() =>
  groupNames.value.includes(selectedGroup.value) ? selectedGroup.value : groupNames.value[0]
)
const groupCommands = computed(() => presets.value.filter((c) => c.groupName === group.value))
function setSerial(e) {
  fontSize.value = terminalFontSize(e.fontSize)
  timestamp.value = e.showTimestamp ?? true
  packetTimeout.value = e.packetTimeout ?? 50
  interactive.value = e.interactive === true
  numbered.value = e.numbered !== false
  wrap.value = e.wrap !== false
  fontFamily.value =
    typeof e.fontFamily === 'string' && /^[\w ,"'.-]{1,160}$/.test(e.fontFamily)
      ? e.fontFamily
      : defaultFont
  baud.value = e.baud ?? 9600
  params.value = serialParams(e)
  newline.value = e.autoNewline ?? true
  ending.value = Object.hasOwn(endings, e.lineEnding) ? e.lineEnding : 'CRLF'
  hex.value = e.hexMode ?? false
  crcEnabled.value = e.crcEnabled ?? true
  const method = migrateCrcMethod(e.crcMethod ?? 'CRC-16/MODBUS')
  crcMethod.value = methods.some((m) => m.name === method) ? method : 'CRC-16/MODBUS'
}
const configuring = ref(false)
const configError = ref('')
const configLocked = computed(() => busy.value || configuring.value)
function serialValue(field) {
  if (field === 'baud') return baud.value
  if (field === 'packetTimeout') return packetTimeout.value
  return params.value[field]
}
function chooseLine(field, event) {
  const next = event.target.value
  event.target.value = String(serialValue(field))
  if (next === 'null' && id.value) return
  return updateSerial(field, next === 'null' ? null : next === 'true')
}
function selectSerial(field, event) {
  const target = event.target
  const next = target.value
  target.value = String(serialValue(field))
  const numeric = field.endsWith('Bits') || field.endsWith('Timeout')
  if (field.endsWith('Timeout') && (!/^\d+$/.test(next) || Number(next) > 60000)) {
    configError.value = '超时应为 0 到 60000 毫秒'
    return
  }
  return updateSerial(field, numeric ? Number(next) : next)
}
// 同一连接只提交一项变更。驱动返回后再更新底栏和记忆值，旧连接的回执不能写到新标签。
async function updateSerial(field, value) {
  if (kind.value !== 'serial' || configLocked.value) return
  configError.value = ''
  if (serialValue(field) === value) return
  if (
    interactive.value &&
    ((field === 'hexDisplayMode' && value) || (field === 'encoding' && /^utf16/i.test(value)))
  )
    return report('请先切换到日志视图')
  const session = id.value
  const path = name.value
  configuring.value = true
  try {
    if (session && field !== 'readTimeout')
      await invoke('session_serial', { id: session, update: { field, value } })
    if (session !== id.value || path !== name.value || kind.value !== 'serial') return
    if (field === 'baud') baud.value = value
    else if (field === 'packetTimeout') packetTimeout.value = value
    else params.value[field] = value
    persistSerial()
  } catch (e) {
    if (session === id.value && path === name.value)
      configError.value = '串口参数未生效，' + String(e)
  } finally {
    configuring.value = false
  }
}
function persistSerial() {
  if (kind.value !== 'serial' || !name.value || testing) return
  try {
    rememberSerial(endpoint(), {
      fontSize: fontSize.value,
      fontFamily: fontFamily.value,
      wrap: wrap.value,
      numbered: numbered.value,
      interactive: interactive.value,
      showTimestamp: timestamp.value,
      packetTimeout: packetTimeout.value,
      autoNewline: newline.value,
      lineEnding: ending.value,
      hexMode: hex.value,
      crcEnabled: crcEnabled.value,
      crcMethod: crcMethod.value
    })
  } catch (e) {
    report(e)
  }
}
function toggleNumbers() {
  if (!logMode.value) return
  numbered.value = !numbered.value
  persistSerial()
}
async function toggleMode() {
  if (kind.value !== 'serial') return
  const next = !interactive.value
  if (next && (params.value.hexDisplayMode || /^utf16/i.test(params.value.encoding)))
    return report('请先关闭 HEX 接收并切换到非 UTF-16 编码')
  try {
    await view('interactive', Number(next))
  } catch (e) {
    report(e)
    return
  }
  interactive.value = next
  persistSerial()
}
async function toggleWrap() {
  wrap.value = !wrap.value
  try {
    if (!logMode.value) await view('wrap', Number(wrap.value))
    persistSerial()
  } catch (e) {
    wrap.value = !wrap.value
    report(e)
  }
}
async function saveLog(snapshot = false) {
  const session = id.value || archived.value
  if (!session) {
    report('请先连接终端')
    return
  }
  try {
    await invoke('save_terminal', {
      id: session,
      snapshot: snapshot === true,
      hours: preferences.value.exportTimeRange
    })
  } catch (e) {
    report(e)
  }
}
async function clear() {
  try {
    epoch++
    if (id.value) await view('clear')
    resetView()
    if (!id.value) canvas.value.width = canvas.value.height = 1
  } catch (e) {
    report(e)
  }
}
// 操作绑定打开菜单时的会话，用户切换或重连后不能把旧菜单的操作发给新会话。
function showLogMenu(event) {
  const session = id.value || archived.value
  nativeMenu(
    journalItems(!!id.value, interactive.value),
    (action) => {
      if (root.value && session === (id.value || archived.value)) logAction(action)
    },
    event.currentTarget.getBoundingClientRect()
  ).catch(report)
}
function showEndingMenu(event) {
  nativeMenu(
    endingItems(ending.value),
    (value) => {
      ending.value = value
      persistSerial()
    },
    event.currentTarget.getBoundingClientRect()
  ).catch(report)
}
function logAction(action) {
  if (action === 'save' || action === 'snapshot') return saveLog(action === 'snapshot')
  if (action === 'rotate') return view('rotate').catch(report)
  invoke('open_journal', { id: id.value || archived.value, folder: action === 'folder' }).catch(
    report
  )
}
function changeTimestamp(value) {
  timestamp.value = value
  view('timestamp', Number(value)).catch(report)
  persistSerial()
}
const rx = ref(0),
  tx = ref(0),
  offset = ref(0)
const font = (style) =>
  (style & 2 ? 'italic ' : '') +
  (style & 1 ? 'bold ' : '') +
  fontSize.value +
  'px ' +
  fontFamily.value
let cols = 80,
  rows = 24,
  cell = 9,
  seen = 0,
  timer,
  observer,
  testing = false,
  pending = false
let height = 20
const padding = 12

// 打开菜单时才检测常用等宽字体。字宽必须和两个后备字体无关，避免列出系统未安装的字体。
function chooseFont(anchor) {
  const ctx = document.createElement('canvas').getContext('2d')
  const fonts = [
    'Menlo',
    'Monaco',
    'SF Mono',
    'Cascadia Mono',
    'Consolas',
    'Courier New',
    'Ubuntu Mono',
    'Liberation Mono',
    'DejaVu Sans Mono',
    'Noto Sans Mono',
    'Fira Code',
    'JetBrains Mono',
    'Source Code Pro',
    'Roboto Mono'
  ].filter((name) => {
    const measure = (fallback) => {
      ctx.font = "32px '" + name + "', " + fallback
      return ctx.measureText('iiiWWWW0123').width
    }
    return measure('serif') === measure('sans-serif')
  })
  const current =
    fontFamily.value === defaultFont ? 'default' : normalizeFontFamily(fontFamily.value)
  const items = [
    ['default', '系统默认', true, current === 'default'],
    ...fonts.map((name) => [name, name, true, current === name])
  ]
  return nativeMenu(
    items,
    (name) => {
      fontFamily.value = name === 'default' ? defaultFont : "'" + name + "', monospace"
      persistSerial()
      fit()?.catch(report)
    },
    anchor
  ).catch(report)
}

function chooseFontSize(anchor) {
  return nativeMenu(
    fontSizeItems(fontSize.value),
    (key) => {
      if (key === 'bigger' || key === 'smaller') zoom(key === 'bigger' ? 1 : -1)
      else setFontSize(Number(key))
    },
    anchor
  ).catch(report)
}
function zoom(step) {
  setFontSize(step === 0 ? 14 : fontSize.value + step)
}
// 字号只属于当前面板。菜单和快捷键共用持久化与网格重排逻辑。
function setFontSize(size) {
  const next = terminalFontSize(size)
  if (next === fontSize.value) return
  fontSize.value = next
  persistSerial()
  if (!logMode.value && (id.value || lastPainted)) fit()?.catch(report)
}
// 在捕获阶段拦截缩放手势，保留普通滚轮用于浏览日志和 VT 回滚。
function guardWheel(event) {
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    event.stopPropagation()
  }
}
watch(
  () => props.defaultHistory,
  (limit) => {
    if (!id.value && limit !== undefined) history.value = limit
  },
  { immediate: true }
)
function report(e) {
  error.value = String(e)
}

async function refresh() {
  await portsMonitor.refresh()
}
const resizes = createResizeQueue(async (request) => {
  // 回归中延迟首个放大请求，模拟连续按键时旧尺寸晚于重置到达的情况。
  if (testing && kind.value === 'loop' && fontSize.value === 15)
    await new Promise((resolve) => setTimeout(resolve, 20))
  if (request.id === id.value) await invoke('session_view', request)
})
async function view(action, delta = 0) {
  clearSelection()
  if (!id.value) return
  const request = { id: id.value, action, delta, cols, rows }
  if (action === 'resize') return resizes.schedule(request)
  await resizes.ready
  if (request.id === id.value) await invoke('session_view', request)
}

function fit(connecting = false) {
  const el = canvas.value
  if (!el?.clientWidth || !el.clientHeight || (!props.active && !connecting)) return
  // 日志用 DOM 显示，仅测字宽；不为隐藏画布分配整块高分屏显存。
  const scale = window.devicePixelRatio || 1
  const tiny = logMode.value || (!connecting && !id.value && !rx.value)
  const width = tiny ? 1 : Math.round(el.clientWidth * scale)
  const pixels = tiny ? 1 : Math.round(el.clientHeight * scale)
  if (el.width !== width) el.width = width
  if (el.height !== pixels) el.height = pixels
  height = Math.ceil(fontSize.value * 1.4)
  const ctx = el.getContext('2d')
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.font = font(0)
  cell = ctx.measureText('M').width
  // 与 Rust 网格的上限一致，超宽屏和小字号组合也不能使用两种列宽。
  cols = Math.min(512, Math.max(2, Math.floor((el.clientWidth - padding * 2) / cell)))
  rows = Math.min(256, Math.max(1, Math.floor((el.clientHeight - padding * 2) / height)))
  seen = 0
  // 断开后的画面没有后续帧。切回后台标签或调整分屏时，重绘保留内容和当前主题。
  if (!id.value && !connecting && lastPainted && !logMode.value) renderFrame(lastPainted)
  return view('resize')
}

async function draw(wait = true) {
  const session = id.value
  const token = epoch
  const layout = resizes.ready
  await layout
  if (session !== id.value || token !== epoch || layout !== resizes.ready) return
  const frame = await invoke('session_frame', {
    id: session,
    seen,
    wait,
    ...(logMode.value ? { after: lastSeq } : {})
  })
  // 等待 Rust 帧时可能再次缩放，旧布局的帧不能覆盖刚刚调整的画布。
  if (
    session !== id.value ||
    token !== epoch ||
    layout !== resizes.ready ||
    !frame ||
    !props.active
  )
    return
  seen = frame.revision
  appCursor = frame.app_cursor
  bracketed = frame.bracketed
  rx.value = frame.rx
  tx.value = frame.tx
  offset.value = frame.offset
  if (frame.error) {
    await handleFailure(session, frame.error)
    return frame
  }
  if (frame.lines) {
    journalView.value?.append(frame.lines, frame.oldest)
    lastSeq = frame.lines.at(-1)?.seq ?? lastSeq
    return frame
  }
  const rules = syntaxRules.value
  if (rules?.length && !frame.alternate) {
    try {
      frame.decorated = await decorateTerminal(frame, rules, (lines) =>
        invoke('syntax_matches', { rules, lines })
      )
    } catch (e) {
      report(e)
    }
    if (
      session !== id.value ||
      token !== epoch ||
      layout !== resizes.ready ||
      seen !== frame.revision ||
      rules !== syntaxRules.value
    )
      return
  }
  lastPainted = frame
  // 只冻结正在拖动的画面。采集和计数继续，点击空白或滚动恢复最新帧。
  if (!drag) renderFrame(frame)
  return frame
}

// 切换主题重绘现有帧，不等下一次收包，空闲连接和断开后保留的屏幕也一起更新。
let lastPainted, drag
function clearSelection() {
  if (!drag) return
  drag = null
  if (canvas.value && lastPainted && !logMode.value) renderFrame(lastPainted)
}
// 复制、命中与着色使用这一帧自己的网格，断开后的保留画面也能正确拖选。
function indexAt(e, [cols, rows]) {
  const rect = canvas.value.getBoundingClientRect()
  const x = Math.max(0, Math.min(cols - 1, Math.floor((e.clientX - rect.left - padding) / cell)))
  const y = Math.max(0, Math.min(rows - 1, Math.floor((e.clientY - rect.top - padding) / height)))
  return y * cols + x
}
function startSelection(e) {
  if (e.button !== 0) return
  clearSelection()
  returningFromFind = true
  ;(keyboard.value ?? canvas.value)?.focus({ preventScroll: true })
  returningFromFind = false
  if (!lastPainted) return
  if (e.isTrusted) canvas.value.setPointerCapture(e.pointerId)
  const start = indexAt(e, lastPainted.size)
  drag = { start, end: start, pointer: e.pointerId, frame: lastPainted }
}
function selectCells(e, done = false) {
  if (!drag || drag.pointer !== e.pointerId) return
  const pos = indexAt(e, drag.frame.size)
  if (pos === drag.end && !done) return
  drag.end = pos
  if (done) {
    if (pos === drag.start) return clearSelection()
    drag.pointer = null
    Object.assign(drag, screenSelection(drag.frame, ...drag.frame.size, drag.start, pos))
  }
  renderFrame(drag.frame)
}
function copyCells(e) {
  if (!drag?.value || !e.clipboardData) return
  e.preventDefault()
  e.clipboardData.setData('text/plain', drag.value)
}
watch(terminalTheme, () => {
  if (lastPainted && props.active && !logMode.value) renderFrame(drag?.frame ?? lastPainted)
})
watch(
  syntaxRules,
  () => {
    seen = 0
  },
  { deep: true }
)
function renderFrame(frame) {
  const [cols, rows] = frame.size
  const { colors } = terminalTheme.value
  const ctx = canvas.value.getContext('2d')
  paintFrame(ctx, frame.decorated ?? frame, colors, padding, cell, height, font)
  // Rust 返回的是终端单元格的闭区间，按行裁剪，宽字符和软换行不按 JS 字符数估算。
  const shade = (first, last, color) => {
    ctx.fillStyle = color
    for (let y = 0; y < rows; y++) {
      const a = Math.max(0, first - y * cols)
      const b = Math.min(cols - 1, last - y * cols)
      if (b >= a) ctx.fillRect(padding + a * cell, padding + y * height, (b - a + 1) * cell, height)
    }
  }
  for (const hit of frame.hits || []) shade(...hit, 'rgba(211,149,47,.34)')
  if (frame.highlight) shade(...frame.highlight, 'rgba(255,202,54,.57)')
  if (drag) {
    for (const hit of drag.hits || []) shade(...hit, 'rgba(66,151,231,.27)')
    shade(Math.min(drag.start, drag.end), Math.max(drag.start, drag.end), 'rgba(66,151,231,.50)')
  }
  if (frame.x >= 0 && frame.y >= 0) {
    if (keyboard.value) {
      keyboard.value.style.left = padding + frame.x * cell + 'px'
      keyboard.value.style.top = padding + frame.y * height + 'px'
    }
    ctx.fillStyle = colors[256]
    ctx.fillRect(padding + frame.x * cell, padding + frame.y * height, 2, height)
  }
}

// 上一次请求返回后才安排下一帧。切到日志页后只保留 Rust 采集，不在后台绘制。
async function poll() {
  clearTimeout(timer)
  if (pending || testing || busy.value || !props.active || !id.value || failed.value) return
  pending = true
  const session = id.value
  let changed
  try {
    changed = await draw()
  } catch (e) {
    if (!busy.value && id.value === session) {
      await handleFailure(session, String(e))
    }
  } finally {
    pending = false
    if (session === id.value && props.active)
      timer = setTimeout(poll, nextFrameDelay(changed, logMode.value))
    else if (id.value && props.active) poll()
  }
}

const presets = computed(() => optionsFor(kind.value === 'serial' ? 'com' : kind.value))
const message = (key) => i18n.global.t('sessionTools.' + key)
async function verifyHost() {
  const address = { host: host.value, port: port.value }
  const fingerprint = await invoke('ssh_fingerprint', address)
  await ElMessageBox.confirm(
    address.host + ':' + address.port + '  ' + fingerprint + '  ' + message('warning'),
    message('pin'),
    { confirmButtonText: message('confirm'), cancelButtonText: message('cancel') }
  )
  if (
    kind.value === 'ssh' &&
    host.value === address.host &&
    port.value === address.port &&
    !pin.value &&
    !busy.value
  )
    pin.value = fingerprint
}

function endpoint() {
  if (kind.value === 'serial')
    return {
      kind: 'serial',
      name: name.value,
      baud: baud.value,
      ...params.value,
      packetTimeout: packetTimeout.value
    }
  if (kind.value === 'loop') return { kind: 'loop' }
  const base = { kind: kind.value, host: host.value, port: port.value }
  if (kind.value === 'telnet') return { ...base, encoding: telnetEncoding.value }
  if (kind.value === 'ssh')
    return { ...base, user: user.value, pin: pin.value, useKey: useKey.value }
  return base
}
function load(e, limit) {
  credential.value = 'once'
  // 与设置页新安装默认一致，保留单个连接或工作区恢复的显式档位。
  history.value = limit ?? props.defaultHistory ?? DEFAULT_TERMINAL_HISTORY
  password.value = ''
  kind.value = e.kind
  resetProtocol()
  name.value = canonical(e.name ?? '', portsMonitor.devices.value)
  if (kind.value === 'serial') setSerial({ ...serialFor(name.value), ...e })
  else hex.value = false
  if (kind.value === 'telnet') telnetEncoding.value = e.encoding ?? 'utf8'
  host.value = e.host ?? '127.0.0.1'
  port.value = e.port ?? defaultPort(kind.value)
  user.value = e.user ?? ''
  useKey.value = !!e.useKey
  pin.value = e.pin ?? ''
  error.value = ''
}
function resetProtocol() {
  loop.stop()
  forget()
  resetView()
  networkLog.value = false
  logging.value = false
  failed.value = false
  input.value = ''
  inputHistory.value = []
  hideHistory()
  hex.value = crcEnabled.value = interactive.value = filter.value = false
  newline.value = follow.value = wrap.value = true
  ending.value = 'CRLF'
  selectedGroup.value = null
  fontSize.value = 14
  fontFamily.value = defaultFont
  numbered.value = true
  error.value = configError.value = ''
  telnetEncoding.value = 'utf8'
  rx.value = tx.value = offset.value = 0
  if (canvas.value) canvas.value.width = canvas.value.height = 1
}
function applyProfile(e, limit, label) {
  emit('label', label)
  load(e, limit)
}
function protocolChanged() {
  emit('label', '')
  resetProtocol()
  if (kind.value === 'serial') {
    // 仅在用户主动切入串口协议且没有旧目标时填入唯一可见设备。热插拔不替换当前目标。
    if (!name.value && visibleDevices.value.length === 1) name.value = visibleDevices.value[0].path
    setSerial(serialFor(name.value))
  }
  password.value = ''
  pin.value = ''
  if (kind.value === 'ssh') port.value = 22
  else if (kind.value === 'telnet') port.value = 23
}
const recentOpen = ref(false),
  recentBytes = ref(new Uint8Array()),
  recentEncoding = ref('hex')
const recentText = computed(() => decodeHistory(recentBytes.value, recentEncoding.value))
async function inspectRecent() {
  const session = id.value
  const data = await invoke('session_recent', { id: session })
  if (session !== id.value) return
  recentBytes.value = Uint8Array.from(data)
  recentOpen.value = true
}
const reconnectEnabled = ref(false)
let boundSerial
const reconnect = createReconnect(
  () =>
    reconnectEnabled.value &&
    !busy.value &&
    !id.value &&
    !record.value &&
    ['serial', 'tcp', 'telnet'].includes(kind.value),
  async () => {
    if (kind.value === 'serial' && boundSerial && currentDevice.value?.serialNumber !== boundSerial)
      return false
    await toggle(true)
    return !!id.value
  }
)
watch([kind, name, host, port, reconnectEnabled, record], reconnect.cancel, { flush: 'sync' })
async function connect(manual = false) {
  await fit(true)
  if (kind.value === 'serial') {
    if (!name.value) throw Error('请先选择串口')
    if (!currentDevice.value) await refresh()
    name.value = canonical(name.value, devices.value)
    if (!currentDevice.value && !testing) throw Error(portLabel(name.value) + ' 已离线，请检查设备')
    if (props.occupied) throw Error(portLabel(name.value) + ' 已在其他标签使用')
  }
  const target = endpoint()
  // 密码只随本次握手传送，配置列表和终端日志不接收认证参数。
  if (target.kind === 'ssh') {
    target.credential = manual ? credential.value : 'once'
    credential.value = 'once'
    target.password = password.value
    password.value = ''
  }
  // 网络会话可能含明文回显，每次新建连接由用户选择是否写入日志。
  const journal =
    target.kind === 'serial'
      ? journalOptions()
      : networkLog.value && target.kind !== 'loop' && preferences.value.enableLogStorage
        ? { ...journalOptions(), interactive: true, remark: '' }
        : null
  configError.value = ''
  const size = [cols, rows]
  const opened = await invoke('session_open', {
    manual,
    // Windows 的隐藏测试没有 PTY。仅替换测试传输层，日志和发送仍走正式路径。
    endpoint:
      testing && target.kind === 'serial' && !ports.value.length ? { kind: 'loop' } : target,
    // 行数换算和 resize 重算由终端内核统一处理，界面只传偏好。
    history: history.value,
    maxDisplayText: preferences.value.maxDisplayText,
    record: record.value,
    size,
    journal
  })
  forget()
  boundSerial = target.kind === 'serial' ? currentDevice.value?.serialNumber : null
  id.value = opened
  logging.value = !!journal?.enabled
  resetView()
  follow.value = true
  persistSerial()
  // 握手期间可以调整窗口或字号，连接建立后补上这段时间的最后一次变更。
  if (cols !== size[0] || rows !== size[1]) await view('resize')
  if (!logMode.value && !wrap.value) await view('wrap', 0)
  appCursor = bracketed = false
  seen = 0
  rx.value = tx.value = offset.value = 0
  failed.value = false
}
async function disconnect() {
  reconnect.cancel()
  recentOpen.value = false
  recentBytes.value = new Uint8Array()
  clearTimeout(timer)
  loop.stop()
  const session = id.value
  if (!session) return
  closeFind(false)
  closing.value = true
  epoch++
  persistSerial()
  try {
    await invoke('session_close', { id: session })
  } finally {
    id.value = 0
    closing.value = false
    archived.value = session
    if (!logging.value) forget()
  }
}
// 关闭标签只允许断开调用方看到的那次连接，避免异步关页把刚重连的设备断掉。
async function closeSession(session) {
  if (busy.value || !session || session !== id.value) return false
  busy.value = true
  try {
    await disconnect()
    return true
  } catch (e) {
    report(e)
    return false
  } finally {
    busy.value = false
  }
}
async function handleFailure(session, reason) {
  if (session !== id.value || busy.value) return
  failed.value = busy.value = true
  report(reason)
  try {
    await disconnect()
    if (reconnectEnabled.value) reconnect.start()
  } catch (e) {
    report(e)
  } finally {
    busy.value = false
  }
}
async function toggle(retrying = false) {
  if (retrying !== true) reconnect.cancel()
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (id.value) await disconnect()
    else await connect(retrying !== true)
  } catch (e) {
    failed.value = !id.value
    report(e)
  } finally {
    busy.value = false
    poll()
  }
}
async function send(text, binary = hex.value) {
  let data
  if (binary) {
    const compact = text.replace(/\s/g, '')
    if (!/^(?:[a-fA-F0-9]{2})+$/.test(compact)) throw Error('HEX 需要完整的两位十六进制字节')
    data = compact.match(/../g).map((pair) => parseInt(pair, 16))
  }
  return invoke('session_send', { id: id.value, ...(binary ? { data } : { text }) })
}
// 直接输入与底栏的 HEX/行尾设置相互独立。限制排队量，断开后不把旧按键发给新会话。
let outgoing = Promise.resolve(),
  queued = 0
function direct(text) {
  clearSelection()
  if (!id.value || failed.value || busy.value || !text) return
  if (queued >= 32 || text.length > 16384) {
    report('输入过长或发送队列已满')
    return
  }
  const session = id.value
  queued++
  outgoing = outgoing
    .then(async () => {
      if (session !== id.value) return
      if (offset.value) await view('scroll')
      await invoke('session_send', {
        id: session,
        direct: true,
        text
      })
    })
    .catch(report)
    .finally(() => queued--)
}
function keydown(e) {
  if (drag && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
    // 有选区时复制，不能把 Ctrl+C 当成终端中断发往设备。
    e.preventDefault()
    if (drag.value && !testing) navigator.clipboard.writeText(drag.value).catch(report)
    return
  }
  if (drag && e.key === 'Escape') {
    clearSelection()
    e.preventDefault()
    return
  }
  const data = terminalKey(e, appCursor)
  if (data) {
    e.preventDefault()
    direct(data)
  }
}
function commit(e) {
  if (e.isComposing) return
  const value = e.target.value
  e.target.value = ''
  direct(value)
}
// 仅串口、回环和普通数据协议保留历史，避免把 SSH / Telnet 密码存入本地。
const inputHistory = ref([]),
  historyOpen = ref(false),
  cursor = ref(-1),
  draft = ref(''),
  sending = ref(false)
const allowHistory = computed(
  () => !['ssh', 'telnet'].includes(kind.value) && preferences.value.showCommandHistory
)
const matches = computed(() =>
  historyMatches(inputHistory.value, cursor.value < 0 ? input.value : draft.value)
)
function historyKey() {
  return 'scx.sent.' + kind.value
}
function readHistory() {
  if (testing || !allowHistory.value) return
  try {
    const rows = JSON.parse(localStorage.getItem(historyKey()) || '[]')
    inputHistory.value = Array.isArray(rows)
      ? rows.filter((s) => typeof s === 'string').slice(0, preferences.value.commandHistoryMaxCount)
      : []
  } catch {
    inputHistory.value = []
  }
}
function storeHistory(rows) {
  inputHistory.value = rows
  if (!testing)
    try {
      localStorage.setItem(historyKey(), JSON.stringify(rows))
    } catch {
      report('发送成功，无法保存历史命令')
    }
}
function showHistory(refresh) {
  if (refresh) readHistory()
  cursor.value = -1
  historyOpen.value = true
}
function deleteHistory(entry) {
  cursor.value = -1
  storeHistory(inputHistory.value.filter((item) => item !== entry))
}
function hideHistory() {
  historyOpen.value = false
  cursor.value = -1
}
function pickHistory(text) {
  input.value = text
  hideHistory()
}
function inputKey(e) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') {
    if (cursor.value >= 0) input.value = draft.value
    hideHistory()
  } else if (e.key === 'Enter') {
    if (e.shiftKey) return
    e.preventDefault()
    if (e.ctrlKey) {
      e.target.setRangeText('\n', e.target.selectionStart, e.target.selectionEnd, 'end')
      input.value = e.target.value
      hideHistory()
    } else if (cursor.value >= 0) hideHistory()
    else submit()
  } else if (
    allowHistory.value &&
    !e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    (cursor.value >= 0 ||
      (e.target.selectionStart === e.target.selectionEnd &&
        e.target.selectionEnd === e.target.value.length &&
        !input.value.includes('\n'))) &&
    ['ArrowUp', 'ArrowDown'].includes(e.key) &&
    matches.value.length
  ) {
    e.preventDefault()
    const count = matches.value.length
    if (cursor.value < 0) draft.value = input.value
    cursor.value =
      cursor.value < 0
        ? e.key === 'ArrowUp'
          ? count - 1
          : 0
        : (cursor.value + (e.key === 'ArrowUp' ? -1 : 1) + count) % count
    input.value = matches.value[cursor.value]
    historyOpen.value = true
    // 只在切换历史时定位一次。用户移动光标后，交回原生编辑和选区控制。
    const target = e.target
    nextTick(() => {
      if (cursor.value >= 0 && target.value === input.value)
        target.setSelectionRange(target.value.length, target.value.length)
    })
  } else if (cursor.value >= 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    hideHistory()
  }
}
async function submit(preset) {
  const text = preset?.command ?? input.value
  if (!text.trim() || !id.value || busy.value || failed.value || sending.value) return false
  error.value = ''
  const session = id.value
  sending.value = true
  hideHistory()
  try {
    const options = sendOptions(preset, hex.value, newline.value, crcEnabled.value)
    const eol = options.newline ? ending.value : ''
    const packet = options.hex
      ? buildHex(text, eol, options.crc ? crcMethod.value : '', checkData)
      : null
    if (options.hex && !packet) throw Error('请输入完整的两位十六进制字节，最多 16 KiB')
    // 使用写入回执中的脱敏判定，避免把敏感命令另存到最近发送和输入历史。
    const masked = await send(options.hex ? packet.bytes : text + (endings[eol] ?? ''), options.hex)
    if (session !== id.value) return false
    if (!masked && !['ssh', 'telnet'].includes(kind.value)) emit('sent', text.slice(0, 128))
    persistSerial()
    if (preset === undefined) {
      if (!masked && allowHistory.value) {
        readHistory()
        storeHistory(
          updateHistory(inputHistory.value, text, preferences.value.commandHistoryMaxCount)
        )
      }
      if (preferences.value.clearInputAfterSend && input.value === text) input.value = ''
    }
    if (preferences.value.autoScrollAfterSend) follow.value = false
    return true
  } catch (e) {
    report(e)
    return false
  } finally {
    sending.value = false
  }
}
function presetClick(c) {
  if (!id.value) {
    const options = sendOptions(c, hex.value, newline.value, crcEnabled.value)
    hex.value = options.hex
    newline.value = options.newline
    crcEnabled.value = options.crc
    pickHistory(c.command)
    return
  }
  if (repeating.value) loop.stop()
  else submit(c)
}
function repeat(c) {
  if (repeating.value) {
    loop.stop()
    return
  }
  if (!id.value || busy.value || sending.value) return
  const items = c ? [c] : groupCommands.value
  if (!items.length) return
  repeating.value = c ? String(c.id) : 'all'
  loop.start(items, submit)
}
watch([group, hex, ending, newline, crcEnabled, crcMethod, groupCommands], loop.stop)
let fitFrame = 0,
  bottomTimer = 0,
  bottomObserver,
  bottomMutation
const observedBottomChildren = new Set()
// 回调中同步改高度会触发 ResizeObserver loop 错误，合并到任务末尾再量高。
function scheduleBottomMeasure() {
  if (bottomTimer) return
  bottomTimer = setTimeout(() => {
    bottomTimer = 0
    measureBottom()
  }, 0)
}
// 底栏内容随连接状态、窄分屏换行和工具栏显隐变化。直接子项尺寸变化用 ResizeObserver，
// 子项增删用 MutationObserver，二者都只触发重新量高，不订阅收发帧。
function observeBottomChildren() {
  const el = bottomEl.value
  if (!bottomObserver || !el) return
  for (const child of el.children) {
    if (observedBottomChildren.has(child)) continue
    observedBottomChildren.add(child)
    bottomObserver.observe(child)
  }
}
onMounted(() => {
  observer = new ResizeObserver(() => {
    if (!testing && !fitFrame)
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0
        fit()?.catch(report)
      })
  })
  observer.observe(canvas.value)
  bottomObserver = new ResizeObserver(() => scheduleBottomMeasure())
  bottomMutation = new MutationObserver(() => {
    observeBottomChildren()
    scheduleBottomMeasure()
  })
  if (root.value) bottomObserver.observe(root.value)
  if (bottomEl.value) {
    bottomObserver.observe(bottomEl.value)
    observeBottomChildren()
    bottomMutation.observe(bottomEl.value, {
      childList: true,
      subtree: true,
      characterData: true
    })
  }
  measureBottom()
})
watch(
  () => props.active,
  async (active) => {
    if (active) {
      await nextTick()
      if (!testing) {
        await fit()?.catch(report)
        poll()
      }
    } else {
      clearTimeout(timer)
      // 历史仍保留在 Rust，后台标签释放高分屏画布的像素缓冲。
      if (id.value && canvas.value) canvas.value.width = 1
    }
  }
)
onBeforeUnmount(() => {
  reconnect.cancel()
  scrollNotice?.close()
  clearTimeout(findTimer)
  findRevision++
  loop.stop()
  forget()
  observer.disconnect()
  bottomObserver?.disconnect()
  bottomMutation?.disconnect()
  observedBottomChildren.clear()
  clearTimeout(bottomTimer)
  cancelAnimationFrame(fitFrame)
  clearTimeout(timer)
})

watch([id, busy, kind, name, phase], () =>
  emit('status', {
    session: id.value,
    locked: !!id.value || busy.value,
    busy: busy.value,
    phase: phase.value,
    connected: phase.value === 'connected',
    connectionType: kind.value === 'serial' ? 'com' : kind.value,
    comName: serialPath.value || '',
    title: { serial: '串口', loop: '回环' }[kind.value] || kind.value.toUpperCase()
  })
)
// 隐藏窗口由测试进程注入独占 PTY。通过实际的事件、回显和导出验证日志模式。
async function smokeJournal(picker) {
  name.value = ports.value[0] ?? 'scx-test-loop'
  const {
    checkButtons,
    checkTerminalKeys,
    replayJournal,
    checkTerminalTheme,
    checkSerialLayout,
    checkLiveSerial,
    checkBaud
  } = await import('./replay')
  await nextTick()
  checkButtons(root.value, false)
  await connect()
  try {
    await nextTick()
    const log = root.value.querySelector('.journal')
    if (!log || !logging.value || (await submit())) throw Error('日志模式未开启或空白被发送')
    checkButtons(root.value, true)
    checkSerialLayout(root.value)
    const onlineRate = baud.value,
      onlineSession = id.value
    await checkBaud(root.value, nextTick, () => preferences.value.supportedBaudRates)
    if (baud.value !== onlineRate || onlineSession !== id.value)
      throw Error('在线新增波特率改变了当前连接')
    if (!root.value.querySelector('button.log-menu[aria-haspopup=menu]'))
      throw Error('日志菜单按钮缺失')
    await nativeMenu(journalItems(true, true), () => {})
    await nativeMenu(endingItems('CRLF'), () => {})
    await chooseFont()
    await checkTerminalTheme(root.value, nextTick)
    toggleNumbers()
    await nextTick()
    if (log.classList.contains('numbered')) throw Error('隐藏行号无效')
    toggleNumbers()
    const field = await checkTerminalKeys(root.value, log, nextTick)
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    if (findOpen.value) throw Error('Esc 未关闭搜索')
    let expected = 0
    async function echo(text) {
      expected += new TextEncoder().encode(text + '\r\n').length
      const deadline = performance.now() + 4000
      while (rx.value < expected || sending.value) {
        if (performance.now() > deadline || !id.value)
          throw Error('串口日志回显超时 ' + error.value)
        await draw()
      }
      if (rx.value !== expected || tx.value !== expected) throw Error('串口重复发送或字节数错误')
    }
    const long = '串口<b>原文</b>' + '0123456789'.repeat(64)
    input.value = long
    if (!(await submit())) throw Error('手动发送失败 ' + error.value)
    await echo(long)
    if (ports.value.length) {
      const snapshot = await invoke('session_recent', { id: id.value })
      if (!decodeHistory(Uint8Array.from(snapshot), 'utf8').includes(long))
        throw Error('串口接收快照内容不一致')
    }
    if (
      !log.querySelector('[data-seq]:not(.sent)')?.textContent.includes(long) ||
      log.querySelector('b')
    )
      throw Error(
        '串口日志长行丢失或被当作 HTML，实际行长 ' +
          Array.from(log.children, (line) => line.textContent.length).join(',')
      )
    const rulesPicker = root.value.querySelector('select[aria-label="语法高亮"]')
    if (!rulesPicker || rulesPicker.options.length < 2) throw Error('高亮规则未同步到底栏')
    rulesPicker.selectedIndex = 1
    rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
    const ruleLimit = performance.now() + 3500
    while (log.querySelectorAll('.log-rule').length !== 2) {
      if (performance.now() > ruleLimit) throw Error('未同时高亮接收与发送的匹配文本')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (window.CSS?.highlights && typeof Highlight === 'function') {
      const selected = window.getSelection()
      selected.selectAllChildren(log.querySelector('.log-rule'))
      document.dispatchEvent(new Event('selectionchange'))
      if (CSS.highlights.get('scx-occurrences')?.size !== 2) throw Error('选中同词未全部高亮')
      selected.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
      if (CSS.highlights.has('scx-occurrences')) throw Error('取消选中后仍有同词高亮')
    }
    rulesPicker.selectedIndex = 0
    rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    if (log.querySelector('.log-rule')) throw Error('关闭高亮规则后仍有残留')
    root.value.querySelector('.find-btn').click()
    await nextTick()
    const find = findInput.value
    find.value = '原文'
    find.dispatchEvent(new Event('input', { bubbles: true }))
    for (const [key, shiftKey, which] of [
      ['Enter', false, 0],
      ['Enter', false, 1],
      ['Enter', true, 0]
    ]) {
      find.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
      await searchQueue
      if (
        hitCount.value !== 2 ||
        currentHit.value !== which ||
        log.querySelectorAll('mark').length !== 2 ||
        log.querySelector('mark.current')?.textContent !== '原文'
      )
        throw Error('串口搜索定位或跳转失败')
    }
    find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await searchQueue
    if (log.querySelector('mark') || findOpen.value) throw Error('搜索高亮未清除')
    followEnd(true)
    const box = root.value.querySelector('.command-input')
    input.value = '原文'
    await nextTick()
    box.setSelectionRange(2, 2)
    const key = (key) => box.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
    key('ArrowUp')
    if (input.value !== long) throw Error('历史召回失败')
    key('Escape')
    if (input.value !== '原文') throw Error('未恢复输入草稿')
    // 上游 #349，召回后在中间插入字符，方向键不再抢占行内编辑。
    await nextTick()
    box.setSelectionRange(2, 2)
    key('ArrowUp')
    await nextTick()
    if (box.value !== long || box.selectionStart !== long.length)
      throw Error('命令历史未定位到末尾')
    key('ArrowLeft')
    box.setSelectionRange(1, 1)
    if (!key('ArrowUp')) throw Error('历史抢占行内编辑')
    box.setRangeText('始', 1, 1, 'end')
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    if (input.value !== '串始' + long.slice(1) || box.selectionStart !== 2)
      throw Error('历史覆盖光标或输入内容')
    input.value = '原文'
    hideHistory()
    await toggleWrap()
    await toggleWrap()
    filter.value = true
    const filterDeadline = performance.now() + 4000
    while (!root.value.querySelector('.filter-input input')) {
      if (performance.now() > filterDeadline) throw Error('日志过滤未加载')
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    const pattern = root.value.querySelector('.filter-input input')
    async function search(value) {
      pattern.value = value
      pattern.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
    }
    await search('[')
    if (!root.value.querySelector('.filter-error')) throw Error('无效正则未提示')
    await search('原.')
    const matches = root.value.querySelectorAll('.filter-item')
    if (matches.length !== 2) throw Error('过滤结果未包含收发两行')
    matches[1].click()
    await nextTick()
    if (!log.querySelector('.match:not(.sent)') || follow.value) throw Error('过滤定位失败')
    // 使用内存剪贴板校验整段复制，隐藏测试不得改写用户的系统剪贴板。
    const list = root.value.querySelector('.filter-list')
    matches[0].dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }))
    await nextTick()
    if (list.querySelectorAll('.filter-item-selected').length !== 2) throw Error('筛选多选失败')
    const copied = new Event('copy', { bubbles: true, cancelable: true })
    let content = ''
    Object.defineProperty(copied, 'clipboardData', {
      value: {
        setData: (_, text) => {
          content = text
        }
      }
    })
    list.dispatchEvent(copied)
    if (
      !copied.defaultPrevented ||
      content.split('\n').length !== 2 ||
      !content.split('\n').every((row) => row.includes(long))
    )
      throw Error('筛选复制未包含所选原文')
    filter.value = false
    // 编辑后跨一次完整视口重绘，原始设备回显仍须从 Rust 中读到。
    editableLog.value = true
    await nextTick()
    const received = log.querySelector('[data-seq]:not(.sent)')
    if (!received?.isContentEditable) throw Error('日志未进入编辑状态')
    received.textContent = '编辑副本 <b>'
    received.dispatchEvent(new Event('input', { bubbles: true }))
    editableLog.value = false
    await nextTick()
    if (!log.textContent.includes('编辑副本 <b>') || log.querySelector('b'))
      throw Error('日志编辑重绘失败')
    if (
      ports.value.length &&
      !decodeHistory(
        Uint8Array.from(await invoke('session_recent', { id: id.value })),
        'utf8'
      ).includes(long)
    )
      throw Error('编辑改变了原始快照')
    followEnd(true)
    await view('rotate')
    picker.click()
    await echo('AT+TEST')
    if (inputHistory.value.length !== 1 || input.value !== '原文')
      throw Error('预设污染历史或覆盖草稿')
    picker.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    if (!repeating.value) throw Error('未启动单条循环')
    // 回执尚未返回时停止，已经在途的第一包仍需正常落盘。
    root.value.querySelector('.group-loop').click()
    if (repeating.value) throw Error('停止循环失败')
    await echo('AT+TEST')
    // 底栏仍为文本、换行和 CRC 都开启。预设自身已含 CRLF，只能发三个字节。
    crcEnabled.value = true
    if (!(await submit({ command: '410D0A', hexMode: true }))) throw Error('HEX 预设发送失败')
    await echo('A')
    if (hex.value || !newline.value || !crcEnabled.value) throw Error('预设覆盖了底栏设置')
    // 必须验证实际收发的字节数，避免只改了表单，Rust 仍以 UTF-8 编码。
    const restoreEncoding = await checkLiveSerial(root.value, nextTick, () => ({
      ...endpoint(),
      id: id.value,
      packetTimeout: packetTimeout.value,
      saving: configuring.value,
      error: configError.value
    }))
    await invoke('session_send', { id: onlineSession, text: '在线中文\r\n' })
    expected += 10
    const limit = performance.now() + 3000
    while (rx.value < expected) {
      if (performance.now() > limit || id.value !== onlineSession)
        throw Error('在线切换参数后回显超时')
      await draw()
    }
    if (
      rx.value !== expected ||
      tx.value !== expected ||
      !log.querySelector('[data-seq]:not(.sent):last-child')?.textContent.includes('在线中文')
    )
      throw Error('在线 GBK 收发不匹配')
    await restoreEncoding()
    await clear()
    if (log.querySelector('[data-seq]')) throw Error('日志清屏失败')
    await replayJournal(journalView.value, log, invoke)
  } finally {
    await disconnect()
  }
  await invoke('save_terminal', { id: archived.value })
  hex.value = crcEnabled.value = true
  kind.value = 'telnet'
  protocolChanged()
  if (input.value || hex.value || crcEnabled.value || inputHistory.value.length || archived.value)
    throw Error('切换协议后沿用了前一个设备的命令或发送设置')
}
// 用同一套命令和画布回放带颜色的中文。隐藏窗口不依赖动画帧调度。
async function smoke() {
  testing = true
  await profiles.value.smoke()
  if (kind.value !== 'serial' || name.value !== 'fixture') throw Error('应用串口配置失败')
  if (snapshot().history !== 3000) throw Error('新终端默认回滚行数不是 3,000')
  await refresh()
  await nextTick()
  if (
    document.querySelectorAll('.serial-port-card').length !== ports.value.length ||
    name.value !== 'fixture'
  )
    throw Error('侧栏与串口列表不同步，或覆盖了离线配置')
  if (document.querySelectorAll('.param-row .param-item').length < 5) throw Error('缺少串口参数')
  const picker = document.querySelector('.preset-command')
  if (!picker) throw Error('未找到串口命令')
  picker.click()
  if (input.value !== 'AT+TEST' || id.value) throw Error('填入预设失败')
  const [newlineSwitch, hexSwitch] = root.value.querySelectorAll('.input-controls .el-switch')
  hexSwitch.click()
  await nextTick()
  if (!hex.value || newline.value) throw Error('手动切换 HEX 未取消换行')
  newlineSwitch.click()
  await nextTick()
  if (!root.value.querySelector('.hex-warning')?.textContent.includes('0D 0A'))
    throw Error('HEX 换行未展示实际附加字节')
  input.value = '313233343536373839'
  hex.value = crcEnabled.value = true
  newline.value = false
  if (payload.value?.checksum !== '4B37') throw Error('CRC 校验不一致')
  await nextTick()
  const crc = root.value.querySelector('[aria-label="CRC 算法"]')
  crc.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  const popup =
    document.querySelector('.scx-choice[popover]') || document.querySelector('.scx-choice')
  const bounds = popup?.getBoundingClientRect()
  if (
    !bounds ||
    bounds.height <= 0 ||
    bounds.height > 280 ||
    bounds.bottom > innerHeight ||
    bounds.top < 0 ||
    bounds.right > innerWidth
  )
    throw Error('CRC 列表超出窗口')
  const filterInput = popup.querySelector('input')
  filterInput.value = 'modbus'
  filterInput.dispatchEvent(new Event('input', { bubbles: true }))
  if (!popup.querySelector('[role=option]')?.textContent.includes('MODBUS'))
    throw Error('CRC 搜索失效')
  filterInput.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
  if (popup.isConnected) throw Error('CRC 列表未关闭')
  hex.value = false
  input.value = ''
  newline.value = true
  await smokeJournal(picker)
  const local = await invoke('smoke_ports')
  delete local.ftp
  // 用不同于默认值的编码跑一轮真实协商，同时核对字节计数和解码结果。
  port.value = local.telnet
  telnetEncoding.value = 'gbk'
  await nextTick()
  await connect()
  try {
    input.value = '中文'
    if (!(await submit()) || inputHistory.value.length) throw Error('Telnet 发送或历史隔离失败')
    const until = performance.now() + 3000
    let frame
    do {
      frame = await draw()
      if (performance.now() > until) throw Error('Telnet GBK 回显超时')
    } while (rx.value < 6)
    if (rx.value !== 6 || tx.value !== 6 || !frame?.text.includes('中文'))
      throw Error('Telnet 编码未应用')
  } finally {
    await disconnect()
    protocolChanged()
  }
  for (const device of [
    { kind: 'loop' },
    ...ports.value.map((name) => ({ kind: 'serial', name })),
    ...Object.entries(local).map(([kind, port]) => ({ kind, port })),
    { kind: 'ssh', port: local.ssh, useKey: true }
  ]) {
    // 这段录制流程沿用 16 批回显验证固定 1,000 行档位，避免改变录制样本。
    const fixedHistory = 1000
    history.value = fixedHistory
    interactive.value = true
    kind.value = device.kind
    name.value = device.name ?? ''
    port.value = device.port ?? 23
    if (device.kind === 'ssh') {
      useKey.value = !!device.useKey
      user.value = 'lab'
      pin.value = 'SHA256:' + 'A'.repeat(43)
      password.value = 'loopback'
      record.value = false
      let rejected = false
      try {
        await connect()
      } catch (e) {
        rejected = String(e).includes('握手失败')
      }
      if (!rejected) throw Error('错误主机指纹未被拒绝')
      pin.value = await invoke('ssh_fingerprint', { host: host.value, port: port.value })
      if (pin.value !== (await invoke('smoke_pin'))) throw Error('SSH 指纹探测错误')
      if (useKey.value) {
        password.value = 'incorrect'
        const result = await connect().then(() => '', String)
        if (!result.includes('私钥口令错误') || password.value || result.includes('incorrect'))
          throw Error('SSH 私钥错误口令处理异常')
      }
      password.value = 'loopback'
    }
    networkLog.value = ['ssh', 'telnet'].includes(device.kind)
    record.value = true
    await connect()
    if (networkLog.value && !logging.value) throw Error('网络日志未开启')
    try {
      // 先验证字号再填满回滚。满容量时缩放会改变网格行数并触发正常的历史淘汰。
      if (device.kind === 'loop') {
        await nextTick()
        const { checkTerminalKeys } = await import('./replay')
        const field = await checkTerminalKeys(root.value, keyboard.value, nextTick)
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await searchQueue
        await outgoing
      }
      let expected = 0
      for (let batch = 0; batch < 16; batch++) {
        const text = `\x1b[32m串口🚀${batch}\x1b[0m\r\n`.repeat(128)
        expected += new TextEncoder().encode(text).length
        // 首批经 HEX 输入路径发送，之后改回 UTF-8，落盘字节应完全相同。
        hex.value = batch === 0
        await send(
          hex.value
            ? Array.from(new TextEncoder().encode(text), (b) =>
                b.toString(16).padStart(2, '0')
              ).join(' ')
            : text
        )
        // 分批等待回显，避免不同系统伪终端的缓冲区容量影响测试。
        // 一批可能分成多次读写，按时间判定超时，避免按帧数误判慢设备。
        const deadline = performance.now() + 4000
        for (;;) {
          const f = await draw()
          if (f?.error) throw Error(f.error)
          if (f?.rx === expected) {
            if (f.tx !== expected || !f.text.includes('串口🚀' + batch) || f.spans[3] !== 2)
              throw Error(`第 ${batch} 批收发计数、内容或颜色不一致`)
            break
          }
          if (performance.now() >= deadline)
            throw Error(`批次 ${batch} 超时，期望 ${expected} B，实收 ${rx.value} B`)
        }
      }
      const ctx = canvas.value.getContext('2d')
      const pixels = ctx.getImageData(0, 0, canvas.value.width, canvas.value.height).data
      if (pixels[0] !== 30 || pixels[1] !== 30 || pixels[2] !== 30 || pixels[3] !== 255)
        throw Error('画布背景未使用应用主题 ' + pixels.slice(0, 4))
      if (device.kind === 'loop') {
        const { checkTerminalTheme } = await import('./replay')
        await checkTerminalTheme(root.value, nextTick)
        await toggleWrap()
        await toggleWrap()
        if (!(await draw(false))) throw Error('自动换行未刷新')
        await invoke('save_terminal', { id: id.value })
      }
      if (!pixels.some((v, i) => i % 4 === 1 && v > 120 && v > pixels[i - 1] + 20)) return false
      if (await draw(false)) throw Error('无变化时重复绘制')
      if (device.kind === 'loop') {
        showFind()
        await nextTick()
        const field = findInput.value
        field.value = '串口🚀15'
        field.dispatchEvent(new Event('input', { bubbles: true }))
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await searchQueue
        await outgoing
        const found = await draw(false)
        if (
          !found?.highlight ||
          found.tx !== expected ||
          hitCount.value !== 128 ||
          found.offset < 1
        )
          throw Error('交互终端搜索未定位回滚或快捷键误发到设备 ' + hitCount.value)
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await searchQueue
        if ((await draw(false))?.highlight) throw Error('交互终端残留高亮')
        if (found.size[0] !== cols || found.size[1] !== rows)
          throw Error(
            '终端网格与字号不一致，实际 ' + found.size.join('×') + '，预期 ' + cols + '×' + rows
          )
        const [from, to] = found.highlight
        const rect = canvas.value.getBoundingClientRect()
        for (const [type, p] of [
          ['pointerdown', from],
          ['pointermove', to],
          ['pointerup', to]
        ]) {
          canvas.value.dispatchEvent(
            new PointerEvent(type, {
              button: 0,
              pointerId: 3,
              clientX: rect.left + padding + ((p % cols) + 0.5) * cell,
              clientY: rect.top + padding + (Math.floor(p / cols) + 0.5) * height
            })
          )
        }
        const ctrlC = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true })
        keyboard.value.dispatchEvent(ctrlC)
        if (drag?.value !== '串口🚀15' || !ctrlC.defaultPrevented || drag.hits.length < 2)
          throw Error(
            '终端拖选、同词高亮或复制失败 ' +
              JSON.stringify({
                from,
                to,
                cols,
                rows,
                start: drag?.start,
                end: drag?.end,
                value: drag?.value,
                frame: drag?.frame.offset,
                found: found.offset,
                hits: drag?.hits.length
              })
          )
        clearSelection()
      }
      await view('scroll', 10000)
      const historyFrame = await draw()
      if (historyFrame?.offset !== fixedHistory)
        throw Error('历史行数不一致 ' + device.kind + ' ' + historyFrame?.offset)
      await view('resize')
      await view('clear')
      const empty = await draw()
      if (!empty || empty.offset || empty.text.trim()) throw Error('清屏失败')
    } finally {
      await disconnect()
    }
  }
  // 回滚档位和自动预算都由终端内核换算。界面只透传 history 与 maxDisplayText；
  // 写入超过档位的行数，核对固定 3,000 行、自动小容量和大容量下的真实回看行数。
  const restoreDisplay = preferences.value.maxDisplayText
  const historyOffset = async ({ limit, maxDisplayText, batches }) => {
    preferences.value.maxDisplayText = maxDisplayText
    history.value = limit
    kind.value = 'loop'
    name.value = port.value = ''
    record.value = false
    interactive.value = true
    hex.value = false
    await connect()
    try {
      let expected = 0
      for (let batch = 0; batch < batches; batch++) {
        const text = `自动回滚${batch}\r\n`.repeat(128)
        expected += new TextEncoder().encode(text).length
        await send(text)
        const deadline = performance.now() + 4000
        for (;;) {
          const f = await draw()
          if (f?.error) throw Error(f.error)
          if (f?.rx === expected) break
          if (performance.now() >= deadline)
            throw Error(`自动回滚批次 ${batch} 超时，期望 ${expected} B，实收 ${rx.value} B`)
        }
      }
      await view('scroll', 100000)
      const frame = await draw()
      return frame?.offset ?? -1
    } finally {
      await disconnect()
    }
  }
  try {
    const fixed = await historyOffset({
      limit: 3000,
      maxDisplayText: restoreDisplay,
      batches: 32
    })
    if (fixed !== 3000) throw Error('新终端默认 3,000 行档位未生效 ' + fixed)
    const small = await historyOffset({ limit: -1, maxDisplayText: 1, batches: 32 })
    const large = await historyOffset({ limit: -1, maxDisplayText: 100, batches: 32 })
    if (small < 1000 || large > 10000 || large <= small)
      throw Error('自动回滚未透传显示容量或内核预算未生效 ' + small + '/' + large)
  } finally {
    preferences.value.maxDisplayText = restoreDisplay
  }
  history.value = 3000
  // 在隔离的回环里通过 DOM 事件验证中文输入、方向键和 Ctrl+C。
  kind.value = 'loop'
  record.value = false
  await connect()
  try {
    await nextTick()
    keyboard.value.value = '键盘'
    keyboard.value.dispatchEvent(new Event('input'))
    keyboard.value.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    keyboard.value.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))
    await outgoing
    const deadline = performance.now() + 3000
    while (performance.now() < deadline) {
      const f = await draw()
      if (f?.rx === 10 && f.tx === 10) return true
    }
    return false
  } finally {
    await disconnect()
  }
}
// 侧栏与表单共用连接入口，避免绕过密码、指纹或日志文件选择。
async function openProfile(profile, edit = false) {
  if (id.value || busy.value) return
  load(profile.endpoint, profile.history)
  input.value = ''
  if (edit) profiles.value.edit(profile.label)
  else if (kind.value !== 'ssh') await toggle()
}
// 布局恢复仅填表，不调用 toggle 或 connect。敏感字段再由工作区白名单过滤。
function snapshot() {
  return {
    endpoint: endpoint(),
    history: history.value,
    fontSize: fontSize.value,
    fontFamily: fontFamily.value,
    interactive: interactive.value,
    numbered: numbered.value,
    wrap: wrap.value,
    bottomHeight: panelHeight.value
  }
}
function restoreOffline(item) {
  if (id.value || busy.value) return
  load(item.endpoint, item.history)
  fontSize.value = item.fontSize
  if (item.fontFamily) fontFamily.value = item.fontFamily
  interactive.value = item.interactive
  numbered.value = item.numbered ?? numbered.value
  wrap.value = item.wrap
  panelHeight.value =
    Number.isFinite(item.bottomHeight) && item.bottomHeight > 0
      ? Math.min(3000, Math.round(item.bottomHeight))
      : 0
}
defineExpose({
  snapshot,
  restoreOffline,
  setBottomHeight,
  measureBottom,
  smoke,
  openProfile,
  toggle,
  toggleWrap,
  showFind,
  chooseFont,
  chooseFontSize,
  zoom,
  saveLog,
  clear,
  handleFailure,
  closeSession,
  toggleNumbers,
  toggleMode
})
</script>
<template>
  <div
    ref="root"
    class="serial"
    :data-font-size="fontSize"
    @wheel.capture="guardWheel"
    @gesturestart.prevent
    @gesturechange.prevent
  >
    <div class="screen" :style="{ ...terminalTheme.style, '--terminal-font': fontFamily }">
      <canvas
        ref="canvas"
        :tabindex="logMode ? -1 : 0"
        :style="{ visibility: logMode ? 'hidden' : 'visible' }"
        aria-label="连接终端"
        @pointerdown.prevent="startSelection"
        @pointermove="selectCells"
        @pointerup="selectCells($event, true)"
        @pointercancel="clearSelection"
        @copy="copyCells"
        @keydown="keydown"
        @wheel.prevent="view('scroll', -Math.sign($event.deltaY) * 3).catch(report)"
      ></canvas>
      <SerialLog
        v-if="logMode"
        ref="journalView"
        :rules="syntaxRules"
        :testing="testing"
        :font-size="fontSize"
        :numbered="numbered"
        :timestamp="timestamp"
        :wrap="wrap"
        :filter="filter"
        :follow="follow"
        @filter="filter = $event"
        @follow="followEnd"
      />
      <textarea
        v-if="id && !failed && !logMode"
        ref="keyboard"
        class="keyboard"
        aria-label="终端直接输入"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        @focus="
          !returningFromFind &&
          preferences.autoScrollOnFocus &&
          offset &&
          view('scroll', 0).catch(report)
        "
        @keydown="keydown"
        @copy="copyCells"
        @input="commit"
        @compositionend="commit"
        @paste.prevent="
          direct(terminalPaste($event.clipboardData.getData('text/plain'), bracketed))
        "
      ></textarea>
      <div
        v-if="findOpen"
        role="search"
        class="terminal-find"
        aria-label="搜索终端"
        @keydown.esc.stop.prevent="closeFind()"
      >
        <input
          ref="findInput"
          v-model="keyword"
          aria-label="搜索内容"
          maxlength="256"
          placeholder="搜索终端"
          spellcheck="false"
          @input="scheduleFind"
          @keydown.stop="findKey"
        />
        <span aria-live="polite">{{ hitCount ? currentHit + 1 : 0 }} / {{ hitCount }}</span>
        <button
          type="button"
          title="区分大小写"
          aria-label="区分大小写"
          class="scx-button icon-only"
          :aria-pressed="sensitive"
          @click="matchCase"
        >
          Aa
        </button>
        <button
          v-if="!logMode"
          type="button"
          class="scx-button icon-only"
          title="全字匹配"
          :aria-pressed="whole"
          @click="toggleSearch(true)"
        >
          全字
        </button>
        <button
          v-if="!logMode"
          type="button"
          class="scx-button icon-only"
          title="正则表达式"
          :aria-pressed="pattern"
          @click="toggleSearch(false)"
        >
          .*
        </button>
        <button
          type="button"
          class="scx-button icon-only"
          title="上一个 (Shift + Enter)"
          aria-label="上一个"
          :disabled="!keyword"
          @click="navigateFind(-1)"
        >
          <el-icon><ArrowUp /></el-icon>
        </button>
        <button
          type="button"
          class="scx-button icon-only"
          title="下一个 (Enter)"
          aria-label="下一个"
          :disabled="!keyword"
          @click="navigateFind(1)"
        >
          <el-icon><ArrowDown /></el-icon>
        </button>
        <button
          type="button"
          class="scx-button icon-only"
          title="关闭搜索 (Esc)"
          aria-label="关闭搜索"
          @click="closeFind()"
        >
          <el-icon><Close /></el-icon>
        </button>
      </div>
      <div v-if="!id && !rx && !logMode" class="hint">选择协议并连接，或使用本机回环试发消息</div>
    </div>

    <!-- 端口与状态始终同屏，字节统计单独更新，不覆盖日志或反复触发读屏播报。 -->
    <div class="session-info" :data-state="phase">
      <div class="session-target" role="status" :title="summary">
        <span class="session-phase">{{ stateText[phase] }}</span>
        <b class="session-name" dir="auto">{{ address }}</b>
        <span v-if="description" class="session-description">{{ description }}</span>
      </div>
      <div class="counters" title="本次连接接收和发送的字节数">
        <span class="rx">RX {{ rx }}</span
        ><span class="tx">TX {{ tx }}</span>
      </div>
    </div>
    <div v-if="configError && !more" role="alert" class="serial-error error">
      {{ configError }}
      <button type="button" class="scx-button" @click="configError = ''">关闭</button>
    </div>
    <div v-if="error" role="alert">
      {{ error }} <button class="scx-button" @click="error = ''">关闭</button>
    </div>
    <div
      v-show="showBottom"
      class="vertical-splitter"
      @pointerdown="$event.currentTarget.setPointerCapture($event.pointerId)"
      @pointermove="
        $event.currentTarget.hasPointerCapture($event.pointerId) && resizeBottom($event)
      "
      @dblclick="resetBottom"
    >
      <div class="splitter-handle" />
    </div>
    <div
      v-show="showBottom"
      ref="bottomEl"
      class="bottom-controls"
      :style="bottomControlsStyle"
    >
      <div class="terminal-control">
        <div class="header-left">
          <button
            type="button"
            class="scx-button connect"
            :class="id ? 'danger' : 'primary'"
            :title="summary"
            :disabled="
              busy || (!id && ['offline', 'selecting', 'scanning', 'occupied'].includes(phase))
            "
            @click="toggle"
          >
            <el-icon><Close v-if="id" /><Refresh v-else /></el-icon
            >{{ busy ? stateText[phase] : id ? message('disconnect') : message('connect') }}
          </button>
          <label
            v-if="['serial', 'tcp', 'telnet'].includes(kind) && !record"
            :title="message('hint')"
            ><input v-model="reconnectEnabled" type="checkbox" />{{ message('reconnect') }}</label
          >
          <button
            v-if="kind === 'serial' && id"
            type="button"
            class="scx-button"
            @click="inspectRecent().catch(report)"
          >
            {{ message('recent') }}
          </button>
          <button type="button" class="scx-button" @click="clear">
            <el-icon><Delete /></el-icon>{{ message('clear') }}
          </button>
          <button
            type="button"
            class="scx-button find-btn"
            :aria-pressed="findOpen"
            @click="showFind"
          >
            <el-icon><Search /></el-icon>{{ message('find') }}
          </button>
          <select
            v-if="preferences.syntaxRuleGroups?.length"
            v-model="syntaxId"
            aria-label="语法高亮"
            title="选择高亮规则组"
            style="max-width: 130px"
          >
            <option :value="null">关闭高亮</option>
            <option v-for="g of preferences.syntaxRuleGroups" :key="g.id" :value="g.id">
              {{ g.name }}
            </option>
          </select>
          <template v-if="logMode">
            <button
              type="button"
              class="scx-button"
              :aria-pressed="follow"
              @click="followEnd(!follow)"
            >
              自动滚屏
            </button>
            <button
              type="button"
              class="scx-button icon-only"
              title="顶部"
              aria-label="顶部"
              @click="journalView?.top()"
            >
              <el-icon><Top /></el-icon>
            </button>
            <button
              type="button"
              class="scx-button icon-only"
              title="底部"
              aria-label="底部"
              @click="followEnd(true)"
            >
              <el-icon><Bottom /></el-icon>
            </button>
            <button
              type="button"
              class="scx-button"
              :aria-pressed="filter"
              @click="filter = !filter"
            >
              <el-icon><Filter /></el-icon>日志过滤
            </button>
            <el-switch
              :model-value="timestamp"
              active-text="时间戳"
              size="small"
              @change="changeTimestamp"
            />
          </template>
          <template v-else>
            <button
              type="button"
              class="scx-button"
              :disabled="!id"
              @click="view('scroll', 200000).catch(report)"
            >
              回到顶部
            </button>
            <button
              type="button"
              class="scx-button"
              :disabled="!id || !offset"
              @click="view('scroll', 0).catch(report)"
            >
              回到底部
            </button>
          </template>
          <template v-if="kind === 'serial'">
            <button type="button" class="scx-button" @click="toggleMode">
              {{ interactive ? '日志视图' : '终端模式' }}
            </button>
          </template>
          <button
            v-if="logging"
            type="button"
            class="scx-button log-menu"
            aria-label="日志操作"
            aria-haspopup="menu"
            @click="showLogMenu"
          >
            <el-icon><Document /></el-icon>日志<el-icon><ArrowDown /></el-icon>
          </button>
          <button v-else type="button" class="scx-button" :disabled="!id" @click="saveLog()">
            保存屏幕快照
          </button>
          <el-switch :model-value="wrap" size="small" active-text="自动换行" @change="toggleWrap" />
        </div>
      </div>
      <div v-show="!id" class="controls">
        <Profiles
          ref="profiles"
          :history="history"
          :disabled="!!id || busy"
          :endpoint="endpoint"
          @load="applyProfile"
        />
        <select v-model="kind" aria-label="协议" :disabled="!!id || busy" @change="protocolChanged">
          <option value="loop">本机回环</option>
          <option value="serial">{{ $t('desktop.serial') }}</option>
          <option value="tcp">TCP</option>
          <option value="udp">UDP</option>
          <option value="ssh">SSH</option>
          <option value="telnet">Telnet</option>
        </select>
        <template v-if="kind === 'serial'">
          <select
            v-model="name"
            :aria-label="$t('desktop.serial')"
            :title="name"
            class="port-picker"
            :disabled="!!id || busy"
            @change="protocolChanged"
          >
            <option value="" disabled>
              {{
                visibleDevices.length
                  ? '请选择串口'
                  : devices.length
                    ? '没有可显示的串口'
                    : '未检测到串口'
              }}
            </option>
            <option v-if="name && !currentDevice" :value="name" disabled>
              {{ portLabel(name) }}（{{ portsMonitor.scanned.value ? '离线' : '检测中' }}）
            </option>
            <option
              v-for="device in visibleDevices"
              :key="device.path"
              :value="device.path"
              :title="device.path"
            >
              {{ serialOption(device, preferences.showSerialPortFriendlyName) }}
            </option>
          </select>
          <button class="scx-button" :disabled="!!id || busy" @click="refresh().catch(report)">
            刷新串口
          </button>
        </template>
        <template v-else-if="kind !== 'loop'">
          <input
            v-model.trim="host"
            placeholder="主机名或 IP"
            :aria-label="$t('desktop.host')"
            :disabled="!!id || busy"
          />
          <input
            v-model.number="port"
            type="number"
            min="1"
            max="65535"
            :aria-label="$t('desktop.port')"
            :disabled="!!id || busy"
          />
          <select
            v-if="kind === 'telnet'"
            v-model="telnetEncoding"
            aria-label="Telnet 编码"
            :disabled="!!id || busy"
          >
            <option v-for="(label, key) in encodings" :key="key" :value="key">{{ label }}</option>
          </select>
        </template>
        <select
          v-model="history"
          :disabled="!!id || busy"
          aria-label="终端回滚行数"
          title="终端可向上翻看的历史行数，设为 0 时只保留当前屏幕"
        >
          <option :value="-1">{{ $t('desktop.fontAuto') }}</option>
          <option :value="0">仅当前屏</option>
          <option v-for="n in TERMINAL_HISTORY_POSITIVE_TIERS" :key="n" :value="n">历史 {{ n }} 行</option>
        </select>
        <label
          v-if="kind !== 'serial' && kind !== 'loop' && preferences.enableLogStorage"
          title="记录收发内容。设备回显和二进制数据可能包含明文。"
          ><input v-model="networkLog" type="checkbox" />{{ message('networkLog') }}</label
        >
        <label title="另存设备发来的原始字节，不含发送内容。连接时选择保存位置。"
          ><input v-model="record" type="checkbox" :disabled="!!id || busy" />
          录制原始接收数据</label
        >
      </div>
      <div v-if="kind === 'ssh' && !id" class="controls auth">
        <input
          v-model.trim="user"
          autocomplete="off"
          aria-label="SSH 用户名"
          :placeholder="$t('desktop.user')"
          :disabled="busy"
        />
        <select v-model="useKey" aria-label="SSH 认证" :disabled="busy" @change="password = ''">
          <option :value="false">{{ $t('desktop.password') }}</option>
          <option :value="true">{{ $t('desktop.key') }}</option>
        </select>
        <CredentialChoice
          v-model="credential"
          :disabled="busy"
          @update:model-value="password = ''"
        />
        <input
          v-if="credential === 'once' || credential === 'save'"
          v-model="password"
          type="password"
          autocomplete="off"
          :aria-label="useKey ? 'SSH 私钥口令' : 'SSH 密码'"
          :placeholder="useKey ? $t('desktop.private') : $t('desktop.login')"
          :disabled="busy"
        />
        <input
          v-model.trim="pin"
          autocomplete="off"
          aria-label="SSH 主机指纹"
          placeholder="已核实的 SHA256:… 主机指纹"
          :disabled="busy"
        />
        <button
          type="button"
          :disabled="busy || !!pin"
          @click="
            verifyHost().catch((e) => {
              if (e !== 'cancel' && e !== 'close') report(e)
            })
          "
        >
          {{ message('verify') }}
        </button>
      </div>

      <div v-if="kind === 'serial'" class="param-row">
        <el-switch
          :model-value="params.hexDisplayMode"
          :width="60"
          active-text="HEX"
          inactive-text="STR"
          inline-prompt
          size="small"
          class="format-switch"
          aria-label="接收格式"
          :disabled="configLocked"
          @change="updateSerial('hexDisplayMode', $event)"
        />
        <div class="param-item">
          <span class="param-label">波特率</span>
          <BaudRatePicker
            :model-value="baud"
            :rates="preferences.supportedBaudRates"
            :save="saveBaudRates"
            :connected="!!id"
            :busy="configLocked"
            @update:model-value="updateSerial('baud', $event)"
          />
        </div>
        <div v-for="field in portFields" :key="field.key" class="param-item">
          <span class="param-label">{{ field.label }}</span>
          <select
            :value="String(params[field.key])"
            :aria-label="field.label"
            :class="field.key === 'encoding' ? 'param-select-encoding' : 'param-select'"
            :disabled="configLocked"
            @change="selectSerial(field.key, $event)"
          >
            <option v-for="{ label, key } in serialChoices(field)" :key="key" :value="String(key)">
              {{ label }}
            </option>
          </select>
        </div>
        <button type="button" class="scx-button serial-more" @click="more = true">
          <el-icon><More /></el-icon>更多
        </button>
        <el-dialog
          v-model="more"
          class="serial-advanced"
          title="串口高级设置"
          width="min(400px,94vw)"
          append-to-body
          :transition="testing ? { name: 'dialog-fade', css: false } : undefined"
        >
          <el-form label-width="120px" @submit.prevent>
            <el-form-item
              v-for="item in timeoutFields"
              :key="item.key"
              :label="item.label + ' (ms)'"
            >
              <input
                :aria-label="item.label"
                type="number"
                :value="serialValue(item.key)"
                min="0"
                max="60000"
                step="1"
                :disabled="configLocked"
                @keydown.enter.prevent="$event.target.blur()"
                @change="selectSerial(item.key, $event)"
              />
            </el-form-item>
            <el-form-item label="流控">
              <select
                aria-label="流控"
                :value="params.flowControl"
                :disabled="configLocked"
                @change="selectSerial('flowControl', $event)"
              >
                <option v-for="(label, key) in flowOptions" :key="key" :value="key">
                  {{ label }}
                </option>
              </select>
            </el-form-item>
            <el-form-item
              v-for="line in controlLines"
              :key="line"
              :label="line.toUpperCase() + (id ? '' : ' 初始')"
            >
              <select
                :aria-label="line.toUpperCase()"
                :value="String(params[line])"
                :disabled="configLocked || (line === 'rts' && params.flowControl === 'hardware')"
                @change="chooseLine(line, $event)"
              >
                <option value="null" :disabled="!!id">跟随驱动</option>
                <option value="false">低</option>
                <option value="true">高</option>
              </select>
            </el-form-item>
          </el-form>
          <p v-if="configError" role="alert" class="serial-error">{{ configError }}</p>
          <p v-else>
            打开超时下次连接生效，写超时按整条消息计算。分包超时为 0 时只按换行分包。改变 DTR 或 RTS
            可能导致设备复位，硬件流控接管 RTS。
          </p>
          <template #footer
            ><el-button class="btn-primary" :disabled="configuring" @click="more = false"
              >关闭</el-button
            ></template
          >
        </el-dialog>
      </div>
      <div class="preset-commands-row">
        <button type="button" class="scx-button" @click="emit('commands')">
          <el-icon><Edit /></el-icon>{{ $t('desktop.editCommands') }}
        </button>
        <select
          :value="group || ''"
          aria-label="预设命令组"
          style="width: 145px"
          :disabled="!groupNames.length"
          @change="selectedGroup = $event.target.value"
        >
          <option v-if="!groupNames.length" value="">{{ $t('desktop.groups') }}</option>
          <option v-for="g in groupNames" :key="g" :value="g">{{ g }}</option>
        </select>
        <button
          v-if="groupCommands.length"
          type="button"
          class="scx-button group-loop"
          :disabled="!id"
          @click="repeat()"
        >
          {{ repeating ? '停止循环' : '循环全组' }}
        </button>
        <button
          v-for="c in groupCommands"
          :key="c.id"
          type="button"
          class="scx-button preset-command"
          :title="c.command + (id ? ' · 点击发送，右键循环' : ' · 点击填入')"
          :aria-pressed="repeating === String(c.id)"
          @contextmenu.prevent="repeat(c)"
          @click="presetClick(c)"
        >
          {{ c.name || c.command.slice(0, 32) }}
        </button>
      </div>
      <div class="terminal-input">
        <div v-if="hex && newline" role="status" class="hex-warning">
          HEX 将追加 {{ ending }}（{{ { CR: '0D', LF: '0A', CRLF: '0D 0A' }[ending] }}）
        </div>
        <div class="input-row">
          <div class="input-controls">
            <el-switch
              v-model="newline"
              class="format-switch"
              aria-label="追加行尾"
              :width="60"
              :active-text="ending"
              :inactive-text="ending"
              inline-prompt
              size="small"
              title="右键选择行尾"
              @change="persistSerial"
              @contextmenu.prevent.stop="showEndingMenu"
              @keydown.shift.f10.prevent="showEndingMenu"
            />
            <el-switch
              v-model="hex"
              class="format-switch"
              :width="60"
              active-text="HEX"
              inactive-text="STR"
              inline-prompt
              size="small"
              aria-label="发送格式"
              @change="
                (enabled) => {
                  if (enabled) newline = false
                  persistSerial()
                }
              "
            />
          </div>
          <div class="input-wrapper">
            <textarea
              v-model="input"
              class="command-input"
              aria-label="发送内容"
              :placeholder="hex ? '例如 48 69 0D 0A' : $t('desktop.prompt')"
              spellcheck="false"
              @keydown="inputKey"
              @pointerdown="hideHistory"
              @focus="showHistory(true)"
              @blur="hideHistory"
              @input="showHistory(false)"
            />
            <div v-if="historyOpen && allowHistory && matches.length" class="history-popup">
              <div
                v-for="(entry, i) in matches"
                :key="entry"
                class="history-item"
                :class="{ 'history-item-active': cursor === i }"
                @mousedown.prevent="pickHistory(entry)"
              >
                <span class="history-item-text">{{ entry }}</span>
                <span class="history-item-delete" @mousedown.stop.prevent="deleteHistory(entry)"
                  >×</span
                >
              </div>
            </div>
          </div>
          <button
            type="button"
            class="scx-button primary send-btn"
            :disabled="!id || failed || busy || sending || !input.trim()"
            @click="submit()"
          >
            <el-icon><Promotion /></el-icon>{{ message('send') }}
          </button>
        </div>
        <div v-if="hex" class="crc-bar">
          <el-switch v-model="crcEnabled" size="small" active-text="CRC" />
          <select
            v-model="crcMethod"
            aria-label="CRC 算法"
            style="width: 190px"
            :disabled="!crcEnabled"
          >
            <option v-for="item in methods" :key="item.name" :value="item.name">
              {{ item.name }}
            </option>
          </select>
          <span v-if="crcEnabled">{{ payload?.checksum || '—' }}</span>
          <span v-if="payload">发送 {{ payload.bytes.length / 2 }} B</span>
        </div>
      </div>
    </div>
    <el-dialog
      v-model="recentOpen"
      :title="message('title')"
      width="min(720px,92vw)"
      append-to-body
      @closed="recentBytes = new Uint8Array()"
    >
      <select v-model="recentEncoding" :aria-label="message('encoding')">
        <option value="hex">HEX</option>
        <option v-for="(label, key) in encodings" :key="key" :value="key">{{ label }}</option>
      </select>
      <button type="button" class="scx-button" @click="inspectRecent().catch(report)">
        {{ message('refresh') }}
      </button>
      <pre
        style="white-space: pre-wrap; overflow-wrap: anywhere; max-height: 50vh; overflow: auto"
        >{{ recentText }}</pre>
    </el-dialog>
  </div>
</template>
<style
  scoped
  src="../../../apps/superconnectx/src/renderer/src/features/terminal/ComTerminal.css"
></style>
<style
  scoped
  src="../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalControl.css"
></style>
<style
  scoped
  src="../../../apps/superconnectx/src/renderer/src/features/terminal/UnifiedTerminal.css"
></style>
<style scoped>
.serial {
  touch-action: pan-x pan-y;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.screen {
  order: -1;
}
.controls,
form {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  padding: 5px 8px;
  font-size: 12px;
  gap: 6px;
}
.auth {
  padding-top: 0;
}
.auth input:last-child {
  flex: 2;
}
select {
  max-width: 100%;
}
.port-picker {
  min-width: 155px;
  flex: 1 1 180px;
}
input[type='number'] {
  flex: 0 0 105px;
  width: 105px;
}
.keyboard {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  border: 0;
  padding: 0;
  pointer-events: none;
}
.screen:focus-within {
  outline: 2px solid #508be6;
  outline-offset: -2px;
}
.screen {
  flex: 1;
  position: relative;
  min-height: 64px;
}
canvas {
  position: absolute;
  width: 100%;
  height: 100%;
  inset: 0;
}
.hint {
  position: absolute;
  color: var(--screen-meta);
  top: 45%;
  width: 100%;
  text-align: center;
}
form {
  margin: 0;
}
form > input {
  flex: 1;
  min-width: 120px;
}
footer {
  padding: 8px 20px;
}

.serial {
  min-width: 0;
  overflow: hidden;
}
.screen,
canvas {
  background: var(--screen-bg);
}
.bottom-controls {
  container-type: inline-size;
  overflow: auto;
  max-height: calc(100% - 104px);
  background: var(--terminal-bg);
}
.vertical-splitter {
  touch-action: none;
  flex-shrink: 0;
}
.terminal-find {
  position: absolute;
  z-index: 5;
  top: 6px;
  right: 8px;
  max-width: calc(100% - 16px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding: 6px;
  font-size: 12px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  border: 1px solid var(--border-primary);
  border-radius: 8px;
  box-shadow: 0 3px 14px rgb(0 0 0 / 28%);
}
.terminal-find input {
  flex: 1;
  min-width: 64px;
  width: 190px;
  height: 28px;
  padding: 0 6px;
  box-sizing: border-box;
  background: var(--bg-input);
}
.terminal-find span {
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}

/* 每个分屏独立显示端口及计数。优先保留设备后缀，空间不足时先收起描述。 */
.session-info,
.session-target,
.counters {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 10px;
}
.session-info {
  flex: none;
  min-height: 27px;
  padding: 3px 10px;
  border-top: 1px solid var(--border-primary);
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font:
    12px/1.5 system-ui,
    sans-serif;
  white-space: nowrap;
  flex-wrap: wrap;
  row-gap: 2px;
}
.session-target {
  flex: 1 1 auto;
  max-width: 100%;
}
.session-phase {
  display: inline-flex;
  flex: none;
  gap: 6px;
  align-items: center;
}
.session-phase::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
[data-state='connected'] .session-phase,
.rx {
  color: var(--session-online);
}
[data-state='failed'] .session-phase,
[data-state='offline'] .session-phase {
  color: var(--session-error);
}
[data-state='connecting'] .session-phase,
[data-state='disconnecting'] .session-phase,
.tx {
  color: var(--session-tx);
}
.session-name,
.session-description {
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-name {
  color: var(--text-primary);
  font-weight: 600;
}
.session-description {
  flex: 1 5 100px;
}
.counters {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.serial .bottom-controls > :is(.terminal-control, .controls, .param-row, .preset-commands-row) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  margin: 0;
  gap: 8px;
  padding: 5px 8px;
  background: var(--bg-secondary);
  border-radius: 0;
  border-bottom: 1px solid var(--border-primary);
}
.serial .bottom-controls .header-left {
  gap: 6px;
}
.serial .param-item {
  gap: 4px;
}
.serial .param-select {
  width: 55px;
}
.serial .param-select[aria-label='校验位'] {
  width: 82px;
}
.serial .param-select-encoding {
  width: 106px;
}
.serial-advanced :is(select, input) {
  width: 100%;
  height: 28px;
  background: var(--bg-input);
  border: 1px solid var(--border-input);
  color: var(--text-primary);
  border-radius: 6px;
  padding: 0 6px;
}
.serial-error {
  color: var(--session-error);
}
.serial .bottom-controls :deep(.el-switch) {
  --el-switch-on-color: #176bd8;
  --el-switch-off-color: #686b73;
  flex-shrink: 0;
}
.serial .bottom-controls :deep(.el-switch__label) {
  font-size: 12px;
  margin-left: 6px;
}
.serial .bottom-controls :deep(.format-switch .el-switch__core) {
  width: 60px;
  min-height: 21px;
  border-radius: 11px;
}
.serial .bottom-controls :deep(.format-switch .el-switch__inner) {
  font-variant-numeric: tabular-nums;
}
.serial .bottom-controls :deep(.format-switch .el-switch__inner-wrapper) {
  font:
    600 11px system-ui,
    sans-serif;
}
.serial .input-controls {
  justify-content: center;
  margin: 0 8px 0 0;
}
.serial .terminal-input {
  flex: 1 0 auto;
  margin: 8px;
}
.serial .send-btn {
  margin: 0 0 0 8px;
  align-self: center;
}
.hex-warning {
  color: var(--el-color-warning);
  font-size: 12px;
}
.command-input {
  color: var(--text-primary);
  background: var(--bg-input);
  border: 1px solid var(--border-input);
  border-radius: 6px;
  padding: 8px;
  min-height: 60px;
  font-size: 13px;
}
.command-input:focus-visible {
  border-color: var(--action-focus);
}
.controls > input:not([type='checkbox']) {
  background: var(--bg-input);
  min-width: 115px;
  height: 28px;
  font-size: 12px;
  padding: 0 7px;
}
.controls > label {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}
/* 窄分屏优先保留文本和下拉指示，避免“更多”单独占掉一整行。 */
@container (max-width: 795px) {
  .serial .bottom-controls .header-left,
  .serial .bottom-controls > .param-row {
    gap: 5px;
  }
  .serial .param-label {
    font-size: 12px;
  }
  .serial .param-select-encoding {
    width: 90px;
  }
  .serial .bottom-controls .header-left .scx-button:not(.icon-only) > .el-icon:first-child,
  .serial .bottom-controls .param-row > button.scx-button > .el-icon {
    display: none;
  }
  .serial .bottom-controls :is(.header-left, .param-row) > button.scx-button:not(.icon-only) {
    padding: 0 7px !important;
  }
}
</style>
