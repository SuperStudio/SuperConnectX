import { computed, ref, watch } from 'vue'
import { buildHex } from './terminalActions'
import { rememberSerial, serialDefaults } from './serialPreferences'
import { serialParams } from '../../../apps/superconnectx/src/renderer/src/features/connections/serialForm'
import { migrateCrcMethod } from '../../../apps/superconnectx/src/renderer/src/features/diagnostics/dataCheck'
import { checkData, getPlugins } from '../../../apps/superconnectx/src/core/DataCheckEngine'
import { terminalFontSize } from './shortcuts'
import { endingItems } from './nativeMenu'
import { showChoiceMenu } from './choicePopup'

const maxBytes = 16384
const tooLong = { error: '每次最多发送 16 KiB' }
const byteCount = (bytes) => (bytes > maxBytes ? tooLong : { bytes })

// 位置按输入框原文从 1 起算，空格、换行也占位置。只有封包失败时才再扫描一遍。
function invalidHex(text) {
  const invalid = text.search(/[^\s\da-fA-F]/)
  if (invalid >= 0) return { error: '第 ' + (invalid + 1) + ' 位不是十六进制字符' }
  if (text.replace(/\s/g, '').length % 2)
    return { error: '第 ' + text.trimEnd().length + ' 位缺少配对的十六进制字符' }
  return tooLong
}

// 串口收发参数与持久化偏好。所有字段变更先经驱动确认或校验，再更新界面并写入当前端口的记忆值。
// logMode 由串口协议和交互模式共同决定，日志/终端模式切换与查找、渲染模块共享这一派生值。
export function createTerminalSerial({
  session,
  font,
  input,
  invoke,
  view,
  endpoint,
  report,
  runtime
}) {
  const hex = ref(false)
  const baud = ref(9600)
  const newline = ref(true)
  const params = ref({ ...serialDefaults })
  const more = ref(false)
  const wrap = ref(true)
  const ending = ref('CRLF')
  const endings = { CRLF: '\r\n', CR: '\r', LF: '\n' }
  const timestamp = ref(true)
  const packetTimeout = ref(50)
  const interactive = ref(false)
  const numbered = ref(true)
  // HEX 模式先追加行尾，再对实际发送的字节计算校验，预览和发送共用结果。
  const methods = getPlugins()
  const crcEnabled = ref(false),
    crcMethod = ref('CRC-16/MODBUS')
  const configuring = ref(false)
  const configError = ref('')
  const configLocked = computed(() => session.busy.value || configuring.value)
  const logMode = computed(() => session.kind.value === 'serial' && !interactive.value)
  const hexPacket = (text) =>
    buildHex(
      text,
      newline.value ? ending.value : '',
      crcEnabled.value ? crcMethod.value : '',
      checkData
    )
  const payload = computed(() => (hex.value ? hexPacket(input.value) : null))

  const encoding = computed(() =>
    session.kind.value === 'serial'
      ? params.value.encoding
      : session.kind.value === 'telnet'
        ? session.telnetEncoding.value
        : 'utf8'
  )
  const text = computed(() => input.value + (newline.value ? endings[ending.value] : ''))
  const legacyText = computed(() =>
    !hex.value && input.value.trim() && !/^utf-?8$/i.test(encoding.value) ? text.value : ''
  )
  const encoded = ref({})
  // 仅非 UTF-8 需要询问 Rust。切换协议、编码或文本后，旧回执不能覆盖新预览。
  watch(
    [legacyText, encoding],
    ([value, codec], _, cleanup) => {
      encoded.value = {}
      if (!value) return
      let current = true
      const timer = setTimeout(async () => {
        try {
          const bytes = await invoke('encoded_length', { encoding: codec, text: value })
          if (current) encoded.value = byteCount(bytes)
        } catch (error) {
          if (current) encoded.value = { error: String(error) }
        }
      }, 100)
      cleanup(() => {
        current = false
        clearTimeout(timer)
      })
    },
    { flush: 'sync' }
  )
  const preview = computed(() => {
    if (!input.value.trim()) return { bytes: 0 }
    if (hex.value)
      return payload.value ? byteCount(payload.value.bytes.length / 2) : invalidHex(input.value)
    return legacyText.value ? encoded.value : byteCount(new TextEncoder().encode(text.value).length)
  })

  const showPreview = ref(false)
  watch(
    session.kind,
    () => {
      showPreview.value = false
    },
    { flush: 'sync' }
  )
  const detail = ref(null)
  // HEX 复用发送链已经算好的最终字节，文本交给与会话相同的 Rust 编码器。
  watch(
    [showPreview, hex, payload, text, encoding, preview],
    ([open, binary, packet, value, codec, size], _, cleanup) => {
      detail.value = null
      if (!open || !size.bytes) return
      let valid = true
      const timer = setTimeout(async () => {
        try {
          const out = await invoke('lab_tool', {
            request: {
              action: 'preview',
              text: binary ? packet.bytes : value,
              encoding: codec,
              hex: binary
            }
          })
          if (valid) detail.value = out
        } catch (e) {
          if (valid) detail.value = { error: String(e) }
        }
      }, 60)
      cleanup(() => {
        valid = false
        clearTimeout(timer)
      })
    },
    { flush: 'sync' }
  )

  function setSerial(e) {
    font.fontSize.value = terminalFontSize(e.fontSize)
    timestamp.value = e.showTimestamp ?? true
    packetTimeout.value = e.packetTimeout ?? 50
    interactive.value = e.interactive === true
    numbered.value = e.numbered !== false
    wrap.value = e.wrap !== false
    font.fontFamily.value =
      typeof e.fontFamily === 'string' && /^[\w ,"'.-]{1,160}$/.test(e.fontFamily)
        ? e.fontFamily
        : font.defaultFont
    baud.value = e.baud ?? 9600
    params.value = serialParams(e)
    newline.value = e.autoNewline ?? true
    ending.value = Object.hasOwn(endings, e.lineEnding) ? e.lineEnding : 'CRLF'
    hex.value = e.hexMode ?? false
    crcEnabled.value = e.crcEnabled ?? true
    const method = migrateCrcMethod(e.crcMethod ?? 'CRC-16/MODBUS')
    crcMethod.value = methods.some((m) => m.name === method) ? method : 'CRC-16/MODBUS'
  }
  function serialValue(field) {
    if (field === 'baud') return baud.value
    if (field === 'packetTimeout') return packetTimeout.value
    return params.value[field]
  }
  function chooseLine(field, event) {
    const next = event.target.value
    event.target.value = String(serialValue(field))
    if (next === 'null' && session.id.value) return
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
    if (session.kind.value !== 'serial' || configLocked.value) return
    configError.value = ''
    if (serialValue(field) === value) return
    if (
      interactive.value &&
      ((field === 'hexDisplayMode' && value) || (field === 'encoding' && /^utf16/i.test(value)))
    )
      return report('请先切换到日志视图')
    const sessionId = session.id.value
    const path = session.name.value
    configuring.value = true
    try {
      if (sessionId && field !== 'readTimeout')
        await invoke('session_serial', { id: sessionId, update: { field, value } })
      if (
        sessionId !== session.id.value ||
        path !== session.name.value ||
        session.kind.value !== 'serial'
      )
        return
      if (field === 'baud') baud.value = value
      else if (field === 'packetTimeout') packetTimeout.value = value
      else params.value[field] = value
      persistSerial()
    } catch (e) {
      if (sessionId === session.id.value && path === session.name.value)
        configError.value = '串口参数未生效，' + String(e)
    } finally {
      configuring.value = false
    }
  }
  function persistSerial() {
    if (session.kind.value !== 'serial' || !session.name.value || runtime.testing) return
    try {
      rememberSerial(endpoint(), {
        fontSize: font.fontSize.value,
        fontFamily: font.fontFamily.value,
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
    if (session.kind.value !== 'serial') return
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
  function showEndingMenu(event) {
    // 菜单打开后可能切换设备或重连，不能把旧选择记到新设备上。
    const { kind, name, id } = session
    const protocol = kind.value
    const device = name.value
    const sessionId = id.value
    showChoiceMenu(event.currentTarget, endingItems(ending.value), (value) => {
      if (kind.value !== protocol || name.value !== device || id.value !== sessionId) return
      ending.value = value
      persistSerial()
    })
  }
  function changeTimestamp(value) {
    timestamp.value = value
    view('timestamp', Number(value)).catch(report)
    persistSerial()
  }
  function resetProtocolState() {
    hex.value = crcEnabled.value = interactive.value = false
    newline.value = wrap.value = true
    ending.value = 'CRLF'
    numbered.value = true
    configError.value = ''
  }
  return {
    hex,
    baud,
    newline,
    params,
    more,
    wrap,
    ending,
    endings,
    timestamp,
    packetTimeout,
    interactive,
    numbered,
    methods,
    crcEnabled,
    crcMethod,
    configuring,
    configError,
    configLocked,
    logMode,
    payload,
    preview,
    showPreview,
    detail,
    setSerial,
    serialValue,
    chooseLine,
    selectSerial,
    updateSerial,
    persistSerial,
    toggleNumbers,
    toggleMode,
    toggleWrap,
    showEndingMenu,
    changeTimestamp,
    resetProtocolState
  }
}
