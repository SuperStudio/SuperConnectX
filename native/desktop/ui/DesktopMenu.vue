<script setup>
import { onBeforeUnmount, ref, onMounted, nextTick } from 'vue'
import { editableLog } from './journalEdit'
import { blackTerminal } from './terminalTheme'
import logoImage from '@renderer/assets/icon.png'
defineProps({ hasTabs: Boolean, isSplit: Boolean, canReopen: Boolean })
// macOS 红绿灯叠在内容上。留出按钮宽度，菜单才不会被挡住。
const mac = /Mac/.test(navigator.platform)
const emit = defineEmits(['action'])
const heading = { 文件: 'file', 编辑: 'edit', 工具: 'tools', 视图: 'view', 帮助: 'help' }
const menus = {
  文件: {
    create: '新建连接',
    add: '临时终端',
    reopen: '恢复最近关闭的标签',
    migrate: '从本机旧版迁移',
    supercom: '从 SuperCom 导入',
    legacyBackup: '导入旧版备份目录',
    configZip: '导入或导出配置 ZIP',
    importConnections: '导入连接配置',
    open: '打开日志文件',
    saveLog: '日志另存为',
    appDir: '打开应用目录',
    dataDir: '打开用户数据目录',
    exit: '退出'
  },
  编辑: {
    showFind: '搜索终端',
    font: '终端字体…',
    fontSize: '终端字号…',
    toggleWrap: '自动换行',
    toggleEdit: '日志可编辑',
    toggleNumbers: '串口日志行号',
    commands: '预设命令'
  },
  工具: {
    lab: '调试台',
    palette: '命令与历史  Ctrl+Shift+P',
    settings: '设置',
    shortcuts: '快捷键',
    ...(/Mac/.test(navigator.platform) ? { enableCx: '启用终端命令 cx…' } : {}),
    checkUpdate: '检查更新',
    ftp: 'FTP 客户端',
    ftpServer: 'FTP 服务端',
    ...(/^Win/.test(navigator.platform) ? { virtualPorts: '虚拟串口' } : {}),
    ascii: 'ASCII 码表',
    logs: '日志检索'
  },
  视图: {
    toggleBlack: '终端固定纯黑背景',
    toggleMode: '串口日志 / 终端模式',
    toggleBottom: '切换底部面板',
    toggleSidebar: '切换侧栏',
    focusOther: '切换分屏焦点',
    row: '左右分屏',
    column: '上下分屏'
  },
  帮助: { doc: '文档', about: '关于', feedback: '反馈问题' }
}
const active = ref('')
const requiresTab = new Set([
  'showFind',
  'font',
  'fontSize',
  'saveLog',
  'toggleWrap',
  'toggleMode',
  'toggleEdit',
  'toggleNumbers'
])
// 悬停菜单必须能响应鼠标移出。系统上下文菜单会占用事件循环直到点击，保留给右键操作。
let timer, anchor
const position = ref({}),
  popup = ref(null)
function hold() {
  clearTimeout(timer)
}
function close() {
  hold()
  active.value = ''
}
function leave() {
  hold()
  if (active.value) timer = setTimeout(close, 125)
}
function hover(name, event) {
  hold()
  if (event.isTrusted && (!document.hasFocus() || event.buttons)) return
  const button = event.currentTarget
  if (active.value) return open(name, button)
  timer = setTimeout(() => {
    if (!event.isTrusted || document.hasFocus()) open(name, button)
  }, 180)
}
function open(name, button, keyboard = false) {
  hold()
  anchor = button
  const r = button.getBoundingClientRect()
  position.value = {
    left: Math.max(6, Math.min(r.left, innerWidth - 218)) + 'px',
    top: r.bottom + 2 + 'px'
  }
  active.value = name
  if (keyboard) nextTick(() => popup.value?.querySelector('button:enabled')?.focus())
}
function choose(key) {
  const bounds = anchor.getBoundingClientRect()
  close()
  emit('action', key, bounds)
}
function outside(e) {
  if (!popup.value?.contains(e.target) && !e.target.closest?.('[data-menu]')) close()
}
function keyboard(e) {
  if (!active.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    close()
    anchor?.focus()
    return
  }
  if (e.key === 'Tab') {
    close()
    return
  }
  if (!e.key.startsWith('Arrow')) return
  e.preventDefault()
  e.stopImmediatePropagation()
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const headings = [...document.querySelectorAll('[data-menu]')]
    const next =
      headings[
        (headings.indexOf(anchor) + (e.key === 'ArrowLeft' ? -1 : 1) + headings.length) %
          headings.length
      ]
    open(next.dataset.menu, next, true)
    return
  }
  const items = [...popup.value.querySelectorAll('button:enabled')]
  const current = items.indexOf(document.activeElement)
  if (current === -1) {
    items[e.key === 'ArrowUp' ? items.length - 1 : 0]?.focus()
    return
  }
  items[(current + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus()
}
function leaveWindow(e) {
  if (e.currentTarget === e.target) close()
}
const bindings = [
  [window, 'blur', leaveWindow],
  [window, 'resize', close],
  [document, 'mousedown', outside],
  [document, 'keydown', keyboard],
  [document.documentElement, 'mouseleave', leaveWindow],
  [document, 'visibilitychange', close]
]
onMounted(() => bindings.forEach(([t, k, fn]) => t.addEventListener(k, fn, true)))
onBeforeUnmount(() => {
  close()
  bindings.forEach(([t, k, fn]) => t.removeEventListener(k, fn, true))
})
</script>
<template>
  <div class="titlebar-left" :class="{ 'is-mac': mac }">
    <div class="app-logo"><img class="logo-img" :src="logoImage" alt="" /></div>
    <div class="app-title">SuperConnectX</div>
    <div v-for="name in Object.keys(menus)" :key="name" class="menu-button">
      <button
        class="menu-btn"
        :data-menu="name"
        aria-haspopup="menu"
        :aria-expanded="active === name"
        @mouseenter="hover(name, $event)"
        @mouseleave="leave"
        @click="open(name, $event.currentTarget)"
        @keydown.down.prevent="open(name, $event.currentTarget, true)"
      >
        {{ $t('desktop.' + heading[name]) }}
      </button>
    </div>
    <Teleport to="body">
      <div
        v-if="active"
        ref="popup"
        class="scx-choice title-actions"
        :style="position"
        role="menu"
        @mouseenter="hold"
        @mouseleave="leave"
      >
        <button
          v-for="(label, key) in menus[active]"
          :key="key"
          role="menuitem"
          :data-action="key"
          :disabled="
            (key === 'reopen' && !canReopen) || (key === 'focusOther' && !isSplit) ||
            !hasTabs && (requiresTab.has(key) || (!isSplit && ['row', 'column'].includes(key)))
          "
          @click="choose(key)"
        >
          <span>{{
            (key === 'toggleEdit' && editableLog) || (key === 'toggleBlack' && blackTerminal)
              ? '✓'
              : ''
          }}</span
          >{{ $t('desktop.' + key, label) }}
        </button>
      </div>
    </Teleport>
  </div>
</template>
<style scoped src="../../../apps/superconnectx/src/renderer/src/components/TitleBar.css"></style>
<style scoped>
:root body .scx-choice.title-actions {
  width: 210px;
  max-height: calc(100vh - 50px);
  overflow: auto;
}
.title-actions button {
  padding: 0 8px;
  font: 13px system-ui;
  display: flex;
  align-items: center;
  min-height: 28px;
  background: none;
  color: inherit;
  border: none;
  border-radius: 5px;
}
.title-actions button:disabled {
  opacity: 0.45;
}
.title-actions button:enabled:is(:hover, :focus-visible) {
  color: white;
  background: #176bd8;
}
.title-actions button span {
  width: 16px;
}
.menu-btn[aria-expanded='true'] {
  background: var(--overlay-hover);
}
@media (max-width: 750px) {
  .app-title {
    display: none;
  }
  .menu-btn {
    padding: 0 6px;
  }
}
</style>
