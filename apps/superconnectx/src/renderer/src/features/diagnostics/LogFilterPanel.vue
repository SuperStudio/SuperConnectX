<template>
  <div
    class="log-filter-panel"
    :style="{ width: panelWidth + 'px' }"
    @mousedown.stop
    @click.stop
    @click="closeLineMenu"
  >
    <!-- 左侧拖拽分隔条，用于调整面板宽度 -->
    <div class="filter-resizer" @mousedown.stop.prevent="onResizeStart"></div>
    <div class="filter-header">
      <el-input
        ref="filterInputRef"
        v-model="pattern"
        size="small"
        :placeholder="t('terminal.logFilterPlaceholder')"
        clearable
        class="filter-input"
        @input="onPatternInput"
        @keyup.enter="locateNext"
      />
      <el-button size="small" class="filter-close-btn" @click="emit('update:visible', false)">
        <el-icon :size="13"><Close /></el-icon>
      </el-button>
    </div>

    <div v-if="regexError" class="filter-error">{{ regexError }}</div>

    <div class="filter-count">
      <span>{{
        t('terminal.logFilterMatch', { count: matchedLines.length, total: lines.length })
      }}</span>
      <div class="filter-nav" v-if="matchedLines.length > 0">
        <el-button
          size="small"
          class="filter-icon-btn"
          :title="copyTitle"
          :aria-label="copyTitle"
          @click="copyRows"
        >
          <el-icon :size="13"><CopyDocument /></el-icon>
        </el-button>
        <el-button size="small" class="filter-icon-btn" @click="locatePrev">
          <el-icon :size="13"><ArrowUp /></el-icon>
        </el-button>
        <el-button size="small" class="filter-icon-btn" @click="locateNext">
          <el-icon :size="13"><ArrowDown /></el-icon>
        </el-button>
      </div>
    </div>

    <div
      class="filter-list"
      ref="listRef"
      tabindex="0"
      role="listbox"
      aria-multiselectable="true"
      :aria-label="t('terminal.logFilter')"
      @keydown="listKey"
      @copy="onCopy"
      @scroll="closeLineMenu"
    >
      <template v-if="matchedLines.length > 0">
        <div
          v-for="line in matchedLines"
          :key="line.lineNumber"
          class="filter-item"
          role="option"
          :aria-selected="selected.has(line.lineNumber)"
          :class="{
            'filter-item-active': line.lineNumber === activeLineNumber,
            'filter-item-selected': selected.has(line.lineNumber)
          }"
          @click="selectLine(line.lineNumber, $event)"
          @contextmenu.prevent="openLineMenu(line, $event)"
        >
          <span class="filter-item-num">{{ line.lineNumber }}</span>
          <span class="filter-item-text">
            <template v-for="(seg, i) in highlightSegments(line.text)" :key="i">
              <mark v-if="seg.matched" class="filter-item-match">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
        </div>
      </template>
      <div v-else-if="pattern.trim()" class="filter-empty">
        {{ t('terminal.logFilterNoMatch') }}
      </div>
      <div v-else class="filter-empty">{{ t('terminal.logFilterHint') }}</div>
    </div>

    <!-- 日志行右键菜单 -->
    <div
      v-if="lineMenuVisible"
      class="line-menu-container"
      :style="{ left: lineMenuLeft + 'px', top: lineMenuTop + 'px' }"
      @click.stop
      @contextmenu.prevent
    >
      <div class="line-menu">
        <div class="line-menu-item" @click="copyRows">{{ copyTitle }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { Close, ArrowUp, ArrowDown, CopyDocument } from '@element-plus/icons-vue'

const { t } = useI18n()

// 面板宽度（可拖拽调整）
const MIN_PANEL_WIDTH = 240
const MAX_PANEL_WIDTH = 800
const panelWidth = ref(300)

// 拖拽调整面板宽度
let resizeStartX = 0
let resizeStartWidth = 0
let isResizing = false

const onResizeStart = (e: MouseEvent) => {
  isResizing = true
  resizeStartX = e.clientX
  resizeStartWidth = panelWidth.value
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeEnd)
}

const onResizeMove = (e: MouseEvent) => {
  if (!isResizing) return
  const delta = resizeStartX - e.clientX
  const width = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, resizeStartWidth + delta))
  panelWidth.value = width
}

const onResizeEnd = () => {
  isResizing = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeEnd)
}

interface LogFilterLine {
  lineNumber: number
  text: string
}

const props = defineProps<{
  visible: boolean
  lines: LogFilterLine[]
  store?: Pick<Window['storageApi'], 'getLogFilter' | 'saveLogFilter'>
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  locate: [lineNumber: number]
}>()

const pattern = ref('')
const regexError = ref('')
// 当前选中的日志行号（用稳定行号而非索引跟踪，新日志加入时选中态不丢失）
const activeLineNumber = ref<number | null>(null)
const listRef = ref<HTMLElement | null>(null)
const filterInputRef = ref<{ focus: () => void } | null>(null)

// ===== 日志行右键菜单 =====
// 菜单尺寸（用于靠近视口边缘时翻转），与 .line-menu 样式保持一致
const LINE_MENU_HEIGHT = 48
const LINE_MENU_WIDTH = 188
const lineMenuVisible = ref(false)
const lineMenuLeft = ref(0)
const lineMenuTop = ref(0)
// 当前右键选中的日志行
const lineMenuLine = ref<LogFilterLine | null>(null)

const closeLineMenu = (): void => {
  lineMenuVisible.value = false
}

const openLineMenu = (line: LogFilterLine, event: MouseEvent): void => {
  // 阻止冒泡到 document 上的 contextmenu 监听，否则菜单刚弹出就被关闭
  event.stopPropagation()

  // 右键即选中该行，给用户明确的复制目标
  if (!selected.value.has(line.lineNumber)) chooseOne(line.lineNumber)
  activeLineNumber.value = line.lineNumber
  lineMenuLine.value = line

  let left = event.clientX
  let top = event.clientY
  // 靠近底部时向上翻转，靠近右边界时向左翻转，避免菜单被视口裁剪
  if (top + LINE_MENU_HEIGHT > window.innerHeight) {
    top = Math.max(0, window.innerHeight - LINE_MENU_HEIGHT - 4)
  }
  if (left + LINE_MENU_WIDTH > window.innerWidth) {
    left = Math.max(0, window.innerWidth - LINE_MENU_WIDTH - 4)
  }

  lineMenuLeft.value = left
  lineMenuTop.value = top
  lineMenuVisible.value = true
}

// 选区只保存日志序号。切换筛选或回滚裁剪后，复制范围不能包含已经看不见的旧行。
const selected = shallowRef(new Set<number>())
let anchor: number | null = null
const chooseOne = (id: number) => {
  selected.value = new Set([id])
  anchor = id
}
function selectLine(id: number, e: MouseEvent) {
  listRef.value?.focus({ preventScroll: true })
  if (e.shiftKey && anchor !== null) {
    const [a, b] = [Math.min(anchor, id), Math.max(anchor, id)]
    selected.value = new Set(
      matchedLines.value
        .filter((l) => l.lineNumber >= a && l.lineNumber <= b)
        .map((l) => l.lineNumber)
    )
  } else if (e.ctrlKey || e.metaKey) {
    const next = new Set(selected.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selected.value = next
    anchor = id
  } else chooseOne(id)
  locateLine(id)
}
function listKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    e.stopPropagation()
    selected.value = new Set(matchedLines.value.map((line) => line.lineNumber))
  } else if (e.key === 'Escape') {
    selected.value = new Set()
    anchor = null
    closeLineMenu()
  }
}
const copyTitle = computed(() =>
  selected.value.size
    ? t('terminal.copyFilteredSelection', { count: selected.value.size })
    : t('terminal.copyFilteredAll')
)
function plainText() {
  const ids = selected.value
  return matchedLines.value
    .filter((line) => !ids.size || ids.has(line.lineNumber))
    .map((line) => line.text)
    .join('\n')
}
function onCopy(e: ClipboardEvent) {
  if (!e.clipboardData || !matchedLines.value.length) return
  e.preventDefault()
  e.stopPropagation()
  e.clipboardData.setData('text/plain', plainText())
}
async function copyRows() {
  closeLineMenu()
  try {
    await navigator.clipboard.writeText(plainText())
  } catch {
    ElMessage.error(t('terminal.copyFilteredError'))
  }
}

// 面板内已用 @click.stop 阻止冒泡，这里只处理面板外的点击/右键
const onDocumentClick = (event: MouseEvent): void => {
  if (!lineMenuVisible.value) return
  const menu = document.querySelector('.line-menu-container')
  if (menu && !menu.contains(event.target as Node)) closeLineMenu()
}

const onDocumentContextMenu = (): void => {
  closeLineMenu()
}

const onDocumentKeyDown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') closeLineMenu()
}

// 编译后的正则必须是响应式 ref，否则 computed(matchedLines) 不会在输入时重新计算
const regex = shallowRef<RegExp | null>(null)
// 带 g 标志的正则，用于行内多段匹配高亮（需每次重建以重置 lastIndex）
const regexGlobal = shallowRef<RegExp | null>(null)

const compileRegex = () => {
  const raw = pattern.value.trim()
  if (!raw) {
    regex.value = null
    regexGlobal.value = null
    regexError.value = ''
    return
  }
  try {
    // 遵循当前 WebView 的 JavaScript 正则语法。
    regex.value = new RegExp(raw)
    regexGlobal.value = new RegExp(raw, 'g')
    regexError.value = ''
  } catch (e: any) {
    regex.value = null
    regexGlobal.value = null
    regexError.value = e?.message || t('terminal.logFilterInvalidRegex')
  }
}

const onPatternInput = () => {
  compileRegex()
  selected.value = new Set()
  anchor = null
  closeLineMenu()
  activeLineNumber.value = null
}

const matchedLines = computed<LogFilterLine[]>(() => {
  const r = regex.value
  if (!r || !props.lines.length) return []
  const result: LogFilterLine[] = []
  for (const line of props.lines) {
    if (!line.text.trim()) continue
    r.lastIndex = 0
    if (r.test(line.text)) {
      result.push(line)
    }
  }
  return result
})

// 将一行文本拆分为「普通文本」与「匹配文本」片段数组，匹配片段用于黄色背景高亮
const highlightSegments = (text: string): { text: string; matched: boolean }[] => {
  const r = regexGlobal.value
  if (!r) return [{ text, matched: false }]
  const segments: { text: string; matched: boolean }[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  r.lastIndex = 0
  while ((match = r.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), matched: false })
    }
    segments.push({ text: match[0], matched: true })
    lastIndex = match.index + match[0].length
    // 避免空匹配导致无限循环
    if (match[0].length === 0) r.lastIndex++
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), matched: false })
  }
  return segments
}

/** 判断两次匹配结果的内容是否等价（行号与文本逐一相同） */
const isSameMatchedLines = (a: LogFilterLine[], b: LogFilterLine[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].lineNumber !== b[i].lineNumber || a[i].text !== b[i].text) return false
  }
  return true
}

// 结果变化时：若当前选中的行已不在结果中（如正则改变），则取消选中；否则保持选中态
watch(matchedLines, (lines, oldLines) => {
  // 内容没变就什么都不做：终端持续输出时 props.lines 会不断变化，computed 随之重新求值
  // 并返回新的数组引用，若不做内容比较就直接关闭菜单，右键菜单会在一瞬间被关掉。
  if (oldLines && isSameMatchedLines(lines, oldLines)) return
  if (selected.value.size || anchor !== null) {
    const ids = new Set(lines.map((line) => line.lineNumber))
    if (anchor !== null && !ids.has(anchor)) anchor = null
    const kept = new Set([...selected.value].filter((id) => ids.has(id)))
    if (kept.size !== selected.value.size) selected.value = kept
  }

  if (
    activeLineNumber.value !== null &&
    !lines.some((l) => l.lineNumber === activeLineNumber.value)
  ) {
    activeLineNumber.value = null
  }

  // 仅当右键菜单引用的那一行已不在结果中时才关闭菜单（如日志超出上限被裁剪）。
  // 若只是新增了其他匹配行，菜单应保持打开，否则用户还没点到"复制"菜单就消失了。
  if (
    lineMenuVisible.value &&
    lineMenuLine.value &&
    !lines.some((l) => l.lineNumber === lineMenuLine.value!.lineNumber)
  ) {
    closeLineMenu()
  }
})

const locateLine = (lineNumber: number) => {
  emit('locate', lineNumber)
  activeLineNumber.value = lineNumber
}

const scrollActiveIntoView = () => {
  nextTick(() => {
    const list = listRef.value
    if (!list) return
    const activeEl = list.querySelector('.filter-item-active') as HTMLElement | null
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' })
    }
  })
}

const locatePrev = () => {
  const lines = matchedLines.value
  const len = lines.length
  if (!len) return
  let idx = lines.findIndex((l) => l.lineNumber === activeLineNumber.value)
  if (idx < 0) idx = 0 // 未选中时从末尾开始
  idx = (idx - 1 + len) % len
  const line = lines[idx]
  chooseOne(line.lineNumber)
  activeLineNumber.value = line.lineNumber
  emit('locate', line.lineNumber)
  scrollActiveIntoView()
}

const locateNext = () => {
  const lines = matchedLines.value
  const len = lines.length
  if (!len) return
  let idx = lines.findIndex((l) => l.lineNumber === activeLineNumber.value)
  if (idx < 0) idx = -1 // 未选中时从开头开始
  idx = (idx + 1) % len
  const line = lines[idx]
  chooseOne(line.lineNumber)
  activeLineNumber.value = line.lineNumber
  emit('locate', line.lineNumber)
  scrollActiveIntoView()
}

// 打开面板时聚焦输入框
watch(
  () => props.visible,
  (val) => {
    // 面板隐藏时菜单必须一起关闭，否则会残留在界面上
    closeLineMenu()
    if (val) {
      compileRegex()
      nextTick(() => {
        filterInputRef.value?.focus()
      })
    }
  }
)

// ===== 持久化：正则表达式内容 & 面板宽度 =====
let loaded = false // 防止加载时触发保存覆盖存储

const loadPersisted = async () => {
  try {
    const saved = await (props.store ?? window.storageApi).getLogFilter()
    if (saved?.panelWidth) {
      panelWidth.value = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, saved.panelWidth))
    }
    if (saved?.pattern !== undefined) {
      pattern.value = saved.pattern
      compileRegex()
      activeLineNumber.value = null
    }
  } catch (err) {
    console.error('load log-filter settings failed:', err)
  } finally {
    loaded = true
  }
}

const persist = async () => {
  if (!loaded) return
  try {
    await (props.store ?? window.storageApi).saveLogFilter({
      pattern: pattern.value,
      panelWidth: panelWidth.value
    })
  } catch (err) {
    console.error('save log-filter settings failed:', err)
  }
}

// 面板宽度变化时保存（防抖）
let widthSaveTimer: ReturnType<typeof setTimeout> | null = null
watch(panelWidth, () => {
  if (widthSaveTimer) clearTimeout(widthSaveTimer)
  widthSaveTimer = setTimeout(persist, 300)
})

// 正则内容变化时保存
watch(pattern, persist)

onMounted(() => {
  loadPersisted()
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('contextmenu', onDocumentContextMenu)
  document.addEventListener('keydown', onDocumentKeyDown)
})

onBeforeUnmount(() => {
  onResizeEnd()
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('contextmenu', onDocumentContextMenu)
  document.removeEventListener('keydown', onDocumentKeyDown)
})
</script>

<style scoped>
.log-filter-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  max-width: 100%;
  height: 100%;
  background: var(--terminal-bg);
  border-left: 1px solid var(--vertical-splitter-bg);
  box-sizing: border-box;
}

/* 左侧拖拽分隔条 */
.filter-resizer {
  position: absolute;
  left: -3px;
  top: 0;
  width: 6px;
  height: 100%;
  cursor: col-resize;
  z-index: 10;
}

.filter-resizer:hover {
  background: var(--vertical-splitter-bg);
}

.filter-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
  flex-shrink: 0;
}

.filter-input {
  flex: 1;
  min-width: 0;
}

.filter-icon-btn {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 4px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background-color: transparent !important;
  border: 1px solid transparent !important;
  color: var(--text-white) !important;
}

.filter-icon-btn:hover {
  background-color: var(--overlay-btn-hover) !important;
}

.filter-close-btn {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 4px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background-color: transparent !important;
  border: 1px solid transparent !important;
  color: var(--text-white) !important;
}

.filter-close-btn:hover {
  background-color: var(--overlay-btn-hover) !important;
  color: var(--btn-danger-text) !important;
}

.filter-error {
  padding: 2px 12px 4px;
  font-size: 12px;
  color: var(--btn-danger-text);
  flex-shrink: 0;
  word-break: break-all;
}

.filter-count {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 12px;
  font-size: 12px;
  color: var(--text-secondary);
  border-top: 1px solid var(--vertical-splitter-bg);
  flex-shrink: 0;
}

.filter-nav {
  display: flex;
  align-items: center;
  gap: 2px;
}

.filter-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px;
}

.filter-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 100%;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  font-size: 12px;
  white-space: nowrap;
  box-sizing: border-box;
}

.filter-item:hover {
  background: var(--history-item-hover-bg);
}

.filter-item.filter-item-selected {
  background: color-mix(in srgb, var(--el-color-primary) 28%, var(--terminal-bg));
}
.filter-item-active {
  box-shadow: inset 3px 0 var(--el-color-primary);
}

.filter-item-num {
  flex-shrink: 0;
  color: var(--text-secondary);
  min-width: 28px;
  text-align: right;
  user-select: none;
  font-family: 'Fira Code', 'Consolas', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
}

.filter-item-text {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  color: var(--text-white);
}

/* 匹配到的文本用黄色背景高亮 */
.filter-item-match {
  background: #ffd54f;
  color: #1f1f1f;
  padding: 0 1px;
  border-radius: 2px;
  font-family: inherit;
  white-space: nowrap;
}

.filter-empty {
  padding: 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}

/* 日志行右键菜单：样式与 main.css 的 .context-menu / .menu-item 保持一致 */
.line-menu-container {
  position: fixed;
  z-index: 9999;
}

.line-menu {
  min-width: 150px;
  padding: 4px 0;
  background-color: var(--menu-bg-color);
  border: 1px solid var(--menu-border-color);
  border-radius: var(--menu-border-radius);
  box-shadow: var(--menu-box-shadow);
}

.line-menu-item {
  padding: var(--menu-item-padding);
  color: var(--menu-item-color);
  font-size: var(--menu-item-font-size);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.line-menu-item:hover {
  background-color: var(--menu-item-hover-bg);
  color: var(--menu-item-hover-color);
}

.filter-list::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.filter-list::-webkit-scrollbar-track {
  background: transparent;
}

.filter-list::-webkit-scrollbar-thumb {
  background: var(--terminal-output-scrollbar-thumb);
  border-radius: 3px;
}

.filter-list::-webkit-scrollbar-corner {
  background: transparent;
}
</style>
