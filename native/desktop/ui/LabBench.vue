<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { bounded, createCapture, createPlayback, exportLab, tool } from './lab'

const props = defineProps({
  page: String,
  online: Array,
  current: Object,
  api: Object,
  sending: Boolean
})
const emit = defineEmits(['error', 'generated', 'state', 'connected'])
const { invoke } = window.__TAURI__.core
const busy = ref(false)
let disposed = false
const fail = (error) => {
  if (!disposed && error !== 'cancel' && error !== 'close') emit('error', error)
}
async function attempt(fn) {
  if (busy.value) return
  busy.value = true
  try {
    await fn()
  } catch (error) {
    fail(error)
  } finally {
    busy.value = false
  }
}
const port = ref(0),
  running = ref(null)
const rules = ref(
  JSON.stringify(
    [
      { request: 'AT', reply: 'OK' },
      { request: 'PING', every: 3, reply: 'FAIL' },
      { request: 'PING', reply: 'PONG', delayMs: 50 },
      { request: 'TIMEOUT', silent: true },
      { request: 'DROP', disconnect: true }
    ],
    null,
    2
  )
)
const simulator = (op, params = {}) => tool(invoke, { action: 'simulator', op, ...params })
async function toggleMock() {
  if (running.value) running.value = await simulator('stop')
  else {
    running.value = await simulator('start', {
      rules: JSON.parse(rules.value),
      port: bounded(port.value, 0, 65535)
    })
    if (disposed) await simulator('stop')
  }
}
async function saveRules() {
  const path = await exportLab(invoke, JSON.parse(rules.value))
  if (path) notify.success('已保存 ' + path)
}
async function readFile(event, traceFile) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  bounded(file.size, 1, (traceFile ? 32 : 1) * 1024 * 1024)
  const data = JSON.parse(await file.text())
  if (!traceFile) {
    if (!Array.isArray(data)) throw Error('请选择规则 JSON 数组')
    rules.value = JSON.stringify(data, null, 2)
    return
  }
  await tool(invoke, { action: 'recording', data, script: false })
  await confirmReplace()
  resetTrace()
  trace.value = data
  playback.seek(data.frames.length, true)
}
onMounted(() =>
  attempt(async () => {
    running.value = await simulator('status')
  })
)

const trace = shallowRef({ version: 1, frames: [], dropped: 0 })
defineExpose({trace})
const frames = computed(() => trace.value.frames)
const candidates = computed(() =>
  props.online.filter((t) => !['ssh', 'telnet'].includes(t.protocol))
)
const target = ref(null),
  capturing = ref(null)
watch(
  [candidates, () => props.page],
  ([list]) => {
    if (capturing.value) return
    if (!list.some((t) => t.id === target.value))
      target.value = list.find((t) => t.id === props.current?.id)?.id ?? list[0]?.id ?? null
  },
  { immediate: true }
)
watch([running, capturing], () =>
  emit('state', (running.value ? ' · 模拟中' : '') + (capturing.value ? ' · 抓包中' : ''))
)
const cursor = ref(0),
  playing = ref(false),
  speed = ref(1)
const playback = createPlayback({
  rows: frames,
  cursor,
  playing,
  speed,
  gap: (a, b) => (b.atUs - a.atUs) / 1000
})
watch(speed, () => {
  if (playing.value) {
    playback.pause()
    playback.play()
  }
})
const direction = ref('all'),
  query = ref(''),
  offset = ref(0)
watch([direction, query], () => {
  offset.value = 0
})
watch(cursor, (n, prev) => {
  if (n < prev) offset.value = 0
})
const visible = computed(() => {
  const key = query.value.toUpperCase().replace(/\s+/g, '')
  return frames.value
    .slice(0, cursor.value)
    .map((f, i) => ({ f, i }))
    .filter(
      ({ f }) =>
        (direction.value === 'all' || f.tx === (direction.value === 'tx')) &&
        (!key || f.hex.toUpperCase().replaceAll(' ', '').includes(key))
    )
    .reverse()
})
function resetTrace() {
  playback.seek(0)
  offset.value = 0
  direction.value = 'all'
  query.value = ''
}
async function confirmReplace() {
  if (frames.value.length)
    await ElMessageBox.confirm('当前抓包将被替换，未导出的内容会丢失。', '替换抓包')
}
const capture = createCapture({
  invoke,
  report: fail,
  state(id) {
    capturing.value = id
  },
  update(data) {
    if (!data.frames.length && !data.dropped) resetTrace()
    trace.value = data
    playback.seek(data.frames.length, true)
  }
})
async function connect() {
  const id = await props.api.connectMock(running.value)
  if (!id || disposed) return
  if (!capturing.value) target.value = id
  emit('connected', id)
}
async function toggleCapture() {
  if (capturing.value) return capture.stop()
  const id = target.value
  await confirmReplace()
  if (disposed || !candidates.value.some((t) => t.id === id)) throw Error('抓包目标已断开')
  await capture.start(id)
}
async function save() {
  const path = await tool(invoke, {
    action: 'export',
    format: 'scx',
    content: JSON.stringify(trace.value),
    incident: false
  })
  if (path) notify.success('已保存 ' + path)
}
async function generate() {
  const steps = await tool(invoke, { action: 'recording', data: trace.value, script: true })
  emit('generated', steps)
}
onBeforeUnmount(() => {
  disposed = true
  playback.pause()
  capture.stop()?.catch(fail)
  if (running.value) void simulator('stop').catch(fail)
})
</script>

<template>
  <template v-if="page === '模拟'">
    <h4>TCP 模拟设备 <small>仅监听 127.0.0.1</small></h4>
    <div class="lab-row">
      <label v-if="!running"
        >端口<input v-model.number="port" type="number" min="0" max="65535" :disabled="busy"
      /></label>
      <small v-if="!running">0 自动分配</small>
      <code v-else class="simulator-address">127.0.0.1:{{ running }}</code>
      <button :class="{ primary: !running }" :disabled="busy" @click="attempt(toggleMock)">
        {{ running ? '停止模拟器' : '启动模拟器' }}
      </button>
      <button v-if="running" class="primary" :disabled="busy" @click="attempt(connect)">
        连接设备
      </button>
    </div>
    <h4>应答规则 <small>兼容 cx mock</small></h4>
    <p>按顺序匹配整行命令，未命中回复 ERROR。示例中每第三次 PING 返回 FAIL。</p>
    <textarea
      v-model="rules"
      rows="18"
      aria-label="模拟器规则 JSON"
      :disabled="busy || !!running"
      spellcheck="false"
    />
    <div class="lab-row">
      <label v-if="!running" class="lab-file"
        >导入规则<input
          type="file"
          accept=".json"
          :disabled="busy"
          @change="attempt(() => readFile($event, false))"
      /></label>
      <button :disabled="busy" @click="attempt(saveRules)">导出规则</button>
    </div>
    <p>
      每条规则填 request，再选用 reply、replyHex、silent 或 disconnect。delayMs 为延迟毫秒数，every
      指定每几次触发。停止后可编辑。
    </p>
  </template>
  <template v-else-if="page === '抓包'">
    <h4>双向录制 <small>保留最近 8192 块 · 最多 4 MiB</small></h4>
    <div class="lab-row">
      <select v-model="target" aria-label="抓包目标" :disabled="busy || !!capturing">
        <option v-if="!candidates.length" :value="null">请连接串口、TCP 或回环设备</option>
        <option v-for="t in candidates" :key="t.id" :value="t.id">{{ t.name }} #{{ t.id }}</option>
      </select>
      <button
        class="primary"
        :disabled="busy || (!capturing && !target)"
        @click="attempt(toggleCapture)"
      >
        {{ capturing ? '停止抓包' : '开始抓包' }}
      </button>
      <label v-if="!capturing" class="lab-file"
        >导入 .scx<input
          type="file"
          accept=".scx,.json"
          :disabled="busy"
          @change="attempt(() => readFile($event, true))"
      /></label>
      <button :disabled="busy || !!capturing || !frames.length" @click="attempt(save)">
        导出 .scx
      </button>
      <button
        :disabled="busy || sending || !!capturing || !frames.length"
        @click="attempt(generate)"
      >
        转为脚本
      </button>
    </div>
    <p>
      收发内容可能含敏感信息，导出文件为明文。逐键输入会遮蔽，建议使用发送框或脚本录制。收起后继续抓包。
    </p>
    <p v-if="trace.dropped" role="alert">
      记录不完整，已丢失 {{ trace.dropped }} 块或批次。请重新抓包后转脚本。
    </p>
    <template v-if="frames.length && !capturing">
      <h4>离线回放 <small>不会向设备发送数据</small></h4>
      <div class="lab-row">
        <button @click="playback.play">{{ playing ? '暂停' : '播放' }}</button>
        <input
          type="range"
          aria-label="抓包回放进度"
          min="0"
          :max="frames.length"
          :value="cursor"
          @input="playback.seek(+$event.target.value)"
        />
        <select v-model="speed" aria-label="抓包回放倍速">
          <option v-for="n in [0.5, 1, 2, 5, 10, 100]" :key="n" :value="n">{{ n }}×</option>
        </select>
      </div>
    </template>
    <h4>
      收发记录 <small>{{ visible.length }} 条匹配 / 共 {{ frames.length }} 条</small>
    </h4>
    <div class="lab-row">
      <select v-model="direction" aria-label="抓包方向">
        <option value="all">全部</option>
        <option value="tx">↑ TX</option>
        <option value="rx">↓ RX</option>
      </select>
      <input v-model="query" type="search" placeholder="搜索 HEX 字节" />
    </div>
    <div v-if="visible.length > 60 || offset" class="lab-row">
      <button :disabled="!offset" @click="offset -= 60">较新</button>
      <span>{{ offset + 1 }} – {{ Math.min(offset + 60, visible.length) }}</span>
      <button :disabled="offset + 60 >= visible.length" @click="offset += 60">更早</button>
    </div>
    <p v-if="!visible.length">
      {{
        frames.length
          ? '没有匹配的记录'
          : capturing
            ? '等待收发数据…'
            : '开始抓包或导入 .scx 文件后，可按方向和字节筛选。'
      }}
    </p>
    <div
      v-for="{ f, i } in visible.slice(offset, offset + 60)"
      :key="f.atUs + '-' + i"
      class="lab-line lab-block"
    >
      <div>
        <b :class="f.tx ? 'tx' : 'rx'">{{ f.tx ? '↑ TX' : '↓ RX' }}</b> {{ f.bytes }} B
        <small
          >+{{ (f.atUs / 1000).toFixed(3) }} ms · Δ
          {{ i ? f.atUs - frames[i - 1].atUs : 0 }} µs</small
        >
        <button v-if="!f.masked && f.bytes <= 16384" @click="api.inspect(f.hex)">解析</button>
      </div>
      <span v-if="f.masked">已遮蔽</span>
      <details v-else-if="f.bytes > 48">
        <summary>{{ f.hex.slice(0, 47) }} …</summary>
        {{ f.hex }}
      </details>
      <span v-else>{{ f.hex }}</span>
    </div>
  </template>
</template>
