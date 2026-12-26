<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { createDashboardReader, exportLab, metricPath, tool } from './lab'
const props = defineProps({
  template: String,
  currentId: Number,
  report: Object,
  files: Array
})
const emit = defineEmits(['error', 'resume'])
const { invoke } = window.__TAURI__.core
const sources = shallowRef([])
const selected = ref('')
const fileIndex = ref(0)
const live = shallowRef(null)
const error = ref('')
const refreshing = ref(false)
const showAll = ref(false)
const data = computed(() => props.report || live.value)
const board = computed(() => data.value?.dashboard?.[props.report ? fileIndex.value : 0])
const status = {
  low: '低于下限',
  high: '超过上限',
  warning: '状态告警',
  missing: '未采到',
  invalid: '无效读数'
}
const reader = createDashboardReader(
  invoke,
  (v) => {
    live.value = v
  },
  (e) => {
    error.value = String(e)
  }
)
let revision = 0
function stop() {
  revision++
  reader.stop()
  sources.value = []
  selected.value = ''
  refreshing.value = false
  error.value = ''
}
function connect(id) {
  error.value = ''
  selected.value = id
  showAll.value = false
  if (id) void reader.start(id, props.template)
  else reader.stop()
}
async function refresh() {
  const previous = selected.value
  stop()
  if (props.report) return
  const version = revision
  refreshing.value = true
  try {
    const rows = await tool(invoke, { action: 'cliSessions' })
    if (version !== revision) return
    const desktop = rows.desktop.filter((t) => t.shared)
    sources.value = [
      ...desktop.map((t) => ({ id: t.shared, label: '桌面 · ' + t.target })),
      ...rows.background.map((t) => ({ id: t.id, label: 'CLI · ' + t.target }))
    ]
    // 只自动选择当前已连接的桌面串口，不猜测其他端口。失效的会话不能按路径重新绑定。
    const id = previous
      ? sources.value.find((t) => t.id === previous)?.id
      : desktop.find((t) => t.id === props.currentId)?.shared
    if (id) connect(id)
  } catch (e) {
    if (version === revision) error.value = String(e)
  } finally {
    if (version === revision) refreshing.value = false
  }
}
watch(
  [() => props.template, () => props.report, () => props.currentId],
  () => {
    stop()
    fileIndex.value = 0
    showAll.value = false
    if (!props.report) void refresh()
  },
  { immediate: true, flush: 'sync' }
)
onBeforeUnmount(stop)
function format(n) {
  if (n == null) return '—'
  if (typeof n !== 'number') return n
  return Number(n.toPrecision(7)).toString()
}
const alarmCount = computed(
  () =>
    board.value?.metrics.filter((m) => ['low', 'high', 'warning'].includes(m.status)).length || 0
)
async function save() {
  try {
    await exportLab(invoke, { dashboard: board.value, window: data.value.window })
  } catch (e) {
    emit('error', e)
  }
}
</script>
<template>
  <section class="dashboard" aria-label="设备仪表盘">
    <h4>
      设备仪表盘
      <small v-if="report">{{ files.length ? '文件分析' : '监视快照' }}</small>
      <small v-else-if="live" class="live">实时 · 每秒刷新</small>
      <button v-if="board" @click="save">导出读数</button>
    </h4>
    <div v-if="!report" class="lab-row">
      <select
        :value="selected"
        aria-label="仪表盘会话"
        :disabled="refreshing"
        @change="connect($event.target.value)"
      >
        <option value="">{{ refreshing ? '正在读取会话…' : '选择已连接的串口或 CLI 后台' }}</option>
        <option v-for="s in sources" :key="s.id" :value="s.id">{{ s.label }}</option>
      </select>
      <button :disabled="refreshing" @click="refresh">刷新会话</button>
    </div>
    <div v-else class="lab-row">
      <select
        v-if="report.dashboard.length > 1"
        v-model.number="fileIndex"
        aria-label="仪表盘来源"
        @change="showAll = false"
      >
        <option v-for="(d, index) in report.dashboard" :key="index" :value="index">
          #{{ d.source + 1 }}　{{ files[d.source]?.name || '监视来源' }} · 第 {{ d.segment + 1 }} 段
        </option>
      </select>
      <button v-if="!files.length" @click="emit('resume')">返回实时仪表盘</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!report && !selected && !refreshing">
      可直接读取已有会话的接收缓冲区，或选择上方日志文件后点「分析事件」。
    </p>
    <template v-if="board">
      <div class="summary">
        <span
          >{{ board.metrics.filter((m) => m.value !== null).length }} /
          {{ board.metrics.length }} 项有读数</span
        >
        <span :class="{ warn: alarmCount }">当前告警 {{ alarmCount }}</span>
        <span v-if="board.segment || report?.analysis.resets"
          >第 {{ board.segment + 1 }} 计时段</span
        >
        <span v-if="report?.omittedSegments">未展示更早 {{ report.omittedSegments }} 段</span>
        <span v-if="live">最近 {{ data.lines }} 行</span>
      </div>
      <p v-if="live?.window.lost">
        窗口之前有 {{ live.window.lost }} 字节未包含。仅统计完整接收行。
      </p>
      <div class="cards">
        <article
          v-for="m in board.metrics"
          :key="m.name"
          :class="{
            'alert-card': ['high', 'low', 'warning'].includes(m.status),
            empty: m.value === null
          }"
        >
          <div class="metric-name">
            <span>{{ m.name }}</span
            ><small v-if="status[m.status]">{{ status[m.status] }}</small>
          </div>
          <div class="reading">
            {{ format(m.value) }} <small>{{ m.unit }}</small>
          </div>
          <svg
            v-if="m.series.length > 1"
            viewBox="0 0 200 38"
            role="img"
            :aria-label="m.name + ' · 最近 ' + m.series.length + ' 个样本'"
            preserveAspectRatio="none"
          >
            <path
              :d="metricPath(m.series)"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <small v-if="m.min !== null && m.count > 1"
            >范围 {{ format(m.min) }} – {{ format(m.max) }}</small
          >
          <small v-if="m.low != null || m.high != null"
            >限值 {{ m.low == null ? '' : '≥ ' + format(m.low) }}
            {{ m.high == null ? '' : '≤ ' + format(m.high) }}</small
          >
          <small v-if="m.line"
            >L{{ m.line }} · {{ m.count }} 次<span v-if="m.alerts" class="warn">
              · {{ m.alerts }} 次告警</span
            ><span v-if="m.invalid"> · {{ m.invalid }} 次无效</span></small
          >
        </article>
      </div>
      <p v-if="board.metrics.some((m) => m.series.length > 1)">
        曲线按接收顺序显示最近 120 个有效样本。范围和告警次数按当前段统计。
      </p>
      <template v-if="live">
        <p v-for="t in live.analysis.timings" :key="t.name">
          {{ t.name }} · 已配对 {{ t.ok + t.slow }} · 超限 {{ t.slow }} · 证据不足 {{ t.unknown
          }}<span v-if="t.maxMs != null"> · 最长 {{ t.maxMs }} ms</span>
        </p>
      </template>
      <details v-if="board.groups.length" class="groups">
        <summary>异常分组 · {{ board.groups.length }} 组 <small>按出现次数排序</small></summary>
        <div v-for="g in board.groups.slice(0, showAll ? 256 : 6)" :key="g.firstLine" class="group">
          <b>{{ g.count }} 次</b
          ><span>{{ [g.level, g.module, g.kind].filter(Boolean).join(' · ') }}</span>
          <small>L{{ g.firstLine }} – L{{ g.lastLine }}</small>
        </div>
        <button v-if="board.groups.length > 6" @click="showAll = !showAll">
          {{ showAll ? '收起分组' : '全部分组' }}
        </button>
        <small v-if="board.ungrouped">另有 {{ board.ungrouped }} 行未分组</small>
      </details>
    </template>
  </section>
</template>
<style scoped>
.dashboard {
  margin: 12px 0 16px;
  font-variant-numeric: tabular-nums;
}
.dashboard h4 {
  justify-content: flex-start;
  gap: 10px;
}
.dashboard h4 button {
  margin-left: auto;
}
.summary,
.metric-name,
.group {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.summary {
  font-size: 12px;
  justify-content: flex-start;
  gap: 14px;
  margin: 10px 0;
  color: var(--text-secondary);
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: 8px;
}
article {
  padding: 10px 12px;
  background: var(--bg-secondary);
  border: 1px solid var(--line);
  border-radius: 7px;
  min-width: 0;
  overflow-wrap: anywhere;
}
article small {
  display: block;
  margin: 2px 0;
}
.metric-name {
  font-weight: 550;
  font-size: 12px;
}
.reading {
  font-size: 21px;
  line-height: 1.35;
  font-weight: 620;
  margin: 6px 0;
}
.reading small {
  display: inline;
  font-size: 13px;
}
svg {
  display: block;
  width: 100%;
  height: 38px;
  color: var(--lab-accent);
  margin: 4px 0;
}
.empty .reading {
  color: var(--text-secondary);
}
.alert-card {
  border-color: #d98636;
  background: color-mix(in srgb, #df8824 9%, var(--bg-secondary));
}
.alert-card .reading,
.alert-card svg,
.alert-card .metric-name small,
.dashboard .warn {
  color: light-dark(#995009, #ffc180);
}
.dashboard .live {
  color: light-dark(#00745d, #4ccda8);
}
.groups {
  margin: 10px 0;
  overflow-wrap: anywhere;
}
.groups summary {
  cursor: pointer;
}
.group {
  padding: 4px 0;
  border-bottom: 1px solid var(--line);
}
.group span {
  flex: 1;
}
</style>
