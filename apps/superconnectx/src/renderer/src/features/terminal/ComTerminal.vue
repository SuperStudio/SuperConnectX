<template>
  <div class="com-terminal">
    <UnifiedTerminal
      ref="unifiedTerminalRef"
      :connection="connection"
      :is-connected="isConnected"
      :is-connecting="isConnecting"
      :init-message="t('comTerminal.waiting', { port: connection.comName })"
      :placeholder="t('comTerminal.placeholder')"
      :show-bottom-panel="showBottomPanel"
      session-id-prefix="com"
      :terminal-mode="terminalMode"
      @on-terminal-input="handleTerminalInput"
      @on-terminal-resize="handleTerminalResize"
      @on-close="handleClose"
      @on-reconnect="reconnect"
      @on-open-log-folder="openLogFolder"
      @on-open-log-file="openLogFile"
      @on-rotate-log="rotateLogFile"
      @on-send="handleSendCommand"
      @on-command-sent="handleCommandSent"
      @on-open-command-editor="emit('openCommandEditor', connection.connectionType)"
      @on-edit-syntax-rules="emit('openSyntaxHighlight')"
      @line-ending-change="onLineEndingChange"
    >
      <!-- 波特率等设置放到下面 -->
      <template #extra>
        <div class="param-row">
          <span @click="onHexDisplayClick">
            <el-switch
              v-model="hexDisplayMode"
              width="50"
              active-text="HEX"
              inactive-text="STR"
              inline-prompt
              size="small"
              class="terminal-switch terminal-switch-inline"
              :disabled="terminalMode"
            />
          </span>
          <div class="param-item">
            <span class="param-label">{{ t('comTerminal.baudRate') }}</span>
            <el-select v-model="baudRate" size="small" class="param-select-baud" :popper-append-to-body="false">
              <el-option :label="t('serialSettings.addNew') + '...'" value="__add__" />
              <el-option
                v-for="br in baudRates"
                :key="br"
                :label="br"
                :value="br"
              >
                <div class="baud-option">
                  <span>{{ br }}</span>
                  <el-icon class="delete-icon" @click.prevent.stop="deleteBaudRate(br)"><Close /></el-icon>
                </div>
              </el-option>
            </el-select>
          </div>

          <div class="param-item">
            <span class="param-label">{{ t('comTerminal.encoding') }}</span>
            <el-tooltip :disabled="!terminalMode" :content="t('comTerminal.terminalModeNoUtf16')" placement="top">
              <el-select v-model="encoding" size="small" class="param-select-encoding" :popper-append-to-body="false">
              <el-option label="UTF-8" value="utf8" />
              <el-option label="GB2312" value="gb2312" />
              <el-option label="GBK" value="gbk" />
              <el-option label="GB18030" value="gb18030" />
              <el-option label="BIG5" value="big5" />
              <el-option label="Shift-JIS" value="shift-jis" />
              <el-option label="EUC-KR" value="euc-kr" />
              <el-option label="ASCII" value="ascii" />
              <el-option label="ISO-8859-1" value="latin1" />
              <el-option label="ISO-8859-2" value="latin2" />
              <el-option label="KOI8-R" value="koi8-r" />
              <el-option label="windows-1251" value="windows-1251" />
              <el-option label="windows-1252" value="windows-1252" />
              <el-option label="ISO-8859-5" value="iso-8859-5" />
              <el-option :disabled="terminalMode" label="UTF-16LE" value="utf16le" />
              <el-option :disabled="terminalMode" label="UTF-16BE" value="utf16be" />
              </el-select>
            </el-tooltip>
          </div>

          <div class="param-item">
            <span class="param-label">{{ t('comTerminal.dataBits') }}</span>
            <el-select v-model="dataBits" size="small" class="param-select">
              <el-option label="5" :value="5" />
              <el-option label="6" :value="6" />
              <el-option label="7" :value="7" />
              <el-option label="8" :value="8" />
            </el-select>
          </div>

          <div class="param-item">
            <span class="param-label">{{ t('comTerminal.parity') }}</span>
            <el-select v-model="parity" size="small" class="param-select">
              <el-option :label="t('comTerminal.none')" value="none" />
              <el-option :label="t('comTerminal.even')" value="even" />
              <el-option :label="t('comTerminal.odd')" value="odd" />
              <el-option label="Mark" value="mark" />
              <el-option label="Space" value="space" />
            </el-select>
          </div>

          <div class="param-item">
            <span class="param-label">{{ t('comTerminal.stopBits') }}</span>
            <el-select v-model="stopBits" size="small" class="param-select">
              <el-option label="1" :value="1" />
              <el-option label="1.5" :value="1.5" />
              <el-option label="2" :value="2" />
            </el-select>
            <el-button icon="More" size="small" class="btn-primary more-btn" @click="showMoreDialog = true">
              {{ t('comTerminal.more') }}
            </el-button>
          </div>
        </div>

        <!-- 更多设置对话框 -->
        <el-dialog v-model="showMoreDialog" :title="t('comTerminal.advancedSettings')" width="400px">
          <el-form label-width="100px" @submit.prevent>
            <el-form-item :label="t('comTerminal.openTimeout')">
              <div class="input-with-unit">
                <el-input-number v-model="readTimeout" :min="0" :step="100" size="small" class="full-width" :controls="false" placeholder="ms" />
                <span class="unit-label">ms</span>
              </div>
            </el-form-item>
            <el-form-item :label="t('comTerminal.writeTimeout')">
              <div class="input-with-unit">
                <el-input-number v-model="writeTimeout" :min="0" :step="100" size="small" class="full-width" :controls="false" placeholder="ms" />
                <span class="unit-label">ms</span>
              </div>
            </el-form-item>
            <el-form-item :label="t('comTerminal.packetTimeout')">
              <div class="input-with-unit">
                <el-input-number v-model="packetTimeout" :min="0" :max="60000" :step="10" size="small" class="full-width" :controls="false" placeholder="ms" />
                <span class="unit-label">ms</span>
              </div>
            </el-form-item>
            <el-form-item :label="t('comTerminal.flowControl')">
              <el-select v-model="flowControl" size="small" class="full-width">
                <el-option :label="t('comTerminal.none')" value="none" />
                <el-option :label="t('comTerminal.hardware')" value="hardware" />
                <el-option :label="t('comTerminal.software')" value="software" />
              </el-select>
            </el-form-item>
            <el-form-item :label="t('comTerminal.dtr')">
              <el-switch class="terminal-switch" v-model="dtr" />
            </el-form-item>
            <el-form-item :label="t('comTerminal.rts')">
              <el-switch class="terminal-switch" v-model="rts" />
            </el-form-item>
          </el-form>
          <template #footer>
            <el-button class="btn-cancel" size="small" @click="showMoreDialog = false">{{ t('common.close') }}</el-button>
          </template>
        </el-dialog>

        <!-- 新增波特率对话框 -->
        <el-dialog v-model="showAddBaudRateDialog" :title="t('comTerminal.addBaudRateTitle')" width="300px" @opened="onBaudRateDialogOpened">
          <el-form label-width="80px" @submit.prevent>
            <el-form-item :label="t('comTerminal.baudRateLabel')">
              <el-input-number
                ref="baudRateInputRef"
                v-model="newBaudRate"
                :min="1"
                :max="99999999"
                :step="1"
                size="small"
                class="full-width"
                controls-position="right"
                :controls="false"
                :placeholder="t('comTerminal.baudRatePlaceholder')"
                @keyup.enter="addBaudRate"
              />
            </el-form-item>
          </el-form>
          <template #footer>
            <el-button class="btn-cancel" style="width: auto !important" size="small" @click="showAddBaudRateDialog = false">{{ t('common.cancel') }}</el-button>
            <el-button size="small" class="btn-primary" style="width: auto !important" @click="addBaudRate">{{ t('common.confirm') }}</el-button>
          </template>
        </el-dialog>
      </template>
    </UnifiedTerminal>
  </div>
</template>

<script setup lang="ts">
import { ref, onUnmounted, onMounted, computed, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import UnifiedTerminal from './UnifiedTerminal.vue'
import { useTerminal } from './useTerminal'
import { getDefaultTerminalFont } from '../../utils/FontDetector'
import { sendDisplayText, recvDisplayText } from './useTerminalDisplayText'

const { t } = useI18n()

const emit = defineEmits(['onClose', 'commandSent', 'onConnect', 'onDisconnect', 'openCommandEditor', 'remarkUpdated', 'fontLoaded', 'openSyntaxHighlight', 'terminalModeChanged'])
const props = withDefaults(defineProps<{
  connection: {
    id: string | number
    connectionType: string
    comName?: string
    baudRate?: number
    dataBits?: number
    stopBits?: number
    parity?: string
    name?: string
    host?: string
    port?: number
    username?: string
    password?: string
    sessionId: string | number
    remark?: string
    externalSession?: boolean
  }
  autoConnect?: boolean
  showBottomPanel?: boolean
  onClose?: () => void
}>(), {
  autoConnect: true,
  showBottomPanel: true
})

const unifiedTerminalRef = ref<InstanceType<typeof UnifiedTerminal>>()
const isConnected = ref(false)
const isConnecting = ref(false)
const preventAutoReconnect = ref(false)
/**
 * 终端模式（per-port 偏好，存 com-settings）：true 时输出区为 xterm 真终端。
 * 默认关闭，由用户手动切换；可由「视图」菜单热切换并持久化。
 */
const terminalMode = ref(false)
const showMoreDialog = ref(false)
const showAddBaudRateDialog = ref(false)
const newBaudRate = ref(9600)
const baudRateInputRef = ref<any>(null)

const onBaudRateDialogOpened = () => {
  nextTick(() => {
    const input = baudRateInputRef.value?.$el?.querySelector('input')
    if (input) {
      input.select()
      input.focus()
    }
  })
}

const encoding = ref('utf8')
const readTimeout = ref(0)
const writeTimeout = ref(0)
const packetTimeout = ref(50)
const flowControl = ref<'none' | 'hardware' | 'software'>('none')
const dtr = ref(false)
const rts = ref(false)
const hexDisplayMode = ref(false)
const autoNewline = ref(true)
const lineEnding = ref<'CRLF' | 'CR' | 'LF'>('CRLF')
const hexMode = ref(false)
const crcEnabled = ref(true)
const crcMethod = ref<string>('CRC-16/MODBUS')

let removeMountedCloseListener: (() => void) | null = null
let removeDataListener: (() => void) | null = null
let removeMcpTxListener: (() => void) | null = null
let connectGeneration = 0
let isDisposed = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let isLoadingComSettings = true

const cancelPendingConnect = () => {
  connectGeneration++
  isConnecting.value = false
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

// 串口参数
const baudRates = ref<number[]>([]) // 从全局设置加载
const baudRate = ref(props.connection.baudRate || 9600)
const dataBits = ref(props.connection.dataBits || 8)
const stopBits = ref(props.connection.stopBits || 1)
const parity = ref(props.connection.parity || 'none')
const remark = ref(props.connection.remark || '')

const isConnectedValue = computed(() => isConnected.value)
const currentSessionId = ref<string>('')

// 使用通用 composable
const terminal = useTerminal({
  connection: props.connection,
  unifiedTerminalRef,
  isConnected,
  isConnecting,
  connectionType: 'com',
  sendDisplaySuffix: 'SEND>>>>>>>>>>>>>'
})

const { openLogFolder, openLogFile, saveLogFileAs, rotateLogFile, cleanup: terminalCleanup } = terminal

// 监听波特率变化
watch(baudRate, (newVal) => {
  if (isLoadingComSettings) return
  if (newVal === '__add__' as any) {
    showAddBaudRateDialog.value = true
    nextTick(() => {
      if (baudRates.value.length > 0) {
        baudRate.value = baudRates.value[0]
      }
    })
  } else {
    saveComSettings()
    if (isConnected.value) {
      applyComConfig()
    }
  }
})

// 监听串口硬件参数变化，自动保存并在已连接时重新应用配置
watch([dataBits, stopBits, parity, encoding, readTimeout, writeTimeout, flowControl], () => {
  if (isLoadingComSettings) return
  saveComSettings()
  if (isConnected.value) {
    applyComConfig()
  }
})

// DTR/RTS 变化时保存并热更新控制线，避免重开端口复位设备
watch([dtr, rts], () => {
  if (isLoadingComSettings) return
  saveComSettings()
  if (isConnected.value) {
    updateControlSignals()
  }
})

// 分包超时只影响无换行数据的显示节奏，与端口硬件参数无关，
// 单独保存并热更新，避免像其他参数那样重开端口（重开会复位设备）
watch(packetTimeout, () => {
  if (isLoadingComSettings) return
  saveComSettings()
  if (isConnected.value) {
    updatePacketTimeout()
  }
})

// 监听字体大小变化，仅保存设置（不重连串口）
watch(terminal.fontSize, () => {
  if (isLoadingComSettings) return
  saveComSettings()
})

// 监听 HEX 显示模式变化；终端模式下拒绝开启并回滚。加载期间跳过
watch(hexDisplayMode, (newVal) => {
  if (isLoadingComSettings) return
  if (terminalMode.value && newVal) {
    hexDisplayMode.value = false
    ElMessage.info(t('comTerminal.terminalModeNoHex'))
    return
  }
  saveComSettings()
  unifiedTerminalRef.value?.setHexDisplayMode?.(newVal)
  if (isConnected.value) {
    updateReceiveHexMode(newVal)
  }
})

// 监听 CRLF 模式变化
watch(autoNewline, (newVal) => {
  if (isLoadingComSettings) return
  saveComSettings()
  unifiedTerminalRef.value?.setAutoNewline?.(newVal)
})

// 监听自定义换行符样式变化
watch(lineEnding, (newVal) => {
  if (isLoadingComSettings) return
  saveComSettings()
  unifiedTerminalRef.value?.setLineEnding?.(newVal)
})

// 右键菜单选择换行符样式
const onLineEndingChange = (val: 'CRLF' | 'CR' | 'LF') => {
  lineEnding.value = val
}

// 监听 HEX 发送模式变化
watch(hexMode, (newVal) => {
  if (isLoadingComSettings) return
  saveComSettings()
  unifiedTerminalRef.value?.setHexMode?.(newVal)
})

// 监听 CRC 启用状态变化
watch(crcEnabled, (newVal) => {
  if (isLoadingComSettings) return
  saveComSettings()
  unifiedTerminalRef.value?.setCrcEnabled?.(newVal)
})

// 监听 CRC 计算方式变化
watch(crcMethod, (newVal) => {
  if (isLoadingComSettings) return
  saveComSettings()
  unifiedTerminalRef.value?.setCrcMethod?.(newVal)
})

// 监听 UnifiedTerminal 的状态变化
watch(() => unifiedTerminalRef.value?.getAutoNewline?.(), (newVal) => {
  if (isLoadingComSettings) return
  if (newVal !== undefined && newVal !== autoNewline.value) {
    autoNewline.value = newVal
  }
}, { immediate: true })

watch(() => unifiedTerminalRef.value?.getHexMode?.(), (newVal) => {
  if (isLoadingComSettings) return
  if (newVal !== undefined && newVal !== hexMode.value) {
    hexMode.value = newVal
  }
}, { immediate: true })

watch(() => unifiedTerminalRef.value?.getCrcEnabled?.(), (newVal) => {
  if (isLoadingComSettings) return
  if (newVal !== undefined && newVal !== crcEnabled.value) {
    crcEnabled.value = newVal
  }
}, { immediate: true })

watch(() => unifiedTerminalRef.value?.getCrcMethod?.(), (newVal) => {
  if (isLoadingComSettings) return
  if (newVal !== undefined && newVal !== crcMethod.value) {
    crcMethod.value = newVal
  }
}, { immediate: true })

// 应用串口配置（热更新）
const applyComConfig = async () => {
  try {
    const result = await window.connectApi.updateConnect(
      {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      {
        baudRate: baudRate.value,
        dataBits: dataBits.value,
        stopBits: stopBits.value,
        parity: parity.value,
        encoding: encoding.value,
        readTimeout: readTimeout.value,
        writeTimeout: writeTimeout.value,
        flowControl: flowControl.value,
        dtr: dtr.value,
        rts: rts.value
      }
    )
    if (!result.success) {
      ElMessage.error(result.message || t('comTerminal.updateConfigFailed'))
    }
  } catch (error) {
    console.error('applyComConfig error:', error)
    ElMessage.error(t('comTerminal.updateConfigFailed2'))
  }
}

// 动态更新 DTR/RTS 控制线（不重开端口）
const updateControlSignals = async (): Promise<void> => {
  try {
    const result = await window.connectApi.updateConnect(
      {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      { dtr: dtr.value, rts: rts.value }
    )
    if (!result.success) {
      ElMessage.error(result.message || t('comTerminal.updateConfigFailed'))
    }
  } catch (error) {
    console.error('updateControlSignals error:', error)
    ElMessage.error(t('comTerminal.updateConfigFailed2'))
  }
}

// 动态更新分包超时（不重开端口）
const updatePacketTimeout = async (): Promise<void> => {
  try {
    await window.connectApi.updateConnect(
      {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      { packetTimeout: packetTimeout.value }
    )
  } catch (error) {
    console.error('updatePacketTimeout error:', error)
  }
}

// 动态更新 hex/str 接收模式
const updateReceiveHexMode = async (isHex: boolean) => {
  try {
    await window.connectApi.updateConnect(
      {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      { receiveHex: isHex }
    )
  } catch (error) {
    console.error('updateReceiveHexMode error:', error)
  }
}

/** 通知主进程切换接收链路（终端模式整段解码 / 日志模式按行分割），不重开端口 */
const updateReceiveTerminalMode = async (enabled: boolean) => {
  try {
    await window.connectApi.updateConnect(
      {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      { terminalMode: enabled }
    )
  } catch (error) {
    console.error('updateReceiveTerminalMode error:', error)
  }
}

/** 终端模式：xterm 按键上送的原始字节流（含 Ctrl+C 的 \x03），不经日志输入框的换行加工 */
const handleTerminalInput = async (payload: string) => {
  if (!isConnected.value) return
  try {
    await window.connectApi.sendData({
      conn: {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      command: payload,
      // 终端模式按键：raw 抑制明文日志；source='text' 让它按编码写入
      options: { raw: true, source: 'text' }
    })
    terminal.totalTxSize += payload.length
    unifiedTerminalRef.value?.updateTxBytes(payload.length)
  } catch (error) {
    console.error('Failed to send terminal input:', error)
  }
}

/** 终端模式：同步可视行列（串口无 PTY，主进程为空实现，静默处理） */
const handleTerminalResize = async (rows: number, cols: number) => {
  if (!isConnected.value || !terminalMode.value) return
  try {
    await window.connectApi.resizeTerminal({
      conn: {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      rows,
      cols
    })
  } catch (error) {
    console.error('Failed to sync terminal size:', error)
  }
}

/** 应用终端模式到界面（不持久化；持久化走 saveComSettings） */
const applyTerminalMode = (enabled: boolean): void => {
  terminalMode.value = enabled
  unifiedTerminalRef.value?.setTerminalMode?.(enabled)
  emit('terminalModeChanged', enabled)
}

/** 读取并应用偏好（冲突已在 loadComSettings 里降级；此处仅应用） */
const loadTerminalModePreference = async (): Promise<void> => {
  applyTerminalMode(terminalMode.value)
}

/** 菜单/外部入口：切换终端模式（热切换 + 持久化 + 通知主进程 + 协议特有边界处理）
 *  @returns true=切换成功；false=被禁止（HEX/UTF-16 冲突），调用方据此决定是否更新勾选状态 */
const setTerminalMode = async (enabled: boolean): Promise<boolean> => {
  if (enabled) {
    // 串口特有：HEX 与 UTF-16 不支持终端模式，禁止切换并提示原因
    const hasHex = hexDisplayMode.value
    const hasUtf16 = encoding.value === 'utf16le' || encoding.value === 'utf16be'
    if (hasHex && hasUtf16) {
      ElMessage.warning(t('comTerminal.terminalModeConflictBoth'))
      return false
    }
    if (hasHex) {
      ElMessage.warning(t('comTerminal.terminalModeConflictHex'))
      return false
    }
    if (hasUtf16) {
      ElMessage.warning(t('comTerminal.terminalModeConflictUtf16'))
      return false
    }
  }
  applyTerminalMode(enabled)
  saveComSettings()
  // 切接收链路（HEX 已确认关闭；切回日志模式时同样先切链路）
  if (isConnected.value) {
    await updateReceiveTerminalMode(enabled)
  }
  // 切回日志模式时恢复用户 HEX 偏好
  if (!enabled && hexDisplayMode.value) {
    await updateReceiveHexMode(true)
  }
  return true
}

/** 终端模式下 HEX 开关点击提示（开关已置灰，点击由外层捕获） */
const onHexDisplayClick = (): void => {
  if (terminalMode.value) {
    ElMessage.info(t('comTerminal.terminalModeNoHex'))
  }
}

// 加载保存的串口设置
const loadComSettings = async () => {
  isLoadingComSettings = true
  try {
    if (!props.connection.comName) return
    const settings = await window.storageApi.getComSettings(props.connection.comName)
    if (settings) {
      // 终端模式与 HEX / UTF-16 冲突：保留 HEX、降级终端模式并提示
      const savedTerminalMode = settings.terminalMode === true
      const savedHexDisplay = settings.hexDisplayMode === true
      const savedUtf16 = settings.encoding === 'utf16le' || settings.encoding === 'utf16be'
      if (savedTerminalMode && (savedHexDisplay || savedUtf16)) {
        ElMessage.warning(t('comTerminal.terminalModeConflict'))
      }
      const effectiveTerminalMode = savedTerminalMode && !savedHexDisplay && !savedUtf16

      baudRate.value = (props.connection.externalSession && props.connection.baudRate) ? props.connection.baudRate : (settings.baudRate || 9600)
      dataBits.value = settings.dataBits || 8
      stopBits.value = settings.stopBits || 1
      parity.value = settings.parity || 'none'
      encoding.value = settings.encoding || 'utf8'
      readTimeout.value = settings.readTimeout || 0
      writeTimeout.value = settings.writeTimeout || 0
      packetTimeout.value = typeof settings.packetTimeout === 'number' ? settings.packetTimeout : 50
      flowControl.value = settings.flowControl || 'none'
      dtr.value = settings.dtr !== undefined ? settings.dtr : false
      rts.value = settings.rts !== undefined ? settings.rts : false
      remark.value = settings.remark || ''
      hexDisplayMode.value = settings.hexDisplayMode || false
      terminal.showTimestamp.value = settings.showTimestamp !== undefined ? settings.showTimestamp : true
      autoNewline.value = settings.autoNewline !== undefined ? settings.autoNewline : true
      lineEnding.value = (settings.lineEnding === 'CR' || settings.lineEnding === 'LF') ? settings.lineEnding : 'CRLF'
      hexMode.value = settings.hexMode || false
      crcEnabled.value = settings.crcEnabled !== undefined ? settings.crcEnabled : true
      crcMethod.value = settings.crcMethod || 'CRC-16/MODBUS'
      terminalMode.value = effectiveTerminalMode
      terminal.fontSize.value = settings.fontSize !== undefined ? settings.fontSize : 14
      terminal.fontFamily.value = settings.fontFamily || getDefaultTerminalFont()
      const savedInput = settings.commandInput || ''

      unifiedTerminalRef.value?.setHexDisplayMode?.(hexDisplayMode.value)
      unifiedTerminalRef.value?.setShowTimestamp?.(terminal.showTimestamp.value)
      unifiedTerminalRef.value?.setAutoNewline?.(autoNewline.value)
      unifiedTerminalRef.value?.setLineEnding?.(lineEnding.value)
      unifiedTerminalRef.value?.setHexMode?.(hexMode.value)
      unifiedTerminalRef.value?.setCrcEnabled?.(crcEnabled.value)
      unifiedTerminalRef.value?.setCrcMethod?.(crcMethod.value)
      unifiedTerminalRef.value?.setFontSize?.(terminal.fontSize.value)
      unifiedTerminalRef.value?.setFontFamily?.(terminal.fontFamily.value)
      unifiedTerminalRef.value?.setCommandInput?.(savedInput)
      emit('fontLoaded', terminal.fontFamily.value)
    }
  } catch (error) {
    console.error(t('comTerminal.loadSettingsFailed'), error)
  } finally {
    // 等 watcher 的 flush 回调先跑完再释放守卫，确保加载期间 watcher 被拦住
    await nextTick()
    isLoadingComSettings = false
  }
}

// 保存串口设置
const saveComSettings = async () => {
  if (isLoadingComSettings) return
  try {
    if (!props.connection.comName) return
    const settings = {
      baudRate: baudRate.value,
      dataBits: dataBits.value,
      stopBits: stopBits.value,
      parity: parity.value,
      encoding: encoding.value,
      readTimeout: readTimeout.value,
      writeTimeout: writeTimeout.value,
      packetTimeout: packetTimeout.value,
      flowControl: flowControl.value,
      dtr: dtr.value,
      rts: rts.value,
      remark: remark.value,
      hexDisplayMode: hexDisplayMode.value,
      showTimestamp: terminal.showTimestamp.value,
      autoNewline: autoNewline.value,
      lineEnding: lineEnding.value,
      hexMode: hexMode.value,
      crcEnabled: crcEnabled.value,
      crcMethod: crcMethod.value,
      fontSize: terminal.fontSize.value,
      fontFamily: terminal.fontFamily.value,
      commandInput: unifiedTerminalRef.value?.getCommandInput?.() || '',
      terminalMode: terminalMode.value
    }
    await window.storageApi.saveComSettings(props.connection.comName, settings)
  } catch (error) {
    console.error(t('comTerminal.saveSettingsFailed'), error)
  }
}

// 时间戳显示开关变化时持久化到串口设置，保证下次连接/重启后与 GUI 一致
watch(terminal.showTimestamp, () => {
  if (isLoadingComSettings) return
  saveComSettings()
})

// 更新备注并通知父组件
const updateRemark = async (newRemark: string) => {
  remark.value = newRemark
  await saveComSettings()
  emit('remarkUpdated', { comName: props.connection.comName, remark: newRemark })
}

const setRemark = (newRemark: string) => {
  remark.value = newRemark
  emit('remarkUpdated', { comName: props.connection.comName, remark: newRemark })
}

// 通知后端更新日志时间戳配置
const notifyLogTimestampToBackend = async (showTs: boolean) => {
  if (!isConnected.value) return
  try {
    await window.connectApi.updateConnect(
      { connectionType: 'com', comName: props.connection.comName, sessionId: props.connection.sessionId },
      { logTimestamp: showTs }
    )
  } catch (error) {
    console.error('Failed to update log timestamp config:', error)
  }
}

// 加载全局波特率列表（从设置中获取 supportedBaudRates）
const loadBaudRates = async () => {
  try {
    const allSettings = await window.storageApi.getSettings()
    baudRates.value = allSettings?.supportedBaudRates || [9600, 19200, 115200, 1500000]
  } catch (error) {
    console.error(t('comTerminal.loadSettingsFailed'), error)
    baudRates.value = [9600, 19200, 115200, 1500000]
  }
}

// 监听设置更新事件（波特率列表变化）
const handleSettingsUpdated = (event: Event) => {
  const settings = (event as CustomEvent).detail
  if (settings && 'supportedBaudRates' in settings) {
    baudRates.value = settings.supportedBaudRates || baudRates.value
    // 如果当前选中的波特率不在列表中，切换到第一个
    if (!baudRates.value.includes(baudRate.value)) {
      baudRate.value = baudRates.value[0]
    }
  }
}

// 新增波特率（更新全局设置）
const addBaudRate = async () => {
  const rate = newBaudRate.value
  if (rate && !baudRates.value.includes(rate)) {
    baudRates.value.push(rate)
    baudRates.value.sort((a, b) => a - b)
    baudRate.value = rate
    // 更新全局设置（统一使用 supportedBaudRates）
    try {
      const allSettings = await window.storageApi.getSettings()
      allSettings.supportedBaudRates = [...baudRates.value]
      await window.storageApi.saveSettings(allSettings)
      window.dispatchEvent(new CustomEvent('settings-updated', { detail: allSettings }))
    } catch (error) {
      console.error('saveBaudRates error:', error)
    }
  } else if (baudRates.value.includes(rate)) {
    ElMessage.warning(t('serialSettings.rateExists'))
    baudRate.value = rate
  }
  showAddBaudRateDialog.value = false
}

// 删除波特率（更新全局设置）
const deleteBaudRate = async (rate: number) => {
  if (baudRates.value.length <= 1) {
    ElMessage.warning(t('serialSettings.atLeastOneRate'))
    return
  }
  const index = baudRates.value.indexOf(rate)
  if (index > -1) {
    baudRates.value.splice(index, 1)
    if (baudRate.value === rate) {
      baudRate.value = baudRates.value[0]
    }
    // 更新全局设置（统一使用 supportedBaudRates）
    try {
      const allSettings = await window.storageApi.getSettings()
      allSettings.supportedBaudRates = [...baudRates.value]
      await window.storageApi.saveSettings(allSettings)
      window.dispatchEvent(new CustomEvent('settings-updated', { detail: allSettings }))
    } catch (error) {
      console.error('saveBaudRates error:', error)
    }
  }
}

const attachRecvDataListener = () => {
  if (removeDataListener) {
    removeDataListener()
    removeDataListener = null
  }
  removeDataListener = window.connectApi.onRecvData((data) => {
    if (String(data.connId) !== String(props.connection.sessionId)) return
    terminal.totalRxSize += data.data.length
    unifiedTerminalRef.value?.updateRxBytes(data.data.length)
    // 终端模式：原始字节流交给 xterm 解析 ANSI，同时传时间戳供日志视图同步使用
    if (terminalMode.value) {
      unifiedTerminalRef.value?.writeToTerminal(data.data, data.timestamp)
      return
    }
    const prefix = terminal.showTimestamp.value && data.timestamp ? `[${data.timestamp}] ` : ''
    const recvLabel = recvDisplayText.value ? `${recvDisplayText.value} ` : ''
    const displayText = `${prefix}${recvLabel}${data.data}\n`
    unifiedTerminalRef.value?.appendToTerminal(displayText)
  })
}

const ensureCloseListener = () => {
  if (removeMountedCloseListener) {
    removeMountedCloseListener()
    removeMountedCloseListener = null
  }
  removeMountedCloseListener = window.connectApi.onConnectClose((sessionId: number | string) => {
    if (String(sessionId) === String(props.connection.sessionId)) {
      if (preventAutoReconnect.value) return
      isConnected.value = false
      if (removeDataListener) {
        removeDataListener()
        removeDataListener = null
      }
      unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.disconnected')}\n`)
      // 终端模式下 Monaco 隐藏，append 看不到；补一条全局提示（R11）
      ElMessage.warning(t('comTerminal.disconnected'))
      emit('onDisconnect', sessionId)
    }
  })
}

/** 接入已由主进程 MCP 打开的串口会话，不重复发起 startConnect */
const attachExternalSession = () => {
  if (isDisposed) return
  preventAutoReconnect.value = false
  currentSessionId.value = String(props.connection.sessionId)
  isConnected.value = true
  isConnecting.value = false
  ensureCloseListener()
  attachRecvDataListener()
  unifiedTerminalRef.value?.appendToTerminal(`\n[MCP] ${t('comTerminal.connectSuccess')}\n`)
  emit('onConnect', props.connection.sessionId)
}

watch(
  () => [props.connection.sessionId, props.connection.externalSession, props.connection.baudRate] as const,
  ([newSessionId, isExternal, newBaudRate]) => {
    if (!isExternal || isDisposed) return
    if (newBaudRate && newBaudRate !== baudRate.value) {
      isLoadingComSettings = true
      baudRate.value = newBaudRate
      void nextTick(() => {
        isLoadingComSettings = false
      })
    }
    if (!isConnected.value || currentSessionId.value !== String(newSessionId)) {
      attachExternalSession()
    }
  }
)

const handleConnect = async () => {
  if (isDisposed || isConnecting.value || isConnected.value) return

  preventAutoReconnect.value = false
  const generation = ++connectGeneration
  const connection = {
    connectionType: 'com',
    comName: props.connection.comName,
    baudRate: baudRate.value,
    dataBits: dataBits.value,
    stopBits: stopBits.value,
    parity: parity.value,
    name: props.connection.name,
    sessionId: props.connection.sessionId,
    // 日志文件名/目录模板的 %R 占位符依赖该字段；备注来自串口设置，连线时必须带上
    remark: remark.value,
    encoding: encoding.value,
    readTimeout: readTimeout.value,
    writeTimeout: writeTimeout.value,
    packetTimeout: packetTimeout.value,
    flowControl: flowControl.value,
    dtr: dtr.value,
    rts: rts.value,
    terminalMode: terminalMode.value,
    receiveHex: terminalMode.value ? false : hexDisplayMode.value,
    // 连接建立前就带上时间戳开关状态，避免设备立即回传的头部数据在开关关闭时仍被写入时间戳
    logTimestamp: terminal.showTimestamp.value
  }
  isConnecting.value = true
  unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.connecting', { port: props.connection.comName })}\n`)

  // 先注册关闭与接收监听器，再等待建连——避免等待期间设备数据丢失或重连后丢失断开同步
  ensureCloseListener()
  attachRecvDataListener()

  try {
    const result = await window.connectApi.startConnect(connection)

    if (result.success) {
      if (isDisposed || generation !== connectGeneration) {
        isConnecting.value = false
        await window.connectApi.stopConnect(connection).catch((error) => {
          console.error(t('comTerminal.connectionClosed'), error)
        })
        return
      }
      currentSessionId.value = String(props.connection.sessionId)
      isConnected.value = true
      isConnecting.value = false
      unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.connectSuccess')}\n`)
      emit('onConnect', props.connection.sessionId)

      notifyLogTimestampToBackend(terminal.showTimestamp.value)
      // 建连成功后同步终端模式与 HEX 接收（连接中切换时后端无 session，updateConnect 会失败，需在此补一次）
      await updateReceiveTerminalMode(terminalMode.value)
      await updateReceiveHexMode(hexDisplayMode.value && !terminalMode.value)

      // 接收监听器已在 startConnect 之前注册（见上），此处不再重复

      unifiedTerminalRef.value?.focusInput()
    } else {
      const err = new Error(result.message || t('comTerminal.connectFailed')) as Error & { code?: string }
      err.code = result.code
      throw err
    }
  } catch (error) {
    if (isDisposed || generation !== connectGeneration) return
    isConnecting.value = false
    // 失败路径清理监听器（注册已提前到 startConnect 之前）
    if (removeDataListener) {
      removeDataListener()
      removeDataListener = null
    }
    const err = error as Error & { code?: string }
    unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.connectFailed')}: ${err.message}\n`)
    ElMessage.error(t('comTerminal.connectFailed'))
    // Linux 串口权限不足：提供一键修复入口（pkexec 写入 udev 规则）
    if (err.code === 'EACCES') {
      offerSerialPermissionFix()
    }
  }
}

// Linux 串口权限不足时，提供一键修复（AppImage 等无安装钩子的包格式依赖此路径）
const offerSerialPermissionFix = async () => {
  try {
    await ElMessageBox.confirm(t('comTerminal.fixPermissionConfirm'), t('comTerminal.fixPermissionTitle'), {
      confirmButtonText: t('comTerminal.fixPermissionBtn'),
      cancelButtonText: t('common.cancel'),
      type: 'warning',
      center: true
    })
  } catch {
    return // 用户取消
  }
  const result = await window.connectApi.fixSerialPermissions()
  if (result.success) {
    ElMessage.success(t('comTerminal.fixPermissionSuccess'))
    unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.fixPermissionSuccess')}\n`)
  } else {
    ElMessage.error(result.message || t('comTerminal.fixPermissionFailed'))
  }
}

const handleClose = async () => {
  preventAutoReconnect.value = true
  cancelPendingConnect()
  terminalCleanup()
  // 清理数据监听器
  if (removeDataListener) {
    removeDataListener()
    removeDataListener = null
  }
  // 移除断开监听器，防止主动断开时触发 onConnectClose 回调
  if (removeMountedCloseListener) {
    removeMountedCloseListener()
    removeMountedCloseListener = null
  }
  unifiedTerminalRef.value?.appendToTerminal(`\n${t('comTerminal.connectionClosed')}\n`)
  try {
    await window.connectApi.stopConnect({
      connectionType: 'com',
      comName: props.connection.comName,
      sessionId: props.connection.sessionId
    })
  } catch (error) {
    console.error(t('comTerminal.connectionClosed'), error)
  }
  isConnected.value = false
  emit('onDisconnect', props.connection.sessionId)
}

const handleSendCommand = async (command: string, originalInput?: string, source?: 'hex' | 'text') => {
  if (!command.trim() || !isConnected.value) return

  // HEX 模式下将实际发送的二进制数据转成 HEX 显示（包含 CRLF 和 CRC 字节）
  let displayCommand: string
  if (hexMode.value) {
    const hexBytes: string[] = []
    for (let i = 0; i < command.length; i++) {
      hexBytes.push(command.charCodeAt(i).toString(16).padStart(2, '0').toUpperCase())
    }
    displayCommand = hexBytes.join(' ')
  } else {
    displayCommand = originalInput || command
  }
  terminal.totalTxSize += command.length
  unifiedTerminalRef.value?.updateTxBytes(command.length)

  // 显示发送内容
  const now = new Date()
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`
  unifiedTerminalRef.value?.appendToTerminal(`\n[${timestamp}] ${sendDisplayText.value} ${displayCommand}\n`)

  try {
    await window.connectApi.sendData({
      conn: {
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      },
      command: command,
      options: { source: source || 'text' }
    })
    // 发送成功后保存当前输入栏内容
    saveComSettings()
  } catch (error) {
    ElMessage.error(t('comTerminal.commandSendFailed'))
    console.error(t('comTerminal.commandSendFailed'), error)
  }
}


const handleCommandSent = (cmdName: string) => emit('commandSent', cmdName)

const refreshGroupsCmds = () => unifiedTerminalRef.value?.refreshGroupsCmds?.()

const reconnect = () => {
  terminal.totalRxSize = 0
  terminal.totalTxSize = 0
  unifiedTerminalRef.value?.resetRxTx()
  if (!isConnected.value && !isConnecting.value) {
    handleConnect()
  }
}

const handleFontChange = (font: string) => {
  terminal.handleFontChange(font)
  saveComSettings()
}

defineExpose({
  refreshGroupsCmds,
  reconnect,
  disconnect: handleClose,
  isConnected: isConnectedValue,
  isConnecting: computed(() => isConnecting.value),
  preventAutoReconnect: () => { preventAutoReconnect.value = true },
  getComName: () => props.connection.comName,
  getRemark: () => remark.value,
  updateRemark,
  setRemark,
  handleFontChange,
  getFontFamily: () => {
    const unifiedFont = unifiedTerminalRef.value?.getFontFamily?.()
    return unifiedFont || terminal.fontFamily.value
  },
  clearTerminal: () => unifiedTerminalRef.value?.clearTerminal?.(),
  setWordWrap: (val: boolean) => unifiedTerminalRef.value?.setWordWrap?.(val),
  setLineNumbers: (val: boolean) => unifiedTerminalRef.value?.setLineNumbers?.(val),
  setLogEditable: (val: boolean) => unifiedTerminalRef.value?.setLogEditable?.(val),
  setTerminalMode,
  getTerminalMode: () => terminalMode.value,
  saveLogFileAs
})

onMounted(async () => {
  isDisposed = false
  preventAutoReconnect.value = false
  await loadBaudRates()
  await loadComSettings()
  await loadTerminalModePreference()
  if (isDisposed) return

  nextTick(() => {
    unifiedTerminalRef.value?.setHexDisplayMode?.(hexDisplayMode.value)
    unifiedTerminalRef.value?.setShowTimestamp?.(terminal.showTimestamp.value)
    unifiedTerminalRef.value?.setAutoNewline?.(autoNewline.value)
    unifiedTerminalRef.value?.setLineEnding?.(lineEnding.value)
    unifiedTerminalRef.value?.setHexMode?.(hexMode.value)
    unifiedTerminalRef.value?.setCrcEnabled?.(crcEnabled.value)
    unifiedTerminalRef.value?.setCrcMethod?.(crcMethod.value)
  })

  ensureCloseListener()

  if (removeMcpTxListener) removeMcpTxListener()
  removeMcpTxListener = window.connectApi.onMcpTx?.((evt) => {
    if (String(evt.sessionId) !== String(props.connection.sessionId)) return
    terminal.totalTxSize += evt.byteLength
    unifiedTerminalRef.value?.updateTxBytes(evt.byteLength)
    unifiedTerminalRef.value?.appendToTerminal(`\n[${evt.timestamp}] [MCP] ${sendDisplayText.value} ${evt.displayCommand}\n`)
  }) ?? null

  // 监听设置更新事件（波特率列表变化时刷新）
  window.addEventListener('settings-updated', handleSettingsUpdated)

  if (props.connection.externalSession) {
    attachExternalSession()
  } else if (props.autoConnect) {
    handleConnect()
  }
})

onUnmounted(() => {
  const shouldStopConnection = isConnected.value || isConnecting.value
  isDisposed = true
  cancelPendingConnect()
  terminalCleanup()
  window.removeEventListener('settings-updated', handleSettingsUpdated)
  if (removeDataListener) {
    removeDataListener()
    removeDataListener = null
  }
  if (removeMountedCloseListener) {
    removeMountedCloseListener()
    removeMountedCloseListener = null
  }
  if (removeMcpTxListener) {
    removeMcpTxListener()
    removeMcpTxListener = null
  }

  if (shouldStopConnection) {
    window.connectApi
      .stopConnect({
        connectionType: 'com',
        comName: props.connection.comName,
        sessionId: props.connection.sessionId
      })
      .catch((err) => {
        console.error(t('comTerminal.connectionClosed'), err)
      })
  }
})
</script>

<style scoped>
.com-terminal {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  background: var(--com-terminal-bg);
  color: var(--com-terminal-color);
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  overflow: hidden;
}

.param-row {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  padding: 8px 8px 8px 0px;
  background-color: var(--com-param-row-bg);
  border-bottom: 1px solid var(--com-param-row-border);
  border-radius: 6px;
  margin: 2px 4px;
}

.param-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.param-label {
  font-size: 12px;
  color: var(--com-param-label);
  white-space: nowrap;
}

.param-select {
  width: 80px;
}

.param-select-baud {
  width: 120px;
}

:deep(.param-row .el-select.param-select .el-select__wrapper) {
  height: 26px !important;
  min-height: 26px !important;
}

:deep(.param-row .el-select.param-select .el-select__caret) {
  line-height: 26px !important;
}

:deep(.param-row .el-select.param-select-baud .el-select__wrapper) {
  height: 26px !important;
  min-height: 26px !important;
}

:deep(.param-row .el-select.param-select-baud .el-select__caret) {
  line-height: 26px !important;
}

:deep(.param-row .el-select.param-select-encoding .el-select__wrapper) {
  height: 26px !important;
  min-height: 26px !important;
}

.param-select-encoding {
  width: 110px;
}

.input-with-unit {
  display: flex;
  align-items: center;
  width: 100%;
}

.input-with-unit .el-input-number {
  flex: 1;
}

.unit-label {
  margin-left: 8px;
  color: var(--com-unit-label);
  font-size: 12px;
  white-space: nowrap;
}

.baud-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.delete-icon {
  font-size: 12px;
  color: var(--com-unit-label);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.2s;
}

.baud-option:hover .delete-icon {
  opacity: 1;
}

.delete-icon:hover {
  color: var(--com-delete-icon-hover);
}

.more-btn {
  margin-left: auto;
  width: 90px !important;
  border-radius: 4px !important;
  transition: all 0.2s ease !important;
}

.more-btn:hover {
  transform: translateY(-1px);
}

/* 下拉框和输入框边框样式 */
:deep(.el-select .el-select__wrapper) {
  border: 1px solid var(--border-input) !important;
  background-color: var(--divider-dark) !important;
  box-shadow: none !important;
}

:deep(.el-select .el-select__wrapper:hover),
:deep(.el-select .el-select__wrapper:focus-within),
:deep(.el-select.is-focused .el-select__wrapper) {
  border-color: var(--focus-border-color) !important;
  box-shadow: 0 0 0 1px var(--focus-border-color) inset !important;
}

:deep(.el-input__wrapper) {
  background-color: var(--divider-dark) !important;
  box-shadow: 0 0 0 1px var(--border-input) inset !important;
}

:deep(.el-input__wrapper:hover),
:deep(.el-input__wrapper:focus-within) {
  box-shadow: 0 0 0 1px var(--focus-border-color) inset !important;
}

:deep(.el-input__inner) {
  color: var(--text-secondary) !important;
}
</style>
