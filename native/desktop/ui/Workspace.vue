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
import { displayTabs as buildDisplayTabs, markVisitedTool } from './workspaceTabs'
import { createSplitController } from './workspaceSplit'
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
const commandKind = ref('com')
const panels = shallowReactive(new Map())
const fixed = ref(new Set())
const previousTerminal = ref(null)
const lastPane = ref(null)
const storageReady = ref(false)
const terminals = computed(() => tabs.value.filter((t) => !t.tool))
const currentTool = computed(() => (typeof selected.value === 'string' ? selected.value : ''))
const bottomVisible = computed(() => sidebar.value?.showBottomPanel ?? true)
const sidebarVisible = computed(() => sidebar.value?.showConnectionList ?? true)
const connectedCount = computed(() => tabs.value.filter((t) => t.connected).length)
const displayTabs = computed(() => buildDisplayTabs(tabs.value, portsMonitor.devices.value))

function select(key) {
  if (typeof selected.value === 'number' && terminals.value.some((t) => t.key === selected.value))
    previousTerminal.value = selected.value
  if (key === pinned.value)
    pinned.value = previousTerminal.value === key ? null : previousTerminal.value
  selected.value = key
}
function visible(tab) {
  return tab.key === selected.value || tab.key === pinned.value
}
function activePanel() {
  if (currentTool.value) return
  return panels.get(lastPane.value ?? selected.value)
}
// 点击标题栏会转移焦点，记住上一次操作的分屏。切换标签或合并分屏后回到当前标签。
watch([selected, pinned], () => (lastPane.value = null), { flush: 'sync' })
watch(selected, (key) => markVisitedTool(tabs.value, key))

const { toolTab, showTool, switchTab } = createWorkspaceTools({
  tabs,
  selected,
  commandKind,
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
  emitFtpProfile: (endpoint) => emit('ftpProfile', endpoint),
  groupTabs: () => menus.groupTabs()
})
const { add, remove, open, importSerialTabs, rename, disconnect } = sessions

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
  select,
  remove,
  split
})
const { showMenu, pin, action, toggleAll, move, reorder } = menus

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
    remove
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
    storageReady,
    message,
    mcp
  })
}
// 只依赖标签、配置和布局，不订阅帧、接收字节和用户输入。隐藏测试不读写真实存储。
watch(
  () => storageReady.value && snapshot(),
  (layout) => {
    if (!layout) return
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
  tabs,
  terminals,
  selected,
  panels,
  sidebar,
  message,
  invoke,
  select,
  add,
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

// 只读当前操作面板的计数，不把高频收发数据写回标签或布局快照。
const counters = computed(() => {
  const pane = activePanel()
  if (!pane) return null
  const { rx, tx, address, summary } = pane
  return { rx, tx, summary: summary.includes(address) ? summary : address + ' · ' + summary }
})
defineExpose({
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
  add
})
</script>
<template>
  <div class="desk">
    <ConnectionList
      ref="sidebar"
      :tabs="tabs"
      :default-history="defaultHistory"
      @rename="rename"
      @open="open"
      @disconnect="disconnect"
      @tool="emit('action', $event)"
      @error="message = $event"
    />
    <div class="workspace">
      <div v-if="tabs.length" class="tools">
        <TabBar
          :connection-tabs="displayTabs"
          :active-tab-id="String(selected)"
          panel-id="tauri"
          :pinned-tabs="fixed"
          :show-tab-menu="false"
          :tab-menu-position="{ x: 0, y: 0 }"
          :right-clicked-tab="null"
          :has-any-connected="tabs.some((t) => t.locked)"
          :serial-remarks="sidebar?.remarks || {}"
          :get-connection-status="(t) => t.phase"
          @switch-tab="switchTab"
          @tabs-nav-context-menu="showMenu"
          @tab-context-menu="showMenu"
          @toggle-pin-by-button="action"
          @reorder-tabs-with-pin="reorder"
        />
      </div>
      <div v-if="message" role="alert">
        {{ message }} <button class="scx-button" @click="message = ''">关闭</button>
      </div>
      <div
        v-for="tab in tabs.filter((t) => t.tool && t.visited)"
        v-show="selected === tab.key"
        :key="tab.id"
        class="tool-pane"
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
        <slot v-else :name="tab.id" :protocol="commandKind" :active="selected === tab.key" />
      </div>
      <div v-if="!tabs.length" class="empty-tabs-placeholder">
        <div class="logo-container">
          <img :src="logoImage" alt="SuperStudio" class="logo-img" />
          <div class="logo-text">SuperStudio</div>
          <div class="copyright">&copy; 2025 SuperStudio</div>
        </div>
      </div>
      <div
        v-else
        v-show="!currentTool"
        class="panes"
        :class="{ split: pinned !== null }"
        :style="{ flexDirection: direction }"
      >
        <div
          v-if="pinned !== null"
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
          v-show="visible(tab)"
          :key="tab.key"
          :ref="(el) => (el ? panels.set(tab.key, el) : panels.delete(tab.key))"
          :data-panel-key="tab.key"
          :style="
            tab.key === pinned
              ? { order: -1, flex: '0 0 calc(' + ratio * 100 + '% - 3px)' }
              : { order: 1 }
          "
          :active="props.active && !currentTool && visible(tab)"
          :show-bottom="bottomVisible"
          :default-history="tab.history"
          :remarks="sidebar?.remarks"
          :occupied="!!portTab(tabs, tab.comName, portsMonitor.devices.value, tab.key)?.locked"
          :aligned-bottom-height="alignedSplitBottomHeight"
          @pointerdown.capture="lastPane = tab.key"
          @focusin="lastPane = tab.key"
          @label="tab.label = $event"
          @commands="showTool('commands')"
          @syntax="openSyntax"
          @sent="emit('sent', $event)"
          @status="Object.assign(tab, $event)"
          @bottom-size="updateBottomMetrics(tab.key, $event)"
          @bottom-resize="resizeSplitBottom"
          @bottom-reset="resetSplitBottom"
        />
      </div>
    </div>
  </div>
</template>
<style scoped>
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

.panes,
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
.pane-divider {
  order: 0;
  flex: 0 0 6px;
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
.panes.split {
  background: var(--bg-primary);
  overflow: auto;
}
.panes.split :deep(.serial) {
  background: var(--bg-primary);
  min-width: 330px;
  min-height: 260px;
  overflow: auto;
}
.tools {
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
