<template>
  <div ref="terminalRoot" class="unified-terminal">

    <!-- 终端输出区域（+ 日志过滤面板） -->
    <div class="output-area" :style="terminalOutputStyle">
      <div class="output-viewport">
        <!-- 日志视图：Monaco 只读 + 自研 ANSI 着色（原行为） -->
        <div v-show="!terminalMode" ref="editorContainer" class="terminal-output" :class="{ 'show-scrollbar': showScrollbar }"></div>

        <!-- 终端模式：xterm 真终端（占据同一输出区） -->
        <XtermTerminal
          v-show="terminalMode"
          ref="xtermRef"
          class="terminal-xterm"
          :font-size="fontSize"
          :font-family="fontFamily"
          :scrollback="xtermScrollback"
          :disabled="!isConnected"
          @data="handleTerminalInput"
          @resize="handleTerminalResize"
        />

        <!-- 滚动按钮（日志视图与终端模式共用） -->
        <div class="scroll-wrapper">
          <el-button icon="ArrowUp" size="mini" circle @click="handleScrollToTop" class="scroll-btn up-btn" />
          <el-button icon="ArrowDown" size="mini" circle @click="handleScrollToBottom" class="scroll-btn down-btn" />
        </div>
        <!-- RX/TX 信息（日志视图与终端模式共用） -->
        <div class="rx-tx-overlay">
          <span class="rx">RX: {{ rxBytes }}</span>
          <span class="tx">TX: {{ txBytes }}</span>
        </div>
      </div>

      <LogFilterPanel
        v-if="showLogFilter"
        v-model:visible="showLogFilter"
        :lines="logLines"
        @locate="locateLine"
      />
    </div>

    <!-- CRLF 右键菜单（仅 COM 连接），复用全局 .context-menu 菜单样式。
         Teleport 到 body，避免被父级 transform 影响 fixed 定位导致偏移 -->
    <Teleport to="body">
      <div
        v-if="crlfMenuVisible"
        ref="crlfMenuRef"
        class="context-menu crlf-menu"
        :style="{ position: 'fixed', top: crlfMenuPos.y + 'px', left: crlfMenuPos.x + 'px', zIndex: 3000 }"
        @click.stop
        @contextmenu.stop.prevent
      >
        <div
          v-for="opt in lineEndingOptions"
          :key="opt.value"
          class="menu-item"
          :class="{ 'is-active': lineEnding === opt.value }"
          @click="selectLineEnding(opt.value)"
        >
          <span class="crlf-menu-check">{{ lineEnding === opt.value ? '✓' : '' }}</span>
          <span>{{ opt.label }}</span>
        </div>
      </div>
    </Teleport>

    <!-- 垂直分隔条 -->
    <div
      v-show="showBottomPanel"
      class="vertical-splitter"
      @mousedown="startVerticalSplit"
    >
      <div class="splitter-handle"></div>
    </div>

    <!-- 底部控件包裹容器（拖拽后不撑开） -->
    <div
      v-show="showBottomPanel"
      class="bottom-controls"
      :class="{ 'is-resized': terminalOutputRatio !== null }"
    >


    <!-- 基础操作按钮 -->
    <TerminalControl
      :is-connected="isConnected"
      :is-connecting="isConnecting"
      :is-auto-scroll="isAutoScroll"
      :is-show-log="isShowLog"
      :is-show-timestamp="showTimestamp"
      :is-show-log-filter="showLogFilter"
      :active-syntax-group-id="activeSyntaxGroupId"
      @on-close="emit('onClose')"
      @on-reconnect="emit('onReconnect')"
      @on-clear-terminal="clearTerminal"
      @on-open-log-folder="emit('onOpenLogFolder')"
      @on-open-log-file="emit('onOpenLogFile')"
      @on-rotate-log="emit('onRotateLog')"
      @on-edit-syntax-rules="emit('onEditSyntaxRules')"
      @on-toggle-log-filter="showLogFilter = !showLogFilter"
      @update:is-auto-scroll="isAutoScroll = $event"
      @update:is-show-log="isShowLog = $event"
      @update:is-show-timestamp="showTimestamp = $event"
      @update:active-syntax-group-id="activeSyntaxGroupId = $event"
    />

    <!-- 插槽：用于放置额外内容（如 Com 的波特率设置） -->
    <slot name="extra" />

    <!-- 命令组及命令 -->
    <div class="preset-commands-row">
      <PresetCommands
        :is-connected="isConnected"
        :connection="connection"
        :hex-mode="hexMode"
        :auto-newline="autoNewline"
        :line-ending="lineEnding"
        :crc-enabled="crcEnabled"
        :crc-method="crcMethod"
        ref="presetCommandsRef"
        @commandSent="handleCommandSent"
        @commandSentContent="(content: string, byteLength?: number) => appendCommandToTerminal(content, byteLength)"
        @openCommandEditor="(connectionType: string) => emit('onOpenCommandEditor', connectionType)"
      />
    </div>

    <!-- 命令输入区域（终端模式下由 xterm 直接接收按键，故整块隐藏；
         上方的命令组按钮与断开/清空等控件保持原样） -->
    <div v-if="!terminalMode" class="terminal-input">
      <!-- 第一行：输入栏 -->
      <div class="input-row">
        <div class="input-controls terminal-switch" v-if="connection?.connectionType === 'com'">
          <el-tooltip
            :content="t('presetCommands.hexCrlfWarning')"
            :disabled="!(hexMode && autoNewline)"
            placement="top"
            effect="dark"
            :show-after="TOOLTIP_SHOW_AFTER"
          >
            <el-switch
              width="50"
              v-model="autoNewline"
              :active-text="lineEnding"
              :inactive-text="lineEnding"
              inline-prompt
              size="small"
              class="terminal-switch-inline"
              :class="{ 'hex-crlf-warning': hexMode && autoNewline }"
              @contextmenu.stop.prevent="onCrlfControlContextMenu"
            />
          </el-tooltip>
          <el-switch
            width="50"
            v-model="hexMode"
            active-text="HEX"
            inactive-text="STR"
            inline-prompt
            size="small"
            class="terminal-switch-inline"
            @change="onManualHexModeToggle"
          />
        </div>
        <div class="input-wrapper" @click="commandInput?.focus()">
          <textarea
            v-model="currentCommand"
            @keydown="handleInputKeydown"
            :placeholder="hexMode ? t('terminal.hexPlaceholder') : (placeholder || t('terminal.inputPrompt'))"
            ref="commandInput"
            class="command-input"
            @input="onInputChange"
            @focus="onInputFocus"
            @blur="onInputBlur"
            rows="1"
            spellcheck="false"
          ></textarea>
          <!-- 历史命令弹窗 -->
          <div v-if="showHistoryPopup && filteredHistory.length > 0" class="history-popup">
            <div
              v-for="(item, index) in filteredHistory"
              :key="index"
              class="history-item"
              :class="{ 'history-item-active': index === historySelectedIndex }"
              @mousedown.prevent="selectHistoryItem(item)"
              @mouseenter="historySelectedIndex = index"
            >
              <span class="history-item-text">{{ item }}</span>
              <el-tooltip :content="t('historySettings.deleteCommand')" placement="top" effect="dark" :show-after="TOOLTIP_SHOW_AFTER" :enterable="false">
                <span class="history-item-delete" @mousedown.prevent.stop="deleteHistoryItem(item)">×</span>
              </el-tooltip>
            </div>
          </div>
        </div>
        <el-button
          v-if="connection?.connectionType === 'ftp' && connection?.ftpMode !== 'server'"
          icon="Upload"
          size="small"
          class="btn-primary upload-btn"
          @click="handleFtpFileUpload"
        >
          {{ t('terminal.upload') }}
        </el-button>
        <el-button
          icon="Promotion"
          size="small"
          class="btn-primary send-btn"
          @click="handleSendCommand"
        >
          {{ t('terminal.send') }}
        </el-button>
      </div>

      <!-- 第二行：CRC 计算栏（仅HEX模式） -->
      <div v-if="hexMode" class="crc-bar">
        <div class="crc-btn-wrapper" ref="crcBtnRef">
          <el-button
            size="small"
            class="btn-primary btn-crc"
            @click="showCrcMenu = !showCrcMenu"
          >
            {{ t('comTerminal.crc') }}
          </el-button>
          <!-- CRC 设置菜单 -->
          <div v-if="showCrcMenu" class="crc-menu" @click.stop>
            <div class="crc-menu-item">
              <span class="crc-menu-label">{{ t('comTerminal.crcEnable') }}</span>
              <el-switch v-model="crcEnabled" size="small" class="terminal-switch" />
            </div>
            <div class="crc-menu-item">
              <span class="crc-menu-label">{{ t('comTerminal.crcMethod') }}</span>
              <el-select v-model="crcMethod" size="small" class="crc-method-select" filterable>
                <el-option
                  v-for="plugin in crcPluginList"
                  :key="plugin.name"
                  :label="plugin.name"
                  :value="plugin.name"
                />
              </el-select>
            </div>
          </div>
        </div>
        <template v-if="crcEnabled">
          <div v-if="crcInputError" class="crc-inline-error">{{ crcInputError }}</div>
          <div v-else-if="!crcInputData" class="crc-inline-empty">{{ t('comTerminal.crcInputEmpty') }}</div>
          <div v-else class="crc-inline-result">
            <span class="crc-inline-label">{{ crcMethodLabel }}</span>
            <span class="crc-inline-value">{{ crcResultDisplay }}</span>
          </div>
        </template>
      </div>
    </div>

    </div> <!-- bottom-controls -->

  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, onMounted, onUnmounted, watch, computed, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import * as monaco from 'monaco-editor'
import PresetCommands from '../commands/PresetCommands.vue'
import TerminalControl from './TerminalControl.vue'
import LogFilterPanel from '../diagnostics/LogFilterPanel.vue'
import { parseAnsiToSegments } from '../../utils/AnsiParser'
import { AnsiDecorationManager } from '../../utils/AnsiDecorationManager'
import { getMonacoTheme } from '../../utils/MonacoTheme'
import { getDefaultTerminalFont } from '../../utils/FontDetector'
import { TOOLTIP_SHOW_AFTER } from '../../utils/constants'
import { calculateTerminalSplitRatio } from '../../utils/TerminalSplitLayout'
import { sendDisplayText, recvDisplayText } from './useTerminalDisplayText'
import { useTerminalPanelLayout } from './useTerminalPanelLayout'
import {
  isValidHex,
  hexToUint8Array,
  hexToSpacedHex,
  uint8ArrayToHex,
  uint8ArrayToBinaryString,
  hexToBinaryString
} from '../diagnostics/hex'
import { migrateCrcMethod, loadCrcPlugins, requestCrcHex } from '../diagnostics/dataCheck'
import { TerminalLogNormalizer, computeXtermScrollback } from '../../../../shared/terminal/TerminalLogNormalizer'
import { TerminalSyntaxHighlighter } from './terminalSyntaxHighlighter'
import XtermTerminal from './XtermTerminal.vue'

const maxClearSizeMB = ref(30)
const xtermScrollback = computed(() => computeXtermScrollback(maxClearSizeMB.value))

const props = withDefaults(defineProps<{
  connection: {
    id: string | number
    connectionType: string
    comName?: string
    host?: string
    port?: number
    name?: string
    sessionId: string | number
    [key: string]: any
  }
  isConnected?: boolean
  isConnecting?: boolean
  initMessage?: string
  placeholder?: string
  sessionIdPrefix?: string
  showBottomPanel?: boolean
  /**
   * 终端模式：true 时输出区切换为 xterm 真终端，命令输入框隐藏，
   * 按键直接上送（支持 Ctrl+C 打断等交互式操作）。
   */
  terminalMode?: boolean
}>(), {
  isConnected: false,
  isConnecting: false,
  initMessage: '', // will be set via t() in script
  placeholder: '', // will be set via t() in script
  sessionIdPrefix: 'terminal',
  showBottomPanel: true,
  terminalMode: false
})

type LineEnding = 'CRLF' | 'CR' | 'LF'

const emit = defineEmits<{
  onClose: []
  onReconnect: []
  onOpenLogFolder: []
  onOpenLogFile: []
  onRotateLog: []
  onSend: [command: string, originalInput?: string, source?: 'hex' | 'text']
  onCommandSent: [cmdName: string]
  onDataReceived: [data: string]
  'update:isConnected': [value: boolean]
  onOpenCommandEditor: [connectionType: string]
  onEditSyntaxRules: []
  onFileUpload: [filePath: string, fileName: string]
  lineEndingChange: [value: LineEnding]
  onTerminalInput: [payload: string]
  onTerminalResize: [rows: number, cols: number, reason?: string]
}>()

const currentCommand = ref('')
const rxBytes = ref('0 B')
const txBytes = ref('0 B')
const commandInput = ref<HTMLTextAreaElement | null>(null)

const isConnected = ref(props.isConnected)
const isConnecting = ref(props.isConnecting)
const isAutoScroll = ref(true)
const isShowLog = ref(true)
const showScrollbar = ref(false)
const activeSyntaxGroupId = ref<number | undefined>(undefined)
const showLogFilter = ref(false)
// 缓存日志行（lineNumber → 内容），用于过滤面板
// lineNumber 为 Monaco model 行号，可直接用于定位
const logLines = shallowRef<{ lineNumber: number; text: string }[]>([])

// 日志过滤面板定位并选中指定行（Monaco model 行号）
const locateLine = (lineNumber: number) => {
  if (!editor || !editorModel) return
  const maxCol = editorModel.getLineMaxColumn(lineNumber)
  // 选中整行文本，便于复制/查看
  const sel = new monaco.Selection(lineNumber, 1, lineNumber, maxCol)
  editor.setSelection(sel)
  editor.revealLineInCenter(lineNumber)
  editor.focus()
  // 高亮目标行（临时装饰）
  filterHighlightDeco = editor.deltaDecorations(filterHighlightDeco, [
    {
      range: new monaco.Range(lineNumber, 1, lineNumber, maxCol),
      options: { className: 'log-filter-highlight', isWholeLine: true }
    }
  ])
  // 自动滚动到底部按钮场景：定位后取消自动滚动
  isInternalChange = true
  isAutoScroll.value = false
}

// 语法高亮调试日志辅助函数
const syntaxLog = (message: string, ...args: unknown[]): void => {
  const sessionId = props.connection?.sessionId || 'unknown'
  const prefix = `[SyntaxHighlight][${sessionId}][${syntaxInstanceId}]`
  const logLine = `${prefix} ${message}`
  const meta = args.length > 0 ? { args } : undefined
  console.log(logLine, ...args)
  // 写入应用日志文件（通过 winston）
  window.logApi.info(logLine, meta).catch(() => {})
}

// 为每个连接生成唯一标识键，用于持久化语法高亮组选择
// 使用稳定不变的标识：COM用端口路径，Telnet等用原始连接ID（数据库中的id）
const connectionKey = computed(() => {
  if (props.connection.connectionType === 'com') {
    return `com:${props.connection.comName || props.connection.sessionId}`
  }
  // Telnet/SSH/FTP: tab.id 格式为 `${conn.id}-${sessionId}`，取原始连接ID
  const connId = typeof props.connection.id === 'string'
    ? parseInt((props.connection.id as string).split('-')[0], 10)
    : props.connection.id
  return `${props.connection.connectionType}:${connId}`
})
const terminalRoot = ref<HTMLElement | null>(null)
const editorContainer = ref<HTMLElement | null>(null)
const { terminalOutputRatio } = useTerminalPanelLayout() // null 表示该终端首次打开时自动填充
const isSplitting = ref(false)


const terminalOutputStyle = computed(() => {
  if (!props.showBottomPanel) {
    return { height: 'auto', flex: '1 1 auto' }
  }
  if (terminalOutputRatio.value !== null) {
    return { height: `${terminalOutputRatio.value * 100}%`, flex: '0 0 auto' }
  }
  return { flex: '1 1 auto' }
})
const autoNewline = ref(true) // 是否自动添加回车换行
const lineEnding = ref<LineEnding>('CRLF') // 自动换行样式：CRLF / CR / LF

// 把换行符样式映射为实际字符
const lineEndingToChars = (type: LineEnding): string => {
  switch (type) {
    case 'CR': return '\r'
    case 'LF': return '\n'
    case 'CRLF':
    default: return '\r\n'
  }
}

// 把换行符样式映射为参与 CRC 计算的字节
const lineEndingToBytes = (type: LineEnding): number[] => {
  switch (type) {
    case 'CR': return [0x0d]
    case 'LF': return [0x0a]
    case 'CRLF':
    default: return [0x0d, 0x0a]
  }
}

// ── CRLF 右键菜单（仅 COM 连接） ──
const crlfMenuVisible = ref(false)
const crlfMenuRef = ref<HTMLElement | null>(null)
const crlfMenuPos = ref<{ x: number; y: number }>({ x: 0, y: 0 })

const lineEndingOptions = computed<{ value: LineEnding; label: string }[]>(() => [
  { value: 'CRLF', label: 'CRLF (\\r\\n)' },
  { value: 'CR', label: 'CR (\\r)' },
  { value: 'LF', label: 'LF (\\n)' }
])

const closeCrlfMenu = () => {
  crlfMenuVisible.value = false
}

const onCrlfControlContextMenu = (e: MouseEvent) => {
  // 直接右键 CRLF 开关时弹出菜单（开关在输入区，不在 Monaco 内，需单独处理）
  showCrlfMenu(e.clientX, e.clientY)
}

const showCrlfMenu = (x: number, y: number) => {
  // 仅 COM 连接提供自定义 CRLF 右键菜单；其余连接交给 Monaco 原生菜单
  if (props.connection.connectionType !== 'com') return
  const margin = 4
  // 先贴近光标放置，渲染后按真实尺寸夹紧到视口内，避免贴边时溢出
  crlfMenuPos.value = { x: x + margin, y: y + margin }
  crlfMenuVisible.value = true
  nextTick(() => {
    const menuEl = crlfMenuRef.value as HTMLElement | null
    if (!menuEl) return
    const rect = menuEl.getBoundingClientRect()
    let nx = crlfMenuPos.value.x
    let ny = crlfMenuPos.value.y
    if (nx + rect.width > window.innerWidth - margin) nx = window.innerWidth - rect.width - margin
    if (ny + rect.height > window.innerHeight - margin) ny = window.innerHeight - rect.height - margin
    crlfMenuPos.value = { x: Math.max(margin, nx), y: Math.max(margin, ny) }
  })
}

const selectLineEnding = (val: LineEnding) => {
  lineEnding.value = val
  closeCrlfMenu()
  emit('lineEndingChange', val)
}

const onCrlfDocClick = (e: MouseEvent) => {
  if (!crlfMenuVisible.value) return
  if (crlfMenuRef.value && !crlfMenuRef.value.contains(e.target as Node)) {
    closeCrlfMenu()
  }
}
const onCrlfDocContextMenu = () => {
  if (crlfMenuVisible.value) closeCrlfMenu()
}
const onCrlfDocKeyDown = (e: KeyboardEvent) => {
  if (crlfMenuVisible.value && e.key === 'Escape') closeCrlfMenu()
}
const hexMode = ref(false) // 是否为HEX发送模式
const hexDisplayMode = ref(false) // 是否为HEX显示模式（接收端）
const showTimestamp = ref(true) // 是否显示时间戳
const fontSize = ref(14) // 终端字体大小
const fontFamily = ref(getDefaultTerminalFont()) // 终端字体系列（平台感知默认值）
const MIN_FONT_SIZE = 8
const MAX_FONT_SIZE = 30

const { t } = useI18n()

// CRC 计算相关（使用 dataCheckApi 动态加载 100+ 种算法）
const showCrcMenu = ref(false)
const crcEnabled = ref(true)
const crcMethod = ref<string>('CRC-16/MODBUS')
const crcBtnRef = ref<HTMLElement | null>(null)
const crcPluginList = ref<{ name: string; type: string }[]>([])
const crcResultDisplay = ref('-')
const crcResultBytes = ref<Uint8Array | null>(null)

const crcMethodLabel = computed(() => crcMethod.value)

// 点击外部关闭CRC菜单
const handleClickOutsideCrc = (e: MouseEvent) => {
  if (crcBtnRef.value && !crcBtnRef.value.contains(e.target as Node)) {
    showCrcMenu.value = false
  }
}

// 计算CRC的输入数据（根据HEX/STR模式解析，CRLF也计入原始数据）
const crcInputData = computed((): Uint8Array | null => {
  const cmd = currentCommand.value.trim()
  if (!cmd) return null

  try {
    let bytes: Uint8Array
    if (hexMode.value) {
      // HEX模式：解析HEX字符串
      if (!isValidHex(cmd)) {
        return null
      }
      bytes = hexToUint8Array(cmd)
    } else {
      // STR模式
      const encoder = new TextEncoder()
      bytes = encoder.encode(cmd)
    }
    // 如果开启了自动换行，把换行符也作为原始数据参与CRC计算
    if (autoNewline.value) {
      const nl = lineEndingToBytes(lineEnding.value)
      const combined = new Uint8Array(bytes.length + nl.length)
      combined.set(bytes, 0)
      combined.set(nl, bytes.length)
      bytes = combined
    }
    return bytes
  } catch {
    return null
  }
})

// CRC输入错误信息
const crcInputError = computed((): string | null => {
  const cmd = currentCommand.value.trim()
  if (!cmd) return null
  if (hexMode.value) {
    const cleaned = cmd.replace(/[\s\n\r]+/g, '')
    if (!/^[0-9A-Fa-f]*$/.test(cleaned)) {
      return t('comTerminal.crcInvalidHex')
    }
    if (cleaned.length % 2 !== 0) {
      return t('comTerminal.crcInvalidHex')
    }
  }
  return null
})

// 异步 CRC 更新（通过 IPC 调用主进程 DataCheckEngine）
let _crcUpdateSeq = 0
async function updateCrc(): Promise<void> {
  const seq = ++_crcUpdateSeq
  const data = crcInputData.value
  if (!data || !crcEnabled.value || !crcMethod.value) {
    crcResultDisplay.value = '-'
    crcResultBytes.value = null
    return
  }
  try {
    const hexInput = uint8ArrayToHex(data)
    const hex = await requestCrcHex(crcMethod.value, hexInput)
    if (seq !== _crcUpdateSeq) return // 丢弃过期结果
    if (hex === null) throw new Error('CRC 计算失败') // 触发下方 ERR 展示
    crcResultBytes.value = hexToUint8Array(hex)
    crcResultDisplay.value = hexToSpacedHex(hex)
  } catch {
    if (seq !== _crcUpdateSeq) return
    crcResultDisplay.value = 'ERR'
    crcResultBytes.value = null
  }
}

// 监听输入数据 / 算法 / 启用状态变化
watch([crcInputData, crcMethod, crcEnabled], () => {
  updateCrc()
})

// 获取 CRC 的原始二进制字节（用于附加到发送数据，大端序）
const getCrcBytesBinary = (): string | null => {
  const bytes = crcResultBytes.value
  if (!bytes || bytes.length === 0) return null
  return uint8ArrayToBinaryString(bytes)
}

// 命令历史相关
const commandHistory = ref<string[]>([])
const showHistoryPopup = ref(false)
const historySelectedIndex = ref(-1)
// 导航时的过滤基准：在首次按上键时快照用户已输入的文本，之后每步都会把输入框替换成
// 历史命令，若不固定基准，过滤条件会跟着选中项变化，弹窗列表会不断收缩导致无法选择。
// 必须是 ref：filteredHistory 是 computed，普通 let 不会被追踪，改变时不会重新求值。
const historyFilterInput = ref('')
// 上下键导航历史时保存的原始输入草稿，ArrowDown 回到最新时恢复。纯暂存值，无需响应式
let historyDraft = ''
// 是否处于上下键导航历史的状态。这是导航的唯一判定依据：
// - 鼠标悬停只会改变 historySelectedIndex（高亮项），不能据此判断导航状态，
//   否则鼠标划过弹窗后再按上键，会漏掉草稿/过滤基准/导航标记的初始化，
//   输入框却被换成历史命令，导致后续所有编辑都作用在错误的内容上；
// - 同理 filteredHistory 也不能再用 historySelectedIndex >= 0 判断，
//   否则鼠标悬停会把过滤基准切成空串，列表突然变成全量历史。
// 必须是 ref：理由同 historyFilterInput。
const isHistoryNavigating = ref(false)
let showCommandHistory = true // 是否显示历史命令弹窗
let editor: monaco.editor.IStandaloneCodeEditor | null = null
let editorModel: monaco.editor.ITextModel | null = null
let themeObserver: MutationObserver | null = null
let syntaxDecorationIds: string[] = []
let enableSyntaxHighlight = true
let syntaxRuleGroups: SyntaxRuleGroup[] = []
let lastSyntaxTextLength = 0 // 上次语法高亮扫描时的文本长度，用于增量匹配
let filterHighlightDeco: string[] = [] // 过滤定位行高亮装饰
// ANSI 颜色装饰器管理器
const ansiDecorationMgr = new AnsiDecorationManager()
let totalRecvSize = 0
let totalTxSize = 0
let isInternalChange = false // 标记是否由内部触发的 isAutoScroll 变化
let autoScrollToast = true // 固定滚屏时弹出提示（默认开启）
let autoScrollOnFocus = true // 获得焦点时固定滚屏（默认开启）
let autoScrollAfterSend = true // 发送命令后停止滚屏（默认开启）
let autoScrollOnWheel = true // 鼠标滚动决策固定（默认开启）
let clearInputAfterSend = false // 发送命令后自动清空输入栏
let toastDebounceTimer: ReturnType<typeof setTimeout> | null = null

const presetCommandsRef = ref<InstanceType<typeof PresetCommands>>()

watch(() => props.isConnected, (val) => {
  isConnected.value = val
})

watch(() => props.isConnecting, (val) => {
  isConnecting.value = val
})

// 监听自动滚动开关的变化
watch(isAutoScroll, (newVal) => {
  if (newVal && !isInternalChange) {
    // 用户打开自动滚动，执行滚动到底部
    scrollToEnd()
  }
  // 如果不是内部触发且 autoScrollToast 开启，且新值为 false，则弹出提示
  if (!isInternalChange && autoScrollToast && !newVal) {
    // 使用防抖避免短时间内多次触发
    if (toastDebounceTimer) {
      clearTimeout(toastDebounceTimer)
    }
    toastDebounceTimer = setTimeout(() => {
      window.dispatchEvent(new CustomEvent('auto-scroll-toast', {
        detail: { connectionName: props.connection.name || '' }
      }))
    }, 300)
  }
  // 如果是由按钮点击触发的变化，重置标记
  if (isInternalChange) {
    isInternalChange = false
  }
})

const initEditor = async () => {
  if (!editorContainer.value) return

  const uniqueUri = monaco.Uri.parse(`${props.sessionIdPrefix}:///output-${props.connection.sessionId}.txt`)
  editorModel = monaco.editor.createModel(
    `${props.initMessage || t('terminal.waitingConnection')}\n`,
    'plaintext',
    uniqueUri
  )

  editor = monaco.editor.create(editorContainer.value, {
    model: editorModel,
    readOnly: true,
    contextmenu: true,
    lineNumbers: 'on',
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    theme: getMonacoTheme(),
    automaticLayout: true,
    hover: { enabled: false },
    occurrencesHighlight: 'off',
    selectionHighlight: false,
    codeLens: false,
    links: false,
    wordWrap: 'off',
    wrappingStrategy: 'simple',
    fontSize: fontSize.value,
    fontFamily: fontFamily.value
  })

  // 创建语法高亮装饰器集合
  syntaxDecorationIds = []

  editor.layout()
  editor.updateOptions({ readOnly: true })

  const domNode = editor.getDomNode()

  // 鼠标悬浮时显示滚动条
  if (domNode) {
    domNode.addEventListener('mouseenter', () => { showScrollbar.value = true })
    domNode.addEventListener('mouseleave', () => { showScrollbar.value = false })
  }

  editor.onMouseDown(() => {
    if (autoScrollOnFocus) {
      isAutoScroll.value = false
    }
  })

  // 自定义复制：将 \0（null 字符）替换为可见字符 ␀，避免系统剪贴板截断
  const customCopy = () => {
    const selection = editor?.getSelection()
    if (!selection || selection.isEmpty() || !editorModel) return
    const text = editorModel.getValueInRange(selection)
    if (text && /\x00/.test(text)) {
      const sanitized = text.replace(/\x00/g, '␀')
      navigator.clipboard.writeText(sanitized).catch((err) => {
        console.error('clipboard write failed:', err)
      })
      return true // 表示已处理
    }
    return false // 没有 \0，走默认复制
  }

  // 检查焦点是否在 Find Widget 中
  const isFocusInFindWidget = () => {
    if (!editor) return false
    const editorDomNode = editor.getDomNode()
    if (!editorDomNode) return false
    const activeElement = document.activeElement
    // 检查焦点是否在 Find Widget 的输入框中
    const findWidget = editorDomNode.querySelector('.find-widget')
    return findWidget && findWidget.contains(activeElement)
  }

  // 拦截 Ctrl+C / Cmd+C 键盘事件
  editor.onKeyDown((e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.keyCode === monaco.KeyCode.KeyC) {
      // 如果焦点在 Find Widget 中，不拦截，让 Monaco 默认处理
      if (isFocusInFindWidget()) {
        return
      }
      if (customCopy()) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
  })

  // 添加右键菜单的 Copy 选项（不绑定快捷键，避免与 Find Widget 冲突）
  editor.addAction({
    id: 'editor.action.clipboardCopyWithNullReplacement',
    label: 'Copy',
    // 不绑定快捷键，避免拦截 Find Widget 的 Ctrl+C
    keybindings: [],
    precondition: undefined,
    run: () => {
      if (!customCopy()) {
        // 没有 \0 字符时，走 Monaco 默认复制逻辑
        editor?.focus()
        document.execCommand('copy')
      }
    }
  })

  // 拦截 DOM 级别的 copy 事件作为兜底（右键菜单、Edit 菜单等场景）
  if (domNode) {
    domNode.addEventListener('copy', (e: ClipboardEvent) => {
      const selection = editor?.getSelection()
      if (!selection || selection.isEmpty() || !editorModel) return
      const text = editorModel.getValueInRange(selection)
      if (text && /\x00/.test(text)) {
        e.preventDefault()
        const sanitized = text.replace(/\x00/g, '␀')
        e.clipboardData?.setData('text/plain', sanitized)
      }
    })
  }

  // 监听滚动位置变化（用于检测是否滚动到底部）
  editor.onDidScrollChange(() => {
    if (!autoScrollOnWheel || !editor) return
    const scrollTop = editor.getScrollTop()
    const scrollHeight = editor.getScrollHeight()
    const clientHeight = editor.getLayoutInfo().height
    // 判断是否滚动到底部（容差 5px）
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 5
    if (isAtBottom) {
      // 滚动到底部，启用自动滚动
      isAutoScroll.value = true
    }
  })

  // 绑定 ANSI 装饰器管理器
  ansiDecorationMgr.bind(editor, editorModel)

  // 在 editor 上监听滚轮事件（用于 Ctrl+滚轮缩放 和 鼠标滚动决策固定）
  if (domNode) {
    domNode.addEventListener('wheel', (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault()
        const delta = e.deltaY > 0 ? -1 : 1
        const newSize = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, fontSize.value + delta))
        if (newSize !== fontSize.value) {
          fontSize.value = newSize
          editor?.updateOptions({ fontSize: newSize })
        }
      } else if (autoScrollOnWheel && e.deltaY < 0) {
        // 向上滚动：停用自动滚动
        isAutoScroll.value = false
      }
    }, { passive: false })
  }
}

// 创建一个字符串的拷贝, 避免切片引用历史版本的完整字符串, 造成内存泄漏
const getLineContentNoShadow = (n) => Array.from(editorModel?.getLineContent(n) ?? '').join('')

// 全量重建日志行缓存（供过滤面板打开时兜底，确保包含初始行等未增量同步内容）
const rebuildLogLines = () => {
  if (!editorModel) return
  const count = editorModel.getLineCount()
  const arr: { lineNumber: number; text: string }[] = []
  for (let n = 1; n <= count; n++) {
    arr.push({ lineNumber: n, text: getLineContentNoShadow(n) })
  }
  logLines.value = arr
}

// 增量同步日志行缓存（供过滤面板使用），从 prevLineCount 行开始重新读取
const syncLogLines = (prevLineCount: number) => {
  // 面板关闭时不维护缓存，避免后台数据流触发每帧 O(n) 拷贝/查找/响应式更新
  if (!showLogFilter.value) return
  if (!editorModel) return
  const newLineCount = editorModel.getLineCount()
  const arr = [...logLines.value]
  if (newLineCount === prevLineCount) {
    // 仅在末行追加，更新末行内容
    const idx = arr.findIndex((l) => l.lineNumber === prevLineCount)
    const content = getLineContentNoShadow(prevLineCount)
    if (idx >= 0) {
      arr[idx] = { lineNumber: prevLineCount, text: content }
    } else {
      arr.push({ lineNumber: prevLineCount, text: content })
    }
  } else {
    // 新增了 newLineCount - prevLineCount 行
    const idx = arr.findIndex((l) => l.lineNumber === prevLineCount)
    if (idx >= 0) arr.splice(idx, 1)
    for (let n = prevLineCount; n <= newLineCount; n++) {
      arr.push({ lineNumber: n, text: getLineContentNoShadow(n) })
    }
  }
  logLines.value = arr
}

// 打开过滤面板时，若缓存行数与 model 不符则全量重建兜底
watch(showLogFilter, (val) => {
  if (val && editorModel && logLines.value.length !== editorModel.getLineCount()) {
    rebuildLogLines()
  }
})

const appendToTerminal = (content: string) => {
  if (!editorModel) return

  // 如果不显示日志，直接返回
  if (!isShowLog.value) return

  // 解析 ANSI SGR 序列：得到纯文本 + 样式段信息
  const { cleanText, segments } = parseAnsiToSegments(content)

  const prevLineCount = editorModel.getLineCount()
  const lastLine = prevLineCount
  let lastCol = 1
  if (lastLine > 0) {
    const lineContent = editorModel.getLineContent(lastLine)
    lastCol = (lineContent ? lineContent.length : 0) + 1
  }

  const insertOffset = editorModel.getOffsetAt({ lineNumber: lastLine, column: lastCol })

  try {
    editorModel.pushEditOperations(
      [],
      [
        {
          range: new monaco.Range(lastLine, lastCol, lastLine, lastCol),
          text: cleanText,
          forceMoveMarkers: false
        }
      ],
      () => null
    )
  } catch (err) {
    console.error('appendToTerminal error:', err)
    return
  }

  // 增量同步日志行缓存（供过滤面板）
  syncLogLines(prevLineCount)

  // 应用 ANSI 颜色装饰器（新增文本部分）
  ansiDecorationMgr.apply(segments, insertOffset, cleanText)

  if (isAutoScroll.value) {
    scrollToEnd()
  }

  totalRecvSize += cleanText.length
  rxBytes.value = formatBytes(totalRecvSize)
  if (totalRecvSize > getMaxClearSize()) {
    clearTerminal()
    window.dispatchEvent(new CustomEvent('terminal-text-cleared', { detail: { connectionName: props.connection.name } }))
  }

  // 增量语法高亮（只扫描新增文本，成本极低）
  applySyntaxWithClasses()
}

// 将关键词模式转为正则（支持逗号分隔的多个关键词），结果会被缓存
const buildRegexFromRule = (rule: SyntaxSubRule): RegExp | null => {
  const cacheKey = `${rule.matchType}|${rule.pattern}|${rule.caseSensitive}`
  const cached = regexCache.get(cacheKey)
  if (cached !== undefined) return cached

  try {
    let regex: RegExp | null = null
    if (rule.matchType === 'keyword') {
      const keywords = rule.pattern.split(',').map(k => k.trim()).filter(k => k)
      if (keywords.length === 0) return null
      const escaped = keywords.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      regex = new RegExp(escaped.join('|'), rule.caseSensitive ? 'g' : 'gi')
    } else {
      if (!rule.pattern) return null
      // 检测退化正则：以 | 开头/结尾、连续 ||，会导致空匹配死循环
      const trimmed = rule.pattern.trim()
      if (/^\||\|$/.test(trimmed) || /\|\|/.test(trimmed)) {
        regexCache.set(cacheKey, null)
        return null
      }
      regex = new RegExp(rule.pattern, rule.caseSensitive ? 'g' : 'gi')
    }
    if (regex) {
      regexCache.set(cacheKey, regex)
    }
    return regex
  } catch {
    return null
  }
}

let syntaxClassCounter = 0
const syntaxClassMap = new Map<string, string>()
// 正则缓存，避免每次重建 RegExp 对象
const regexCache = new Map<string, RegExp | null>()
// 每个实例的唯一标识，避免多选项卡之间的样式冲突
const syntaxInstanceId = `syntax-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const terminalSyntaxHighlighter = new TerminalSyntaxHighlighter()

/** 将当前选中的语法高亮规则组同步到终端模式流式着色器 */
const syncTerminalSyntaxRules = (): void => {
  if (!enableSyntaxHighlight || activeSyntaxGroupId.value === undefined) {
    terminalSyntaxHighlighter.setRules([])
    return
  }
  const activeGroup = syntaxRuleGroups.find((g) => g.id === activeSyntaxGroupId.value)
  terminalSyntaxHighlighter.setRules(activeGroup?.subRules ?? [])
}

const applySyntaxWithClasses = () => {
  syncTerminalSyntaxRules()
  if (!editor || !editorModel) return

  if (!enableSyntaxHighlight || !syntaxRuleGroups || syntaxRuleGroups.length === 0) {
    syntaxDecorationIds = editor.deltaDecorations(syntaxDecorationIds, [])
    lastSyntaxTextLength = 0
    return
  }

  const fullLen = editorModel.getValueLength()

  // activeSyntaxGroupId === undefined 表示"清除选择"，不应用任何高亮
  if (activeSyntaxGroupId.value === undefined) {
    syntaxDecorationIds = editor.deltaDecorations(syntaxDecorationIds, [])
    lastSyntaxTextLength = 0
    // 同时清理注入的 CSS 样式和 class 缓存，确保彻底移除高亮
    const oldStyles = document.querySelectorAll(`style[data-syntax-instance="${syntaxInstanceId}"]`)
    oldStyles.forEach(s => s.remove())
    syntaxClassMap.clear()
    return
  }

  const groupsToApply = syntaxRuleGroups.filter(g => g.id === activeSyntaxGroupId.value)

  // 全量重建时（lastSyntaxTextLength === 0），清理旧 CSS、classMap、regex 缓存和旧装饰器
  if (lastSyntaxTextLength === 0) {
    const oldStyles = document.querySelectorAll(`style[data-syntax-instance="${syntaxInstanceId}"]`)
    oldStyles.forEach(s => s.remove())
    syntaxClassMap.clear()
    regexCache.clear()
    // 移除所有旧装饰器
    syntaxDecorationIds = editor.deltaDecorations(syntaxDecorationIds, [])
  }

  // 增量匹配：只扫描新增文本区域
  // 向前扩展一行（到上一行行首），避免切断跨行匹配
  let scanStartLineStart = 0
  if (lastSyntaxTextLength > 0) {
    const lastPos = editorModel.getPositionAt(lastSyntaxTextLength)
    // 从 lastSyntaxTextLength 往前找到行首
    const lineStartOffset = editorModel.getOffsetAt({ lineNumber: lastPos.lineNumber, column: 1 })
    // 再往前扩展一行（如果有上一行的话）
    if (lastPos.lineNumber > 1) {
      scanStartLineStart = editorModel.getOffsetAt({ lineNumber: lastPos.lineNumber - 1, column: 1 })
    } else {
      scanStartLineStart = lineStartOffset
    }
  }

  const totalLines = editorModel.getLineCount()
  const newText = editorModel.getValueInRange({
    startLineNumber: editorModel.getPositionAt(scanStartLineStart).lineNumber,
    startColumn: 1,
    endLineNumber: totalLines,
    endColumn: editorModel.getLineMaxColumn(totalLines)
  })
  const newTextOffset = scanStartLineStart

  const newDecorations: monaco.editor.IModelDeltaDecoration[] = []

  // 不再清除旧样式，只追加新样式（避免旧装饰器引用的 class 丢失 CSS）
  let styleContent = ''

  for (const group of groupsToApply) {
    if (!group.subRules) continue
    for (const rule of group.subRules) {
      const regex = buildRegexFromRule(rule)
      if (!regex) continue

      const styleKey = `${rule.foreground}|${rule.background}|${rule.bold}|${rule.italic}|${rule.underline}`
      let className = syntaxClassMap.get(styleKey)
      if (!className) {
        className = `syntax-hl-${syntaxClassCounter++}`
        syntaxClassMap.set(styleKey, className)

        const cssParts: string[] = []
        if (rule.foreground) cssParts.push(`color: ${rule.foreground} !important`)
        if (rule.background) cssParts.push(`background-color: ${rule.background} !important`)
        if (rule.bold) cssParts.push('font-weight: bold !important')
        if (rule.italic) cssParts.push('font-style: italic !important')
        if (rule.underline) cssParts.push('text-decoration: underline !important')

        if (cssParts.length > 0) {
          styleContent += `.${className} { ${cssParts.join('; ')} }\n`
        }
      }

      // 只扫描新增文本区域
      regex.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = regex.exec(newText)) !== null) {
        const matchStr = match[0]
        // 空匹配保护：退化正则的每个位置都可能产生空匹配，跳过并前进
        if (!matchStr) {
          regex.lastIndex++
          if (regex.lastIndex > newText.length) break
          continue
        }
        const globalIndex = newTextOffset + match.index
        const startPos = editorModel.getPositionAt(globalIndex)
        const endPos = editorModel.getPositionAt(globalIndex + matchStr.length)

        newDecorations.push({
          range: new monaco.Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column),
          options: { inlineClassName: className }
        })
      }
    }
  }

  // Inject CSS
  if (styleContent) {
    const styleEl = document.createElement('style')
    styleEl.setAttribute('data-syntax-instance', syntaxInstanceId)
    styleEl.textContent = styleContent
    document.head.appendChild(styleEl)
  }

  // 增量更新：传入空数组不移除旧装饰器，只追加新的
  // 返回的新 IDs 追加到 tracked IDs 中
  const newIds = editor.deltaDecorations([], newDecorations)
  syntaxDecorationIds.push(...newIds)
  lastSyntaxTextLength = fullLen
}

const scrollToEnd = () => {
  if (!editorModel) return
  const newLastLine = editorModel.getLineCount()
  editor?.revealLine(newLastLine)
}

const scrollToStart = () => {
  editor?.revealLine(1)
}

// 点击滚动到底部按钮：滚动到底部，并开启自动滚动（取消屏幕固定）
const handleScrollToBottom = () => {
  if (terminalMode.value) {
    xtermRef.value?.scrollToBottom?.()
    xtermRef.value?.focus?.()
  } else {
    scrollToEnd()
  }
  isInternalChange = true
  isAutoScroll.value = true
}

// 点击滚动到顶部按钮：滚动到顶部，然后取消自动滚动
const handleScrollToTop = () => {
  if (terminalMode.value) {
    xtermRef.value?.scrollToTop?.()
  } else {
    scrollToStart()
  }
  isInternalChange = true
  isAutoScroll.value = false
}

const clearTerminal = () => {
  // 清屏同步清理 xterm 与日志视图两端缓存，避免切回另一视图时残留旧日志
  clearTerminalSyncTimer()
  terminalLogNormalizer.reset()
  terminalSyntaxHighlighter.reset()
  hasXtermContent = false
  xtermRef.value?.clear?.()
  if (editorModel) {
    editorModel.setValue('')
  }
  totalRecvSize = 0
  rxBytes.value = '0 B'
  lastSyntaxTextLength = 0
  logLines.value = []
  if (editor) {
    syntaxDecorationIds = editor.deltaDecorations(syntaxDecorationIds, [])
    // 清理过滤定位高亮
    filterHighlightDeco = editor.deltaDecorations(filterHighlightDeco, [])
  }
  // 清理 ANSI 装饰器和样式
  ansiDecorationMgr.reset()
}

const handleCommandSent = (cmdName: string) => emit('onCommandSent', cmdName)

// FTP 文件上传
const handleFtpFileUpload = async () => {
  // 使用主进程 dialog 获取文件路径（contextIsolation 下 file.path 为空）
  try {
    const result = await window.dialogApi.openFileDialog({
      title: '选择要上传的文件',
      properties: ['openFile']
    })
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return

    const filePath = result.filePaths[0]
    // 从路径中提取文件名
    const fileName = filePath.replace(/\\/g, '/').split('/').pop() || filePath
    emit('onFileUpload', filePath, fileName)
  } catch (err) {
    console.error('Failed to open file dialog:', err)
  }
}

const handleSendCommand = () => {
  const cmd = currentCommand.value
  if (!cmd.trim()) return

  let sendData: string = cmd
  const originalInput = cmd // 保存原始输入

  // 处理HEX模式
  if (hexMode.value) {
    const parsed = parseHexString(cmd)
    if (parsed === null) {
      return // 无效的HEX格式
    }
    sendData = parsed

    // 先附加回车换行（CRLF属于原始数据的一部分）
    if (autoNewline.value) {
      sendData = sendData + lineEndingToChars(lineEnding.value)
    }

    // 附加CRC（如果启用，CRC计算的数据已包含CRLF）
    if (crcEnabled.value && crcInputData.value) {
      const crcBytes = getCrcBytesBinary()
      if (crcBytes) {
        sendData = sendData + crcBytes
      }
    }
  } else {
    // 处理回车换行
    if (autoNewline.value) {
      sendData = sendData + lineEndingToChars(lineEnding.value)
    }
  }

  // 保存命令到历史记录
  addToHistory(originalInput)

  // 传递原始输入用于显示（在HEX模式下需要显示原始HEX字符串）；source 供后端区分 HEX 载荷与文本
  emit('onSend', sendData, originalInput, hexMode.value ? 'hex' : 'text')
  closeHistoryPopup()

  // 发送后清空输入栏
  if (clearInputAfterSend) {
    currentCommand.value = ''
  }

  // 发送命令后停止滚屏
  if (autoScrollAfterSend) {
    isInternalChange = true
    isAutoScroll.value = false
  }
}

// 命令历史相关方法
const filteredHistory = computed(() => {
  // 仅键盘导航时用 historyFilterInput 作为过滤基准，避免选中项改变输入后过滤结果变化；
  // 其余情况（含鼠标悬停高亮）都以当前输入为基准，保证列表稳定不跳动。
  // 注意：导航中 currentCommand 已被替换成历史命令本身，不能再拿它当过滤条件，
  // 否则过滤输入会变成 "netstat -at" 这类前缀不匹配的组合，导致后续输入匹配不到任何历史。
  const input = (isHistoryNavigating.value ? historyFilterInput.value : currentCommand.value).trim().toLowerCase()
  if (!input) return commandHistory.value
  return commandHistory.value.filter(cmd => cmd.toLowerCase().includes(input))
})

const loadHistory = async () => {
  try {
    const history = await window.storageApi.getCommandHistory(props.connection.connectionType)
    commandHistory.value = history || []
    // 加载显示历史命令的设置
    const settings = await window.storageApi.getSettings()
    showCommandHistory = settings?.showCommandHistory !== false
  } catch (error) {
    console.error('Failed to load command history:', error)
  }
}

const addToHistory = async (command: string) => {
  if (!command.trim()) return
  try {
    await window.storageApi.addCommandHistory(props.connection.connectionType, command)
    // 更新本地列表
    commandHistory.value = commandHistory.value.filter(c => c !== command)
    commandHistory.value.unshift(command)
    // 从设置获取最大数量限制
    const settings = await window.storageApi.getSettings()
    const maxCount = settings?.commandHistoryMaxCount || 10
    if (commandHistory.value.length > maxCount) {
      commandHistory.value = commandHistory.value.slice(0, maxCount)
    }
  } catch (error) {
    console.error('Failed to save command history:', error)
  }
}

const onInputChange = () => {
  historySelectedIndex.value = -1
  historyFilterInput.value = '' // 用户手动输入时清除导航过滤基准
  historyDraft = '' // 手动输入时清除导航草稿
  isHistoryNavigating.value = false // 手动输入即退出历史导航，过滤基准回到当前输入
  if (!showCommandHistory) return
  // 有输入内容时自动弹出历史
  if (currentCommand.value.trim() && filteredHistory.value.length > 0) {
    showHistoryPopup.value = true
  } else if (!currentCommand.value.trim()) {
    // 输入框为空时不弹窗
    showHistoryPopup.value = false
  }
}

const onInputFocus = () => {
  if (!showCommandHistory) return
  // 聚焦时如果有输入内容且有匹配历史，自动弹窗
  if (currentCommand.value.trim() && filteredHistory.value.length > 0) {
    showHistoryPopup.value = true
  }
}

const onInputBlur = () => {
  // 延迟关闭，允许点击历史项
  setTimeout(() => {
    closeHistoryPopup()
  }, 150)
}

const closeHistoryPopup = () => {
  showHistoryPopup.value = false
  historySelectedIndex.value = -1
  historyFilterInput.value = ''
  historyDraft = ''
  isHistoryNavigating.value = false
}

const selectHistoryItem = (item: string) => {
  currentCommand.value = item
  closeHistoryPopup()
  commandInput.value?.focus()
}

// 历史导航切换输入框内容后，将光标移到末尾
const syncHistoryCursor = () => {
  nextTick(() => {
    const ta = commandInput.value
    if (ta) {
      ta.focus()
      const len = ta.value.length
      ta.selectionStart = ta.selectionEnd = len
    }
  })
}

const deleteHistoryItem = async (item: string) => {
  try {
    await window.storageApi.removeCommandHistory(props.connection.connectionType, item)
    commandHistory.value = commandHistory.value.filter(c => c !== item)
    // 如果删除后列表为空，关闭弹窗
    if (filteredHistory.value.length === 0) {
      closeHistoryPopup()
    } else if (historySelectedIndex.value >= filteredHistory.value.length) {
      historySelectedIndex.value = filteredHistory.value.length - 1
    }
  } catch (error) {
    console.error('Failed to delete command history:', error)
  }
}

const handleInputKeydown = (e: KeyboardEvent): void => {
  // 导航历史时输入框已被替换成整条历史命令，此时用户的任何编辑都必须作用在原始输入上，
  // 而不是历史命令上：
  //   - 若不拦截，"netstat -a" 后打个 t 会变成 "netstat -at"，匹配不到任何历史
  //   - 若不拦截，删字符会从 "netstat -a" 开始删，输入变短了匹配结果反而变少
  // 注意：只在 keydown 里恢复草稿是不够的——Vue 的重渲染排在微任务中，不会同步更新 DOM，
  // 浏览器随后的默认动作仍作用在历史命令文本上，接着 input 事件又会用错误内容覆盖恢复的草稿。
  // 因此这里必须 preventDefault 阻止默认编辑，恢复草稿后再手动应用这次编辑。
  const isEditingKey = e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete'
  if (isHistoryNavigating.value && isEditingKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()

    // 导航中光标固定在末尾，编辑统一按草稿末尾处理
    const draft = historyDraft
    let nextValue = draft
    if (e.key === 'Backspace') {
      nextValue = draft.slice(0, -1)
    } else if (e.key !== 'Delete') {
      nextValue = draft + e.key
    }

    isHistoryNavigating.value = false
    historyFilterInput.value = ''
    historyDraft = ''
    historySelectedIndex.value = -1
    currentCommand.value = nextValue

    nextTick(() => {
      const ta = commandInput.value
      if (ta) {
        ta.focus()
        ta.selectionStart = ta.selectionEnd = nextValue.length
      }
    })

    // 编辑后按新输入重新过滤，有匹配则保持弹窗打开
    if (nextValue.trim() && filteredHistory.value.length > 0) {
      showHistoryPopup.value = true
    }
    return
  }

  if (e.key === 'Enter') {
    // 如果弹窗中有选中项，将选中项填入输入框而非直接发送
    if (showHistoryPopup.value && historySelectedIndex.value >= 0 && historySelectedIndex.value < filteredHistory.value.length) {
      currentCommand.value = filteredHistory.value[historySelectedIndex.value]
      closeHistoryPopup()
      e.preventDefault()
      return
    }
    // Ctrl+Enter 或 Shift+Enter 换行，普通 Enter 发送
    if (e.ctrlKey || e.shiftKey) {
      e.preventDefault()
      const textarea = e.target as HTMLTextAreaElement
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const value = textarea.value
      currentCommand.value = value.substring(0, start) + '\n' + value.substring(end)
      // 将光标移到换行后
      nextTick(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 1
      })
      return
    }
    e.preventDefault()
    handleSendCommand()
    return
  }

  // 上下键导航历史（在弹窗列表内循环移动，同时把选中项填入输入框）
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (!showCommandHistory) return
    // 导航范围与弹窗展示保持一致：有匹配项时只在可见的匹配项间切换（保证高亮项与回车填充取到同一条），
    // 无匹配项时退回全量历史
    const list = filteredHistory.value.length > 0 ? filteredHistory.value : commandHistory.value
    if (list.length === 0) return

    e.preventDefault()

    // 历史列表是"最新命令在前"，索引 0 即列表第一行，因此箭头方向必须与视觉行序一致：
    // 上键向上移动（索引递减，趋向更新的命令），下键向下移动（索引递增，趋向更早的命令）。
    // 之前沿用 shell 的"↑ = 更早命令"语义，索引递增导致视觉上从上往下选中，与按键方向相反。
    const lastIndex = list.length - 1

    if (!isHistoryNavigating.value) {
      // 首次按键：按常规下拉列表习惯——下键从第一项开始，上键从最后一项开始。
      // 必须以 isHistoryNavigating 判断而非 historySelectedIndex === -1：
      // 后者会被 @mouseenter 改变，鼠标划过弹窗后再按方向键就会跳过这里的初始化，
      // 导致输入框被换成历史命令、但草稿/过滤基准/导航标记都没设置。
      historyDraft = currentCommand.value
      // 必须在替换输入框内容之前快照用户输入：后续每一步都会把输入框替换成历史命令，
      // 若此时不固定基准，过滤条件会跟着选中项变，弹窗列表随之不断收缩导致无法选择
      historyFilterInput.value = currentCommand.value.trim().toLowerCase()
      historySelectedIndex.value = e.key === 'ArrowDown' ? 0 : lastIndex
      isHistoryNavigating.value = true // 进入历史导航，过滤基准切换为导航快照
    } else if (e.key === 'ArrowUp') {
      // 向上移动，到第一行后循环到末行
      historySelectedIndex.value =
        historySelectedIndex.value > 0 ? historySelectedIndex.value - 1 : lastIndex
    } else {
      // 向下移动，到末行后循环回第一行
      historySelectedIndex.value =
        historySelectedIndex.value < lastIndex ? historySelectedIndex.value + 1 : 0
    }

    currentCommand.value = list[historySelectedIndex.value]
    syncHistoryCursor()
    return
  }

  // Escape 关闭弹窗
  if (e.key === 'Escape') {
    closeHistoryPopup()
    return
  }
}

// 手动切换至 HEX 发送模式时默认关闭自动换行，避免二进制帧末尾被误拼 CRLF
const onManualHexModeToggle = (enabled: boolean | string | number): void => {
  if (enabled) {
    autoNewline.value = false
  }
}

// 解析HEX字符串为二进制
const parseHexString = (hex: string): string | null => {
  if (!isValidHex(hex)) {
    console.error('Invalid HEX format')
    return null
  }
  return hexToBinaryString(hex)
}

const appendCommandToTerminal = (content: string, byteLength?: number) => {
  const now = new Date()
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`
  appendToTerminal(`\n[${timestamp}] ${sendDisplayText.value} ${content}\n`)
  totalTxSize += byteLength !== undefined ? byteLength : content.length
  txBytes.value = formatBytes(totalTxSize)
}

const formatBytes = (bytes: number): string => {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

const updateRxBytes = (_len: number) => {
  rxBytes.value = formatBytes(totalRecvSize)
}

const updateTxBytes = (len: number) => {
  totalTxSize += len
  txBytes.value = formatBytes(totalTxSize)
}

const resetRxTx = () => {
  totalRecvSize = 0
  totalTxSize = 0
  rxBytes.value = '0 B'
  txBytes.value = '0 B'
}

const setConnected = (val: boolean) => {
  isConnected.value = val
  emit('update:isConnected', val)
}

const setConnecting = (val: boolean) => {
  isConnecting.value = val
}

const focusInput = () => {
  commandInput.value?.focus()
}

const getEditorContent = (): string => {
  return editorModel?.getValue() || ''
}

// 暴露给父组件的方法
/** 终端模式（可由父组件 props 指定，也可通过 setTerminalMode 热切换） */
const terminalMode = ref(props.terminalMode)
watch(
  () => props.terminalMode,
  (val) => {
    if (terminalMode.value === val) return
    terminalMode.value = val
    syncTerminalSizeToServer(`props:${val}`)
  }
)

const xtermRef = ref<InstanceType<typeof XtermTerminal> | null>(null)
const terminalLogNormalizer = new TerminalLogNormalizer()
let terminalSyncTimer: ReturnType<typeof setTimeout> | null = null
let lastTerminalTimestamp = ''
let hasXtermContent = false
const TERMINAL_SYNC_IDLE_FLUSH_MS = 120
const XTERM_REPLAY_MAX_CHARS = 64 * 1024

const clearTerminalSyncTimer = (): void => {
  if (terminalSyncTimer) {
    clearTimeout(terminalSyncTimer)
    terminalSyncTimer = null
  }
}

const formatNormalizedLogLine = (line: string, timestamp?: string): string => {
  const prefix = showTimestamp.value && timestamp ? `[${timestamp}] ` : ''
  const recvLabel = recvDisplayText.value ? `${recvDisplayText.value} ` : ''
  return `${prefix}${recvLabel}${line}\n`
}

const flushTerminalLogSync = (): void => {
  clearTerminalSyncTimer()
  const pending = terminalLogNormalizer.flush()
  if (pending !== null) {
    appendToTerminal(formatNormalizedLogLine(pending, lastTerminalTimestamp))
  }
}

/**
 * 把当前可视行列同步给远端 PTY。
 * 终端模式下 vim/less/top 依赖 SIGWINCH 重排，不同步会出现排版错乱。
 */
const syncTerminalSizeToServer = (reason: string): void => {
  if (!terminalMode.value) return
  const dims = xtermRef.value?.getDimensions?.()
  if (!dims || dims.rows <= 0 || dims.cols <= 0) return
  emit('onTerminalResize', dims.rows, dims.cols, reason)
}

// xterm 贴合容器后行列变化 -> 通知服务端
const handleTerminalResize = (rows: number, cols: number): void => {
  emit('onTerminalResize', rows, cols, 'xterm')
}

// xterm 按键上送原始字节流（含 Ctrl+C 的 \x03），需以 raw 方式发送
const handleTerminalInput = (payload: string): void => {
  if (!payload) return
  emit('onTerminalInput', payload)
}

/** 终端模式展示前套用语法高亮；处于全屏 TUI（Alternate Screen）时仅追踪状态不改写输出 */
const renderXtermPayload = (raw: string): string => {
  if (xtermRef.value?.isAlternateScreen?.()) {
    return terminalSyntaxHighlighter.observeOnly(raw)
  }
  return terminalSyntaxHighlighter.transform(raw)
}

/**
 * 写入远端原始数据：
 * 终端模式下实时交由 xterm 解析 ANSI，同时经 TerminalLogNormalizer 规整同步写入日志视图，
 * 保证切回日志视图能看到完整历史且 RX 字节统计正常累加。
 */
const writeToTerminal = (raw: string, timestamp?: string): void => {
  if (terminalMode.value) {
    hasXtermContent = true
    xtermRef.value?.write?.(renderXtermPayload(raw))
    if (timestamp) lastTerminalTimestamp = timestamp
    clearTerminalSyncTimer()
    const lines = terminalLogNormalizer.push(raw)
    if (lines.length > 0) {
      const batch = lines.map((line) => formatNormalizedLogLine(line, timestamp)).join('')
      appendToTerminal(batch)
    }
    if (terminalLogNormalizer.hasPending()) {
      terminalSyncTimer = setTimeout(() => {
        flushTerminalLogSync()
      }, TERMINAL_SYNC_IDLE_FLUSH_MS)
    }
    return
  }
  appendToTerminal(raw)
}

/** 切换终端模式：切回日志视图时刷出半行提示符并滚到底部；切入终端模式时回放已有日志尾部并同步 PTY 尺寸 */
const setTerminalMode = (val: boolean): void => {
  if (terminalMode.value === val) return
  if (!val) {
    flushTerminalLogSync()
  }
  terminalMode.value = val
  if (val) {
    // 等 DOM 切换为可见后再 fit，否则容器尺寸为 0 会算出行列为 0
    nextTick(() => {
      xtermRef.value?.fit?.()
      if (!hasXtermContent && editorModel) {
        const existing = editorModel.getValue()
        if (existing) {
          const tail = existing.length > XTERM_REPLAY_MAX_CHARS ? existing.slice(-XTERM_REPLAY_MAX_CHARS) : existing
          hasXtermContent = true
          terminalSyntaxHighlighter.reset()
          xtermRef.value?.write?.(renderXtermPayload(tail.replace(/\r?\n/g, '\r\n')))
        }
      }
      xtermRef.value?.focus?.()
      syncTerminalSizeToServer('mode-on')
    })
  } else {
    nextTick(() => {
      if (isAutoScroll.value) scrollToEnd()
    })
  }
}

const getTerminalDimensions = (): { rows: number; cols: number } =>
  xtermRef.value?.getDimensions?.() ?? { rows: 24, cols: 80 }

const focusTerminal = (): void => {
  if (terminalMode.value) {
    xtermRef.value?.focus?.()
    return
  }
  focusInput()
}

defineExpose({
  appendToTerminal,
  updateRxBytes,
  updateTxBytes,
  resetRxTx,
  clearTerminal,
  scrollToEnd,
  scrollToStart,
  setConnected,
  setConnecting,
  focusInput,
  getEditorContent,
  editor,
  refreshGroupsCmds: () => presetCommandsRef.value?.refreshGroupsCmds?.(),
  isShowLog,
  setAutoNewline: (val: boolean) => { autoNewline.value = val },
  setHexMode: (val: boolean) => { hexMode.value = val },
  setCrcEnabled: (val: boolean) => { crcEnabled.value = val },
  setCrcMethod: (val: string) => { crcMethod.value = migrateCrcMethod(val) },
  setHexDisplayMode: (val: boolean) => { hexDisplayMode.value = val },
  setShowTimestamp: (val: boolean) => { showTimestamp.value = val },
  setCommandInput: (val: string) => { currentCommand.value = val },
  getAutoNewline: () => autoNewline.value,
  setLineEnding: (val: LineEnding) => { lineEnding.value = val },
  getLineEnding: () => lineEnding.value,
  getHexMode: () => hexMode.value,
  getCrcEnabled: () => crcEnabled.value,
  getCrcMethod: () => crcMethod.value,
  getHexDisplayMode: () => hexDisplayMode.value,
  getShowTimestamp: () => showTimestamp.value,
  getCommandInput: () => currentCommand.value,
  setFontSize: (val: number) => {
    const newSize = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, val))
    fontSize.value = newSize
    editor?.updateOptions({ fontSize: newSize })
  },
  getFontSize: () => fontSize.value,
  setFontFamily: (val: string) => {
    fontFamily.value = val
    editor?.updateOptions({ fontFamily: val })
  },
  getFontFamily: () => fontFamily.value,
  setWordWrap: (val: boolean) => {
    editor?.updateOptions({ wordWrap: val ? 'on' : 'off' })
  },
  setLineNumbers: (val: boolean) => {
    editor?.updateOptions({ lineNumbers: val ? 'on' : 'off' })
  },
  setLogEditable: (val: boolean) => {
    editor?.updateOptions({ readOnly: !val })
  },
  writeToTerminal,
  setTerminalMode,
  getTerminalMode: () => terminalMode.value,
  getTerminalDimensions,
  focusTerminal
})

const getMaxClearSize = () => {
  return (maxClearSizeMB.value || 30) * 1024 * 1024
}

const loadMaxClearSize = async () => {
  try {
    const settings = await window.storageApi.getSettings()
    maxClearSizeMB.value = settings?.maxDisplayText ?? 30
    autoScrollToast = settings?.autoScrollToast !== false
    autoScrollOnFocus = settings?.autoScrollOnFocus !== false
    autoScrollAfterSend = settings?.autoScrollAfterSend !== false
    autoScrollOnWheel = settings?.autoScrollOnWheel === true
    clearInputAfterSend = settings?.clearInputAfterSend === true
  } catch (e) {
    // ignore
  }
}

const loadSyntaxSettings = async () => {
  try {
    const settings = await window.storageApi.getSettings()
    enableSyntaxHighlight = settings?.enableSyntaxHighlight !== false
    syntaxRuleGroups = settings?.syntaxRuleGroups || []
    syntaxLog('loadSyntaxSettings', {
      enableSyntaxHighlight,
      groupCount: syntaxRuleGroups.length,
      groupIds: syntaxRuleGroups.map(g => g.id)
    })
  } catch (e) {
    syntaxLog('loadSyntaxSettings ERROR', e)
  }
}

onMounted(async () => {
  initEditor()
  loadHistory()
  await loadMaxClearSize()
  await loadSyntaxSettings()

  // 恢复当前连接的高亮组选择
  try {
    const appSettings = await window.storageApi.getAppSettings()
    const map = appSettings?.terminalSyntaxGroupId || {}
    if (map[connectionKey.value] !== undefined) {
      activeSyntaxGroupId.value = map[connectionKey.value]
      syntaxLog(`onMounted: restored activeSyntaxGroupId=${activeSyntaxGroupId.value} for connectionKey=${connectionKey.value}`)
    } else {
      syntaxLog(`onMounted: no saved group for connectionKey=${connectionKey.value}`)
    }
  } catch (e) {
    syntaxLog('onMounted: failed to restore syntax group', e)
  }

  // 加载数据校验算法列表
  try {
    crcPluginList.value = await loadCrcPlugins()
  } catch (e) {
    console.error('Failed to load CRC plugins:', e)
  }

  // 初始化完成后，应用一次语法高亮（此时规则和 activeSyntaxGroupId 都已就绪）
  syntaxLog('onMounted: initial applySyntaxWithClasses')
  applySyntaxWithClasses()

  // 监听设置更新事件（历史最大数量变化时刷新）
  window.addEventListener('settings-updated', handleSettingsUpdated)
  window.addEventListener('syntax-rules-updated', handleSyntaxRulesUpdated)
  // 点击外部关闭CRC菜单
  document.addEventListener('click', handleClickOutsideCrc)
  // CRLF 右键菜单：点击 / 右键 / ESC 关闭
  document.addEventListener('click', onCrlfDocClick)
  document.addEventListener('contextmenu', onCrlfDocContextMenu)
  document.addEventListener('keydown', onCrlfDocKeyDown)

  // 监听主题切换，动态更新 Monaco Editor 主题
  themeObserver = new MutationObserver(() => {
    if (editor) {
      monaco.editor.setTheme(getMonacoTheme())
    }
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
})

// 垂直分隔条拖拽逻辑
const startVerticalSplit = (e: MouseEvent) => {
  isSplitting.value = true
  const container = terminalRoot.value || (e.currentTarget as HTMLElement).parentElement
  if (!container) return
  const containerRect = container.getBoundingClientRect()

  const onMouseMove = (moveEvent: MouseEvent) => {
    terminalOutputRatio.value = calculateTerminalSplitRatio(
      moveEvent.clientY,
      containerRect.top,
      containerRect.height
    )
  }

  const onMouseUp = () => {
    isSplitting.value = false
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }

  document.body.style.cursor = 'ns-resize'
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)
}

onUnmounted(() => {
  clearTerminalSyncTimer()
  terminalLogNormalizer.reset()
  if (editorModel) {
    editorModel.dispose()
    editorModel = null
  }

  if (editor) {
    editor.dispose()
    editor = null
  }

  window.removeEventListener('settings-updated', handleSettingsUpdated)
  window.removeEventListener('syntax-rules-updated', handleSyntaxRulesUpdated)
  document.removeEventListener('click', handleClickOutsideCrc)
  document.removeEventListener('click', onCrlfDocClick)
  document.removeEventListener('contextmenu', onCrlfDocContextMenu)
  document.removeEventListener('keydown', onCrlfDocKeyDown)
  if (themeObserver) {
    themeObserver.disconnect()
    themeObserver = null
  }

  // Clean up syntax highlight styles (only for this instance)
  const oldStyles = document.querySelectorAll(`style[data-syntax-instance="${syntaxInstanceId}"]`)
  oldStyles.forEach(s => s.remove())
  // Clean up ANSI color styles
  ansiDecorationMgr.removeStyles()
  ansiDecorationMgr.unbind()
})

// 设置更新处理
const handleSettingsUpdated = async (event: Event) => {
  const updatedSettings = (event as CustomEvent).detail
  if (updatedSettings) {
    if ('showCommandHistory' in updatedSettings) {
      showCommandHistory = updatedSettings.showCommandHistory !== false
      if (!showCommandHistory) {
        closeHistoryPopup()
      }
    }
    if ('commandHistoryMaxCount' in updatedSettings) {
      // 重新加载历史记录
      await loadHistory()
    }
    if ('maxDisplayText' in updatedSettings) {
      maxClearSizeMB.value = updatedSettings.maxDisplayText ?? 30
    }
    if ('autoScrollToast' in updatedSettings) {
      autoScrollToast = updatedSettings.autoScrollToast !== false
    }
    if ('autoScrollOnFocus' in updatedSettings) {
      autoScrollOnFocus = updatedSettings.autoScrollOnFocus !== false
    }
    if ('autoScrollAfterSend' in updatedSettings) {
      autoScrollAfterSend = updatedSettings.autoScrollAfterSend !== false
    }
    if ('autoScrollOnWheel' in updatedSettings) {
      autoScrollOnWheel = updatedSettings.autoScrollOnWheel === true
    }
    if ('clearInputAfterSend' in updatedSettings) {
      clearInputAfterSend = updatedSettings.clearInputAfterSend === true
    }
    if ('enableSyntaxHighlight' in updatedSettings) {
      enableSyntaxHighlight = updatedSettings.enableSyntaxHighlight !== false
      syntaxLog(`settings-updated: enableSyntaxHighlight=${enableSyntaxHighlight}`)
      // 规则变化需要全量重新扫描
      lastSyntaxTextLength = 0
      applySyntaxWithClasses()
    }
    if ('syntaxRuleGroups' in updatedSettings) {
      syntaxRuleGroups = updatedSettings.syntaxRuleGroups || []
      syntaxLog(`settings-updated: syntaxRuleGroups count=${syntaxRuleGroups.length}`)
      // 规则变化需要全量重新扫描
      lastSyntaxTextLength = 0
      applySyntaxWithClasses()
    }
  }
}

// 监听语法高亮规则更新（从SettingsPage直接触发）
const handleSyntaxRulesUpdated = (event: Event) => {
  const groups = (event as CustomEvent).detail
  if (groups && Array.isArray(groups)) {
    syntaxLog(`syntax-rules-updated: received ${groups.length} groups, activeGroupId=${activeSyntaxGroupId.value}`)
    syntaxRuleGroups = groups
    // 规则变化需要全量重新扫描
    lastSyntaxTextLength = 0
    applySyntaxWithClasses()
  }
}

// 监听 activeSyntaxGroupId 变化，重新应用语法高亮，并持久化到连接配置
watch(activeSyntaxGroupId, async (newVal, oldVal) => {
  syntaxLog(`activeSyntaxGroupId changed: ${oldVal} -> ${newVal}`)
  // 组切换需要全量重新扫描
  lastSyntaxTextLength = 0
  applySyntaxWithClasses()
  // 持久化当前连接的高亮组选择
  try {
    const appSettings = await window.storageApi.getAppSettings()
    const map = appSettings?.terminalSyntaxGroupId || {}
    if (activeSyntaxGroupId.value !== undefined) {
      map[connectionKey.value] = activeSyntaxGroupId.value
    } else {
      delete map[connectionKey.value]
    }
    await window.storageApi.saveAppSettings({ ...appSettings, terminalSyntaxGroupId: map })
  } catch (e) {
    syntaxLog('failed to persist syntax group selection', e)
  }
})

watch(() => props.showBottomPanel, () => {
  nextTick(() => editor?.layout())
})
</script>

<style scoped>
.unified-terminal {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  background: var(--terminal-bg);
  color: var(--text-white);
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  overflow: hidden;
}

.output-area {
  display: flex;
  flex-direction: row;
  min-height: 60px;
  min-width: 0;
}

.output-viewport {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  min-height: 0;
  min-width: 0;
}

.terminal-xterm {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.terminal-output {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  padding: 15px;
  white-space: pre-wrap;
  line-height: 1.5;
  background-color: var(--terminal-output-bg);
  position: relative;
  border: 1px solid transparent;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

/* 日志过滤面板中点击定位的行高亮 */
:deep(.log-filter-highlight) {
  background-color: rgba(64, 158, 255, 0.25) !important;
}

.rx-tx-overlay {
  position: absolute;
  bottom: 8px;
  left: 12px;
  display: flex;
  gap: 12px;
  font-size: 12px;
  opacity: 0.4;
  pointer-events: none;
  z-index: 10;
}

.rx-tx-overlay .rx {
  color: var(--terminal-rx);
}

.rx-tx-overlay .tx {
  color: var(--terminal-tx);
}

.bottom-controls {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  min-height: 0;
  /*
   * 底部面板允许被压缩到任意高度，但不应因此变成可被焦点自动滚动的容器。
   * overflow: hidden 仍会建立滚动容器，连接按钮切换或输入框获得焦点时，
   * Chromium 可能修改 scrollTop，导致面板内容突然上下跳动。
   */
  overflow: clip;
  overflow-anchor: none;
}

.bottom-controls.is-resized {
  /* 拖动后只占用输出区和分隔条之外的空间，不再用内容高度参与 flex 计算。 */
  flex: 1 1 0;
}

.bottom-controls > :deep(*) {
  flex-shrink: 0;
}

.vertical-splitter {
  height: 6px;
  background-color: var(--vertical-splitter-bg);
  cursor: ns-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background-color 0.2s;
}

.vertical-splitter:hover {
  background-color: var(--vertical-splitter-hover);
}

.splitter-handle {
  width: 30px;
  height: 3px;
  border-radius: 2px;
  background-color: var(--vertical-splitter-handle);
  transition: background-color 0.2s;
}

.vertical-splitter:hover .splitter-handle {
  background-color: var(--vertical-splitter-handle-hover);
}

.terminal-output:focus-within {
  border-color: var(--terminal-output-focus-border);
}

.preset-commands-row {
  padding: 2px;
  background-color: var(--preset-commands-row-bg);
  border-bottom: 1px solid var(--preset-commands-row-border);
  border-radius: 6px;
  margin: 2px 4px;
}

.terminal-input {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin: 8px 8px 8px 8px;
  border-radius: 6px;
  flex: 1 1 auto;
  min-height: 46px;
  background: transparent;
}

.terminal-input:focus-within {
  border-color: var(--focus-border-color);
}

.input-row {
  display: flex;
  align-items: stretch;
  min-height: 60px;
  flex: 1;
}

.prompt {
  color: var(--terminal-prompt);
  font-weight: bold;
  white-space: nowrap;
  margin-left: 10px;
  user-select: none;
  padding-top: 10px;
}

.command-input {
  width: 100%;
  height: 100%;
  background: var(--command-input-bg);
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--text-white);
  outline: none;
  font-family: monospace;
  font-size: 14px;
  padding: 10px 8px;
  resize: none;
  box-sizing: border-box;
  transition: border-color 0.2s;
}

.command-input:focus {
  border-color: var(--command-input-focus-border);
}

.command-input::placeholder {
  color: var(--command-input-placeholder);
}



.input-controls {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 6px;
  margin-right: 8px;
  margin-left: 0;
  margin-top: 10px;
}

.terminal-switch {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-right: 8px;
  margin-left: 0;
}

.terminal-switch :deep(.el-switch) {
  font-size: 11px;
}

.terminal-switch :deep(.el-switch__core) {
  height: 20px;
  background-color: var(--switch-off-bg) !important;
  border-color: transparent !important;
}

.terminal-switch :deep(.el-switch__core:hover) {
  background-color: var(--switch-off-hover) !important;
}

.terminal-switch :deep(.el-switch.is-checked .el-switch__core) {
  background-color: var(--switch-on-bg) !important;
}

.terminal-switch :deep(.el-switch.is-checked .el-switch__core:hover) {
  background-color: var(--switch-on-bg) !important;
}

.input-controls :deep(.el-switch__label) {
  font-size: 11px;
}

.send-btn {
  margin-right: 10px;
  margin-left: 12px;
  width: auto !important;
  align-self: flex-end;
  margin-bottom: 2px;
}

.upload-btn {
  margin-left: 12px;
  width: auto !important;
  align-self: flex-end;
  margin-bottom: 2px;
}





.scroll-wrapper {
  position: absolute;
  right: 40px;
  bottom: 10px;
  z-index: 10;
  width: 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.scroll-btn {
  width: 32px !important;
  height: 32px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background-color: var(--scroll-btn-bg) !important;
  border-color: var(--scroll-btn-border) !important;
  color: var(--scroll-btn-color) !important;
  margin: 0 !important;
  padding: 0 !important;
  transition: all 0.2s ease;
}

.scroll-btn:hover {
  background-color: var(--scroll-btn-hover-bg) !important;
  transform: scale(1.05);
}

.terminal-output::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.terminal-output::-webkit-scrollbar-track {
  background: transparent;
}

.terminal-output::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 4px;
}

.terminal-output.show-scrollbar::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.terminal-output.show-scrollbar::-webkit-scrollbar-thumb {
  background: var(--terminal-output-scrollbar-thumb);
}

.terminal-output.show-scrollbar::-webkit-scrollbar-thumb:hover {
  background: var(--terminal-output-scrollbar-hover);
}

/* 隐藏所有 Monaco Editor 滚动条 */
:deep(.monaco-scrollable-element > .scrollbar) {
  opacity: 0 !important;
  transition: opacity 0.2s;
}

/* 鼠标悬停在编辑器主视图区时显示滚动条 */
.terminal-output.show-scrollbar :deep(.monaco-scrollable-element > .scrollbar) {
  opacity: 1 !important;
}

/* overlay 浮层部件（Find Widget、hover、suggest 等）滚动条始终隐藏 */
.terminal-output.show-scrollbar :deep(.monaco-editor-overlaymessage .monaco-scrollable-element > .scrollbar),
.terminal-output.show-scrollbar :deep(.find-widget .monaco-scrollable-element > .scrollbar),
.terminal-output.show-scrollbar :deep(.monaco-hover .monaco-scrollable-element > .scrollbar),
.terminal-output.show-scrollbar :deep(.suggest-widget .monaco-scrollable-element > .scrollbar),
.terminal-output.show-scrollbar :deep(.parameter-hints-widget .monaco-scrollable-element > .scrollbar),
.terminal-output.show-scrollbar :deep(.editor-widget .monaco-scrollable-element > .scrollbar) {
  opacity: 0 !important;
}

/* 历史命令弹窗 */
.input-wrapper {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  align-items: stretch;
}

.history-popup {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  background: var(--history-bg);
  border: 1px solid var(--history-border);
  border-radius: 4px;
  max-height: 240px;
  overflow-y: auto;
  z-index: 100;
  margin-bottom: 2px;
  box-shadow: var(--history-shadow);

}

.history-item {
  padding: 6px 10px;
  cursor: pointer;
  color: var(--history-item-color);
  font-size: 12px;
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-bottom: 1px solid var(--history-item-border);
  display: flex;
  align-items: center;
}

.history-item:last-child {
  border-bottom: none;
}

.history-item:hover {
  background: var(--history-item-hover-bg);
  color: var(--history-item-hover-color);
}

.history-item-active {
  background: var(--history-item-hover-bg);
  color: var(--history-item-hover-color);
}

.history-item-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}

.history-item-delete {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-left: 6px;
  flex-shrink: 0;
  border-radius: 3px;
  color: var(--history-delete-color);
  font-size: 14px;
  cursor: pointer;
  text-align: center;
  line-height: 1;
  visibility: hidden;
}

.history-item:hover .history-item-delete {
  visibility: visible;
}

.history-item-delete:hover {
  background: var(--history-delete-hover-bg);
  color: var(--history-delete-hover-color);
}

.history-popup::-webkit-scrollbar {
  width: 6px;
}

.history-popup::-webkit-scrollbar-track {
  background: var(--history-scrollbar-track);
}

.history-popup::-webkit-scrollbar-thumb {
  background: var(--history-scrollbar-thumb);
  border-radius: 3px;
}

.history-popup::-webkit-scrollbar-thumb:hover {
  background: var(--history-scrollbar-thumb-hover);
}

/* CRC 按钮 */
.btn-crc {
  font-size: 12px !important;
  padding: 4px 12px !important;
  height: 26px !important;
  flex-shrink: 0;
  width: auto !important;
}

/* CRC按钮容器（相对定位基准） */
.crc-btn-wrapper {
  position: relative;
  flex-shrink: 0;
}

/* CRC 设置下拉菜单 */
.crc-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  min-width: 200px;
  background: var(--crc-menu-bg);
  border: 1px solid var(--crc-menu-border);
  border-radius: 6px;
  z-index: 200;
  box-shadow: var(--crc-menu-shadow);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* CRC 菜单内 switch 样式覆盖 */
.crc-menu :deep(.terminal-switch .el-switch__core) {
  background-color: var(--switch-off-bg) !important;
  border-color: transparent !important;
  width: 36px !important;
  height: 18px !important;
  min-height: 18px !important;
  border-radius: 9px !important;
}

.crc-menu :deep(.terminal-switch .el-switch__core::after) {
  width: 14px !important;
  height: 14px !important;
  top: 2px !important;
}

.crc-menu :deep(.terminal-switch .el-switch__core:hover) {
  background-color: var(--switch-off-hover) !important;
}

.crc-menu :deep(.terminal-switch.is-checked .el-switch__core) {
  background-color: var(--switch-on-bg) !important;
  border-color: var(--switch-on-bg) !important;
}

.crc-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.crc-menu-label {
  font-size: 12px;
  color: var(--crc-label);
  white-space: nowrap;
}

.crc-method-select {
  width: 130px !important;
}

/* CRC 结果行（输入框下方第二行） */
.crc-bar {
  display: flex;
  align-items: center;
  padding: 4px 8px 4px 0;
  margin-top: 4px;
  border-top: 1px solid var(--crc-bar-border);
  gap: 8px;
  flex-wrap: wrap;
}

.crc-inline-result {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  font-size: 12px;
}

.crc-inline-label {
  color: var(--crc-result-label);
}

.crc-inline-value {
  color: var(--crc-result-value);
  font-weight: 600;
}

.crc-inline-error {
  font-size: 12px;
  color: var(--crc-result-error);
}

.crc-inline-empty {
  font-size: 12px;
  color: var(--crc-result-empty);
}

.terminal-input {
  position: relative;
}

/* CRLF 右键菜单 */
/* 复用全局 .context-menu / .menu-item / .menu-divider（见 assets/main.css），
   此处仅补充布局与标题、选中态等局部样式 */
.crlf-menu {
  min-width: 140px;
  user-select: none;
}

.crlf-menu-check {
  display: inline-block;
  width: 14px;
  text-align: center;
}

.menu-item.is-active {
  background-color: var(--menu-item-hover-bg, #094771);
  color: var(--menu-item-hover-color, #fff);
}

:deep(.hex-crlf-warning .el-switch__core) {
  border-color: #e6a23c !important;
  box-shadow: 0 0 0 1px rgba(230, 162, 60, 0.45);
}
</style>
