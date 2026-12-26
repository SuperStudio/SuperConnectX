<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { convert, createPlayback, exportLab, tool } from './lab'
const props = defineProps({ page: String, request: Object, current: Object, api: Object })
const emit = defineEmits(['error', 'close'])
const { invoke } = window.__TAURI__.core
const kind = ref('HEX'),
  input = ref(''),
  frame = ref(null),
  modbus = ref(null)
const header = ref(''),
  position = ref(''),
  little = ref(false),
  crc = ref('')
const station = ref(1),
  fn = ref(3),
  start = ref(0),
  count = ref(2),
  reply = ref('')
const output = computed(() => {
  try {
    return convert(input.value, kind.value)
  } catch (e) {
    return { 提示: String(e) }
  }
})
watch(
  () => props.request,
  (req) => {
    if (req.section === '报文' && req.value) {
      input.value = req.value
      kind.value = /^\d{10}(\d{3})?$/.test(req.value)
        ? '时间戳'
        : /^(?:[\da-f]{2}\s*)+$/i.test(req.value)
          ? 'HEX'
          : 'ASCII'
    }
  },
  { immediate: true }
)
let revision = 0
watch(
  [input, kind, header, position, little, crc, station, fn, start, count, reply],
  () => {
    frame.value = modbus.value = null
    revision++
  },
  { flush: 'sync' }
)
async function parse(action) {
  const version = ++revision
  try {
    const request =
      action === 'frame'
        ? {
            action,
            hex: output.value.HEX,
            header: header.value,
            lengthAt: position.value === '' ? null : position.value,
            little: little.value,
            crc: crc.value || null
          }
        : {
            action,
            address: station.value,
            function: fn.value,
            start: start.value,
            count: count.value,
            reply: reply.value.trim() || null
          }
    const out = await tool(invoke, request)
    if (version === revision) {
      if (action === 'frame') frame.value = out
      else modbus.value = out
    }
  } catch (e) {
    emit('error', e)
  }
}
async function recent() {
  const id = props.current.id
  try {
    const bytes = await invoke('session_recent', { id })
    if (props.current?.id === id)
      reply.value = bytes
        .map((n) => n.toString(16).padStart(2, '0'))
        .join(' ')
        .toUpperCase()
  } catch (e) {
    emit('error', e)
  }
}
function fill(command) {
  props.api.activePanel()?.fill({ command, hexMode: true, appendCrc: false, appendNewline: false })
  emit('close')
}
const files = shallowRef([]),
  rows = shallowRef(null),
  compare = ref(false),
  ignore = ref(true)
const speed = ref(1),
  playing = ref(false),
  cursor = ref(0),
  busy = ref(false)
const { pause, seek, play } = createPlayback({ rows, cursor, playing, speed })
watch(speed, () => {
  if (playing.value) {
    pause()
    play()
  }
})
watch(() => props.page, pause)
watch([files, ignore], () => {
  pause()
  rows.value = null
})
onBeforeUnmount(pause)
async function read(diff) {
  busy.value = true
  pause()
  rows.value = null
  try {
    const list = files.value
    if (!list.length || list.length > 32 || list.reduce((n, f) => n + f.size, 0) > 8388608)
      throw new Error('请选择 1–32 份日志，合计不超过 8 MiB')
    const data = await tool(invoke, {
      action: 'trace',
      files: await Promise.all(list.map((f) => f.text())),
      compare: diff,
      ignoreTime: ignore.value
    })
    compare.value = diff
    seek(Math.min(100, data.length), true)
    rows.value = data
  } catch (e) {
    emit('error', e)
  } finally {
    busy.value = false
  }
}
const windowRows = computed(() => rows.value?.slice(Math.max(0, cursor.value - 100), cursor.value))
</script>
<template>
  <div v-if="page === '报文'">
    <h4>
      数据转换
      <select v-model="kind" aria-label="输入格式">
        <option v-for="s in ['HEX', 'ASCII', '十进制', '时间戳']" :key="s">{{ s }}</option>
      </select>
    </h4>
    <textarea v-model="input" rows="3" maxlength="49152" placeholder="输入字节、文本或时间戳" />
    <div v-for="(v, k) in output" :key="k" class="lab-line">
      <small>{{ k }}</small> {{ v }}
    </div>
    <h4>协议解析 <small>长度字段为 1 字节，不含校验</small></h4>
    <div class="lab-row">
      <input v-model="header" placeholder="帧头 HEX，可留空" /><label
        >长度位置<input v-model.number="position" type="number" min="0" placeholder="从 0 起"
      /></label>
    </div>
    <div class="lab-row">
      <label><input v-model="little" type="checkbox" />小端</label>
      <select v-model="crc" aria-label="校验算法">
        <option value="">无校验</option>
        <option v-for="c in ['modbus', 'bcc', 'sum8', 'lrc']" :key="c">{{ c }}</option>
      </select>
      <button class="primary" :disabled="!output?.HEX" @click="parse('frame')">解析</button>
    </div>
    <pre v-if="frame">
负载 {{ frame.payload }}
16 位字 {{ frame.words.join(' ') }}
文本 {{ frame.text }}
总长 {{ frame.bytes }} B　校验 {{ frame.checksum || '无' }}</pre>
    <h4>Modbus RTU · 读寄存器</h4>
    <div class="lab-row">
      <label>从站<input v-model.number="station" type="number" min="1" max="247" /></label>
      <select v-model="fn" aria-label="功能码">
        <option :value="3">03 保持寄存器</option>
        <option :value="4">04 输入寄存器</option>
      </select>
    </div>
    <div class="lab-row">
      <label>起始地址<input v-model.number="start" type="number" min="0" /></label
      ><label>数量<input v-model.number="count" type="number" min="1" max="125" /></label>
    </div>
    <textarea v-model="reply" rows="2" placeholder="粘贴单帧响应，留空只生成请求" />
    <div class="lab-row">
      <button :disabled="!current?.connected" @click="recent">取最近字节</button
      ><button class="primary" @click="parse('modbus')">生成 / 解析</button>
    </div>
    <template v-if="modbus">
      <pre>{{ modbus.request }}</pre>
      <button :disabled="!current" @click="fill(modbus.request)">填入当前终端 · 不发送</button>
      <div v-for="(v, i) in modbus.registers" :key="i" class="lab-line">
        {{ modbus.start + i }}　{{ v }}　0x{{ v.toString(16).padStart(4, '0') }}
      </div>
    </template>
  </div>
  <div v-else>
    <h4>离线日志 <small>UTF-8 · 最多 8 MiB / 10 万行</small></h4>
    <input
      type="file"
      multiple
      :disabled="busy"
      aria-label="选择日志"
      @change="files = Array.from($event.target.files)"
    />
    <p v-for="(f, i) in files" :key="i">{{ i + 1 }}　{{ f.name }}</p>
    <div class="lab-row">
      <button class="primary" :disabled="!files.length || busy" @click="read(false)">
        按时间合并
      </button>
      <button :disabled="files.length !== 2 || busy" @click="read(true)">对比两份</button>
      <label><input v-model="ignore" type="checkbox" :disabled="busy" />忽略时间戳</label>
    </div>
    <template v-if="rows">
      <h4>
        {{ compare ? '差异' : '时间线' }} · {{ cursor }} / {{ rows.length }}
        <button @click="exportLab(invoke, rows).catch((e) => emit('error', e))">导出</button>
      </h4>
      <div v-if="!compare && rows.length" class="lab-row">
        <button @click="seek(0)">回到开头</button
        ><button @click="play">{{ playing ? '暂停' : '播放' }}</button>
        <select v-model="speed" aria-label="回放速度">
          <option v-for="n in [0.5, 1, 2, 4, 8, 16]" :key="n" :value="n">{{ n }}×</option>
        </select>
      </div>
      <input
        v-if="rows.length"
        :value="cursor"
        type="range"
        min="0"
        :max="rows.length"
        aria-label="日志位置"
        @input="seek(Number($event.target.value))"
      />
      <p v-if="compare && !rows.length">两份日志一致</p>
      <div v-for="(r, i) in windowRows" :key="i" class="lab-line">
        <div v-if="compare" class="lab-diff">
          <span>{{ r.leftLine }} {{ r.left }}</span
          ><span>{{ r.rightLine }} {{ r.right }}</span>
        </div>
        <template v-else
          ><small>{{ r.source + 1 }} · {{ r.line }}</small> {{ r.text }}</template
        >
      </div>
    </template>
  </div>
</template>
