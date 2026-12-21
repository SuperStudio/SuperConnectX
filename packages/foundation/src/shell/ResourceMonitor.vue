<template>
  <div class="resource-monitor">
    <button
      v-if="showBreakdown"
      class="resource-detail"
      type="button"
      :title="description"
      :aria-label="description"
      @click="scope = nextScope(scope)"
    >
      <span class="scope">{{ scopes[scope] }}</span>
      <span class="monitor-item cpu">
        <span class="monitor-bar">
          <span
            class="monitor-fill"
            :style="{ width: `${cpuMeter}%`, backgroundColor: progressColor(cpuShare) }"
          />
          <span class="monitor-text">{{ cpuCaption }}</span>
        </span>
      </span>
      <span class="monitor-item mem">
        <span class="monitor-bar">
          <span
            class="monitor-fill"
            :style="{ width: `${memMeter}%`, backgroundColor: progressColor(selected.mem) }"
          />
          <span class="monitor-text">{{ memCaption }}</span>
        </span>
      </span>
    </button>
    <div v-else class="monitor-row">
      <div class="monitor-item">
        <div class="monitor-bar">
          <div
            class="monitor-fill"
            :style="{ width: `${cpuPercent}%`, backgroundColor: progressColor(cpuPercent) }"
          >
            <span class="monitor-text">{{ cpuLabel }} {{ cpuUsage }}%</span>
          </div>
        </div>
      </div>
      <div class="monitor-item">
        <div class="monitor-bar">
          <div
            class="monitor-fill"
            :style="{ width: `${memPercent}%`, backgroundColor: progressColor(memPercent) }"
          >
            <span class="monitor-text">{{ memLabel }} {{ memRate }}%</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  RESOURCE_SCOPES,
  cpuCaption as formatCpuCaption,
  cpuShare as formatCpuShare,
  formatBytes,
  memCaption as formatMemCaption,
  meterWidth,
  nextScope,
  progressColor,
  resourceMetrics,
  toPercent,
  type ResourceSample
} from './resourceMonitor'
/**
 * ResourceMonitor — 状态栏 CPU / 内存占用率监视条。
 *
 * 基础层不感知任何宿主 IPC：数据源通过必填的 `fetcher` prop 注入
 * （如 `() => window.toolApi.getAppResource()`），返回值只需包含
 * `cpu` 与 `memRate` 字段（字符串或数字均可）。标签文案经 props 注入。
 */
const props = withDefaults(
  defineProps<{
    /** 数据源：返回 { cpu, memRate }（字符串或数字），由宿主桥接到主进程 */
    fetcher: () => Promise<ResourceSample> | ResourceSample
    showBreakdown?: boolean
    /** 轮询间隔（毫秒） */
    interval?: number
    /** CPU 标签文案 */
    cpuLabel?: string
    /** 内存标签文案 */
    memLabel?: string
  }>(),
  {
    interval: 5000,
    cpuLabel: 'CPU',
    memLabel: 'Memory'
  }
)

const cpuUsage = ref<number | string>('0.00')
const memRate = ref<number | string>('0.00')

const cpuPercent = computed(() => toPercent(cpuUsage.value))
const memPercent = computed(() => toPercent(memRate.value))

// 点击切换统计范围。窄窗口只显示所选范围，悬停仍可看到所有读数。
const sample = ref<ResourceSample>()
const scopes = RESOURCE_SCOPES
const scope = ref(0)
const pct = (v: number) => (sample.value ? v.toFixed(1) + '%' : '—')
const bytes = (v: number | undefined) => (sample.value ? formatBytes(v) : '—')
const metrics = computed(() => resourceMetrics(sample.value, memPercent.value))
const selected = computed(() => metrics.value[scope.value])
const cpuShare = computed(() =>
  formatCpuShare(selected.value.cpu, cpuPercent.value, scope.value === 2)
)
const cpuMeter = computed(() => meterWidth(cpuShare.value))
const memMeter = computed(() => meterWidth(selected.value.mem))
const cpuCaption = computed(() =>
  formatCpuCaption(
    props.cpuLabel,
    selected.value.cpu,
    cpuPercent.value,
    scope.value === 2,
    sample.value !== undefined
  )
)
const memCaption = computed(() =>
  formatMemCaption(
    props.memLabel,
    selected.value.memory,
    sample.value?.totalBytes,
    sample.value !== undefined
  )
)
const description = computed(
  () =>
    metrics.value
      .map((m, i) => scopes[i] + '  CPU ' + pct(m.cpu) + '  内存 ' + bytes(m.memory))
      .join('\n') +
    '\n总内存 ' +
    bytes(sample.value?.totalBytes) +
    '，应用统计 ' +
    (sample.value?.processes ?? 0) +
    ' 个进程的常驻内存，共享页可能重复计算。其他为估算值。\n点击切换统计范围'
)

let timer: ReturnType<typeof setInterval> | null = null

const fetchResourceData = async (): Promise<void> => {
  try {
    const data = await props.fetcher()
    sample.value = data
    cpuUsage.value = data.cpu
    memRate.value = data.memRate
  } catch (error) {
    console.error('Failed to get resource data:', error)
  }
}

onMounted(() => {
  fetchResourceData()
  timer = setInterval(fetchResourceData, props.interval)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.resource-monitor {
  padding: 0;
}

.monitor-row {
  display: flex;
  gap: 3px;
  width: 100%;
}

.monitor-item {
  flex: 1;
}

.monitor-bar {
  display: block;
  height: 18px;
  width: 100%;
  background-color: var(--monitor-bar-bg, var(--statusbar-bg, #2d2d30));
  border-radius: 4px;
  overflow: hidden;
  position: relative;
}

.monitor-fill {
  height: 100%;
  background: var(--monitor-low, #4caf50);
  transition: width 0.8s cubic-bezier(0.16, 1, 0.3, 1);
  display: flex;
  align-items: center;
}

.monitor-text {
  color: var(--monitor-text, #ffffff);
  font-weight: 500;
  white-space: nowrap;
  font-size: 12px;
  margin-left: 5px;
  margin-right: 5px;
}
.resource-detail .monitor-text {
  position: absolute;
  inset: 0 auto 0 5px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  margin: 0;
  padding: 0 3px;
  border-radius: 3px;
  /* 文字固定叠在填充层上方，加同色衬底避免黄/红填充上对比度不足。 */
  background: var(--monitor-text-bg, var(--monitor-bar-bg, #2d2d30));
  line-height: 16px;
  pointer-events: none;
  -webkit-font-smoothing: antialiased;
}

.resource-detail {
  display: flex;
  align-items: center;
  white-space: nowrap;
  height: 25px;
  gap: 6px;
  color: inherit;
  padding: 0 5px;
  border: 0;
  background: none;
  font: 12px system-ui;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.resource-detail .monitor-item {
  width: auto;
  flex: none;
}
.resource-detail .monitor-item.cpu .monitor-bar {
  width: 148px;
}
.resource-detail .monitor-item.mem .monitor-bar {
  width: 196px;
}
.resource-detail .monitor-bar {
  height: 16px;
  background: var(--monitor-bar-bg, var(--statusbar-bg, #2d2d30));
  box-shadow: inset 0 0 0 1px var(--border-secondary);
}
.resource-detail:hover {
  background: var(--statusbar-bg-hover, var(--overlay-hover));
}
.scope {
  min-width: 2em;
  font-weight: 600;
}
</style>
