<template>
  <!-- 必须保持单根节点：父组件用 v-show 控制显隐，多根（fragment）会让指令被 Vue 静默丢弃 -->
  <div class="xterm-host" @contextmenu.prevent="openContextMenu">
    <div ref="containerEl" class="xterm-mount"></div>

    <!-- 终端内查找浮条（Ctrl+F 触发，基于 @xterm/addon-search） -->
    <div
      v-if="search.visible"
      class="xterm-search-bar"
      @mousedown.stop
      @contextmenu.stop
    >
      <input
        ref="searchInputRef"
        v-model="search.query"
        class="xterm-search-input"
        type="text"
        :placeholder="t('terminal.searchPlaceholder')"
        :spellcheck="false"
        @input="onSearchQueryChange"
        @keydown="onSearchInputKeyDown"
      />
      <span class="xterm-search-count" :class="{ empty: search.query && search.resultCount === 0 }">
        {{ searchCountLabel }}
      </span>
      <button
        type="button"
        class="xterm-search-btn"
        :class="{ active: search.caseSensitive }"
        :title="t('terminal.searchCaseSensitive')"
        @click="toggleSearchOption('caseSensitive')"
      >
        Aa
      </button>
      <button
        type="button"
        class="xterm-search-btn"
        :class="{ active: search.wholeWord }"
        :title="t('terminal.searchWholeWord')"
        @click="toggleSearchOption('wholeWord')"
      >
        Ab
      </button>
      <button
        type="button"
        class="xterm-search-btn"
        :class="{ active: search.regex }"
        :title="t('terminal.searchRegex')"
        @click="toggleSearchOption('regex')"
      >
        .*
      </button>
      <button
        type="button"
        class="xterm-search-btn"
        :title="t('terminal.searchPrev')"
        :disabled="!search.query"
        @click="findPrevious"
      >
        ↑
      </button>
      <button
        type="button"
        class="xterm-search-btn"
        :title="t('terminal.searchNext')"
        :disabled="!search.query"
        @click="findNext"
      >
        ↓
      </button>
      <button
        type="button"
        class="xterm-search-btn close-btn"
        :title="t('terminal.searchClose')"
        @click="closeSearch"
      >
        ×
      </button>
    </div>

    <!-- 右键菜单：teleport 到 body，避免被终端容器的 overflow 裁剪 -->
    <Teleport to="body">
      <div
        v-if="menu.visible"
        ref="menuEl"
        class="xterm-context-menu"
        :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
        @contextmenu.prevent
        @mousedown.stop
      >
        <div class="menu-item" :class="menuClass(!menu.hasSelection)" @click="copySelection">
          {{ t('terminal.copy') }}
        </div>
        <div class="menu-item" :class="menuClass(props.disabled)" @click="pasteFromClipboard">
          {{ t('terminal.paste') }}
        </div>
        <div class="menu-item" @click="selectAll">{{ t('terminal.selectAll') }}</div>
        <div class="menu-item" @click="openSearchFromMenu">{{ t('terminal.find') }}</div>
        <div class="menu-item" @click="clearScreen">{{ t('terminal.clear') }}</div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'

const { t } = useI18n()

/**
 * XtermTerminal - 真终端模拟组件（终端模式使用）
 *
 * 与日志视图（Monaco + 自研 ANSI 着色）的区别：
 *   - 完整支持 ANSI 控制序列（光标移动 / 清屏 / 行擦除），vim、top、less 等交互式程序可正常工作；
 *   - 用户按键直接产生字节流（含 Ctrl+C 的 \x03），经 onData 原样发往远端 PTY；
 *   - 容器尺寸变化时自动 fit 并把最新 rows/cols 通知出去，服务端据此重排（SIGWINCH）。
 */
const props = withDefaults(
  defineProps<{
    fontSize?: number
    fontFamily?: string
    /** 初始欢迎/提示文本，连接建立前的占位 */
    initMessage?: string
    disabled?: boolean
    /** 回滚区最大行数，由父组件复用「可显示最大文本」换算传入 */
    scrollback?: number
  }>(),
  {
    fontSize: 14,
    fontFamily: '',
    initMessage: '',
    disabled: false,
    scrollback: 120000
  }
)

const emit = defineEmits<{
  /** 用户按键产生的原始字节流，需以 raw 方式发送 */
  data: [payload: string]
  /** 可视行列变化，用于同步远端 PTY */
  resize: [rows: number, cols: number]
}>()

const containerEl = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
let terminal: Terminal | null = null
let fitAddon: FitAddon | null = null
let searchAddon: SearchAddon | null = null
let searchResultDisposable: { dispose: () => void } | null = null
let selectionChangeDisposable: { dispose: () => void } | null = null
let isUserSearching = false
let isSearchAddonMutatingSelection = false
let isMouseDragging = false
let userHasCustomSelection = false
let lastSearchSelectionPos: ReturnType<Terminal['getSelectionPosition']> = undefined
let resizeObserver: ResizeObserver | null = null
let lastRows = 0
let lastCols = 0

const SEARCH_HIGHLIGHT_LIMIT = 2000
const SEARCH_DECORATIONS: NonNullable<ISearchOptions['decorations']> = {
  matchBackground: '#613214',
  matchBorder: '#8c4c24',
  matchOverviewRuler: '#d18616',
  activeMatchBackground: '#9e6a03',
  activeMatchBorder: '#f0b72f',
  activeMatchColorOverviewRuler: '#f0b72f'
}

const search = reactive({
  visible: false,
  query: '',
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  resultIndex: -1,
  resultCount: 0
})

const searchCountLabel = computed(() => {
  if (!search.query) return ''
  if (search.resultCount <= 0) return t('terminal.searchNoResults')
  if (search.resultIndex < 0) return `${search.resultCount}+`
  return `${search.resultIndex + 1} / ${search.resultCount}`
})

const buildSearchOptions = (incremental = false): ISearchOptions => ({
  caseSensitive: search.caseSensitive,
  wholeWord: search.wholeWord,
  regex: search.regex,
  incremental,
  decorations: SEARCH_DECORATIONS
})

/**
 * 为 SearchAddon 提供受保护的 Terminal 代理：
 * - 保留 onWriteParsed 实时重算全部命中高亮与计数（新日志可实时高亮、0→1 自动命中）；
 * - 当后台自动刷新触发且用户正在鼠标拖选或持有自定义鼠标选区时，屏蔽 select/clearSelection，
 *   避免抢占用户选区或打断长按拖动。
 */
const createSearchTerminalProxy = (term: Terminal): Terminal =>
  new Proxy(term, {
    get(target, prop) {
      const protectUserSelection =
        !isUserSearching && (isMouseDragging || userHasCustomSelection)

      if (prop === 'select') {
        return (column: number, row: number, length: number) => {
          if (protectUserSelection) return
          isSearchAddonMutatingSelection = true
          try {
            target.select(column, row, length)
            lastSearchSelectionPos = target.getSelectionPosition()
          } finally {
            isSearchAddonMutatingSelection = false
          }
        }
      }

      if (prop === 'clearSelection') {
        return () => {
          if (protectUserSelection) return
          isSearchAddonMutatingSelection = true
          try {
            target.clearSelection()
            lastSearchSelectionPos = undefined
          } finally {
            isSearchAddonMutatingSelection = false
          }
        }
      }

      if (prop === 'getSelectionPosition') {
        return () => (protectUserSelection ? lastSearchSelectionPos : target.getSelectionPosition())
      }

      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })

const ensureSearchAddon = (): SearchAddon | null => {
  if (searchAddon) return searchAddon
  if (!terminal) return null
  const addon = new SearchAddon({ highlightLimit: SEARCH_HIGHLIGHT_LIMIT })
  addon.activate(createSearchTerminalProxy(terminal))
  searchResultDisposable = addon.onDidChangeResults(({ resultIndex, resultCount }) => {
    search.resultIndex = resultIndex
    search.resultCount = resultCount
  })
  searchAddon = addon
  return addon
}

const disposeSearchAddon = (): void => {
  lastSearchSelectionPos = undefined
  userHasCustomSelection = false
  searchResultDisposable?.dispose()
  searchResultDisposable = null
  if (searchAddon) {
    try {
      searchAddon.dispose()
    } catch {
      /* ignore */
    }
    searchAddon = null
  }
}

const runUserSearch = (fn: (addon: SearchAddon) => void): void => {
  const addon = ensureSearchAddon()
  if (!addon) return
  isUserSearching = true
  userHasCustomSelection = false
  try {
    fn(addon)
  } finally {
    isUserSearching = false
  }
}

const openSearch = (): void => {
  const selected = terminal?.getSelection()?.trim()
  if (selected && !selected.includes('\n') && selected.length <= 200) {
    search.query = selected
  }
  search.visible = true
  ensureSearchAddon()
  nextTick(() => {
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
    if (search.query) {
      runUserSearch((addon) => {
        addon.clearDecorations()
        addon.findNext(search.query, buildSearchOptions(false))
      })
    }
  })
}

const closeSearch = (): void => {
  search.visible = false
  search.resultIndex = -1
  search.resultCount = 0
  disposeSearchAddon()
  terminal?.focus()
}

const onSearchQueryChange = (): void => {
  if (!search.query) {
    search.resultIndex = -1
    search.resultCount = 0
    lastSearchSelectionPos = undefined
    userHasCustomSelection = false
    searchAddon?.clearDecorations()
    return
  }
  runUserSearch((addon) => {
    addon.findNext(search.query, buildSearchOptions(true))
  })
}

const findNext = (): void => {
  if (!search.query) return
  runUserSearch((addon) => {
    addon.findNext(search.query, buildSearchOptions(false))
  })
}

const findPrevious = (): void => {
  if (!search.query) return
  runUserSearch((addon) => {
    addon.findPrevious(search.query, buildSearchOptions(false))
  })
}

const toggleSearchOption = (key: 'caseSensitive' | 'wholeWord' | 'regex'): void => {
  search[key] = !search[key]
  if (search.query) {
    runUserSearch((addon) => {
      addon.findNext(search.query, buildSearchOptions(false))
    })
  }
  searchInputRef.value?.focus()
}

const onContainerMouseDown = (e: MouseEvent): void => {
  if (e.button === 0) {
    isMouseDragging = true
  }
}

const clearMouseDragging = (): void => {
  isMouseDragging = false
}

const onSearchInputKeyDown = (e: KeyboardEvent): void => {
  if (e.key === 'Escape') {
    e.preventDefault()
    closeSearch()
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    if (e.shiftKey) {
      findPrevious()
    } else {
      findNext()
    }
    return
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    searchInputRef.value?.select()
  }
}

/** 主题：跟随应用 CSS 变量，避免两种模式割裂 */
const buildTheme = () => {
  // 读取当前 document 上的 CSS 变量，深色/浅色/自定义绿色主题都能自适应
  const styles = getComputedStyle(document.documentElement)
  const background = styles.getPropertyValue('--bg-editor').trim() || '#1e1e1e'
  const foreground = styles.getPropertyValue('--text-primary').trim() || '#d4d4d4'
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: styles.getPropertyValue('--el-color-primary').trim() || '#409eff',
    black: '#000000',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#e5e5e5'
  }
}

/** 重新计算行列；仅在容器真正有尺寸时才 fit，避免隐藏态下算出 0 导致 PTY 异常 */
const refit = () => {
  if (!terminal || !fitAddon || !containerEl.value) return
  const { clientWidth, clientHeight } = containerEl.value
  if (clientWidth <= 0 || clientHeight <= 0) return
  try {
    fitAddon.fit()
  } catch {
    // 容器尚未完成布局时 fit 可能抛错，忽略即可，ResizeObserver 会再次触发
    return
  }
  const { rows, cols } = terminal
  if (rows > 0 && cols > 0 && (rows !== lastRows || cols !== lastCols)) {
    lastRows = rows
    lastCols = cols
    emit('resize', rows, cols)
  }
}

onMounted(() => {
  if (!containerEl.value) return

  terminal = new Terminal({
    // 不开启 convertEol：远端 PTY 已经输出 \r\n，再转换会产生空行
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: props.scrollback,
    fontSize: props.fontSize,
    fontFamily: props.fontFamily || undefined,
    theme: buildTheme(),
    allowProposedApi: true,
    // Windows 下 ConPTY/openssh 常用 latin1 传输 ANSI，允许透明模式避免字符丢失
    allowTransparency: false
  })

  fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)
  terminal.loadAddon(new WebLinksAddon())

  selectionChangeDisposable = terminal.onSelectionChange(() => {
    if (isUserSearching || isSearchAddonMutatingSelection) return
    userHasCustomSelection = terminal?.hasSelection() ?? false
  })

  // 拦截 Ctrl+F 打开终端查找（保留 Ctrl+D 等标准 Shell 控制键透传远端）
  terminal.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
    if (ev.type !== 'keydown') return true
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'f') {
      ev.preventDefault()
      ev.stopPropagation()
      openSearch()
      return false
    }
    if (search.visible && ev.key === 'Escape') {
      ev.preventDefault()
      closeSearch()
      return false
    }
    return true
  })

  terminal.open(containerEl.value)

  if (props.initMessage) {
    terminal.writeln(props.initMessage)
  }

  // 按键 -> 原始字节流上行
  terminal.onData((data: string) => {
    if (props.disabled) return
    emit('data', data)
  })

  // 尺寸变化 -> fit + 通知服务端
  resizeObserver = new ResizeObserver(() => refit())
  resizeObserver.observe(containerEl.value)

  // 首帧布局完成后再 fit 一次，拿到真实行列并同步给服务端
  requestAnimationFrame(() => refit())

  // 右键菜单与鼠标拖选状态监听（捕获阶段，保证先于 xterm 自身处理）
  containerEl.value.addEventListener('mousedown', onContainerMouseDown, true)
  window.addEventListener('mouseup', clearMouseDragging, true)
  window.addEventListener('blur', clearMouseDragging)
  document.addEventListener('mousedown', onDocumentMouseDown, true)
  document.addEventListener('keydown', onDocumentKeyDown, true)
  window.addEventListener('blur', closeMenu)
})

onBeforeUnmount(() => {
  containerEl.value?.removeEventListener('mousedown', onContainerMouseDown, true)
  window.removeEventListener('mouseup', clearMouseDragging, true)
  window.removeEventListener('blur', clearMouseDragging)
  document.removeEventListener('mousedown', onDocumentMouseDown, true)
  document.removeEventListener('keydown', onDocumentKeyDown, true)
  window.removeEventListener('blur', closeMenu)
  closeMenu()
  resizeObserver?.disconnect()
  resizeObserver = null
  selectionChangeDisposable?.dispose()
  selectionChangeDisposable = null
  disposeSearchAddon()
  try {
    terminal?.dispose()
  } catch {
    /* ignore */
  }
  terminal = null
  fitAddon = null
})

watch(
  () => props.fontSize,
  (size) => {
    if (!terminal || !size) return
    terminal.options.fontSize = size
    refit()
  }
)

watch(
  () => props.fontFamily,
  (family) => {
    if (!terminal || !family) return
    terminal.options.fontFamily = family
    refit()
  }
)

watch(
  () => props.scrollback,
  (lines) => {
    if (!terminal || !lines || lines <= 0) return
    terminal.options.scrollback = lines
  }
)

/** 写入远端数据（原样交给 xterm 解析 ANSI） */
const write = (data: string | Uint8Array): void => {
  terminal?.write(data)
}

/** 清空终端屏（含回滚区） */
const clear = (): void => {
  search.resultIndex = -1
  search.resultCount = 0
  lastSearchSelectionPos = undefined
  userHasCustomSelection = false
  searchAddon?.clearDecorations()
  terminal?.clear()
}

/** 滚动到回滚区顶部 */
const scrollToTop = (): void => {
  terminal?.scrollToTop()
}

/** 滚动到终端底部 */
const scrollToBottom = (): void => {
  terminal?.scrollToBottom()
}

/** 判断当前是否处于全屏 TUI 备用缓冲区（如 vi/top/less） */
const isAlternateScreen = (): boolean => terminal?.buffer.active.type === 'alternate'

/** 主动贴合容器（父容器由隐藏变为可见后调用） */
const fit = (): void => {
  refit()
}

/** 重新聚焦到终端，保证按键被 xterm 捕获 */
const focus = (): void => {
  terminal?.focus()
}

// ---------- 右键菜单 ----------
// xterm 不自带右键菜单，Electron 中也没有浏览器默认菜单，
// 因此选中文本后无法复制，这里补齐终端常用的最小集合：复制/粘贴/全选/清空
const menuEl = ref<HTMLElement | null>(null)
const menu = reactive({ visible: false, x: 0, y: 0, hasSelection: false })

/** 不可用时置灰（未选中文本时复制、未连接时粘贴） */
const menuClass = (disabled: boolean) => (disabled ? 'disabled' : '')

const closeMenu = () => {
  menu.visible = false
}

const openContextMenu = async (e: MouseEvent) => {
  menu.hasSelection = terminal?.hasSelection() ?? false
  menu.x = e.clientX
  menu.y = e.clientY
  menu.visible = true
  // 渲染后按实际尺寸校正，避免菜单被窗口右/下边缘截断
  await nextTick()
  const el = menuEl.value
  if (el) {
    const { offsetWidth, offsetHeight } = el
    if (menu.x + offsetWidth > window.innerWidth) {
      menu.x = Math.max(0, window.innerWidth - offsetWidth - 4)
    }
    if (menu.y + offsetHeight > window.innerHeight) {
      menu.y = Math.max(0, window.innerHeight - offsetHeight - 4)
    }
  }
}

/** 复制选中内容；xterm 已按终端语义处理好换行与尾部空格 */
const copySelection = async () => {
  const text = terminal?.getSelection()
  closeMenu()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // 非安全上下文（file://）下 clipboard API 可能不可用，退回 execCommand
    try {
      document.execCommand('copy')
    } catch {
      /* ignore */
    }
  }
}

/** 粘贴：等价于把剪贴板内容作为按键流发给远端 */
const pasteFromClipboard = async () => {
  closeMenu()
  if (props.disabled) return
  try {
    const text = await navigator.clipboard.readText()
    if (text) emit('data', text)
  } catch {
    /* 读取剪贴板被拒绝时静默忽略 */
  }
  terminal?.focus()
}

const selectAll = () => {
  closeMenu()
  terminal?.selectAll()
}

const openSearchFromMenu = () => {
  closeMenu()
  openSearch()
}

const clearScreen = () => {
  closeMenu()
  clear()
}

/** 点击别处 / 滚动 / 失焦 / Esc 关闭菜单 */
const onDocumentMouseDown = (e: MouseEvent) => {
  if (!menu.visible) return
  if (menuEl.value && menuEl.value.contains(e.target as Node)) return
  closeMenu()
}
const onDocumentKeyDown = (e: KeyboardEvent) => {
  if (menu.visible && e.key === 'Escape') closeMenu()
}

/** 当前可视行列，供连线时作为 PTY 初始尺寸上报 */
const getDimensions = (): { rows: number; cols: number } => ({
  rows: terminal?.rows || 24,
  cols: terminal?.cols || 80
})

defineExpose({
  write,
  clear,
  fit,
  focus,
  scrollToTop,
  scrollToBottom,
  isAlternateScreen,
  openSearch,
  getDimensions
})
</script>

<style scoped>
.xterm-host {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.xterm-mount {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.xterm-search-bar {
  position: absolute;
  top: 8px;
  right: 16px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--menu-border-color, #454545);
  background-color: var(--menu-bg-color, #252526);
  box-shadow: var(--menu-box-shadow, 0 4px 12px rgba(0, 0, 0, 0.35));
}

.xterm-search-input {
  width: 180px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--menu-border-color, #454545);
  border-radius: 4px;
  background-color: var(--bg-editor, #1e1e1e);
  color: var(--text-primary, #d4d4d4);
  font-size: 12px;
  outline: none;
}

.xterm-search-input:focus {
  border-color: var(--el-color-primary, #409eff);
}

.xterm-search-count {
  min-width: 44px;
  text-align: center;
  font-size: 11px;
  color: var(--text-secondary, #909399);
  user-select: none;
}

.xterm-search-count.empty {
  color: var(--el-color-danger, #f56c6c);
}

.xterm-search-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-primary, #d4d4d4);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.xterm-search-btn:hover:not(:disabled) {
  background-color: var(--menu-item-hover-bg, rgba(255, 255, 255, 0.1));
}

.xterm-search-btn.active {
  border-color: var(--el-color-primary, #409eff);
  color: var(--el-color-primary, #409eff);
  background-color: rgba(64, 158, 255, 0.15);
}

.xterm-search-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.xterm-search-btn.close-btn {
  font-size: 15px;
}

/* xterm 默认无内边距，文字会顶到容器四边；与日志视图 .terminal-output 的 15px 对齐，
   切换终端模式时内容位置不跳动。
   注意：FitAddon 会读取 .xterm 自身的 padding 并从可用宽高里扣除，行列数不会算错；
   因此内边距必须加在 .xterm 上，而不是外层 .xterm-host。 */
.xterm-host :deep(.xterm) {
  padding: var(--terminal-content-padding, 15px);
}

.xterm-host :deep(.xterm-viewport) {
  background-color: transparent !important;
}

/* xterm 自带回滚条（viewport overflow-y: scroll）常驻显示，且贴着面板右缘，
   视觉上像多余的滚动条。与日志视图 .terminal-output 的约定保持一致：
   默认隐藏，鼠标悬停终端区域时显示 8px 细滚动条（复用主题变量）。 */
.xterm-host :deep(.xterm-viewport)::-webkit-scrollbar {
  width: 8px;
  background: transparent;
}

.xterm-host :deep(.xterm-viewport)::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 4px;
}

.xterm-host:hover :deep(.xterm-viewport)::-webkit-scrollbar-thumb {
  background: var(--terminal-output-scrollbar-thumb, #444);
}

.xterm-host:hover :deep(.xterm-viewport)::-webkit-scrollbar-thumb:hover {
  background: var(--terminal-output-scrollbar-hover, #555);
}

/* 终端右键菜单：与 Tab/标题栏菜单同一套主题变量（assets/color.css 的 --menu-*），
   深色/浅色/自定义绿色主题自动跟随 */
.xterm-context-menu {
  position: fixed;
  z-index: 9999;
  min-width: 120px;
  padding: 4px 0;
  border-radius: var(--menu-border-radius, 6px);
  border: 1px solid var(--menu-border-color, #dcdfe6);
  background-color: var(--menu-bg-color, #ffffff);
  box-shadow: var(--menu-box-shadow, 0 4px 16px rgba(0, 0, 0, 0.2));
  user-select: none;
}

.xterm-context-menu .menu-item {
  padding: var(--menu-item-padding, 6px 16px);
  font-size: var(--menu-item-font-size, 13px);
  color: var(--menu-item-color, #606266);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.xterm-context-menu .menu-item:hover {
  background-color: var(--menu-item-hover-bg, #f5f7fa);
  color: var(--menu-item-hover-color, #303133);
}

.xterm-context-menu .menu-item.disabled {
  opacity: 0.45;
  cursor: default;
}

.xterm-context-menu .menu-item.disabled:hover {
  background-color: transparent;
  color: var(--menu-item-color, #606266);
}
</style>
