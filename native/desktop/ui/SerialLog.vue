<script setup>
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
import { editableLog, editRow } from './journalEdit'
import { ansiColor } from './terminalTheme'
import { parseAnsiToSegments } from '@renderer/utils/AnsiParser'
import { ElMessage } from 'element-plus'
import { rulePainter, occurrencePainter } from './logHighlight'
import { preferences } from './settings'
import { findText, journalWindow, searchPattern } from './journalWindow'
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
  testing: Boolean
})
const emit = defineEmits(['follow', 'filter'])
const output = ref(null),
  lines = shallowRef([])
let start = 0,
  end = -1,
  focused = null,
  match = null,
  pattern = null,
  scrollFrame = 0
const store = {
  getLogFilter: async () =>
    props.testing ? {} : JSON.parse(localStorage.getItem('scx.logFilter') || '{}'),
  saveLogFilter: async (value) => {
    if (!props.testing) localStorage.setItem('scx.logFilter', JSON.stringify(value))
  }
}
const prefix = (row) =>
  row.tx ? preferences.value.sendDisplayText : preferences.value.recvDisplayText
function display(row) {
  if (row.edited != null) return row.edited
  const label = prefix(row)
  return (
    (props.timestamp ? '[' + row.time + '] ' : '') +
    (label ? label + ' ' : '') +
    (row.text.includes('\x1b') ? parseAnsiToSegments(row.text).cleanText : row.text)
  )
}
// 只有打开过滤面板时才生成过滤文本，平时跳过屏外 ANSI 解码。
const filtered = computed(() =>
  props.filter ? lines.value.map((row) => ({ lineNumber: row.seq, text: display(row) })) : []
)
// 全选复制覆盖可回看的全部行，不能只复制视口内已挂载的节点。
let selectedAll = false
function selectAll(event) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return
  event.preventDefault()
  const selection = window.getSelection()
  selection.selectAllChildren(output.value)
  selectedAll = true
}
function copy(event) {
  if (!selectedAll || !event.clipboardData) return
  event.preventDefault()
  event.clipboardData.setData('text/plain', lines.value.map(display).join('\n'))
}
function reset() {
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
  const text = el.textContent
  pattern.lastIndex = 0
  let hit = pattern.exec(text)
  if (!hit) return
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const nodes = []
  for (let node; (node = walker.nextNode());) nodes.push(node)
  let offset = 0
  for (const node of nodes) {
    const limit = offset + node.length
    let start = 0
    const pieces = document.createDocumentFragment()
    while (hit && hit.index < limit) {
      const from = Math.max(0, hit.index - offset)
      const to = Math.min(node.length, pattern.lastIndex - offset)
      if (from > start) pieces.append(node.data.slice(start, from))
      const marker = document.createElement('mark')
      if (match?.seq === seq && match.from === hit.index) marker.className = 'current'
      marker.textContent = node.data.slice(from, to)
      pieces.append(marker)
      start = to
      if (pattern.lastIndex > limit) break
      hit = pattern.exec(text)
    }
    if (start) {
      pieces.append(node.data.slice(start))
      node.replaceWith(pieces)
    }
    offset = limit
    if (!hit) break
  }
}
const decorate = rulePainter((message) => ElMessage.error(message))
function commitEdit(event) {
  const node = event.target.closest('[data-seq]')
  if (!node || !editableLog.value) return
  const row = lines.value[Number(node.dataset.seq) - first()]
  if (!row) return
  editRow(row, node.textContent)
  triggerRef(lines)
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
  const { cleanText, segments } = parseAnsiToSegments(row.edited ?? row.text)
  let last = 0
  for (const part of segments) {
    if (part.start > last) el.append(cleanText.slice(last, part.start))
    const span = document.createElement('span'),
      s = part.style
    Object.assign(span.style, {
      color: ansiColor(s.fg),
      backgroundColor: ansiColor(s.bg),
      fontWeight: s.bold ? 'bold' : '',
      fontStyle: s.italic ? 'italic' : '',
      textDecoration: s.underline ? 'underline' : ''
    })
    span.textContent = cleanText.slice(part.start, part.end)
    el.append(span)
    last = part.end
  }
  if (last < cleanText.length) el.append(cleanText.slice(last))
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
  const capacity = Math.max(96, Math.ceil(el.clientHeight / step) + 64)
  const range = journalWindow(first(), last(), center, capacity)
  // 在连续收包时复用重合的行，整段跳转时才重建视口。
  if (range.start > end || range.end < start) {
    el.replaceChildren()
    start = range.start
    end = start - 1
  }
  while (start < range.start) {
    el.firstElementChild.remove()
    start++
  }
  while (end > range.end) {
    el.lastElementChild.remove()
    end--
  }
  const fragment = (a, b) => {
    const nodes = document.createDocumentFragment()
    for (let i = a; i <= b; i++) nodes.append(render(lines.value[i - first()]))
    return nodes
  }
  if (start > range.start) el.prepend(fragment(range.start, start - 1))
  if (end < range.end) el.append(fragment(end + 1, range.end))
  start = range.start
  end = range.end
  // 占位必须是可滚动内容。直接增大容器内边距会把 WebKit 的视口撑到数千行。
  el.style.setProperty('--before', (start - first()) * step + 'px')
  el.style.setProperty('--after', (last() - end) * step + 'px')
}
function bottom() {
  const el = output.value
  if (!el) return
  paint(last())
  el.scrollTop = el.scrollHeight
}
function top() {
  emit('follow', false)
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
  if (y < head || y >= tail) {
    const base = y < head ? start : end + 1
    const delta = y - (y < head ? head : tail)
    const steps = Math.floor(delta / lineHeight())
    return { seq: base + steps, offset: delta - steps * lineHeight() }
  }
  let a = 0,
    b = el.children.length
  while (b - a > 1) {
    const mid = (a + b) >> 1
    if (el.children[mid].offsetTop <= y) a = mid
    else b = mid
  }
  return { seq: start + a, offset: y - el.children[a].offsetTop }
}
function place(saved) {
  const el = output.value
  if (!el || !lines.value.length) return
  const seq = Math.max(first(), Math.min(last(), saved?.seq ?? first()))
  paint(seq + Math.ceil(el.clientHeight / lineHeight() / 2))
  el.scrollTop = el.children[seq - start].offsetTop - 10 + (seq === saved?.seq ? saved.offset : 0)
}
function scroll() {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    const el = output.value
    if (!el?.firstElementChild) return
    const nearHead =
      start > first() && el.scrollTop < el.firstElementChild.offsetTop + lineHeight() * 12
    const nearTail =
      end < last() &&
      el.scrollTop + el.clientHeight > el.lastElementChild.offsetTop - lineHeight() * 12
    if (nearHead || nearTail) place(anchor())
  })
}
function append(batch, oldest) {
  if (!batch.length || !output.value) return
  if (lines.value.length && batch[0].seq !== last() + 1) reset()
  const saved = props.follow ? null : anchor()
  const rows = lines.value
  for (const row of batch) rows.push(row)
  // Rust 同时按字节与行数淘汰。前端使用同一个起始序号，避免多字节文本导致两端分歧。
  const remove = Math.max(0, rows.length - 10000, (oldest ?? first()) - first())
  if (remove > 0) rows.splice(0, remove)
  if (focused != null && focused < first()) focused = match = null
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
  if (e.deltaY < 0) emit('follow', false)
  else if (
    e.deltaY > 0 &&
    output.value.scrollHeight - output.value.scrollTop - output.value.clientHeight <= e.deltaY + 1
  )
    emit('follow', true)
}
function redraw() {
  const saved = anchor()
  discard()
  if (props.follow) bottom()
  else place(saved)
}
watch(
  () => [
    editableLog.value,
    props.rules,
    props.timestamp,
    preferences.value.sendDisplayText,
    preferences.value.recvDisplayText
  ],
  redraw
)
watch(
  () => [props.wrap, props.fontSize, props.numbered],
  () => {
    if (props.follow) bottom()
    else place(anchor())
  },
  { flush: 'post' }
)
watch(
  () => props.follow,
  (value) => {
    if (value) nextTick(bottom)
  }
)
// 拉动分隔条或从后台恢复时视口高度会变化。使用真实高度补齐行数。
let observer, clearOccurrences, resizeFrame
onMounted(() => {
  clearOccurrences = occurrencePainter(output.value)
  observer = new ResizeObserver(() => {
    // 等浏览器完成当前轮布局再修改日志占位，防止同一轮内再次触发 ResizeObserver。
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => {
      if (!output.value?.clientHeight || !lines.value.length) return
      if (props.follow) bottom()
      else place(anchor())
    })
  })
  observer.observe(output.value)
})
onBeforeUnmount(() => {
  clearOccurrences?.()
  cancelAnimationFrame(resizeFrame)
  observer?.disconnect()
  cancelAnimationFrame(scrollFrame)
})
let returningFromFind = false
function restoreFocus() {
  returningFromFind = true
  output.value?.focus({ preventScroll: true })
  returningFromFind = false
}
defineExpose({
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
      ref="output"
      class="journal"
      tabindex="0"
      aria-label="串口日志"
      :class="{ wrap, numbered }"
      :style="{ fontSize: fontSize + 'px' }"
      @wheel="wheel"
      @scroll="scroll"
      @input="commitEdit"
      @keydown="!editableLog && selectAll($event)"
      @keydown.enter="editableLog && $event.preventDefault()"
      @pointerdown="selectedAll = false"
      @blur="selectedAll = false"
      @copy="copy"
      @focus="!returningFromFind && preferences.autoScrollOnFocus && emit('follow', true)"
    />
    <LogFilterPanel
      v-if="filter"
      visible
      :store="store"
      :lines="filtered"
      @locate="locate"
      @update:visible="emit('filter', $event)"
    />
  </div>
</template>
<style scoped>
.stream {
  position: absolute;
  inset: 0;
  display: flex;
  min-width: 0;
  background: var(--screen-bg);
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
