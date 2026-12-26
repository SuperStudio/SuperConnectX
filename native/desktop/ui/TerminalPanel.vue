<script setup>
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { i18n } from '@renderer/locales'
import { showChoiceMenu } from './choicePopup'
import { confirmPaste } from './lab'
import { ElMessageBox } from 'element-plus'
import { nativeMenu, serialActionItems } from './nativeMenu'
import SerialLog from './SerialLog.vue'
import CredentialChoice from './CredentialChoice.vue'
import Profiles from './Profiles.vue'
import BaudRatePicker from '@renderer/features/connections/BaudRatePicker.vue'
import { serialOption } from '../../../apps/superconnectx/src/shared/SerialPortName'
import { TERMINAL_HISTORY_POSITIVE_TIERS } from '../../../apps/superconnectx/src/shared/TerminalHistory'
import {
  portFields,
  flowOptions,
  timeoutFields,
  controlLines,
  serialChoices
} from '@renderer/features/connections/serialForm'
import { encodings } from '@renderer/features/connections/encodings'
import { preferences, saveBaudRates } from './settings'
import { portsMonitor, portLabel } from './serialPorts'
import { terminalTheme } from './terminalTheme'
import { stateText } from './connectionState'
import { terminalPaste } from '../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalInput'
import {
  VideoPlay,
  VideoPause,
  DocumentAdd,
  Promotion,
  More,
  ArrowUp,
  ArrowDown,
  Filter,
  Document
} from '@element-plus/icons-vue'
import { createTerminalSession } from './terminalSession'
import { createTerminalFont } from './terminalFont'
import { createTerminalSerial } from './terminalSerial'
import { createTerminalJournal } from './terminalJournal'
import { createTerminalViewport } from './terminalViewport'
import { createTerminalFind } from './terminalFind'
import { createTerminalSend } from './terminalSend'
import { createTerminalBottom } from './terminalBottom'
import { createTerminalConnection } from './terminalConnection'
import { createTerminalSmoke } from './terminalSmoke'

const { invoke } = window.__TAURI__.core
const emit = defineEmits([
  'status',
  'commands',
  'convert',
  'syntax',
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

// runtime/testing、appCursor/bracketed、returningFromFind 在旧脚本中是普通可变量；
// 多个模块通过带 getter/setter 的共享对象读写它们，模板仍直接绑定原来的变量名。
let testing = false
const runtime = {
  get testing() {
    return testing
  },
  set testing(value) {
    testing = value
  }
}
let bracketed = false
const mode = {
  appCursor: false,
  get bracketed() {
    return bracketed
  },
  set bracketed(value) {
    bracketed = value
  }
}
let returningFromFind = false
const focusState = {
  get restoringFromFind() {
    return returningFromFind
  },
  set restoringFromFind(value) {
    returningFromFind = value
  }
}
// 组件 ref 与输入草稿属于模板装配层；smoke 与各模块共享同一份引用。
const input = ref('')
const profiles = ref(null)

// 先注册跨模块清理，保证 reconnect.cancel 在子模块自身卸载钩子之前执行。
let cleanup = () => {}
onBeforeUnmount(() => cleanup())

const session = createTerminalSession({ props, preferences })
const rememberError = (e) => {
  session.error.value = String(e)
}
const report = (e) => {
  rememberError(e)
  notify.error(String(e))
}
const message = (key) => i18n.global.t('sessionTools.' + key)
const bottom = createTerminalBottom({ props, emit })

// 以下工厂通过闭包延迟引用尚未创建的同级模块；真正调用发生在 setup 完成之后。
const font = createTerminalFont({
  persistSerial: () => serial.persistSerial(),
  fit: () => viewport.fit(),
  canFit: () => !serial.logMode.value && (session.id.value || viewport.hasPainted()),
  report
})
const serial = createTerminalSerial({
  session,
  font,
  input,
  invoke,
  view: (action, delta) => viewport.view(action, delta),
  endpoint: () => connection.endpoint(),
  report,
  runtime
})
const journal = createTerminalJournal({
  session,
  serial,
  preferences,
  invoke,
  view: (action, delta) => viewport.view(action, delta),
  report: rememberError,
  root: bottom.root
})
const viewport = createTerminalViewport({
  props,
  invoke,
  report,
  runtime,
  session,
  font,
  serial,
  journal,
  mode,
  focusState,
  closeFind: (focus) => find.closeFind(focus),
  handleFailure: (sessionId, reason) => connection.handleFailure(sessionId, reason)
})
const find = createTerminalFind({
  session,
  serial,
  journal,
  viewport,
  root: bottom.root,
  keyboard: viewport.keyboard,
  focusState,
  invoke,
  report
})
const send = createTerminalSend({
  session,
  serial,
  journal,
  viewport,
  preferences,
  runtime,
  emit,
  invoke,
  report,
  sendFailed: (e) => {
    rememberError(e)
    void notify.event('sendFailed', String(e))
  },
  input
})
const connection = createTerminalConnection({
  props,
  emit,
  invoke,
  report: rememberError,
  runtime,
  preferences,
  profiles,
  input,
  session,
  serial,
  font,
  journal,
  viewport,
  send,
  bottom,
  find
})
const { smoke } = createTerminalSmoke({
  session,
  serial,
  font,
  journal,
  viewport,
  send,
  find,
  connection,
  bottom,
  preferences,
  profiles,
  runtime,
  invoke,
  input
})

cleanup = () => {
  connection.dispose()
  find.dispose()
  session.dispose()
}

const {
  kind,
  name,
  host,
  telnetEncoding,
  port,
  networkLog,
  record,
  id,
  busy,
  failed,
  history,
  credential,
  user,
  useKey,
  password,
  pin,
  devices,
  currentDevice,
  visibleDevices,
  phase,
  summary
} = session
const { fontSize, fontFamily, chooseFont, chooseFontSize, zoom, guardWheel } = font
const {
  hex,
  baud,
  newline,
  params,
  more,
  wrap,
  ending,
  timestamp,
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
  serialValue,
  selectSerial,
  updateSerial,
  persistSerial,
  toggleNumbers,
  toggleMode,
  toggleWrap,
  showEndingMenu,
  changeTimestamp
} = serial
const {
  journalView,
  logging,
  follow,
  filter,
  syntaxId,
  syntaxRules,
  followEnd,
  saveLog,
  showLogMenu,
  logAction,
  showLog,
  changingDisplay,
  changeShowLog
} = journal
const {
  canvas,
  keyboard,
  rx,
  tx,
  offset,
  view,
  clear,
  clearSelection,
  startSelection,
  selectCells,
  copyCells
} = viewport
const {
  findOpen,
  findInput,
  keyword,
  whole,
  pattern,
  sensitive,
  currentHit,
  hitCount,
  showFind,
  scheduleFind,
  navigateFind,
  closeFind,
  toggleSearch,
  matchCase,
  findKey
} = find
const {
  selectedGroup,
  repeating,
  groupNames,
  group,
  groupCommands,
  historyOpen,
  cursor,
  sending,
  allowHistory,
  matches,
  showHistory,
  deleteHistory,
  hideHistory,
  pickHistory,
  inputKey,
  direct,
  keydown,
  commit,
  submit,
  presetClick,
  repeat
} = send
const {
  root,
  bottomEl,
  bottomControlsStyle,
  setBottomHeight,
  measureBottom,
  resizeBottom,
  resetBottom
} = bottom
const {
  recentOpen,
  recentBytes,
  recentEncoding,
  recentText,
  reconnectEnabled,
  reconnectSeconds,
  endpoint,
  refresh,
  verifyHost,
  applyProfile,
  protocolChanged,
  inspectRecent,
  toggle,
  openProfile,
  snapshot,
  restoreOffline,
  handleFailure,
  closeSession
} = connection

function showSerialActions(event) {
  const sessionId = id.value
  const port = name.value
  const archived = journal.archived.value
  showChoiceMenu(
    event.currentTarget,
    serialActionItems({
      connected: !!sessionId,
      logging: logging.value,
      interactive: interactive.value,
      wrap: wrap.value,
      reconnect: record.value ? null : reconnectEnabled.value,
      reconnectLabel: message('reconnect'),
      recentLabel: message('recent')
    }),
    (action) => {
      // 弹层打开期间可能切换端口或重连，旧菜单不能作用到新会话。
      if (
        !bottom.root.value ||
        kind.value !== 'serial' ||
        id.value !== sessionId ||
        name.value !== port ||
        journal.archived.value !== archived
      )
        return
      if (action === 'mode') return toggleMode()
      if (action === 'wrap') return toggleWrap()
      if (action === 'reconnect') {
        if (!record.value) reconnectEnabled.value = !reconnectEnabled.value
        return
      }
      if (action === 'recent') return inspectRecent().catch(report)
      logAction(action)
    }
  )
}

// 父工作区根据状态事件同步标签标题、锁定与连接类型。
watch([id, busy, kind, name, phase], () =>
  emit('status', {
    session: id.value,
    locked: !!id.value || busy.value,
    busy: busy.value,
    phase: phase.value,
    connected: phase.value === 'connected',
    connectionType: kind.value === 'serial' ? 'com' : kind.value,
    comName: session.serialPath.value || '',
    title: { serial: '串口', loop: '回环' }[kind.value] || kind.value.toUpperCase()
  })
)

watch(configError, (text) => {
  if (text && !more.value) notify.error(text)
})
async function pasteText(text, target = id.value) {
  return confirmPaste(text, target, () => props.active && id.value,
    lines => ElMessageBox.confirm('内容带换行，可能立即执行命令，共 ' + lines + ' 行。继续粘贴？', '多行粘贴'),
    value => direct(terminalPaste(value, runtime.bracketed)))
}
function terminalMenu(event) {
  const target = id.value
  const value = viewport.selection.value
  nativeMenu([['copy', '复制', !!value], ['paste', '粘贴', !!target], ['all', '全选当前屏幕'], null, ['clear', '清屏']], async action => {
    if (!bottom.root.value || id.value !== target) return
    try {
      if (action === 'copy') await navigator.clipboard.writeText(value)
      if (action === 'paste') await pasteText(await navigator.clipboard.readText(), target)
      if (action === 'all') viewport.selection.all()
      if (action === 'clear') await clear()
    } catch (e) { report(e) }
  }, { left: event.clientX, bottom: event.clientY }).catch(report)
}
function restoreTemplate(item) {
  restoreOffline(item)
  // 协议变更的 watcher 会清空旧分组，待它执行后再选模板分组。
  if (item.commandGroup) nextTick(() => { selectedGroup.value = item.commandGroup })
}
defineExpose({
  historyRows() {
    if (!allowHistory.value) return []
    send.readHistory()
    return send.inputHistory.value.slice()
  },
  readFavorites: send.readFavorites,
  saveRows(rows, favorites) {
    if (allowHistory.value) send.storeHistory(rows, favorites)
  },
  fill: send.fillPreset,
  scriptFromPresets: send.scriptFromPresets,
  rx,
  tx,
  summary,
  address: session.address,
  snapshot: () => ({ ...snapshot(), commandGroup: group.value }),
  restoreOffline: restoreTemplate,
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
    :data-state="phase"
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
        @contextmenu.prevent="terminalMenu"
        @pointercancel="clearSelection"
        @copy="copyCells"
        @keydown="keydown"
        @wheel.prevent="view('scroll', -Math.sign($event.deltaY) * 3).catch(report)"
      ></canvas>
      <SerialLog
        v-if="logMode"
        ref="journalView"
        :rules="syntaxRules"
        :font-family="fontFamily"
        :basic-find="findOpen"
        :active="active"
        :connected="!!id"
        :testing="testing"
        :font-size="fontSize"
        :numbered="numbered"
        :timestamp="timestamp"
        :wrap="wrap"
        :filter="filter"
        :follow="follow"
        @convert="emit('convert', $event)"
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
        @paste.prevent="pasteText($event.clipboardData.getData('text/plain'))"
      ></textarea>
      <button
        v-if="logMode && !follow && journalView?.unseen"
        type="button"
        class="scx-button unseen-rows"
        @click="followEnd(true)"
      >
        ↓ {{ journalView.unseen }} 条新消息，回到最新
      </button>
      <div class="scroll-wrapper" role="group" aria-label="滚动终端">
        <button
          type="button"
          class="scroll-btn up-btn"
          title="顶部"
          aria-label="顶部"
          :disabled="!logMode && !id"
          @mousedown.prevent
          @click="logMode ? journalView?.top() : view('scroll', 200000).catch(report)"
        >
          <el-icon><ArrowUp /></el-icon>
        </button>
        <button
          type="button"
          class="scroll-btn down-btn"
          title="底部"
          aria-label="底部"
          :disabled="!logMode && (!id || !offset)"
          @mousedown.prevent
          @click="logMode ? followEnd(true) : view('scroll', 0).catch(report)"
        >
          <el-icon><ArrowDown /></el-icon>
        </button>
      </div>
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
    <div v-show="showBottom" ref="bottomEl" class="bottom-controls" :style="bottomControlsStyle">
      <div class="terminal-control">
        <div class="header-left">
          <button
            type="button"
            class="scx-button connect"
            :class="id ? 'danger btn-cancel close-btn' : 'primary btn-primary reconnect-btn'"
            :title="summary"
            :disabled="
              busy || (!id && ['offline', 'selecting', 'scanning', 'occupied'].includes(phase))
            "
            @click="toggle"
          >
            <el-icon><Close v-if="id" /><Refresh v-else /></el-icon
            >{{ busy ? stateText[phase] : id ? message('disconnect') : message('connect') }}
          </button>
          <span v-if="reconnectSeconds" class="retry-countdown">{{ reconnectSeconds }} 秒后重连</span>
          <button type="button" class="scx-button btn-cancel clear-btn" @click="clear">
            <el-icon><Delete /></el-icon>{{ message('clear') }}
          </button>
          <template v-if="logMode">
            <button
              type="button"
              class="scx-button icon-only auto-scroll-btn"
              :title="$t(follow ? 'terminal.cancelAutoScroll' : 'terminal.autoScroll')"
              :aria-label="$t(follow ? 'terminal.cancelAutoScroll' : 'terminal.autoScroll')"
              :aria-pressed="!follow"
              @click="followEnd(!follow)"
            >
              <svg
                class="pin-icon-svg"
                viewBox="0 0 1024 1024"
                width="14"
                height="14"
                fill="currentColor"
              >
                <path
                  d="M963.925333 326.997333L697.002667 60.074667a25.6 25.6 0 0 0-43.52 21.845333l14.506666 99.498667-273.066666 151.381333c-91.477333-45.738667-170.666667-36.693333-234.496 27.306667a25.941333 25.941333 0 0 0 0 36.352L327.68 563.2 57.685333 930.645333a25.6 25.6 0 0 0 35.84 35.669334l366.250667-270.677334 167.765333 167.936a25.941333 25.941333 0 0 0 36.352 0c79.530667-79.701333 58.538667-165.546667 26.965334-233.813333l152.064-273.066667 99.157333 14.165334a25.6 25.6 0 0 0 26.624-13.824 25.941333 25.941333 0 0 0-4.778667-30.037334z"
                />
              </svg>
            </button>
            <button
              type="button"
              class="scx-button icon-only open-folder"
              :title="$t('terminal.openLogFolder')"
              :aria-label="$t('terminal.openLogFolder')"
              :disabled="!logging"
              @click="logAction('folder')"
            >
              <el-icon><FolderOpened /></el-icon>
            </button>
            <button
              type="button"
              class="scx-button icon-only open-file"
              :title="$t('terminal.openLogFile')"
              :aria-label="$t('terminal.openLogFile')"
              :disabled="!logging"
              @click="logAction('file')"
            >
              <el-icon><Document /></el-icon>
            </button>
            <button
              type="button"
              class="scx-button icon-only log-filter"
              :title="$t('terminal.logFilter')"
              :aria-label="$t('terminal.logFilter')"
              :aria-pressed="filter"
              @click="filter = !filter"
            >
              <el-icon><Filter /></el-icon>
            </button>

            <el-switch
              class="timestamp-switch"
              :model-value="timestamp"
              :active-text="$t('terminal.showTimestamp')"
              size="small"
              @change="changeTimestamp"
            />
            <el-switch
              class="show-log"
              :model-value="showLog"
              :disabled="!id || changingDisplay"
              :active-text="$t('terminal.showLog')"
              size="small"
              @change="changeShowLog"
            />
            <button
              type="button"
              class="scx-button btn-primary log-btn"
              :disabled="!id || !logging"
              @click="logAction('rotate')"
            >
              <el-icon><DocumentAdd /></el-icon>{{ $t('terminal.logRotate') }}
            </button>
          </template>
          <select
            v-if="logMode || preferences.syntaxRuleGroups?.length"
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
          <button
            v-if="logMode"
            type="button"
            class="scx-button icon-only edit-syntax"
            :title="$t('terminal.editSyntaxRules')"
            :aria-label="$t('terminal.editSyntaxRules')"
            @click="emit('syntax')"
          >
            <el-icon><Edit /></el-icon>
          </button>
          <button
            v-if="kind === 'serial'"
            type="button"
            class="scx-button icon-only log-menu serial-actions"
            title="终端选项"
            aria-label="终端选项"
            aria-haspopup="menu"
            @click="showSerialActions"
          >
            <el-icon><More /></el-icon>
          </button>
          <template v-else>
            <label v-if="['tcp', 'telnet'].includes(kind) && !record" :title="message('hint')">
              <input v-model="reconnectEnabled" type="checkbox" />{{ message('reconnect') }}
            </label>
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
            <el-switch
              :model-value="wrap"
              size="small"
              active-text="自动换行"
              @change="toggleWrap"
            />
          </template>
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
          <option v-for="n in TERMINAL_HISTORY_POSITIVE_TIERS" :key="n" :value="n">
            历史 {{ n }} 行
          </option>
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
          class="scx-button"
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
        <button
          type="button"
          class="scx-button serial-more btn-primary more-btn"
          @click="more = true"
        >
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
        <button
          type="button"
          class="scx-button btn-primary edit-commands-btn"
          @click="emit('commands')"
        >
          <el-icon><Edit /></el-icon>{{ $t('desktop.editCommands') }}
        </button>
        <button
          type="button"
          class="scx-button icon-only group-loop"
          :class="{ 'stop-btn': repeating }"
          :disabled="!id || !groupCommands.length"
          :title="repeating ? '停止循环' : '循环全组'"
          :aria-label="repeating ? '停止循环' : '循环全组'"
          @click="repeat()"
        >
          <el-icon><VideoPause v-if="repeating" /><VideoPlay v-else /></el-icon>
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
              @change="persistSerial"
            />
          </div>
          <div class="input-wrapper">
            <textarea
              v-model="input"
              class="command-input"
              aria-label="发送内容"
              :aria-invalid="!!preview.error"
              :placeholder="hex ? (newline ? '例如 48 69' : '例如 48 69 0D 0A') : $t('desktop.prompt')"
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
          <div class="send-actions">
            <div class="preview-actions">
              <button
                v-if="!['ssh', 'telnet'].includes(kind)"
                type="button"
                class="scx-button preview-toggle"
                :aria-pressed="showPreview"
                @click="showPreview = !showPreview"
              >预览</button>
              <span v-if="!hex && !preview.error" class="byte-count">
                {{ preview.bytes == null ? '…' : preview.bytes + ' B' }}
              </span>
            </div>
            <button
              type="button"
              class="scx-button primary btn-primary send-btn"
              :disabled="!id || failed || busy || sending || !input.trim() || !!preview.error"
              @click="submit()"
            >
              <el-icon><Promotion /></el-icon>{{ message('send') }}
            </button>
          </div>
        </div>
        <div v-if="showPreview && !['ssh','telnet'].includes(kind) && input.trim() && !preview.error" class="preview-wire">
          <template v-if="detail?.hex">
            <div>{{ detail.bytes }} B　行尾 {{ newline ? ending : '无' }}　校验 {{hex && crcEnabled ? payload?.checksum : '无'}}</div>
            <div>HEX　{{ detail.hex }}</div><div>ASCII　{{ detail.ascii }}</div>
          </template>
          <span v-else>{{ detail?.error || '正在编码…' }}</span>
        </div>
        <div v-if="preview.error" class="send-error" role="status">{{ preview.error }}</div>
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
          <span v-if="payload" class="byte-count">发送 {{ preview.bytes }} B</span>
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
.unseen-rows {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  border: 1px solid var(--accent-blue);
  border-radius: 16px;
  padding: 5px 12px;
  white-space: nowrap;
  background: var(--bg-secondary);
  color: var(--text-primary);
  z-index: 8;
}
.send-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.preview-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.preview-wire {
  max-height: 96px;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
  padding: 5px 8px;
  background: var(--bg-secondary);
  font: 12px/1.55 ui-monospace, Menlo, monospace;
}
.byte-count, .retry-countdown {
  font-size: 12px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.send-error {
  padding-top: 4px;
  font-size: 12px;
  color: var(--el-color-danger);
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
  /* 输出和过滤面板各占一列，浮动控件始终以输出列为定位边界。 */
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: minmax(0, 1fr);
  container-type: size;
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
.scroll-wrapper,
.terminal-find {
  grid-area: 1 / 1 / 2 / 2;
}
.scroll-wrapper .scroll-btn {
  border-radius: 50%;
  border: 1px solid;
  cursor: pointer;
  font-size: 16px;
}
.scroll-wrapper .scroll-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
@container (max-height: 95px) {
  .scroll-wrapper {
    flex-direction: row;
    width: auto;
    right: 12px;
  }
}
.terminal-find {
  position: absolute;
  z-index: 12;
  top: 0;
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
.serial .header-left .serial-actions {
  margin-left: auto;
}
.serial .header-left select {
  width: 108px;
}
@container (max-width: 815px) {
  .serial .param-item :deep(.param-select-baud) {
    width: 90px;
  }
  .serial .bottom-controls :deep(.format-switch .el-switch__core) {
    width: 52px !important;
    min-width: 52px !important;
  }
  .serial .bottom-controls .header-left .scx-button:is(.clear-btn, .connect, .log-btn) {
    width: auto !important;
    min-width: 56px !important;
    margin-inline: 0 !important;
  }
  .serial .bottom-controls .param-row .serial-more {
    width: 48px !important;
    min-width: 48px !important;
  }
  .serial .param-item {
    gap: 3px;
  }
  .serial .param-select {
    width: 48px;
  }
  .serial .param-select[aria-label='校验位'] {
    width: 70px;
  }
  .serial .bottom-controls .param-row :deep(select) {
    padding: 0 19px 0 6px !important;
    background-position:
      calc(100% - 12px) 11px,
      calc(100% - 7px) 11px !important;
  }
  .serial .bottom-controls .header-left,
  .serial .bottom-controls > .param-row {
    gap: 5px;
  }
  .serial .param-label {
    font-size: 12px;
  }
  .serial .param-select-encoding {
    width: 84px;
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
