<script setup>
import { installNotifications, notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import NotificationCenter from '@superx/foundation/shell/NotificationCenter.vue'
import { useI18n } from 'vue-i18n'
import { observeTheme, restoreTerminalTheme, toggleBlack } from './terminalTheme'
import { preferences, loadSettings, maintenance } from './settings'
import { defineAsyncComponent, nextTick, onMounted, onBeforeUnmount, ref } from 'vue'

import WindowTitleBar from '@superx/foundation/shell/WindowTitleBar.vue'
import ThemeSwitcher from '@superx/foundation/theme/ThemeSwitcher.vue'
import LayoutToggle from '@superx/foundation/shell/LayoutToggle.vue'
import StatusBar from '@superx/foundation/shell/StatusBar.vue'
import AboutDialog from '@renderer/components/AboutDialog.vue'
import UpdateDialog from './UpdateDialog.vue'
import { ElMessageBox } from 'element-plus'
import ResourceMonitor from '@superx/foundation/shell/ResourceMonitor.vue'
import DesktopMenu from './DesktopMenu.vue'
import { portsMonitor } from './serialPorts'
import AppShell from '@superx/foundation/shell/AppShell.vue'
import FtpPanel from './FtpPanel.vue'
import Workspace from './Workspace.vue'
import { changeBook, restoreCommands } from './commands'
import { createDocumentVisibility } from './appEnvironment'
import { createAppUpdater } from './appUpdater'
import { createLogViewer } from './appLogViewer'
import { createAppActions } from './appMenu'
import { createAppBootstrap } from './appBootstrap'
import { runAppSmoke } from './appSmoke'
const FtpServer = defineAsyncComponent(() => import('./FtpServer.vue'))
const VirtualPorts = defineAsyncComponent(() => import('./VirtualPorts.vue'))
const Guide = defineAsyncComponent(() => import('./Guide.vue'))
const AsciiTable = defineAsyncComponent(() => import('@renderer/components/AsciiTable.vue'))
const ConfigZip = defineAsyncComponent(() => import('./ConfigZip.vue'))
const LegacyImport = defineAsyncComponent(() => import('./LegacyImport.vue'))
const CommandPage = defineAsyncComponent(() => import('./CommandPage.vue'))

const version = __SCX_VERSION__
const { invoke } = window.__TAURI__.core
const desktop = ref(false)
const smokeMode = ref(false)
const { visible, start: startVisibility, stop: stopVisibility } = createDocumentVisibility(document)
const stopTheme = observeTheme()
const devices = portsMonitor.devices
const transferVisible = ref(false)
const migrating = ref(false)
const commandRevision = ref(0)
const ftpPanel = ref(null)
const ftpProfile = ref(null)
const about = ref(false)
const update = ref(false)
const updater = ref(null)
const panel = ref(null)

const { file, input, active, page, pages, busy, error, body, count, open, search } =
  createLogViewer({ invoke, nextTick })
const lastSent = ref('')
// 资源数值由 ResourceMonitor 定时拉取：这里只提供按需读取入口，供其轮询与 smoke 校验复用。
const fetchResources = () => invoke('resources')
const help = ref('')
const wiki = __APP_WIKI_URL__

const updateChecker = createAppUpdater({
  invoke,
  version,
  preferences,
  getUpdater: () => updater.value
})
const updates = updateChecker.updates

const { openLink, menuAction } = createAppActions({
  importFailed: (message) => void notify.event('configFailed', message),
  invoke,
  maintenance,
  confirm: (message, title) => ElMessageBox.confirm(message, title),
  reportError: (message) => notify.error(message),
  storage: localStorage,
  reload: () => window.location.reload(),
  toggleBlack,
  desktop,
  about,
  transferVisible,
  migrating,
  panel,
  logViewer: { open },
  startManualCheck: updateChecker.startManualCheck,
  issuesUrl: __APP_ISSUES_URL__
})

const bootstrap = createAppBootstrap({
  invoke,
  windowRef: window,
  nextTick,
  loadSettings,
  restoreTerminalTheme,
  restoreCommands,
  panel,
  desktop,
  smokeMode,
  help,
  error,
  reportError: (message) => notify.error(message),
  scheduleUpdate: updateChecker.scheduleUpdate,
  runSmoke: () =>
    runAppSmoke({
      invoke,
      nextTick,
      preferences,
      changeBook,
      panel,
      ftpPanel,
      version,
      fetchResources,
      menuAction,
      file,
      page,
      error,
      input,
      open,
      search
    })
})

const { t } = useI18n()
const noticeCenter = ref(null)
let disposeNotifications
onMounted(() => {
  disposeNotifications = installNotifications({
    center: noticeCenter.value,
    preferences: () => preferences.value,
    translate: t,
    background: () => document.hidden || !document.hasFocus(),
    permission: async (request) => {
      // 隐藏窗口和恢复测试都不能弹出系统授权或向真实桌面发送提醒。
      if (!desktop.value) return false
      if (await invoke('plugin:notification|is_permission_granted')) return true
      return request && (await invoke('plugin:notification|request_permission')) === 'granted'
    },
    send: (body) => invoke('plugin:notification|notify', { options: { title: 'SuperConnectX', body } })
  })
  startVisibility()
  bootstrap.boot().then(() => {
    // 导入会重载页面。只保存一次性标记，在新配置和宿主都已就绪后提示。
    if (desktop.value && sessionStorage.getItem('scx.imported')) {
      sessionStorage.removeItem('scx.imported')
      void notify.event('config', '已导入配置')
    }
  })
})
onBeforeUnmount(() => {
  disposeNotifications?.()
  stopVisibility()
  stopTheme()
  bootstrap.dispose()
  updateChecker.dispose()
})
</script>

<template>
  <NotificationCenter
    ref="noticeCenter"
    :position="preferences.notificationPosition"
    :clear-all-label="t('terminal.clearAll')"
    :close-label="t('common.close')"
  />
  <AppShell>
    <template #titlebar>
      <WindowTitleBar :is-maximized="false" :show-window-controls="false">
        <template #left>
          <DesktopMenu :has-tabs="panel?.hasTabs" :can-reopen="panel?.canReopen" :is-split="panel?.isSplit" @action="menuAction" />
        </template>
        <template #right>
          <LayoutToggle
            variant="sidebar"
            :visible="panel?.sidebarVisible"
            title="切换侧栏"
            @toggle="panel.toggleSidebar()"
          />
          <LayoutToggle
            variant="bottom"
            :visible="panel?.bottomVisible"
            title="切换底部面板"
            @toggle="panel.toggleBottom()"
          />
          <ThemeSwitcher
            v-if="desktop"
            title="切换主题"
            panel-title="主题"
            dark-label="深色"
            light-label="浅色"
            storage-key="scx.theme"
          />
        </template>
      </WindowTitleBar>
    </template>
    <template #statusbar>
      <StatusBar>
        <template #left
          ><div class="resource-info">
            <ResourceMonitor
              v-if="(desktop && visible) || smokeMode"
              mem-label="内存"
              show-breakdown
              :fetcher="fetchResources"
            /></div
        ></template>
        <template #center
          ><span
            class="summary port-count"
            title="当前列表中的串口数 / 检测到的串口总数，已连接数包含网络终端"
          >
            串口 {{ panel?.visiblePorts ?? 0
            }}<template v-if="panel?.visiblePorts !== devices.length"
              >/{{ devices.length }}</template
            >　已连接 {{ panel?.connectedCount || 0 }}
          </span>
          <span v-if="panel?.counters" class="session-counters" :title="panel.counters.summary">
            <span class="rx">RX {{ panel.counters.rx }}</span>
            <span class="tx">TX {{ panel.counters.tx }}</span>
            <span class="rates">{{ panel.rates }}</span>
          </span></template
        >
        <template #right
          ><button v-if="panel" class="lab-entry" title="查看当前串口收发活动与波形" @click="panel.openLab('示波')">示波</button>
          <button v-if="panel" class="lab-entry" :class="{running: panel.labStatus}" @click="panel.openLab()">调试台{{ panel.labStatus }}</button>
          <span v-if="lastSent" class="command-status">已发送 {{ lastSent }}</span
          ><span v-else class="summary">SuperConnectX {{ version }}</span></template
        >
      </StatusBar>
    </template>
    <div class="desktop">
      <datalist id="scx-baud-rates">
        <option v-for="rate in preferences.supportedBaudRates" :key="rate" :value="rate" />
      </datalist>

      <Workspace
        ref="panel"
        :active="!desktop || visible"
        :ftp-locked="ftpPanel?.locked"
        @ftp-profile="ftpProfile = $event"
        @sent="lastSent = $event"
        @action="menuAction"
      >
        <template #doc><Guide @online="openLink(wiki)" /></template>
        <template #ascii><AsciiTable /></template>
        <template #commands="{ protocol, openProtocol, active: commandsActive }">
          <CommandPage
            :revision="commandRevision"
            :protocol="protocol"
            :active="commandsActive"
            @open-protocol="openProtocol"
            @imported="commandRevision++"
          />
        </template>
        <template #ftpServer
          ><FtpServer :profile="ftpProfile" @consumed="ftpProfile = null"
        /></template>
        <template #virtualPorts><VirtualPorts /></template>
        <template #ftp
          ><FtpPanel ref="ftpPanel" :profile="ftpProfile" @consumed="ftpProfile = null"
        /></template>
        <template #logs>
          <div class="topbar">
            <button class="scx-button push" :disabled="!!busy" @click="open(true)">示例日志</button>
            <button class="scx-button primary" :disabled="!!busy" @click="open(false)">
              打开日志
            </button>
          </div>
          <div v-if="error" role="alert">{{ error }}</div>
          <section v-if="!file" class="empty">
            <div class="sample" aria-hidden="true">
              <span>01</span> INFO　设备正常<br /><span>02</span>
              <mark>ERROR</mark> 接收超时<br /><span>03</span>
              INFO　恢复连接
            </div>
            <h1>在日志中定位问题</h1>
            <p>选择本地 UTF-8 文本文件，按关键词查找原始行号和字节偏移。</p>
            <button :disabled="!!busy" class="scx-button primary" @click="open(false)">
              {{ busy || '选择日志文件' }}
            </button>
            <button class="scx-button" :disabled="!!busy" @click="open(true)">
              试用 10 万行示例
            </button>
          </section>
          <template v-else>
            <article>
              <h2 :title="file.name">{{ file.name }}</h2>
              <p>
                {{ count(file.lines) }} 行　 ·　{{ count(file.bytes) }} 字节　 ·　索引耗时
                {{ file.millis }} ms
              </p>
              <form @submit.prevent="search()">
                <input
                  v-model="input"
                  :disabled="!!busy"
                  aria-label="关键词"
                  placeholder="输入关键词，区分大小写"
                />
                <button class="scx-button primary" :disabled="!!busy || !input">
                  {{ busy || '检索' }}
                </button>
              </form>
            </article>
            <div ref="body" class="results">
              <table v-if="page?.hits.length">
                <thead>
                  <tr>
                    <th>行号</th>
                    <th>字节偏移</th>
                    <th>匹配内容</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="hit in page.hits" :key="hit.line">
                    <td>{{ hit.line }}</td>
                    <td>{{ hit.offset }}</td>
                    <td>
                      {{ hit.before }}<mark>{{ active }}</mark
                      >{{ hit.after }}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p v-else class="center">
                {{ busy || (page ? '未找到匹配的行' : '输入关键词开始检索') }}
              </p>
            </div>
            <footer v-if="page">
              <span
                >本页 {{ page.hits.length }} 行　 ·　检索耗时
                {{ (page.micros / 1000).toFixed(2) }} ms</span
              >
              <button
                class="scx-button push"
                :disabled="!!busy || pages.length < 2"
                @click="search(-1)"
              >
                上一页
              </button>
              第 {{ pages.length }} 页
              <button class="scx-button" :disabled="!!busy || !page.next" @click="search(1)">
                下一页
              </button>
            </footer>
          </template>
        </template>
      </Workspace>
    </div>
  </AppShell>
  <!-- 隐藏 WebView 会暂停动画帧，回归时保留关闭事件并禁用过渡动画。 -->
  <AboutDialog
    v-model="about"
    :transition="desktop ? undefined : { name: 'dialog-fade', css: false }"
    :app-version="version"
    :open-link="openLink"
  />
  <ConfigZip v-if="transferVisible" v-model="transferVisible" />
  <LegacyImport
    v-if="migrating"
    v-model="migrating"
    :testing="smokeMode"
    :restore-tabs="panel.importSerialTabs"
    @commands="commandRevision++"
  />
  <UpdateDialog ref="updater" v-model="update" :desktop="updates" />
  <el-dialog :model-value="!!help" title="设置读取失败" width="400px" @close="help = ''">
    <p>{{ error }}</p>
  </el-dialog>
</template>

<style>
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font:
    14px/1.5 system-ui,
    sans-serif;
  color: var(--text-primary);
  background: var(--bg-primary);
}
@media (max-width: 790px) {
  .status-bar .status-bar-right {
    display: none;
  }
  .status-bar .status-bar-center {
    justify-content: flex-end;
  }
}
.lab-entry { font: inherit; color: inherit; border: 0; cursor: pointer; background: transparent; padding: 0 7px; }
.lab-entry:hover { text-decoration: underline; }
.lab-entry.running { background: #137d71; color: white; }
@media (max-width: 1180px) { .rates { display: none; } }
.session-counters {
  display: inline-flex;
  gap: 10px;
  margin-inline: 12px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.session-counters .rx { color: var(--session-online); }
.session-counters .tx { color: var(--session-tx); }
@media (max-width: 900px) {
  .status-bar .port-count:has(+ .session-counters) { display: none; }
}
.resource-info {
  padding: 0 10px 0 5px;
  font-size: 11px;
  color: var(--statusbar-text);
}
.command-status {
  font-size: 12px;
  max-width: 32vw;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  margin-right: 16px;
  color: var(--statusbar-command-text);
}
.desktop {
  min-height: 0;
  min-width: 0;
  flex: 1;
  color: var(--text-primary);
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
}
.topbar,
.desktop footer:not(.sidebar-layout-footer),
form:not(.el-form) {
  display: flex;
  align-items: center;
  gap: 10px;
}
.topbar,
.desktop footer:not(.sidebar-layout-footer) {
  background: var(--bg-secondary);
  color: var(--text-primary);
  flex-wrap: wrap;
  padding: 10px 18px;
  border-bottom: 1px solid var(--border-primary);
}
.summary {
  white-space: nowrap;
  font-size: 12px;
  padding: 0 10px;
  font-weight: 500;
}
.summary {
  color: var(--statusbar-text);
}
.desktop select,
.el-dialog select {
  height: 28px;
  font: 12px system-ui;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--border-input);
}
.desktop select,
.el-dialog select {
  box-sizing: border-box;
  background: var(--bg-input);
  color: var(--text-primary);
  border-color: var(--border-input);
}
.tag {
  border-left: 1px solid var(--border-primary);
  padding-left: 12px;
  color: #546480;
}
.push {
  margin-left: auto;
}
:where(input:not(.search-input, .el-input__inner, [type='checkbox'], [type='radio'])) {
  font: inherit;
  border: 1px solid var(--border-input);
  background: var(--bg-secondary);
  padding: 7px 15px;
  border-radius: 7px;
  color: inherit;
}
.empty {
  margin: auto;
  text-align: center;
  padding: 32px;
}
.sample {
  font: 14px/2 monospace;
  text-align: left;
  background: var(--bg-secondary);
  border: 1px solid #dce4f0;
  border-radius: 12px;
  padding: 14px 26px;
  width: 280px;
  margin: 0 auto 26px;
  box-shadow: 0 12px 32px #1c467810;
}
.sample span {
  color: #93a0b4;
  margin-right: 12px;
}
.empty button + button {
  margin-left: 12px;
}
h1,
h2 {
  margin: 0;
  letter-spacing: -0.5px;
}
h2 {
  font-size: 19px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
p,
footer {
  color: var(--text-secondary);
  font-size: 13px;
}
p {
  margin: 6px 0 20px;
}
article {
  padding: 18px 24px;
}
input {
  flex: 1;
  min-width: 0;
  outline-color: #2365d3;
}
.results {
  flex: 1;
  overflow: auto;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-primary);
}
.results table {
  width: 100%;
  border-spacing: 0;
  font:
    13px/1.6 ui-monospace,
    monospace;
}
.results th,
.results td {
  border-bottom: 1px solid var(--border-primary);
  text-align: left;
  padding: 8px 14px;
  vertical-align: top;
}
.results th {
  position: sticky;
  top: 0;
  background: var(--bg-tertiary);
  font: 600 12px system-ui;
  color: var(--text-secondary);
}
.results td:nth-child(-n + 2),
.results th:nth-child(-n + 2) {
  color: var(--text-muted);
  text-align: right;
  width: 100px;
}
.results td:last-child {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
mark {
  background: #ffe298;
  color: #603600;
  border-radius: 2px;
}
footer {
  border-top: 1px solid var(--border-primary);
}
.center {
  text-align: center;
  padding: 40px;
}
[role='alert'] {
  color: var(--session-error);
  background: rgb(var(--action-face) / var(--action-face-alpha));
  border: 1px solid rgb(var(--action-danger) / 0.35);
  border-radius: 6px;
  padding: 10px 24px;
}
</style>
