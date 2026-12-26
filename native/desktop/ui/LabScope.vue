<script setup>
import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue'
import { tool } from './lab'
import {
  createScope,
  appendScopeBatch,
  continuous,
  plot,
  trafficTabs,
  signalTabs,
  format,
  seriesPath
} from './labScope'

const props = defineProps({ online: Array, current: Object, active: Boolean, protocol: String })
const emit = defineEmits(['error', 'status'])
const { invoke } = window.__TAURI__.core
const mode = ref('traffic'),
  source = ref(null),
  tab = ref('吞吐'),
  rate = ref(4096),
  kind = ref('i16'),
  little = ref(true),
  names = ref('A,B')
const signal = ref({ shape: 'sine', frequency: 128, amplitude: 1, duty: 50, phase: 0 })
const devices = computed(() => props.online.filter((t) => !['ssh', 'telnet'].includes(t.protocol)))
const target = computed(() => devices.value.find((t) => t.id === source.value))
const demo = computed(() => mode.value === 'demo')
const direct = computed(() => mode.value === 'traffic')
const tabs = computed(() =>
  direct.value ? trafficTabs : demo.value ? signalTabs : [...signalTabs, ...trafficTabs]
)
const colors = [
  '#39d6bc',
  '#ffb458',
  '#5ca7ff',
  '#da99ff',
  '#ec7685',
  '#c9d95b',
  '#88d4ff',
  '#eeeeff'
]
const notes = {
  吞吐: '每秒接收和确认发送的字节数，按实际刷新间隔折算。',
  频次: 'RX 为应用读取次数，TX 为确认发送的命令次数。驱动可能合并或拆分协议帧。',
  间隔: '相邻两次读取或写入确认的平均间隔，无新样本时断开曲线。',
  字节: '按接收顺序显示 0–255 原始码值，换行和二进制数据均可直接查看。',
  分布: '累计统计每个接收字节出现的次数。移动游标查看对应的 HEX 值。',
  波形: '按设定采样率换算时间。请填写设备每个通道的实际采样率。',
  频谱: '最近完整采样段去均值后加 Hann 窗。至少 32 点，建议包含两个以上周期。',
  主频: '每次刷新记录一个主频估计，直流或样本不足时留空。'
}
const empty = () => ({
  received: 0,
  omitted: 0,
  skipped: 0,
  timeline: [],
  bytes: [],
  histogram: [],
  samples: [],
  fields: [],
  analysis: { spectrum: [] },
  trend: [],
  rate: rate.value
})
const data = shallowRef(empty()),
  last = shallowRef({}),
  channel = ref(''),
  pause = ref(false),
  running = ref(false),
  busy = ref(false)
const zoom = ref(1),
  offset = ref(0),
  cursor = ref(null),
  pin = ref(null),
  expanded = ref(false)
let revision = 0,
  live,
  generated
function resetView() {
  zoom.value = 1
  offset.value = 0
  cursor.value = pin.value = null
}
function clear() {
  measurement++
  data.value = empty()
  last.value = {}
  channel.value = ''
  pause.value = false
  resetView()
}
function fail(error) {
  running.value = false
  emit('error', error)
}
function present() {
  if (pause.value) return
  data.value = live
  last.value = live.timeline.at(-1) || {}
}
let measurement = 0
async function measure() {
  const id = ++measurement
  const run = revision
  const { samples, rate, timeline, trend } = live
  const input = continuous(samples, channel.value)
  try {
    const analysis = await tool(invoke, { action: 'spectrum', samples: input, rate })
    // 计算返回 → 仍是同一次采集和通道 → 保留最新的通信统计，只替换频谱与趋势。
    // 切换通道或再次开始时，迟到的计算结果不能写入新图。
    if (id !== measurement || run !== revision) return
    live = {
      ...live,
      analysis,
      trend: [...trend.slice(-599), { at: timeline.at(-1).atMs, value: analysis.frequency }]
    }
    present()
  } catch (e) {
    if (id === measurement && run === revision) throw e
  }
}
function changeChannel(key) {
  if (pause.value || key === channel.value) return
  channel.value = key
  live = { ...live, analysis: { spectrum: [] }, trend: [] }
  resetView()
  present()
  if (live.samples.length) void measure().catch((e) => emit('error', e))
}
const scope = createScope(
  invoke,
  async (batch) => {
    if (batch.decoded?.omitted || batch.decoded?.skipped) measurement++
    live = appendScopeBatch(live, batch)
    if (batch.decoded?.samples.length && live.samples.length) await measure()
    else present()
  },
  fail
)
async function stop() {
  revision++
  // 停止后继续查看的是屏幕上这一帧，切换测量通道也从同一份冻结样本重算。
  live = data.value
  pause.value = false
  running.value = false
  clearTimeout(generated)
  busy.value = true
  try {
    await scope.stop()
  } catch (e) {
    if (target.value) emit('error', e)
  } finally {
    busy.value = false
  }
}
function settings() {
  const fields = names.value.split(/[,，]/).map((x) => x.trim())
  if (direct.value) return [null, []]
  if (demo.value) return [null, ['A']]
  if (mode.value === 'protocol') {
    const protocol = JSON.parse(props.protocol)
    return [{ mode: mode.value, protocol }, protocol.fields.map((f) => f.name)]
  }
  const config = { mode: mode.value, names: fields }
  if (mode.value === 'raw') Object.assign(config, { kind: kind.value, little: little.value })
  return [config, fields]
}
async function generate(run) {
  if (revision !== run) return
  try {
    const analysis = await tool(invoke, {
      action: 'spectrum',
      samples: [],
      rate: rate.value,
      signal: { ...signal.value }
    })
    if (revision !== run) return
    const at = performance.now()
    live = {
      ...live,
      analysis,
      samples: analysis.signal.map((A) => ({ A })),
      trend: [...live.trend.slice(-599), { at: at - started, value: analysis.frequency }]
    }
    if (!pause.value) data.value = live
    signal.value.phase = (signal.value.phase + 0.027) % 1
    generated = setTimeout(() => generate(run), 160)
  } catch (e) {
    if (revision === run) fail(e)
  }
}
let started
async function start() {
  if (busy.value || running.value) return
  const run = ++revision
  busy.value = true
  try {
    if (!direct.value && !(rate.value >= 0.001 && rate.value <= 1e10))
      throw Error('请填写有效的采样率')
    const [input, fields] = settings()
    clear()
    live = { ...empty(), fields }
    channel.value = fields[0] || ''
    data.value = live
    if (!demo.value) {
      if (!target.value) throw Error('请选择在线的串口或网络会话')
      await scope.start(target.value, input)
    }
    if (revision !== run) return
    running.value = true
    started = performance.now()
    if (demo.value) await generate(run)
  } catch (e) {
    if (revision === run) fail(e)
  } finally {
    busy.value = false
  }
}
function freeze() {
  pause.value = !pause.value
  if (!pause.value) {
    cursor.value = pin.value = null
    offset.value = 0
    present()
  }
}
function chooseDevice(opening) {
  if (opening || !target.value)
    source.value =
      devices.value.find((t) => t.id === props.current?.id)?.id ??
      target.value?.id ??
      devices.value[0]?.id
}
watch(
  [() => props.active, devices],
  ([active], previous) => {
    if (!active) {
      if (running.value || busy.value) void stop()
      return
    }
    if (!demo.value && running.value && !target.value) {
      void stop()
      emit('error', '示波目标已断开，已停止采样')
      return
    }
    if (!running.value && !busy.value && !demo.value) chooseDevice(!previous?.[0])
  },
  { immediate: true }
)
watch(mode, () => {
  clear()
  if (!demo.value) chooseDevice(true)
  tab.value = direct.value ? '吞吐' : '波形'
})
watch(source, () => {
  if (!running.value) clear()
})
watch(running, (on) => emit('status', on ? '示波中' : ''))
watch(tab, resetView)
onBeforeUnmount(() => void stop())
const chart = computed(() => plot(tab.value, data.value))
const graph = computed(() => {
  const { x, lines } = chart.value
  const width = Math.min(x.length, Math.max(2, Math.ceil(x.length / zoom.value)))
  const start = Math.max(0, x.length - width - offset.value),
    end = start + width
  let low = Infinity,
    high = -Infinity
  for (const l of lines)
    for (const n of l.data.slice(start, end))
      if (Number.isFinite(n)) {
        low = Math.min(low, n)
        high = Math.max(high, n)
      }
  if (!Number.isFinite(low)) return null
  if (tab.value === '字节') {
    low = 0
    high = 255
  } else if (tab.value !== '波形') low = 0
  if (low === high) {
    if (low) low -= 1
    high += 1
  }
  const range = x[end - 1] - x[start] || 1
  const px = (i) => 5 + (590 * (x[i] - x[start])) / range
  const py = (n) => 194 - (184 * (n - low)) / (high - low)
  const paths = lines.map((l) => seriesPath(l.data, px, py, start, end, tab.value === '分布', 194))
  return { start, end, width, low, high, px, paths }
})
const pointer = computed(() =>
  graph.value
    ? Math.min(
        graph.value.end - 1,
        Math.max(graph.value.start, cursor.value ?? graph.value.end - 1)
      )
    : 0
)
const pinned = computed(
  () =>
    pin.value != null &&
    graph.value &&
    pin.value >= graph.value.start &&
    pin.value < graph.value.end
)
function hover(event) {
  const g = graph.value
  if (!g) return
  const rect = event.currentTarget.getBoundingClientRect()
  const x = ((event.clientX - rect.left) * 600) / rect.width
  let left = g.start,
    right = g.end - 1
  while (left < right) {
    const mid = (left + right) >> 1
    if (g.px(mid) < x) left = mid + 1
    else right = mid
  }
  cursor.value = left > g.start && g.px(left) - x > x - g.px(left - 1) ? left - 1 : left
}
function mark(event) {
  hover(event)
  if (running.value && !pause.value) freeze()
  pin.value = pin.value === pointer.value ? null : pointer.value
}
function changeZoom(factor) {
  zoom.value = Math.min(64, Math.max(1, zoom.value * factor))
  offset.value = 0
  cursor.value = pin.value = null
}
function xLabel(i) {
  const v = chart.value.x[i]
  return tab.value === '分布' ? '0x' + v.toString(16).toUpperCase().padStart(2, '0') : format(v)
}
const fft = computed(() => data.value.analysis)
</script>
<template>
  <div v-show="active" class="instrument">
    <div class="lab-row">
      <select v-model="mode" :disabled="running || busy" aria-label="示波数据源">
        <option value="traffic">串口活动 · 无需协议</option>
        <option value="raw">二进制采样</option>
        <option value="justFloat">JustFloat</option>
        <option value="protocol">自定义协议</option>
        <option value="text">文本 / CSV / JSON</option>
        <option value="demo">内置信号 · 演示</option>
      </select>
      <select v-if="!demo" v-model="source" aria-label="示波设备" :disabled="running || busy">
        <option v-if="!devices.length" :value="undefined">暂无在线设备</option>
        <option v-for="t in devices" :key="t.id" :value="t.id">#{{ t.id }} {{ t.name }}</option>
      </select>
      <button v-if="!running" class="primary" :disabled="busy || (!demo && !target)" @click="start">
        开始示波
      </button>
      <template v-else>
        <button @click="freeze">{{ pause ? '继续显示' : '暂停显示' }}</button>
        <button @click="stop">停止示波</button>
      </template>
    </div>
    <fieldset v-if="!direct" :disabled="running || busy">
      <div class="lab-row">
        <template v-if="mode === 'raw'">
          <select v-model="kind" aria-label="采样类型">
            <option v-for="f in ['u8', 'i8', 'i16', 'u16', 'i32', 'u32', 'f32', 'f64']" :key="f">
              {{ f }}
            </option>
          </select>
          <select v-model="little" aria-label="字节序">
            <option :value="true">小端</option>
            <option :value="false">大端</option>
          </select>
        </template>
        <input
          v-if="!demo && mode !== 'protocol'"
          v-model="names"
          aria-label="通道名称"
          placeholder="A,B 或 temp,v"
        />
        <label>采样率<input v-model.number="rate" type="number" min="0.001" step="any" />Hz</label>
      </div>
      <p v-if="mode === 'raw'">按通道顺序交错排列，从首字节开始对齐。采样率按每个通道计算。</p>
      <p v-if="mode === 'protocol'">使用「协议」页的模板，最多 8 个字段。</p>
      <p v-if="mode === 'justFloat'">小端 Float32，帧尾 00 00 80 7F。通道名数量须与发送端一致。</p>
      <p v-if="mode === 'text'">输入字段名或从 1 开始的 CSV 列号。仅等间隔数据可用于测频。</p>
    </fieldset>
    <div v-if="demo" class="lab-row">
      <select v-model="signal.shape" aria-label="演示波形">
        <option value="sine">正弦波</option>
        <option value="square">方波</option>
        <option value="triangle">三角波</option>
        <option value="saw">锯齿波</option>
      </select>
      <label>频率<input v-model.number="signal.frequency" type="number" min="0.001" />Hz</label>
      <label
        >幅度<input v-model.number="signal.amplitude" type="number" min="0.01" step="0.1"
      /></label>
      <label v-if="signal.shape === 'square'"
        >占空比<input v-model.number="signal.duty" min="1" max="99" type="number" />%</label
      >
    </div>
    <div class="lab-row tabs">
      <button v-for="t in tabs" :key="t" :aria-pressed="tab === t" @click="tab = t">{{ t }}</button>
      <button v-if="data.fields.length > 1" @click="expanded = !expanded">
        {{ expanded ? '收起通道' : '测量通道' }}
      </button>
      <select
        v-if="expanded && data.fields.length > 1"
        :value="channel"
        aria-label="测量通道"
        :disabled="pause"
        @change="changeChannel($event.target.value)"
      >
        <option v-for="f in data.fields" :key="f">{{ f }}</option>
      </select>
    </div>
    <div class="display">
      <div class="legend">
        <span v-for="(l, i) in chart.lines" :key="l.name" :style="{ color: colors[i] }"
          >{{ l.name }}　{{ format(l.data[pointer]) }} {{ chart.yUnit }}</span
        >
        <small v-if="pause">已冻结</small>
      </div>
      <div class="field">
        <svg
          viewBox="0 0 600 204"
          preserveAspectRatio="none"
          role="img"
          :aria-label="tab + '图'"
          @pointermove="hover"
          @pointerleave="cursor = null"
          @click="mark"
          @wheel.prevent="changeZoom($event.deltaY > 0 ? 0.5 : 2)"
        >
          <template v-if="graph">
            <path
              v-for="(d, i) in graph.paths"
              :key="i"
              :d="d"
              :stroke="colors[i]"
              fill="none"
              stroke-width="1.55"
              vector-effect="non-scaling-stroke"
            />
            <line
              :x1="graph.px(pointer)"
              :x2="graph.px(pointer)"
              y1="0"
              y2="204"
              stroke="#e8f3ff"
              stroke-dasharray="4 4"
            />
            <line
              v-if="pinned"
              :x1="graph.px(pin)"
              :x2="graph.px(pin)"
              y1="0"
              y2="204"
              stroke="#ffb458"
            />
          </template>
        </svg>
        <template v-if="graph">
          <span class="ceiling">{{ format(graph.high) }}</span
          ><span class="floor">{{ format(graph.low) }}</span>
        </template>
        <span v-else class="hint">{{
          running
            ? '等待有效样本'
            : demo
              ? '开始演示，信号仅用于本地显示'
              : target
                ? '点击开始示波，只读采样'
                : '连接串口，或选择内置信号演示'
        }}</span>
      </div>
      <div v-if="graph" class="axis">
        <span>{{ xLabel(graph.start) }}</span
        ><b
          >{{ xLabel(pointer) }} {{ chart.xUnit }}
          <template v-if="pinned"> · Δ {{ format(chart.x[pointer] - chart.x[pin]) }}</template></b
        ><span>{{ xLabel(graph.end - 1) }}</span>
      </div>
    </div>
    <div class="lab-row">
      <button aria-label="缩小" :disabled="zoom === 1" @click="changeZoom(0.5)">−</button>
      <button @click="resetView">{{ zoom }}×</button>
      <button aria-label="放大" :disabled="zoom === 64" @click="changeZoom(2)">＋</button>
      <input
        v-if="graph && zoom > 1"
        v-model.number="offset"
        aria-label="向前平移"
        type="range"
        min="0"
        :max="chart.x.length - graph.width"
      />
      <small>滚轮缩放 · 点击冻结游标</small>
    </div>
    <div v-if="!direct" class="measures">
      <span
        >主频 {{ channel }}<b>{{ format(fft.frequency) }} Hz</b></span
      >
      <span
        >周期<b>{{ format(fft.periodMs) }} ms</b></span
      >
      <span
        >峰峰值<b>{{ format(fft.peakToPeak) }}</b></span
      >
      <span
        >有效值<b>{{ format(fft.rms) }}</b></span
      >
    </div>
    <div v-if="!demo" class="measures">
      <span
        >接收 RX<b>{{ last.rxBytes ?? 0 }} B</b></span
      ><span
        >发送 TX<b>{{ last.txBytes ?? 0 }} B</b></span
      ><span
        >读取频率<b>{{ format(last.rxReadHz) }} Hz</b></span
      ><span
        >接收空闲<b>{{ format(last.idleMs) }} ms</b></span
      >
    </div>
    <p>{{ notes[tab] }}</p>
    <p v-if="direct">
      读取频率取电脑端相邻读取平均间隔的倒数，驱动可能合并或拆分数据。普通串口无法测量引脚电压、边沿或物理信号频率。
    </p>
    <p v-else>
      FFT {{ fft.n || 0 }} 点 · 分辨率 {{ format(fft.resolution) }} Hz
      <template v-if="!demo">
        · 累计 {{ data.received }} 点 · 待拼 {{ last.pending || 0 }} B · 跳过 {{ data.skipped }} B ·
        省略 {{ data.omitted }} 点</template
      >
    </p>
  </div>
</template>
<style scoped>
.instrument {
  padding-top: 8px;
}
.instrument .tabs {
  gap: 4px;
  margin: 14px 0 8px;
}
.tabs button {
  padding: 4px 10px;
}
.display {
  font:
    12px/1.55 ui-monospace,
    Menlo,
    Consolas,
    monospace;
  background: #0b1926;
  color: #a3bacc;
  border-radius: 7px;
  padding: 12px;
  user-select: none;
}
.field {
  position: relative;
  background:
    linear-gradient(#3250676b 1px, transparent 1px),
    linear-gradient(90deg, #3250676b 1px, transparent 1px);
  background-size: 10% 20%;
  border-right: 1px solid #3250676b;
  border-bottom: 1px solid #3250676b;
}
.field svg {
  width: 100%;
  display: block;
  height: clamp(166px, 32vh, 440px);
  cursor: crosshair;
}
.field span {
  position: absolute;
  left: 5px;
  pointer-events: none;
}
.hint {
  inset: 0;
  display: grid;
  place-items: center;
}
.ceiling {
  top: 2px;
}
.floor {
  bottom: 2px;
}
.legend,
.axis,
.measures {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 15px;
}
.legend {
  margin: 0 0 9px;
  font-weight: 600;
}
.legend small {
  margin: 0;
  color: #ffd394;
}
.axis {
  margin-top: 5px;
  justify-content: space-between;
}
.axis b {
  color: #cde6fa;
  font-weight: 400;
}
.measures {
  margin: 12px 0;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}
.measures b {
  display: block;
  margin-top: 2px;
  font-size: 14px;
  color: var(--text-primary);
  font-weight: 550;
}
</style>
