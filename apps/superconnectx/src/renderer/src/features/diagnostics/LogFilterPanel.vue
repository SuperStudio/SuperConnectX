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
      <div v-if="matchedLines.length > 0" class="filter-nav">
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
      ref="listRef"
      class="filter-list"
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
import { notify } from '../../notifications'
import { ref, shallowRef, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { Close, ArrowUp, ArrowDown, CopyDocument } from '@element-plus/icons-vue'
import type { LogFilterLine, LogFilterStore } from './logFilterTypes'
import { DEFAULT_LOG_FILTER_WIDTH, normalizeLogFilterSettings } from './logFilterSettings'
import {
  compileFilterRegex,
  filterMatchedLines,
  splitFilterHighlights,
  isSameMatchedLines
} from './logFilterRegex'
import {
  selectSingleLine,
  selectFilterLine,
  handleFilterListKey,
  filterPlainText,
  writeFilteredCopyEvent,
  writeFilteredClipboard,
  reconcileFilterSelection,
  stepMatchedLine,
  placeFilterMenu,
  createFilterMenuDismiss
} from './logFilterSelection'
import { createLogFilterPersistence } from './logFilterPersistence'
import { createPanelResizer } from './logFilterResize'

const { t } = useI18n()

// 面板宽度（可拖拽调整）
const panelWidth = ref(DEFAULT_LOG_FILTER_WIDTH)
const resizer = createPanelResizer({
  getWidth: () => panelWidth.value,
  setWidth: (width) => {
    panelWidth.value = width
  }
})
const onResizeStart = (e: MouseEvent): void => resizer.start(e)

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

// 选区只保存日志序号。切换筛选或回滚裁剪后，复制范围不能包含已经看不见的旧行。
const selected = shallowRef(new Set<number>())
let anchor: number | null = null
const chooseOne = (id: number): void => {
  const next = selectSingleLine(id)
  selected.value = next.selected
  anchor = next.anchor
}

// ===== 日志行右键菜单 =====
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

  const position = placeFilterMenu(
    event.clientX,
    event.clientY,
    window.innerWidth,
    window.innerHeight
  )
  lineMenuLeft.value = position.left
  lineMenuTop.value = position.top
  lineMenuVisible.value = true
}

function selectLine(id: number, e: MouseEvent) {
  listRef.value?.focus({ preventScroll: true })
  const next = selectFilterLine({ selected: selected.value, anchor }, id, e, matchedLines.value)
  selected.value = next.selected
  anchor = next.anchor
  locateLine(id)
}
function listKey(e: KeyboardEvent) {
  const next = handleFilterListKey({ selected: selected.value, anchor }, e, matchedLines.value)
  if (!next) return
  if (next.preventDefault) e.preventDefault()
  if (next.stopPropagation) e.stopPropagation()
  selected.value = next.selected
  anchor = next.anchor
  if (next.closeMenu) closeLineMenu()
}
const copyTitle = computed(() =>
  selected.value.size
    ? t('terminal.copyFilteredSelection', { count: selected.value.size })
    : t('terminal.copyFilteredAll')
)
function plainText() {
  return filterPlainText(matchedLines.value, selected.value)
}
function onCopy(e: ClipboardEvent) {
  writeFilteredCopyEvent(e, matchedLines.value, selected.value)
}
async function copyRows() {
  closeLineMenu()
  const copied = await writeFilteredClipboard(plainText(), (text) =>
    navigator.clipboard.writeText(text)
  )
  if (!copied) notify.error(t('terminal.copyFilteredError'))
}

// 面板内已用 @click.stop 阻止冒泡，这里只处理面板外的点击/右键
const menuDismiss = createFilterMenuDismiss({
  isVisible: () => lineMenuVisible.value,
  findMenu: () => document.querySelector('.line-menu-container'),
  close: closeLineMenu
})

// 编译后的正则必须是响应式 ref，否则 computed(matchedLines) 不会在输入时重新计算
const regex = shallowRef<RegExp | null>(null)
// 带 g 标志的正则，用于行内多段匹配高亮（需每次重建以重置 lastIndex）
const regexGlobal = shallowRef<RegExp | null>(null)

const compileRegex = () => {
  const compiled = compileFilterRegex(pattern.value, t('terminal.logFilterInvalidRegex'))
  regex.value = compiled.regex
  regexGlobal.value = compiled.globalRegex
  regexError.value = compiled.error
}

const onPatternInput = () => {
  compileRegex()
  selected.value = new Set()
  anchor = null
  closeLineMenu()
  activeLineNumber.value = null
}

const matchedLines = computed<LogFilterLine[]>(() =>
  filterMatchedLines(props.lines, regex.value)
)

// 将一行文本拆分为「普通文本」与「匹配文本」片段数组，匹配片段用于黄色背景高亮
const highlightSegments = (text: string): { text: string; matched: boolean }[] =>
  splitFilterHighlights(text, regexGlobal.value)

// 结果变化时：若当前选中的行已不在结果中（如正则改变），则取消选中；否则保持选中态
watch(matchedLines, (lines, oldLines) => {
  // 内容没变就什么都不做：终端持续输出时 props.lines 会不断变化，computed 随之重新求值
  // 并返回新的数组引用，若不做内容比较就直接关闭菜单，右键菜单会在一瞬间被关掉。
  if (oldLines && isSameMatchedLines(lines, oldLines)) return
  const next = reconcileFilterSelection({
    lines,
    selected: selected.value,
    anchor,
    activeLineNumber: activeLineNumber.value,
    menuLineNumber: lineMenuLine.value?.lineNumber ?? null,
    menuVisible: lineMenuVisible.value
  })
  selected.value = next.selected
  anchor = next.anchor
  activeLineNumber.value = next.activeLineNumber
  if (next.closeMenu) closeLineMenu()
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

function moveActive(direction: -1 | 1) {
  const lineNumber = stepMatchedLine(matchedLines.value, activeLineNumber.value, direction)
  if (lineNumber === null) return
  chooseOne(lineNumber)
  activeLineNumber.value = lineNumber
  emit('locate', lineNumber)
  scrollActiveIntoView()
}
const locatePrev = () => moveActive(-1)
const locateNext = () => moveActive(1)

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
const getStore = (): LogFilterStore => props.store ?? window.storageApi
const persistence = createLogFilterPersistence({
  store: {
    getLogFilter: () => getStore().getLogFilter(),
    saveLogFilter: (settings) => getStore().saveLogFilter(settings)
  },
  getSettings: () => ({ pattern: pattern.value, panelWidth: panelWidth.value }),
  onLoad: (saved) => {
    const normalized = normalizeLogFilterSettings(saved)
    if (normalized.panelWidth) panelWidth.value = normalized.panelWidth
    if (normalized.pattern !== undefined) {
      pattern.value = normalized.pattern
      compileRegex()
      activeLineNumber.value = null
    }
  },
  onError: (stage, err) => {
    console.error(
      stage === 'load' ? 'load log-filter settings failed:' : 'save log-filter settings failed:',
      err
    )
  }
})

// 面板宽度变化时保存（防抖）
watch(panelWidth, () => persistence.scheduleWidthSave())
// 正则内容变化时保存
watch(pattern, () => {
  void persistence.persist()
})

onMounted(() => {
  void persistence.load()
  menuDismiss.attach()
})

onBeforeUnmount(() => {
  resizer.end()
  persistence.dispose()
  menuDismiss.detach()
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
