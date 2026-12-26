<script setup>
import { prepareMonaco } from '@renderer/utils/MonacoTheme'
import { i18n } from '@renderer/locales'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import {
  computed,
  ref,
  shallowRef,
  triggerRef,
  watch,
  nextTick,
  defineAsyncComponent,
  onMounted,
  onBeforeUnmount
} from 'vue'
import { exportLab, intervalMs } from './lab'
import { nativeMenu } from './nativeMenu'
import { createLogEditor } from './logEditor'
import { editableLog } from './journalEdit'
import { ansiColor } from './terminalTheme'
import { rulePainter, occurrencePainter } from './logHighlight'
import { preferences } from './settings'
import { findText, searchPattern } from './journalWindow'
import { createLogFilterStore } from './serialLogStore'
import { rowPrefix, rowDisplayText, filteredLogLines, ansiRowParts } from './serialLogRows'
import { commitRowEdit } from './serialLogEdit'
import { applySelectAll, copySelectedText } from './serialLogSelection'
import { createFrameScheduler, createLatestFrameScheduler } from './serialLogResources'
import {
  viewportRange,
  viewportCapacity,
  planViewportPatch,
  placeholderOffsets,
  clampPlaceSeq,
  centerPlaceSeq,
  placeScrollTop,
  anchorAtLayout,
  scrollNeedsReposition,
  wheelFollowTarget,
  planAppend,
  countUnseen,
  isFocusEvicted
} from './serialLogViewport'
import { applySearchHighlight } from './serialLogHighlight'
const LogFilterPanel = defineAsyncComponent(
  () => import('@renderer/features/diagnostics/LogFilterPanel.vue')
)
const props = defineProps({
  rules: Array,
  numbered: Boolean,
  wrap: Boolean,
  timestamp: Boolean,
  filter: Boolean,
  follow: Boolean,
  fontSize: Number,
  fontFamily: String,
  basicFind: Boolean,
  active: Boolean,
  connected: Boolean,
  testing: Boolean
})
const emit = defineEmits(['follow', 'filter','convert'])
const editorHost = ref(null)
const editorReady = ref(false)
let editor
const useEditor = computed(() => editorReady.value && !editableLog.value && !props.basicFind)
const unseen = ref(0)
const output = ref(null),
  lines = shallowRef([])
let start = 0,
  end = -1,
  focused = null,
  match = null,
  pattern = null
// 存储读取延时到调用时，保持测试模式不触碰 localStorage。
const store = createLogFilterStore(
  () => globalThis.localStorage,
  () => props.testing
)
const prefix = (row) =>
  rowPrefix(row, preferences.value.sendDisplayText, preferences.value.recvDisplayText)
const displayOptions = () => ({
  timestamp: props.timestamp,
  sendLabel: preferences.value.sendDisplayText,
  recvLabel: preferences.value.recvDisplayText
})
function display(row) {
  return rowDisplayText(row, displayOptions())
}
// 只有打开过滤面板时才生成过滤文本，平时跳过屏外 ANSI 解码。
const filtered = computed(() =>
  props.filter ? filteredLogLines(lines.value, displayOptions()) : []
)
// 全选复制覆盖可回看的全部行，不能只复制视口内已挂载的节点。
let selectedAll = false
function selectAll(event) {
  if (!applySelectAll(event, output.value, () => window.getSelection())) return
  selectedAll = true
}
function copy(event) {
  copySelectedText(event, selectedAll, () => lines.value.map(display).join('\n'))
}
const marks = ref([]), expanded = ref(false), pair = ref([])
const delta = computed(() => {
  const chosen = marks.value.filter(m=>pair.value.includes(m.seq)).sort((a,b)=>a.seq-b.seq)
  return chosen.length === 2 ? intervalMs(chosen[0].time,chosen[1].time) : null
})
function mark(seq) {
  const row = lines.value[seq-first()]
  if (!row || row.seq !== seq) return
  if (!marks.value.some(m=>m.seq===seq)) {
    if (marks.value.length >= 500) return notify.warning('最多保留 500 个书签')
    marks.value.push({seq,time:row.time,tx:row.tx,text:row.edited ?? row.text,note:''})
    pair.value = [...pair.value.slice(-1),seq]
  }
  expanded.value = true
}
function unmark(seq) {
  marks.value = marks.value.filter(m=>m.seq!==seq)
  pair.value = pair.value.filter(id=>id!==seq)
}
function markGutter(event) {
  const node = event.target.closest('[data-seq]')
  if (node && props.numbered && !editableLog.value && event.clientX - node.getBoundingClientRect().left <= 4 * props.fontSize)
    mark(Number(node.dataset.seq))
}
function conversion(event) {
  const value = window.getSelection()?.toString()
  if (!value || editableLog.value) return
  event.preventDefault()
  nativeMenu([['copy','复制'],['convert','转换所选数据…']], key => {
    if (key === 'convert') emit('convert',value.slice(0,49152))
    else navigator.clipboard.writeText(value).catch(e=>notify.error(String(e)))
  }, { left:event.clientX,bottom:event.clientY }).catch(e=>notify.error(String(e)))
}
async function saveMarks() {
  try {
    const path = await exportLab(window.__TAURI__.core.invoke,marks.value)
    if (path) notify.success('已保存 ' + path)
  } catch(e) { notify.error(String(e)) }
}
function reset() {
  marks.value = []
  pair.value = []
  expanded.value = false
  unseen.value = 0
  editor?.reset()
  selectedAll = false
  lines.value = []
  focused = match = pattern = null
  discard()
}
function discard() {
  start = 0
  end = -1
  if (output.value) {
    output.value.replaceChildren()
    output.value.style.removeProperty('--before')
    output.value.style.removeProperty('--after')
  }
}
// 按文本节点切分命中区间，避免替换设备文本导致 ANSI 颜色丢失或 HTML 注入。
function highlight(el, seq) {
  if (!pattern) return
  // 仅为当前渲染的行构造标记。同一个匹配跨 ANSI 样式节点时，各段都保留原样式。
  applySearchHighlight(el, pattern, match?.seq === seq ? match.from : null)
}
const decorate = rulePainter((message) => notify.error(message))
function commitEdit(event) {
  const row = commitRowEdit(event.target, editableLog.value, lines.value, first())
  if (row) triggerRef(lines)
}
function render(row) {
  const el = document.createElement('div')
  el.dataset.seq = String(row.seq)
  if (row.tx) el.classList.add('sent')
  if (row.seq === focused) el.classList.add('match')
  if (editableLog.value) {
    // 只编辑内存中的可见副本，禁止粘贴 HTML。收包和分卷仍由 Rust 处理原始数据。
    el.contentEditable = 'plaintext-only'
    el.spellcheck = false
    el.textContent = display(row)
    return el
  }
  if (props.timestamp && row.edited == null) {
    const time = document.createElement('span')
    time.className = 'time'
    time.textContent = '[' + row.time + '] '
    el.append(time)
  }
  const label = prefix(row)
  if (label && row.edited == null) el.append(label + ' ')
  for (const part of ansiRowParts(row.edited ?? row.text)) {
    if (!part.style) {
      el.append(part.text)
      continue
    }
    const span = document.createElement('span')
    const s = part.style
    Object.assign(span.style, {
      color: ansiColor(s.fg),
      backgroundColor: ansiColor(s.bg),
      fontWeight: s.bold ? 'bold' : '',
      fontStyle: s.italic ? 'italic' : '',
      textDecoration: s.underline ? 'underline' : ''
    })
    span.textContent = part.text
    el.append(span)
  }
  if (pattern) highlight(el, row.seq)
  if (props.rules?.length) decorate(el, props.rules)
  return el
}
const first = () => lines.value[0]?.seq
const last = () => lines.value.at(-1)?.seq
const lineHeight = () => props.fontSize * 1.5
function paint(center) {
  const el = output.value
  if (!el || !lines.value.length) return
  const step = lineHeight()
  const capacity = viewportCapacity(el.clientHeight, props.fontSize)
  const range = viewportRange(first(), last(), center, capacity)
  const plan = planViewportPatch(start, end, range)
  if (plan.clear) {
    el.replaceChildren()
    start = range.start
    end = start - 1
  }
  for (let i = 0; i < plan.removeHead; i++) el.firstElementChild.remove()
  for (let i = 0; i < plan.removeTail; i++) el.lastElementChild.remove()
  const fragment = (a, b) => {
    const nodes = document.createDocumentFragment()
    for (let i = a; i <= b; i++) nodes.append(render(lines.value[i - first()]))
    return nodes
  }
  if (plan.prepend) el.prepend(fragment(plan.prepend.start, plan.prepend.end))
  if (plan.append) el.append(fragment(plan.append.start, plan.append.end))
  start = plan.nextStart
  end = plan.nextEnd
  // 占位必须是可滚动内容。直接增大容器内边距会把 WebKit 的视口撑到数千行。
  const offsets = placeholderOffsets(start, end, first(), last(), step)
  el.style.setProperty('--before', offsets.before + 'px')
  el.style.setProperty('--after', offsets.after + 'px')
}
function bottom() {
  if (useEditor.value) return editor.bottom()
  const el = output.value
  if (!el) return
  paint(last())
  el.scrollTop = el.scrollHeight
}
function top() {
  emit('follow', false)
  if (useEditor.value) return editor.top()
  paint(first())
  output.value.scrollTop = 0
}
// 屏外按单行估高，屏内以真实换行高度锚定。滚动条大跨度跳转也能直接定位。
function anchor() {
  const el = output.value
  if (!el?.firstElementChild) return null
  const y = el.scrollTop + 10
  const head = el.firstElementChild.offsetTop
  const tail = el.lastElementChild.offsetTop + el.lastElementChild.offsetHeight
  const offsets = []
  for (let i = 0; i < el.children.length; i++) offsets.push(el.children[i].offsetTop)
  return anchorAtLayout({
    y,
    head,
    tail,
    offsets,
    start,
    end,
    lineHeight: lineHeight()
  })
}
function place(saved) {
  const el = output.value
  if (!el || !lines.value.length) return
  const seq = clampPlaceSeq(saved?.seq, first(), last())
  paint(centerPlaceSeq(seq, el.clientHeight, lineHeight()))
  el.scrollTop = placeScrollTop(seq, start, el.children[seq - start].offsetTop, saved)
}
const scrollFrames = createFrameScheduler(
  (callback) => requestAnimationFrame(callback),
  (frame) => cancelAnimationFrame(frame),
  () => {
    const el = output.value
    if (!el?.firstElementChild) return
    const step = lineHeight()
    if (
      scrollNeedsReposition({
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
        firstChildTop: el.firstElementChild.offsetTop,
        lastChildTop: el.lastElementChild.offsetTop,
        start,
        first: first(),
        end,
        last: last(),
        lineHeight: step
      })
    ) {
      place(anchor())
    }
  }
)
function scroll() {
  scrollFrames.schedule()
}
function append(batch, oldest) {
  if (!batch.length || !output.value) return
  if (props.active && !editor) void loadEditor()
  const plan = planAppend(lines.value, batch, oldest)
  if (plan.reset) reset()
  unseen.value = countUnseen(unseen.value, batch.length, props.follow, plan.reset)
  const saved = props.follow || useEditor.value ? null : anchor()
  lines.value = plan.rows
  // Rust 同时按字节与行数淘汰。前端使用同一个起始序号，避免多字节文本导致两端分歧。
  if (useEditor.value) {
    triggerRef(lines)
    return editor.append(batch, plan.remove)
  }
  if (isFocusEvicted(focused, first())) focused = match = null
  triggerRef(lines)
  if (props.follow) bottom()
  else place(saved)
}
function focusLine(seq, hit = null) {
  const previous = focused
  focused = seq
  match = hit
  const el = output.value
  if (!el) return
  for (const key of new Set([previous, seq])) {
    if (key != null && key >= start && key <= end)
      el.children[key - start].replaceWith(render(lines.value[key - first()]))
  }
  if (seq == null || seq < first() || seq > last()) return
  emit('follow', false)
  paint(seq)
  const row = el.children[seq - start]
  ;(row.querySelector('mark.current') || row).scrollIntoView({ block: 'center', inline: 'nearest' })
}
function locate(seq) {
  if (useEditor.value) return editor.locate(seq)
  focusLine(seq)
}
function find(query, sensitive, index) {
  const { hit, count, current } = findText(lines.value, display, query, sensitive, index)
  const next = query ? searchPattern(query, sensitive) : null
  const changed = String(next) !== String(pattern)
  pattern = next
  focusLine(hit?.seq ?? null, hit)
  if (changed && output.value) {
    for (const node of [...output.value.children]) {
      const row = lines.value[Number(node.dataset.seq) - first()]
      if (row) node.replaceWith(render(row))
    }
  }
  return [current, count]
}
function wheel(e) {
  if (!preferences.value.autoScrollOnWheel) return
  const el = output.value
  const target = wheelFollowTarget({
    deltaY: e.deltaY,
    autoScrollOnWheel: true,
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight
  })
  if (target !== null) emit('follow', target)
}
function redraw() {
  if (useEditor.value) {
    discard()
    return editor.refresh()
  }
  editor?.reset()
  const saved = anchor()
  discard()
  if (props.follow) bottom()
  else place(saved)
}
watch(
  () => [
    useEditor.value,
    editableLog.value,
    props.timestamp,
    preferences.value.sendDisplayText,
    preferences.value.recvDisplayText
  ],
  redraw,
  { flush: 'post' }
)
watch(
  () => props.rules,
  () => {
    if (useEditor.value) editor.repaint()
    else redraw()
  }
)
watch(
  () => [props.wrap, props.fontSize, props.fontFamily, props.numbered],
  () => {
    if (useEditor.value) return editor.options()
    if (props.follow) bottom()
    else place(anchor())
  },
  { flush: 'post' }
)
watch(
  () => props.follow,
  (value) => {
    if (value) {
      unseen.value = 0
      nextTick(bottom)
    }
  }
)
// 拉动分隔条或从后台恢复时视口高度会变化。使用真实高度补齐行数。
let observer, clearOccurrences
const resizeFrames = createLatestFrameScheduler(
  (callback) => requestAnimationFrame(callback),
  (frame) => cancelAnimationFrame(frame),
  () => {
    // 等浏览器完成当前轮布局再修改日志占位，防止同一轮内再次触发 ResizeObserver。
    if (!output.value?.clientHeight || !lines.value.length) return
    if (props.follow) bottom()
    else place(anchor())
  }
)
// 异步加载期间保留轻量视口。模型准备后仅渲染编辑器，编辑副本仍按原序号逐行写回。
let disposed = false
let loading,
  loadFailed = false
async function initEditor() {
  try {
    await prepareMonaco(i18n.global.locale.value)
    const monaco = await import('@renderer/utils/MonacoJson')
    if (disposed) return
    editor = createLogEditor(monaco, editorHost.value, props, lines, display, emit, mark)
    editorReady.value = true
    await nextTick()
  } catch (error) {
    loadFailed = true
    notify.error('日志编辑器加载失败，已保留基础视图。' + error)
  }
}
// 首次可见连接、已有内容或用户主动查找 → 共享本面板的加载任务。
// 空标签和后台恢复的未连接设备不分配模型，关页后到达的异步结果不得创建编辑器。
function loadEditor() {
  if (!loading && !disposed && !editableLog.value) loading = initEditor()
  return loading
}
function ensureVisibleEditor() {
  if (props.active && (props.connected || lines.value.length)) void loadEditor()
}
watch(() => [props.active, props.connected, editableLog.value], ensureVisibleEditor, {
  flush: 'post'
})
onMounted(() => {
  clearOccurrences = occurrencePainter(output.value)
  observer = new ResizeObserver(() => resizeFrames.schedule())
  observer.observe(output.value)
  ensureVisibleEditor()
})
function showEditorFind() {
  if (editableLog.value || loadFailed || props.basicFind) return false
  if (useEditor.value) return editor.showFind()
  loadEditor()?.then(() => {
    if (!disposed && props.active && useEditor.value) editor.showFind()
  })
  return true
}
onBeforeUnmount(() => {
  disposed = true
  editor?.dispose()
  clearOccurrences?.()
  resizeFrames.cancel()
  observer?.disconnect()
  scrollFrames.cancel()
})
let returningFromFind = false
function restoreFocus() {
  returningFromFind = true
  output.value?.focus({ preventScroll: true })
  returningFromFind = false
}
defineExpose({
  mark,
  unseen,
  showEditorFind,
  getEditor: () => (useEditor.value ? editor.instance : null),
  restoreFocus,
  append,
  reset,
  bottom,
  top,
  find,
  locate
})
</script>
<template>
  <div class="stream">
    <div
      v-show="useEditor"
      ref="editorHost"
      class="journal-editor"
      :style="{ fontSize: fontSize + 'px' }"
    />
    <div
      v-show="!useEditor"
      ref="output"
      class="journal"
      tabindex="0"
      aria-label="串口日志"
      :class="{ wrap, numbered }"
      :style="{ fontSize: fontSize + 'px' }"
      @wheel="wheel"
      @dblclick="markGutter"
      @contextmenu="conversion"
      @scroll="scroll"
      @input="commitEdit"
      @keydown="!editableLog && selectAll($event)"
      @keydown.enter="editableLog && $event.preventDefault()"
      @pointerdown="selectedAll = false"
      @blur="selectedAll = false"
      @copy="copy"
      @focus="!returningFromFind && preferences.autoScrollOnFocus && emit('follow', true)"
    />
    <aside v-if="marks.length" class="marks">
      <button class="scx-button" @click="expanded=!expanded">书签 {{ marks.length }} {{ expanded ? '▾' : '▸' }}</button>
      <template v-if="expanded">
        <span>　{{ delta === null ? '选择两行测时' : '相差 ' + delta + ' ms' }}　</span>
        <button class="scx-button" @click="saveMarks">导出</button>
        <div v-for="m in marks" :key="m.seq">
          <input v-model="pair" :value="m.seq" type="checkbox" :disabled="pair.length === 2 && !pair.includes(m.seq)" aria-label="选择测时行">
          <button class="scx-button" :disabled="m.seq < first() || m.seq > last()" :title="m.text" @click="emit('follow',false); locate(m.seq)">#{{ m.seq }} {{ m.time.slice(-12) }}</button>
          <input v-model="m.note" type="text" maxlength="256" placeholder="备注">
          <button class="scx-button" aria-label="删除书签" @click="unmark(m.seq)">×</button>
        </div>
      </template>
    </aside>
  </div>
  <LogFilterPanel
    v-if="filter"
    visible
    :store="store"
    :lines="filtered"
    @locate="locate"
    @update:visible="emit('filter', $event)"
  />
</template>
<style scoped>
.marks { position:absolute; z-index:4; top:5px; right:24px; max-height:55%; max-width:95%; overflow:auto; background:var(--bg-secondary); color:var(--text-primary); border:1px solid var(--border-primary); padding:5px; font-size:12px; }
.marks div { display:flex; align-items:center; gap:4px; margin-top:4px; }
.marks input[type=text] { min-width:45px; width:110px; color:inherit; background:var(--bg-primary); border:1px solid var(--border-primary); }
.stream {
  grid-area: 1 / 1 / 2 / 2;
  position: relative;
  min-height: 0;
  display: flex;
  min-width: 0;
  background: var(--screen-bg);
}
.journal-editor {
  position: absolute;
  inset: 0;
  color: var(--screen-fg);
}
.journal-editor :deep(:is(.monaco-editor, .monaco-editor-background, .margin)) {
  background-color: var(--screen-bg) !important;
}
.journal-editor :deep(.view-lines .mtk1) {
  color: var(--screen-fg);
}
.journal-editor :deep(.journal-hit) {
  background-color: var(--screen-hit);
}
.journal-editor :deep(.view-lines .journal-sent) {
  color: var(--screen-tx);
}
.journal-editor :deep(.view-lines .journal-time) {
  color: var(--screen-meta);
}
.journal {
  flex: 1;
  overflow: auto;
  padding: 10px 12px;
  line-height: 1.5;
  font-family: var(--terminal-font);
  color: var(--screen-fg);
  white-space: pre;
  position: relative;
  overflow-anchor: none;
  outline: none;
}
.journal::before,
.journal::after {
  content: '';
  display: block;
  height: var(--before, 0);
}
.journal::after {
  height: var(--after, 0);
}
.wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.journal,
.journal :deep(*) {
  user-select: text !important;
  -webkit-user-select: text !important;
}
.journal :deep(div) {
  min-height: 1.5em;
}
.journal::selection,
.journal :deep(*)::selection {
  background: #19579d;
  color: #fff;
}
.journal :deep(mark) {
  background: #c58a2870;
  color: inherit;
}
.journal :deep(mark.current) {
  background: #ffd463;
  color: #171717;
}
.numbered :deep(div)::before {
  content: attr(data-seq);
  display: inline-block;
  width: 5ch;
  margin-right: 1em;
  text-align: right;
  color: var(--screen-meta);
  user-select: none;
}
.journal :deep(.sent) {
  color: var(--screen-tx);
}
.journal :deep(.time) {
  color: var(--screen-meta);
}
.journal :deep(.match) {
  background-color: var(--screen-hit);
}
</style>
<style>
::highlight(scx-occurrences) {
  background-color: rgba(66, 151, 231, 0.32);
}
</style>
