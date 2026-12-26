<script setup>
import {
  defineAsyncComponent,
  computed,
  shallowReactive,
  ref,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount
} from 'vue'
import { workspaceState } from './workspaceState'
import { portsMonitor } from './serialPorts'
import { desktopMcp } from './mcp'
import { i18n } from '@renderer/locales'
import { shortcutStore, restoreShortcuts } from './shortcuts'
import { preferences, settingsStore } from './settings'
import { enabled } from './settingsSupport'
import { portTab } from './connectionState'
import logoImage from '@renderer/assets/icon.png'
import TabBar from '@renderer/components/app/TabBar.vue'
import ConnectionList from './ConnectionList.vue'
import { changeProfiles, profiles } from './profileStore'
import TerminalPanel from './TerminalPanel.vue'
import { createToolLabels, createWorkspaceTools } from './workspaceTools'
import {
  displayTabs as buildDisplayTabs,
  markVisitedTool,
  paneId,
  selectWorkspaceTab
} from './workspaceTabs'
import {
  WORKBENCH_TAB_DRAG_MIME,
  WORKBENCH_TAB_SOURCE_PANEL_MIME
} from '@superx/shared/workbench/types'
import { getActiveWorkbenchDragSourcePanelId } from '@superx/foundation/workbench/useWorkbenchTabDrag'
import { createSplitController, paneDropTarget } from './workspaceSplit'
import { createTabMenuController } from './workspaceMenu'
import { createWorkspaceSessions } from './workspaceSessions'
import {
  applyWorkspaceLayout,
  buildWorkspaceSnapshot,
  restoreWorkspace,
  saveWorkspaceLayout
} from './workspaceLayout'
import { resolveWorkspaceShortcut, runShortcutCommand } from './workspaceShortcuts'
import { createFailureMonitor } from './workspaceMonitor'
import { createWorkspaceMcpBridge } from './workspaceMcp'
import { runWorkspaceSmoke } from './workspaceSmoke'

const emit = defineEmits(['action', 'sent', 'ftpProfile'])
const props = defineProps({ active: Boolean, ftpLocked: Boolean })
const { invoke } = window.__TAURI__.core
const syntaxRequested = ref(false)
function openSyntax() {
  syntaxRequested.value = true
  showTool('settings')
}
const LabPanel = defineAsyncComponent(() => import('./LabPanel.vue'))
const labRequest = ref(null)
const labVisible = ref(false)
const labStatus = ref('')
function openLab(section, value) {
  labRequest.value = { section, value }
  labVisible.value = true
}
const SettingsPage = defineAsyncComponent(() => import('@renderer/components/SettingsPage.vue'))
const ShortcutsPage = defineAsyncComponent(() => import('@renderer/components/ShortcutsPage.vue'))
const sidebar = ref(null)
const message = ref('')
const defaultHistory = computed(() => preferences.value.terminalHistoryLines)
const tools = createToolLabels(navigator.platform)
const tabs = ref([])
const selected = ref(0)
const pinned = ref(null)
const direction = ref('row')
const ratio = ref(0.5)
const panels = shallowReactive(new Map())
const fixed = ref(new Set())
const previousTerminal = ref(null)
const storageReady = ref(false)
const preserveLayout = ref(false)
const terminals = computed(() => tabs.value.filter((t) => !t.tool))
const currentTool = computed(() => (typeof selected.value === 'string' ? selected.value : ''))
const bottomVisible = computed(() => sidebar.value?.showBottomPanel ?? true)
const sidebarVisible = computed(() => sidebar.value?.showConnectionList ?? true)
const connectedCount = computed(() => tabs.value.filter((t) => t.connected).length)
const displayTabs = computed(() => buildDisplayTabs(tabs.value, portsMonitor.devices.value))

const selection = { tabs, selected, pinned, previousTerminal }
function select(key) {
  selectWorkspaceTab(selection, key)
}
function visible(tab) {
  return tab.key === selected.value || tab.key === pinned.value
}
// 最大化只改变显示，原分组、分隔比例和另一侧的会话都保留在原位。
const maximized = ref(false)
watch(pinned, (key) => {
  if (key === null) maximized.value = false
})
function displayed(tab) {
  return maximized.value ? tab.key === selected.value : visible(tab)
}
async function focusOther() {
  if (pinned.value === null) return
  const key = pinned.value
  select(key)
  await nextTick()
  if (selected.value !== key) return
  const page = document.querySelector('[data-panel-key="' + key + '"]')
  const target = page?.querySelector('.keyboard') ?? page
  target?.focus({ preventScroll: true })
}
function tabGesture(event, bar) {
  const element = event.target.closest('[data-tab-id]')
  const tab = tabs.value.find(t => t.id === element?.dataset.tabId)
  if (event.button === 1) {
    if (tab) void remove(tab)
    return
  }
  if (event.button !== 0 || event.target.closest('button, input, select')) return
  if (!element) add(true, bar.id === 'panel-1')
  else if (tab && pinned.value !== null) {
    select(tab.key)
    maximized.value = !maximized.value
  }
}
function activePanel() {
  return panels.get(selected.value)
}
// 只响应可见内容的操作。后台异步挂载或旧控件补发的 focusin 不能切走当前标签。
function activate(tab) {
  if (displayed(tab)) select(tab.key)
}
const paneBars = computed(() => {
  const sides = pinned.value === null ? ['panel-0'] : ['panel-0', 'panel-1']
  return sides.map((id) => {
    const items = displayTabs.value.filter((tab) => paneId(tab) === id)
    return { id, items, active: items.find(visible) }
  })
})
watch([selected, pinned], (keys) => {
  for (const key of keys) markVisitedTool(tabs.value, key)
})

// Ctrl+Tab 或菜单换栏时，旧面板仍可见，浏览器不会自动撤销其输入焦点。
// 只释放旧页的焦点，不能让直接输入继续写到原设备，也不能抢走新页或弹窗的焦点。
watch(selected, (key) => {
  const focused = document.activeElement
  const page = focused?.closest('[data-panel-key]')
  if (page && page.dataset.panelKey !== String(key)) focused.blur()
})

const { toolTab, showTool, openCommands, switchTab } = createWorkspaceTools({
  tabs,
  selected,
  select,
  tools,
  translate: (key, fallback) => i18n.global.t(key, fallback)
})

// 标签操作和分屏控制器共享同一组 refs；通过回调在调用时读取彼此方法，避免初始化顺序耦合。
const sessions = createWorkspaceSessions({
  invoke,
  nextTick,
  portsMonitor,
  tabs,
  terminals,
  selected,
  pinned,
  previousTerminal,
  fixed,
  panels,
  message,
  sidebar,
  defaultHistory,
  isFtpLocked: () => props.ftpLocked,
  select,
  visible,
  showTool,
  tools,
  profiles,
  openCommands,
  emitFtpProfile: (endpoint) => emit('ftpProfile', endpoint),
  groupTabs: () => menus.groupTabs()
})
const { add, remove, reopen, canReopen, open, importSerialTabs, rename, disconnect } = sessions

const splitter = createSplitController({
  tabs,
  terminals,
  selected,
  pinned,
  direction,
  ratio,
  currentTool,
  panels,
  defaultHistory,
  visible,
  add,
  nextTick,
  setMessage: (text) => (message.value = text)
})
const {
  alignedBottomHeight: alignedSplitBottomHeight,
  updateBottomMetrics,
  resizeSplitBottom,
  resetSplitBottom,
  resizeSplit,
  adjustSplit
} = splitter
const split = splitter.split

const menus = createTabMenuController({
  tabs,
  fixed,
  selected,
  pinned,
  terminals,
  panels,
  sidebar,
  message,
  translate: (key) => i18n.global.t(key),
  remove,
  appearance: tab => openLab('工作区', tab.key),
  splitToNewPanel: splitter.splitToNewPanel
})
const { showMenu, pin, action, toggleAll, move, reorder } = menus

// 同栏拖动留给 WorkbenchTabBar 排序。跨栏时在捕获阶段接管，防止编辑器把标签 ID 当文本插入。
const dropZone = ref(null)
function dragTab(event) {
  const transfer = event.dataTransfer
  const source = getActiveWorkbenchDragSourcePanelId()
  if (!source || !transfer?.types.includes(WORKBENCH_TAB_DRAG_MIME)) return
  const side = event.target.closest('[data-pane]')?.dataset.pane
  const bar = event.target.closest('.workbench-tab-bar')
  const split = pinned.value !== null
  const target =
    tabs.value.length > 1 && (!bar || split)
      ? paneDropTarget(
          event.currentTarget.getBoundingClientRect(),
          event.clientX,
          split,
          side,
          source
        )
      : null
  dropZone.value = event.type === 'drop' ? null : target
  if (bar && !target) return
  event.preventDefault()
  event.stopPropagation()
  if (event.type === 'dragover') {
    transfer.dropEffect = target ? 'move' : 'none'
    return
  }
  if (!target || transfer.getData(WORKBENCH_TAB_SOURCE_PANEL_MIME) !== source) return
  const id = transfer.getData(WORKBENCH_TAB_DRAG_MIME)
  const tab = tabs.value.find((t) => t.id === id)
  if (tab && paneId(tab) === source) splitter.moveToPane(tab, target)
}
function leavePane(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dropZone.value = null
}

const mcp = desktopMcp(
  createWorkspaceMcpBridge({
    nextTick,
    tabs,
    terminals,
    selected,
    panels,
    profiles,
    portsMonitor,
    storageReady,
    add,
    remove: (tab) => remove(tab, false)
  })
)

const layoutContext = {
  tabs,
  add,
  fixed,
  previousTerminal,
  pinned,
  selected,
  direction,
  ratio,
  toolTab,
  profiles,
  panels,
  nextTick
}
const restoreLayout = (layout) => applyWorkspaceLayout(layout, layoutContext)
const snapshot = () =>
  buildWorkspaceSnapshot({
    tabs,
    panels,
    fixed,
    selected,
    previousTerminal,
    pinned,
    direction,
    ratio,
    tools
  })
async function restore() {
  await restoreWorkspace({
    invoke,
    restoreShortcuts,
    sidebar,
    tools,
    restoreLayout,
    storage: localStorage,
    preserveLayout,
    storageReady,
    message,
    mcp
  })
}
// 只依赖标签、配置和布局，不订阅帧、接收字节和用户输入。隐藏测试不读写真实存储。
watch(
  () => storageReady.value && snapshot(),
  (layout) => {
    // 损坏文件无法恢复任何标签时，等用户创建有效布局后再覆盖。
    if (!layout || (preserveLayout.value && !layout.tabs.length)) return
    preserveLayout.value = false
    if (!saveWorkspaceLayout(localStorage, layout)) message.value = '无法保存工作区布局'
  },
  { flush: 'post' }
)

// 没有连接时不安排定时器。窗口隐藏期间仍检查后台设备是否断开。
const failures = createFailureMonitor({
  invoke,
  terminals,
  panels,
  setMessage: (text) => (message.value = text)
})
const checkFailures = failures.check
watch(
  () => terminals.value.some((t) => t.session),
  (connected) => failures.sync(connected)
)

const shortcutApi = {
  openLab,
  tabs,
  terminals,
  selected,
  panels,
  sidebar,
  message,
  invoke,
  select,
  add,
  reopen,
  focusOther,
  split,
  toggleAll,
  pin,
  move,
  remove,
  showTool
}
function shortcut(event) {
  const result = resolveWorkspaceShortcut(event, {
    active: props.active,
    split: pinned.value !== null,
    currentTool: currentTool.value,
    panels,
    activePanel,
    documentRef: document
  })
  if (!result) return
  if (result.kind === 'panel') {
    // 分屏时只改动焦点所在面板，不把字号或搜索按键发给另一侧或设备。
    if (result.command === 'Terminal:find') result.panel.showFind()
    else result.panel.zoom(result.zoom)
    return
  }
  return runShortcutCommand(result.command, shortcutApi)
}
onMounted(() => window.addEventListener('keydown', shortcut, true))
onBeforeUnmount(() => {
  failures.dispose()
  window.removeEventListener('keydown', shortcut, true)
})

const smokeContext = {
  openLab,
  invoke,
  nextTick,
  message,
  tabs,
  fixed,
  selected,
  pinned,
  ratio,
  panels,
  terminals,
  bottomVisible,
  connectedCount,
  sidebar,
  visible,
  add,
  remove,
  open,
  split,
  showTool,
  select,
  action,
  pin,
  disconnect,
  snapshot,
  restoreLayout,
  tools,
  checkFailures,
  profiles,
  changeProfiles,
  preferences,
  mcp
}
function smoke() {
  return runWorkspaceSmoke(smokeContext)
}

const labTargets = computed(() => displayTabs.value.filter(t => !t.tool).map(t => ({
  key: t.key, name: t.name, id: t.session, connected: t.connected, color: t.color, nickname: t.nickname,
  protocol: t.connectionType, encoding: panels.get(t.key)?.snapshot().endpoint.encoding
})))
function tabStatus(tab, status) {
  if (status.connected && (!tab.connected || tab.session !== status.session)) {
    tab.since = Date.now()
    sidebar.value?.recent?.(tab.label, status.comName)
  }
  Object.assign(tab, status)
}
watch(selected, key => {
  const tab = tabs.value.find(t => t.key === key)
  if (tab?.alert) tab.alert = false
})
async function applySaved(input) {
  const layout = workspaceState(input, tools)
  if (!layout?.tabs.length) throw new Error('工作区为空或已损坏')
  if (props.ftpLocked || tabs.value.some(t => t.locked || t.busy || t.session)) throw new Error('请先关闭活动连接和传输')
  // 先校验、再整体替换；卸载旧面板后才恢复，避免旧组件覆盖新标签的 ref。
  tabs.value = []
  fixed.value.clear()
  previousTerminal.value = pinned.value = null
  selected.value = 0
  await nextTick()
  await restoreLayout(layout)
}
const labApi = {
  inspect: hex => openLab('报文', hex),
  async connectMock(port) {
    const label = '模拟设备 ' + port
    await open({ label, endpoint: { kind: 'tcp', host: '127.0.0.1', port } })
    const tab = terminals.value.find(t => t.key === selected.value && t.label === label)
    if (tab?.connected) return tab.session
  },
  snapshot, applySaved, activePanel,
  alert(id) {
    const tab = terminals.value.find(t => t.session === id)
    if (tab && tab.key !== selected.value) tab.alert = true
  },
  rename(key, nickname, color) {
    const tab = terminals.value.find(t => t.key === key)
    if (tab) Object.assign(tab, { nickname: nickname.trim().slice(0, 48), color })
  }
}
const rates = ref('')
let sample, rateTimer
function sampleRates() {
  const pane = activePanel()
  const tab = terminals.value.find(t => t.key === selected.value)
  const now = Date.now()
  if (!pane || !tab?.connected) { sample = null; rates.value = ''; return }
  const seconds = Math.floor((now - tab.since) / 1000)
  const rate = key => sample?.id === tab.session && now > sample.at
    ? Math.max(0, Math.round((pane[key] - sample[key]) * 1000 / (now - sample.at))) : 0
  rates.value = rate('rx') + '↓ ' + rate('tx') + '↑ B/s · ' +
    [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
  sample = { id: tab.session, rx: pane.rx, tx: pane.tx, at: now }
}
watch([selected, () => terminals.value.find(t => t.key === selected.value)?.connected], sampleRates, { flush: 'post' })
onMounted(() => { rateTimer = setInterval(sampleRates, 1000) })
onBeforeUnmount(() => clearInterval(rateTimer))

// 只读当前操作面板的计数，不把高频收发数据写回标签或布局快照。
const counters = computed(() => {
  const pane = activePanel()
  if (!pane) return null
  const { rx, tx, address, summary } = pane
  return { rx, tx, summary: summary.includes(address) ? summary : address + ' · ' + summary }
})
defineExpose({
  openLab, labStatus, rates,
  counters,
  smoke,
  restore,
  connectedCount,
  visiblePorts: computed(() => sidebar.value?.visiblePorts ?? 0),
  sidebarVisible,
  toggleSidebar: () => sidebar.value.toggle(),
  showTool,
  showFind: () => activePanel()?.showFind(),
  chooseFont: (anchor) => activePanel()?.chooseFont(anchor),
  chooseFontSize: (anchor) => activePanel()?.chooseFontSize(anchor),
  saveLog: () => panels.get(selected.value)?.saveLog(),
  toggleMode: () => panels.get(selected.value)?.toggleMode(),
  toggleNumbers: () => panels.get(selected.value)?.toggleNumbers(),
  toggleWrap: () => panels.get(selected.value)?.toggleWrap(),
  bottomVisible,
  toggleBottom: () => sidebar.value.toggleBottom(),
  create: () => sidebar.value.edit(),
  importSerialTabs,
  importConnections: () => sidebar.value.command('import'),
  split,
  hasTabs: computed(() => !!terminals.value.length && !currentTool.value),
  isSplit: computed(() => pinned.value !== null),
  focusOther,
  canReopen,
  reopen,
  add
})
</script>
<template>
  <div class="desk">
    <ConnectionList
      ref="sidebar"
      :tabs="tabs"
      :storage-ready="storageReady"
      :default-history="defaultHistory"
      @rename="rename"
      @open="open"
      @disconnect="disconnect"
      @tool="emit('action', $event)"
      @error="message = $event"
    />
    <div class="workspace">
      <div v-if="message" role="alert">
        {{ message }} <button class="scx-button" @click="message = ''">关闭</button>
      </div>
      <div v-if="!tabs.length" class="empty-tabs-placeholder" @dblclick="add()">
        <div class="logo-container">
          <img :src="logoImage" alt="SuperStudio" class="logo-img" />
          <div class="logo-text">SuperStudio</div>
          <div class="copyright">&copy; 2025 SuperStudio</div>
        </div>
      </div>
      <div
        v-else
        class="panes"
        :class="{ split: pinned !== null && !maximized, maximized, stacked: direction === 'column' }"
        :style="{ '--split-size': ratio * 100 + '%' }"
        @dragover.capture="dragTab"
        @drop.capture="dragTab"
        @dragend.capture="dropZone = null"
        @dragleave="leavePane"
      >
        <div
          v-for="bar in paneBars"
          v-show="!maximized || bar.active?.key === selected"
          :key="bar.id"
          :data-pane="bar.id"
          class="tools"
          :class="{ focused: bar.active?.key === selected }"
          @mousedown.middle.prevent
          @mouseup.middle.prevent="tabGesture($event, bar)"
          @dblclick="tabGesture($event, bar)"
        >
          <TabBar
            :connection-tabs="bar.items"
            :active-tab-id="bar.active?.id || ''"
            :panel-id="bar.id"
            :pinned-tabs="fixed"
            :show-tab-menu="false"
            :tab-menu-position="{ x: 0, y: 0 }"
            :right-clicked-tab="null"
            :has-any-connected="bar.items.some((t) => t.locked)"
            :serial-remarks="sidebar?.remarks || {}"
            :get-connection-status="(t) => t.phase"
            @switch-tab="switchTab"
            @tabs-nav-context-menu="showMenu($event, bar.active)"
            @tab-context-menu="showMenu"
            @toggle-pin-by-button="action"
            @reorder-tabs-with-pin="reorder"
          />
        </div>
        <div
          v-for="tab in tabs.filter((t) => t.tool && t.visited)"
          v-show="displayed(tab)"
          :key="tab.id"
          tabindex="-1"
          class="tool-pane"
          :data-panel-key="tab.key"
          :data-pane="paneId(tab)"
          @pointerdown.capture="activate(tab)"
          @focusin="activate(tab)"
        >
          <SettingsPage
            v-if="tab.id === 'settings'"
            :store="settingsStore"
            :syntax-requested="syntaxRequested"
            :enabled="enabled"
            :mcp="mcp"
            @syntax-opened="syntaxRequested = false"
          />
          <ShortcutsPage v-else-if="tab.id === 'shortcuts'" :store="shortcutStore" />
          <slot
            v-else-if="tab.protocol"
            name="commands"
            :protocol="tab.protocol"
            :open-protocol="(protocol) => openCommands(protocol, tab)"
            :active="displayed(tab)"
          />
          <slot v-else :name="tab.id" :active="displayed(tab)" />
        </div>
        <div
          v-if="pinned !== null && !maximized"
          class="pane-divider"
          role="separator"
          tabindex="0"
          aria-label="调整分屏比例"
          :aria-orientation="direction === 'row' ? 'vertical' : 'horizontal'"
          aria-valuemin="20"
          aria-valuemax="80"
          :aria-valuenow="Math.round(ratio * 100)"
          title="拖动调整比例，双击平分"
          @keydown="adjustSplit"
          @pointerdown.prevent="$event.currentTarget.setPointerCapture($event.pointerId)"
          @pointermove="resizeSplit"
          @dblclick="ratio = 0.5"
        />
        <TerminalPanel
          v-for="tab in terminals"
          v-show="displayed(tab)"
          :key="tab.key"
          :ref="(el) => (el ? panels.set(tab.key, el) : panels.delete(tab.key))"
          tabindex="-1"
          :data-panel-key="tab.key"
          :data-pane="paneId(tab)"
          :active="props.active && displayed(tab)"
          :show-bottom="bottomVisible"
          :default-history="tab.history"
          :remarks="sidebar?.remarks"
          :occupied="!!portTab(tabs, tab.comName, portsMonitor.devices.value, tab.key)?.locked"
          :aligned-bottom-height="maximized ? null : alignedSplitBottomHeight"
          @pointerdown.capture="activate(tab)"
          @focusin="activate(tab)"
          @label="tab.label = $event"
          @commands="openCommands(tab.connectionType)"
          @syntax="openSyntax"
          @sent="emit('sent', $event)"
          @convert="openLab('报文', $event)"
          @status="tabStatus(tab, $event)"
          @bottom-size="updateBottomMetrics(tab.key, $event)"
          @bottom-resize="resizeSplitBottom"
          @bottom-reset="resetSplitBottom"
        />
        <div v-if="dropZone" class="split-drop-zone" :data-pane="dropZone">
          <span>{{ $t(pinned === null ? 'tabs.dragToSplit' : 'tabs.dragToMove') }}</span>
        </div>
      </div>
    </div>
    <LabPanel
      v-if="labRequest" v-show="labVisible" :request="labRequest" :sessions="labTargets"
      :selected="selected" :api="labApi" :storage-ready="storageReady"
      @close="labVisible = false" @status="labStatus = $event" />
  </div>
</template>
<style scoped>
.desk { position: relative; }
.tool-pane {
  display: flex;
  flex-direction: column;
  overflow: auto;
  min-height: 0;
  flex: 1;
}
.empty-tabs-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--empty-placeholder-bg);
}

.logo-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.logo-container .logo-img {
  width: 96px;
  height: 96px;
  object-fit: contain;
  filter: var(--logo-img-shadow);
}

.logo-container .logo-text {
  font-size: 24px;
  font-weight: 700;
  color: var(--empty-logo-text);
  letter-spacing: 2px;
  text-shadow: var(--logo-text-shadow);
}

.logo-container .copyright {
  font-size: 12px;
  color: var(--empty-copyright);
  margin-top: 8px;
}

.desk,
.workspace {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex: 1;
}
.workspace {
  flex-direction: column;
}
/* 两侧共用一层带 key 的组件，只移动网格位置。跨栏拖动不卸载终端、工具页或会话。 */
.panes {
  display: grid;
  flex: 1;
  min-width: 0;
  min-height: 0;
  grid-template: 'tabs' 32px 'primary' minmax(0, 1fr) / minmax(0, 1fr);
}
.panes.split {
  grid-template:
    'tabs divider other-tabs' 32px
    'primary divider secondary' minmax(260px, 1fr)
    / max(330px, calc(var(--split-size) - 3px)) 6px minmax(330px, 1fr);
  overflow: auto;
  background: var(--bg-primary);
}
.panes.split.stacked {
  grid-template:
    'tabs' 32px
    'primary' max(260px, calc(var(--split-size) - 35px))
    'divider' 6px
    'other-tabs' 32px
    'secondary' minmax(260px, 1fr)
    / minmax(330px, 1fr);
}
[data-pane='panel-0'] {
  grid-area: primary;
}
[data-pane='panel-1'] {
  grid-area: secondary;
}
.tools[data-pane='panel-0'] {
  grid-area: tabs;
}
.tools[data-pane='panel-1'] {
  grid-area: other-tabs;
}
.panes.maximized > [data-pane] {
  grid-area: primary;
}
.panes.maximized > .tools[data-pane] {
  grid-area: tabs;
}
.split .tools.focused :deep(.tab-item.active) {
  box-shadow: inset 0 2px var(--accent-blue);
}
.split-drop-zone {
  pointer-events: none;
  z-index: 50;
  display: grid;
  place-items: center;
  margin: 4px;
  border-radius: 6px;
  border: 2px dashed var(--split-drop-zone-border);
  background: var(--split-drop-zone-bg);
}
.panes:not(.split) .split-drop-zone {
  grid-area: primary;
  justify-self: end;
  width: 35%;
}
.split-drop-zone span {
  padding: 6px 10px;
  font-size: 13px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border-radius: 6px;
}
.pane-divider {
  grid-area: divider;
  touch-action: none;
  background: var(--border-primary);
  cursor: col-resize;
}
.pane-divider[aria-orientation='horizontal'] {
  cursor: row-resize;
}
.pane-divider:hover,
.pane-divider:focus-visible {
  background: var(--action-focus);
}
.panes.split :deep(.serial) {
  background: var(--bg-primary);
  min-width: 330px;
  min-height: 260px;
  overflow: auto;
}
.tools {
  min-width: 0;
  display: flex;
  align-items: center;
  background: var(--bg-secondary);
  color: var(--text-primary);
}
.tools :deep(.workbench-tab-bar) {
  flex: 1;
  min-width: 0;
  width: auto;
}
.tools :deep(.tab-item) {
  flex-shrink: 0;
  max-width: min(320px, 46vw);
  padding-right: 26px;
}
.tools :deep(.tab-name) {
  font-size: 13px;
}
.tools button {
  white-space: nowrap;
  background: transparent;
  border: 0;
  color: inherit;
  padding: 4px 10px;
}
.tools button:hover {
  background: var(--bg-hover);
}
.dot {
  color: #55d881;
}
@media (max-width: 850px) {
  .desk :deep(.sidebar-layout) {
    width: 210px !important;
  }
}
</style>
