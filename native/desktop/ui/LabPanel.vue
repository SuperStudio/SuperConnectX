<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { bounded, createRunner, exportLab, filePlan, prepare, samples, metrics } from './lab'
import { createMonitor } from './labMonitor'
import { optionsFor } from './commands'
import LabBench from './LabBench.vue'
import LabCli from './LabCli.vue'
import LabScope from './LabScope.vue'
import LabTasks from './LabTasks.vue'
import LabAnalysis from './LabAnalysis.vue'
import LabOffline from './LabOffline.vue'
import LabLibrary from './LabLibrary.vue'

const props = defineProps({
  visible: Boolean,
  sessions: Array,
  selected: [String, Number],
  api: Object,
  request: Object,
  storageReady: Boolean
})
const emit = defineEmits(['close', 'status'])
const { invoke } = window.__TAURI__.core
const pages = [
  '监视',
  '发送',
  '脚本',
  '示波',
  'CLI',
  '抓包',
  '报文',
  '协议',
  '日志',
  '诊断',
  '任务',
  '模拟',
  '命令',
  '工作区'
]
const page = ref(pages[0])
const box = ref()
const error = ref('')
const checked = ref([])
const online = computed(() => props.sessions.filter((t) => t.id && t.connected))
const targets = computed(() => online.value.filter((t) => checked.value.includes(t.id)))
const current = computed(() => props.sessions.find((t) => t.key === props.selected))
const active = (t) =>
  online.value.some(
    (other) => t.id === other.id && t.key === other.key && t.encoding === other.encoding
  )
const source = ref(0)
const rows = shallowRef([])
const shown = computed(() => rows.value.filter((row) => !source.value || row.id === source.value))
const field = ref('temp')
const values = computed(() => samples(shown.value, field.value))
const low = computed(() => Math.min(...values.value))
const high = computed(() => Math.max(...values.value))
const graph = computed(() =>
  values.value
    .map((v, i) =>
      [
        (i * 392) / Math.max(values.value.length - 1, 1) + 4,
        80 - ((v - low.value) / (high.value - low.value || 1)) * 70
      ].join(',')
    )
    .join(' ')
)
const keywords = ref('ERROR,Crash,断言')
const save = ref(false),
  before = ref(10),
  after = ref(10)
const auto = ref(false),
  reply = ref({ match: '', send: '', delay: 500, count: 1 })
const capacity = ref(256),
  losses = ref({})
const benchStatus = ref('')
const scopeStatus = ref('')
const taskStatus = ref('')
const tasks = ref()
const bench = ref()
const protocol = ref(
  JSON.stringify(
    {
      header: 'AA 55',
      size: 6,
      fields: [
        { name: 'A', kind: 'i16', offset: 2, little: true },
        { name: 'B', kind: 'u16', offset: 4, little: true }
      ]
    },
    null,
    2
  )
)
const timed = ref(false),
  durationSeconds = ref(28800),
  intervalMs = ref(1000),
  keepGoing = ref(false),
  keepReply = ref(false)
const allowReply = computed(
  () => targets.value.length === 1 && !['ssh', 'telnet'].includes(targets.value[0].protocol)
)
const watching = ref(false),
  remaining = ref(0),
  busy = ref(false),
  sending = ref(false)
const replyOptions = computed(() =>
  targets.value.length === 1
    ? optionsFor(targets.value[0].protocol).filter((c) => !c.hexMode && !c.appendCrc)
    : []
)
const autoRunning = computed(() => watching.value && auto.value)
const records = shallowRef([]),
  latest = ref({}),
  progress = ref(0)
let results = [],
  totals = metrics(),
  timer,
  started,
  limit
const stats = shallowRef(totals.snapshot())
const job = shallowRef(null),
  wallSeconds = ref(0),
  history = shallowRef([])
const trend = computed(() => {
  const series = history.value.slice(-120)
  const peak = Math.max(1, ...series.map((s) => s.p95Ms))
  return series
    .map((r, i) =>
      [(i * 392) / Math.max(1, series.length - 1) + 4, 80 - (50 * r.p95Ms) / peak].join(',')
    )
    .join(' ')
})
function sample(final = false) {
  const wallMs = Math.round(performance.now() - started)
  wallSeconds.value = Math.floor(wallMs / 1000)
  stats.value = totals.snapshot()
  if (!job.value) return
  progress.value = Math.min(100, Math.floor((wallMs * 100) / job.value.durationMs))
  // 用实际经过时间采样。定时器被系统暂停后不补造历史数据。
  if (final || wallMs - (history.value.at(-1)?.wallMs ?? 0) >= 60000)
    history.value = [...history.value, { wallMs, ...stats.value }]
}
const status = computed(() =>
  [
    scopeStatus.value,
    taskStatus.value,
    benchStatus.value,
    sending.value && '发送中',
    autoRunning.value ? '自动应答' : watching.value && '监视中'
  ]
    .filter(Boolean)
    .join(' · ')
)
watch(status, (value) => emit('status', value))
function report(e) {
  if (e === 'cancel' || e === 'close') return
  error.value = String(e)
  notify.error(error.value)
}
async function attempt(fn) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    report(e)
  } finally {
    busy.value = false
  }
}
async function saveJson(value, incident = false) {
  const path = await exportLab(invoke, value, incident)
  if (path) notify.success('已保存 ' + path)
}
const monitor = createMonitor({
  invoke,
  active,
  report,
  lost(id, count) {
    losses.value[id] = count
  },
  update: (batch) => {
    rows.value = batch
  },
  state(on, count) {
    watching.value = on
    remaining.value = count
    if (!on) auto.value = false
  },
  alert(row) {
    props.api.alert(row.id)
    notify.warning(row.name + ' · ' + row.text.slice(0, 120))
  },
  archive: (incident) => saveJson(incident, true)
})
const runner = createRunner({
  invoke,
  now: () => performance.now(),
  active,
  record(row) {
    if (results.length === limit) results.shift()
    results.push(row)
    totals.add(row)
    latest.value[row.id] = row
    if (row.total) progress.value = Math.round((100 * row.index) / row.total)
    if (row.error) report(row.error)
  }
})

function exportReport() {
  // 每台设备只保存一次名称，避免长名称在分包长测时重复数万次导致导出超限。
  const devices = Object.values(latest.value).map(({ id, name }) => ({ id, name }))
  const steps = records.value.map(
    ({ id, status, error, iteration, step, index, total, bytes, elapsedMs, reply }) => ({
      id,
      status,
      error,
      iteration,
      step,
      index,
      total,
      bytes,
      reply,
      elapsedMs
    })
  )
  return saveJson({
    summary: stats.value,
    devices,
    stress: job.value,
    wallSeconds: wallSeconds.value,
    samples: history.value,
    omitted: stats.value.total + stats.value.cancelled - steps.length,
    records: steps
  }).catch(report)
}
const file = shallowRef(null),
  chunk = ref(1024),
  gap = ref(20)
const command = ref(''),
  binary = ref(false)
const steps = ref([{ send: '', delayMs: 0, timeoutMs: 2000 }]),
  variables = ref(''),
  count = ref(1)
const preview = ref('')
const labels = {
  written: '已写入',
  passed: '通过',
  failed: '应答失败',
  timeout: '超时',
  disconnected: '已断开或参数变更',
  cancelled: '已停止',
  error: '错误'
}
watch(
  [steps, variables, count, targets, timed, durationSeconds, intervalMs],
  () => {
    preview.value = ''
  },
  { deep: true }
)
// cx 导出的可选项可能是 null，编辑器的“默认行尾”和“无校验”使用 undefined。
function editable(rows) {
  return rows.map((row) => ({ ...row, eol: row.eol ?? undefined, crc: row.crc ?? undefined }))
}
function script() {
  return steps.value.map((row) => {
    const step = Object.fromEntries(
      Object.entries(row).filter(([k, v]) => k === 'send' || v !== '')
    )
    if (step.failOn) step.failOn = step.failOn.filter(Boolean)
    return step
  })
}
function stressOptions() {
  return timed.value
    ? {
        durationMs: bounded(durationSeconds.value, 1, 604800) * 1000,
        intervalMs: bounded(intervalMs.value, 100, 600000),
        keepGoing: keepGoing.value
      }
    : null
}
async function generated(rows) {
  if (sending.value) return report('请先停止当前任务')
  if (steps.value.length > 1 || steps.value[0].send || variables.value) {
    try {
      await ElMessageBox.confirm(
        '这会替换当前脚本和变量。生成后请检查步骤并按需添加断言。',
        '替换脚本'
      )
    } catch {
      return
    }
  }
  if (sending.value) return
  steps.value = editable(rows)
  variables.value = ''
  count.value = 1
  timed.value = keepReply.value = false
  open('脚本')
}
async function dry() {
  const packets = await prepare(invoke, script(), variables.value, targets.value[0]?.encoding)
  const loops = stressOptions() ? 1 : bounded(count.value, 1, 10000)
  bounded(loops * packets.length, 1, 65536)
  preview.value = packets
    .map((p, i) => i + 1 + ' · ' + p.bytes + ' B · ' + (p.expect || p.expectRegex || '写入即通过'))
    .join('\n')
}
async function importScript(input) {
  if (!input) return
  bounded(input.size, 1, 16 * 1024 * 1024)
  const parsed = JSON.parse(await input.text())
  if (
    !Array.isArray(parsed) ||
    !parsed.length ||
    parsed.length > 256 ||
    parsed.some(
      (row) => typeof row?.send !== 'string' || (row.failOn && !Array.isArray(row.failOn))
    )
  )
    throw new Error('请选择 cx script 步骤数组')
  steps.value = editable(parsed)
}
function chooseReply(event) {
  reply.value.send = event.target.value
  event.target.value = ''
}
async function startWatch() {
  if (auto.value && taskStatus.value) throw Error('请先停止设备任务')
  const list = targets.value
  const options = {
    capacity: capacity.value,
    keywords: keywords.value
      .split(/[,，]/)
      .map((k) => k.trim())
      .filter(Boolean),
    save: save.value,
    before: before.value,
    after: after.value,
    auto: auto.value ? { ...reply.value } : null
  }
  if (options.auto || options.save)
    await ElMessageBox.confirm(
      list.map((t) => t.name).join('、') +
        (options.auto
          ? ' 命中后将自动发送 ' + options.auto.send + '，最多 ' + options.auto.count + ' 次。'
          : '') +
        (options.save ? ' 告警前后的接收内容将以明文保存在数据目录 incidents。' : ''),
      '启动监视'
    )
  source.value = 0
  if (!box.value || !list.every(active)) throw new Error('目标已变更')
  losses.value = {}
  await monitor.start(list, options)
}
async function execute(mode) {
  const list = targets.value
  if (!list.length || (mode !== 'batch' && list.length !== 1))
    throw new Error(mode === 'batch' ? '请勾选目标' : '请只勾选一个目标')
  if (autoRunning.value) throw new Error('请先停止自动应答')
  if (taskStatus.value) throw new Error('请先停止设备任务')
  const plan =
    mode === 'script'
      ? {
          steps: script(),
          variables: variables.value,
          count: timed.value ? 1 : count.value,
          stress: stressOptions(),
          keepReply: keepReply.value && allowReply.value
        }
      : { steps: [{ send: command.value, hex: binary.value }] }
  const input = file.value
  if (mode === 'script') await dry()
  if (mode === 'file') {
    if (!input) throw new Error('请先选择文件')
    bounded(input.size, 1, 16 * 1024 * 1024)
  }
  const description =
    mode === 'file'
      ? input.name + ' · ' + input.size + ' B'
      : mode === 'script'
        ? plan.steps.length +
          ' 步' +
          (plan.stress
            ? '，压测 ' +
              plan.stress.durationMs / 1000 +
              ' 秒，轮间隔至少 ' +
              plan.stress.intervalMs +
              ' ms' +
              (plan.stress.keepGoing ? '，超时或断言失败继续' : '')
            : ' × ' + plan.count + ' 轮') +
          (plan.keepReply ? '，报告将包含明文应答' : '')
        : command.value
  await ElMessageBox.confirm(
    '向 ' + list.map((t) => t.name + ' (#' + t.id + ')').join('、') + ' 发送 ' + description,
    '确认发送'
  )
  if (mode === 'file')
    plan.file = filePlan(new Uint8Array(await input.arrayBuffer()), chunk.value, gap.value)
  if (!box.value || !list.every(active)) throw new Error('目标已变更')
  records.value = []
  latest.value = {}
  results = []
  totals = metrics()
  stats.value = totals.snapshot()
  history.value = []
  job.value = plan.stress || null
  limit = plan.stress || plan.keepReply ? 5000 : 65536
  started = performance.now()
  wallSeconds.value = 0
  timer = setInterval(sample, 1000)
  progress.value = 0
  sending.value = true
  try {
    await runner.run(list, plan)
  } finally {
    clearInterval(timer)
    sample(true)
    records.value = results
    sending.value = false
  }
}
function selectConnected(id) {
  if (!watching.value && !sending.value && online.value.some((t) => t.id === id))
    checked.value = [id]
}
function open(section) {
  if (section && page.value !== section) {
    page.value = section
    const body = box.value?.querySelector('.lab-body')
    if (body) body.scrollTop = 0
  }
  error.value = ''
  nextTick(() =>
    (page.value === '命令' ? box.value?.querySelector('[type=search]') : box.value)?.focus()
  )
}
watch(
  () => props.request,
  (req) => {
    if (!watching.value && !sending.value && !taskStatus.value && current.value?.connected)
      checked.value = [current.value.id]
    open(req.section)
  },
  { immediate: true }
)
watch(online, (list) => {
  checked.value = checked.value.filter((id) => list.some((t) => t.id === id))
})
onBeforeUnmount(() => {
  clearInterval(timer)
  monitor.stop()
  runner.stop()
})
</script>
<template>
  <aside
    ref="box"
    class="lab"
    :class="{ 'lab-wide': ['示波', 'CLI', '协议', '诊断', '任务'].includes(page) }"
    tabindex="-1"
    aria-label="调试台"
    @keydown.esc.stop="emit('close')"
  >
    <header>
      <strong>调试台</strong><span class="lab-active">{{ status }}</span>
      <button v-if="taskStatus && page !== '任务'" @click="tasks.cancel()">停止任务</button>
      <button v-if="watching" @click="monitor.stop">停止监视</button>
      <button v-if="sending" @click="runner.stop">停止发送</button>
      <button
        aria-label="收起调试台"
        :title="scopeStatus ? '收起并停止示波，其他任务继续' : '收起，保留运行中的任务'"
        @click="emit('close')"
      >
        ×
      </button>
    </header>
    <nav>
      <button v-for="p in pages" :key="p" :aria-pressed="p === page" @click="open(p)">
        {{ p }}
      </button>
    </nav>
    <div v-if="error" role="alert" @click="error = ''">{{ error }}</div>
    <div class="lab-body">
      <section v-if="pages.slice(0, 3).includes(page) || page === '任务'">
        <h4>
          目标会话 <small>{{ targets.length }} / {{ online.length }}</small>
        </h4>
        <div v-if="online.length" class="lab-row targets">
          <label v-for="t in online" :key="t.id"
            ><input
              v-model="checked"
              type="checkbox"
              :value="t.id"
              :disabled="busy || watching || !!taskStatus"
            />{{ t.name }} <small>#{{ t.id }}</small></label
          >
        </div>
        <p v-else>连接终端后可勾选目标。离线可预演脚本、解析报文或查看日志。</p>
      </section>
      <template v-if="page === '监视'">
        <fieldset :disabled="watching || busy">
          <h4>
            关键词告警<label
              >每路队列<select v-model="capacity">
                <option v-for="n in [64, 256, 512, 1024, 2048]" :key="n" :value="n">
                  {{ n }} 行
                </option>
              </select></label
            >
          </h4>
          <input
            v-model="keywords"
            aria-label="告警关键词"
            placeholder="多个关键词用逗号分隔，留空关闭"
          />
          <div class="lab-row">
            <label><input v-model="save" type="checkbox" />保存现场</label>
            <label>前<input v-model.number="before" type="number" min="0" max="120" />秒</label>
            <label>后<input v-model.number="after" type="number" min="0" max="120" />秒</label>
          </div>
          <div class="lab-row">
            <label><input v-model="auto" type="checkbox" />快速应答 · 单设备</label
            ><button @click="open('任务')">多规则应答</button>
          </div>
          <template v-if="auto">
            <input v-model="reply.match" placeholder="收到包含此文本的新行" />
            <select v-if="replyOptions.length" aria-label="使用文本预设" @change="chooseReply">
              <option value="">使用文本预设…</option>
              <option v-for="c in replyOptions" :key="c.id" :value="c.command">
                {{ c.label }}
              </option>
            </select>
            <input v-model="reply.send" placeholder="发送文本命令，附加 CRLF" />
            <div class="lab-row">
              <label>延迟 ms<input v-model.number="reply.delay" type="number" min="100" /></label
              ><label
                >最多<input
                  v-model.number="reply.count"
                  type="number"
                  min="1"
                  max="1000"
                />次</label
              >
            </div>
          </template>
        </fieldset>
        <div class="lab-row">
          <button
            v-if="!watching"
            class="primary"
            :disabled="busy || !targets.length"
            @click="attempt(startWatch)"
          >
            开始监视
          </button>
          <small v-else
            >{{ auto ? '剩余 ' + remaining + ' 次应答' : '监视中' }} · 收起后继续运行</small
          >
          <button :disabled="!rows.length" @click="saveJson(rows).catch(report)">导出时间线</button>
        </div>
        <p v-for="(n, id) in losses" :key="id" role="alert">
          #{{ id }} 队列溢出，丢失 {{ n }} 行。该路已停止，可增大队列后重新监视。
        </p>
        <h4>实时曲线 <button @click="open('示波')">多图示波</button></h4>
        <div class="lab-row">
          <input v-model="field" placeholder="数值字段，如 temp" /><select v-model="source">
            <option :value="0">所有来源</option>
            <option v-for="t in targets" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </div>
        <div class="scope">
          <svg viewBox="0 0 400 90" preserveAspectRatio="none">
            <polyline
              v-if="values.length"
              :points="graph"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            />
          </svg>
          <span>{{
            values.length
              ? '当前 ' + values.at(-1) + '　范围 ' + low + ' – ' + high
              : '等待 “' + field + '=数值”'
          }}</span>
        </div>
        <h4>
          时间线 <small>最新 100 行 / 保留 {{ shown.length }} 行</small>
        </h4>
        <div v-for="(r, i) in shown.slice(-100).reverse()" :key="i" class="lab-line">
          <small
            >{{ new Date(r.at).toISOString().slice(11, 23) }}Z {{ r.name }}
            {{ r.tx ? '↑' : '↓' }}</small
          >
          {{ r.text }}
        </div>
      </template>
      <template v-if="page === '发送'">
        <h4>同步发送</h4>
        <textarea
          v-model="command"
          rows="3"
          :placeholder="binary ? '01 03 00 00' : '文本命令，附加 CRLF'"
        />
        <div class="lab-row">
          <label><input v-model="binary" type="checkbox" />HEX</label>
          <button
            class="primary"
            :disabled="busy || !targets.length || !command"
            @click="attempt(() => execute('batch'))"
          >
            发送到 {{ targets.length }} 个会话
          </button>
        </div>
        <h4>文件分包 <small>原始字节 · 最大 16 MiB</small></h4>
        <input type="file" aria-label="选择发送文件" @change="file = $event.target.files[0]" />
        <div class="lab-row">
          <label>每包 B<input v-model.number="chunk" type="number" min="1" max="16384" /></label
          ><label>间隔 ms<input v-model.number="gap" type="number" min="0" /></label>
          <button
            :disabled="busy || targets.length !== 1 || !file"
            @click="attempt(() => execute('file'))"
          >
            发送文件
          </button>
        </div>
      </template>
      <template v-if="page === '脚本'">
        <fieldset :disabled="busy">
          <h4>测试步骤 <small>兼容 cx script</small></h4>
          <div class="lab-row">
            <label class="lab-file"
              >导入 JSON<input
                type="file"
                accept=".json"
                @change="attempt(() => importScript($event.target.files[0]))"
            /></label>
            <button @click="saveJson(script()).catch(report)">导出脚本</button
            ><label v-if="!timed"
              >循环<input v-model.number="count" type="number" min="1" max="10000" />轮</label
            >
          </div>
          <div class="lab-row">
            <label><input v-model="timed" aria-label="定时压测" type="checkbox" />定时压测</label>
            <label title="仅记录等待应答的步骤，每步最多 512 个字符"
              ><input
                v-model="keepReply"
                aria-label="报告包含应答"
                :disabled="!allowReply"
                type="checkbox"
              />报告包含应答</label
            >
          </div>
          <template v-if="timed">
            <div class="lab-row">
              <button
                v-for="hours in [8, 24]"
                :key="hours"
                :aria-pressed="durationSeconds === hours * 3600"
                @click="durationSeconds = hours * 3600"
              >
                {{ hours }} 小时
              </button>
              <label
                >时长 s<input
                  v-model.number="durationSeconds"
                  aria-label="压测时长（秒）"
                  type="number"
                  min="1"
                  max="604800"
              /></label>
              <label
                >轮间隔 ms<input v-model.number="intervalMs" type="number" min="100" max="600000"
              /></label>
            </div>
            <label><input v-model="keepGoing" type="checkbox" />超时或断言失败后继续</label>
            <p>每分钟记录累计统计。到时等待当前步骤结束，断线或写入失败立即停止。</p>
          </template>
          <textarea v-model="variables" placeholder="变量，每行 KEY=VALUE" rows="2" />
        </fieldset>
        <fieldset v-for="(s, i) in steps" :key="i" class="lab-step" :disabled="busy">
          <div class="lab-row">
            <b>{{ i + 1 }}</b
            ><input v-model="s.send" placeholder="发送命令" /><label
              ><input v-model="s.hex" type="checkbox" />HEX</label
            >
            <button
              :disabled="!i"
              aria-label="上移"
              @click="steps.splice(i - 1, 0, ...steps.splice(i, 1))"
            >
              ↑
            </button>
            <button
              :disabled="steps.length === 1"
              aria-label="删除步骤"
              @click="steps.splice(i, 1)"
            >
              ×
            </button>
          </div>
          <div class="lab-row">
            <select v-model="s.eol" aria-label="行尾">
              <option :value="undefined">默认行尾</option>
              <option v-for="e in ['none', 'crlf', 'cr', 'lf']" :key="e">{{ e }}</option>
            </select>
            <select v-model="s.crc" aria-label="校验">
              <option :value="undefined">无校验</option>
              <option v-for="c in ['modbus', 'bcc', 'sum8', 'lrc']" :key="c">{{ c }}</option>
            </select>
            <label
              >步后 ms<input v-model.number="s.delayMs" type="number" min="0" placeholder="0"
            /></label>
          </div>
          <div class="lab-row">
            <input
              v-model="s.expect"
              placeholder="完整成功行，可留空"
              :disabled="!!s.expectRegex"
            /><input v-model="s.expectRegex" placeholder="或成功正则" :disabled="!!s.expect" />
          </div>
          <div class="lab-row">
            <input
              :value="s.failOn?.join('|')"
              placeholder="失败行，用 | 分隔"
              @input="s.failOn = $event.target.value.split('|')"
            /><label
              >超时 ms<input v-model.number="s.timeoutMs" type="number" min="1" placeholder="2000"
            /></label>
          </div>
        </fieldset>
        <div class="lab-row">
          <button :disabled="steps.length >= 256 || busy" @click="steps.push({ send: '' })">
            ＋ 添加步骤
          </button>
          <button :disabled="busy" @click="attempt(dry)">预演</button>
          <button
            class="primary"
            :disabled="busy || targets.length !== 1"
            @click="attempt(() => execute('script'))"
          >
            {{ timed ? '开始压测' : '运行测试' }}
          </button>
        </div>
        <pre v-if="preview">{{ preview }}</pre>
      </template>
      <section v-if="['脚本', '发送'].includes(page) && (sending || records.length)">
        <h4>
          执行记录
          <button :disabled="sending" @click="exportReport">导出报告</button>
        </h4>
        <p v-if="job">
          定时压测　已运行 {{ wallSeconds }} / {{ job.durationMs / 1000 }} 秒　共
          {{ stats.total }} 步
        </p>
        <progress v-if="sending" max="100" :value="progress" />
        <div v-for="r in latest" :key="r.id" class="lab-line">
          {{ r.name }} #{{ r.id }}　{{ labels[r.status] }}　{{ r.index
          }}{{ r.total ? '/' + r.total : ' 步' }} · {{ r.elapsedMs }} ms {{ r.error }}
        </div>
        <p v-if="sending || records.length">
          成功 {{ stats.successRate }}%　超时 {{ stats.timeoutRate }}%　断线
          {{ stats.disconnected }} 次　取消 {{ stats.cancelled }} 次<br />
          平均 {{ stats.averageMs }} ms　P95 {{ stats.p95Ms }} ms　最大 {{ stats.maxMs }} ms
        </p>
        <div v-if="history.length > 1" class="scope">
          <svg viewBox="0 0 400 90" preserveAspectRatio="none">
            <polyline :points="trend" fill="none" stroke="currentColor" stroke-width="1.8" /></svg
          ><span>累计 P95 · 最近 {{ Math.min(history.length, 120) }} 次采样</span>
        </div>
        <details v-if="records.length">
          <summary>
            最近 {{ Math.min(records.length, 50) }} 步 · 报告保留 {{ records.length }} 条明细
          </summary>
          <div
            v-for="r in records.slice(-50).reverse()"
            :key="r.id + '-' + r.index"
            class="lab-line"
          >
            #{{ r.id }}　第 {{ r.iteration }} 轮 / {{ r.step }} 步　{{ labels[r.status] }} ·
            {{ r.elapsedMs }} ms
            <div v-if="r.reply">{{ r.reply }}</div>
          </div>
        </details>
      </section>
      <LabCli :active="visible && page === 'CLI'" :online="online" />
      <LabScope
        :active="visible && page === '示波'"
        :online="online"
        :current="current"
        :protocol="protocol"
        @error="report"
        @status="scopeStatus = $event"
      />
      <LabTasks
        ref="tasks"
        :active="page === '任务'"
        :targets="targets"
        :script="steps"
        :locked="busy || autoRunning"
        @status="taskStatus = $event"
        @error="report"
      />
      <LabAnalysis
        v-model:protocol="protocol"
        :visible="visible"
        :current-id="current?.connected ? current.id : undefined"
        :page="page"
        :rows="rows"
        :targets="online"
        :trace="bench?.trace"
        :stats="stats"
        @error="report"
        @page="open"
      />
      <LabBench
        ref="bench"
        :page="page"
        :online="online"
        :current="current"
        :api="api"
        :sending="sending"
        @error="report"
        @state="benchStatus = $event"
        @generated="generated"
        @connected="selectConnected"
      />
      <LabOffline
        v-show="['报文', '日志'].includes(page)"
        :page="page"
        :request="request"
        :current="current"
        :api="api"
        @error="report"
        @close="emit('close')"
      />
      <LabLibrary
        v-show="['工作区', '命令'].includes(page)"
        :page="page"
        :request="request"
        :targets="props.sessions"
        :current="current"
        :api="api"
        :storage-ready="storageReady"
        @generated="generated"
        @error="report"
        @close="emit('close')"
      />
    </div>
  </aside>
</template>
<style src="./lab.css"></style>
