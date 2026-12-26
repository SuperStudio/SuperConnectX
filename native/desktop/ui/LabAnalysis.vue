<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { bounded, tool, convert, exportLab, diagnosticSources, checkLogTemplate } from './lab'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import LabDashboard from './LabDashboard.vue'
import genericTemplate from '../../cx/core/src/log-template.json'
import crc from '../../../apps/superconnectx/src/core/crc.json'
const props = defineProps({
  visible: Boolean,
  currentId: Number,
  page: String,
  rows: Array,
  targets: Array,
  trace: Object,
  stats: Object
})
const protocol = defineModel('protocol', { type: String })
const emit = defineEmits(['error', 'page'])
const { invoke } = window.__TAURI__.core
const raw = ref('AA 55 01 00 FF 00'),
  other = ref(''),
  direction = ref(false),
  decoded = shallowRef(null)
const kind = ref('CRC-16/MODBUS'),
  check = ref(''),
  waiting = ref(false)
const selected = computed(() => crc.find((r) => r.name === kind.value))
// 本地模板只在本窗口内使用。没有把模板、文件路径或草稿写进设置和最近记录的入口。
const template = ref(null)
const checked = shallowRef(null)
const templateOpen = ref(false)
const logPicker = ref(null)
const files = shallowRef([]),
  anchor = ref(''),
  context = ref(5),
  report = shallowRef(null),
  filter = ref(''),
  diff = shallowRef(null)
const eventKind = ref('')
const detailsLimit = ref(100)
const timelinePage = ref(0)
const pageSize = 100
function matchingRows(rows) {
  if (!rows) return []
  const selected = eventKind.value
  const query = filter.value.trim().toLowerCase()
  if (!selected && !query) return rows
  return rows.filter(
    (r) =>
      (!selected || r.kind === selected) &&
      (!query ||
        [r.kind, r.level, r.module, r.text, r.timing?.name, r.timing?.status].some((item) =>
          item?.toLowerCase().includes(query)
        ))
  )
}
const events = computed(() => matchingRows(report.value?.events))
const timeline = computed(() =>
  report.value?.analysis ? matchingRows(report.value.timeline) : report.value?.timeline || []
)
const visibleTimeline = computed(() => {
  const start = timelinePage.value * pageSize
  return timeline.value.slice(start, start + pageSize)
})
watch([filter, eventKind, report], () => {
  detailsLimit.value = pageSize
  timelinePage.value = 0
})
let rev = 0
watch(
  [raw, protocol, direction, kind],
  () => {
    rev++
    decoded.value = null
    check.value = ''
  },
  { flush: 'sync' }
)
watch(
  [anchor, context, files, template],
  () => {
    rev++
    report.value = null
    filter.value = ''
    eventKind.value = ''
    diff.value = null
  },
  { flush: 'sync' }
)
const bytes = computed(() => {
  if (!other.value.trim() || !raw.value.trim()) return null
  try {
    const a = convert(raw.value, 'HEX').HEX.split(' '),
      b = convert(other.value, 'HEX').HEX.split(' ')
    const count = Math.max(a.length, b.length)
    return Array.from({ length: count }, (_, i) => ({ index: i, a: a[i], b: b[i] })).filter(
      (row) => row.a !== row.b
    )
  } catch {
    return null
  }
})
async function action(fn) {
  if (waiting.value) return
  waiting.value = true
  try {
    await fn()
  } catch (e) {
    emit('error', e)
  } finally {
    waiting.value = false
  }
}
async function fileData(input) {
  if (!input) throw Error('请先选择文件')
  bounded(input.size, 1, 16 * 1024 * 1024)
  return JSON.parse(await input.text())
}
async function load(input) {
  const data = await fileData(input)
  if (!Array.isArray(data?.fields)) throw Error('模板缺少 fields 数组')
  protocol.value = JSON.stringify(data, null, 2)
}
async function decode(data = null) {
  const version = rev
  const out = await tool(invoke, {
    action: 'decode',
    protocol: JSON.parse(protocol.value),
    data,
    hex: data ? '' : raw.value,
    tx: direction.value
  })
  if (version === rev) decoded.value = out
}
async function checksum() {
  const version = rev
  const out = await tool(invoke, { action: 'checksum', hex: raw.value, kind: kind.value })
  if (version === rev) check.value = out
}
watch(
  template,
  () => {
    checked.value = null
  },
  { flush: 'sync' }
)

async function importTemplate(picker) {
  const file = picker.files[0]
  picker.value = ''
  if (!file) return
  if (file.size > 65536) throw Error('日志模板超过 64 KiB')
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  // 校验成功才替换，选错文件时保留上一次可用的规则和分析结果。
  const info = await checkLogTemplate(invoke, raw)
  template.value = raw
  checked.value = info
  templateOpen.value = false
}
async function validateTemplate(save = false) {
  const raw = template.value
  checked.value = await checkLogTemplate(invoke, raw)
  if (save) {
    const path = await exportLab(invoke, JSON.parse(raw))
    if (path) notify.success('日志模板已导出')
  }
}
async function useExample() {
  template.value = JSON.stringify(genericTemplate, null, 2)
  templateOpen.value = true
  await validateTemplate()
}
function clearFiles() {
  files.value = []
  logPicker.value.value = ''
}
function timingLabel(timing) {
  if (!timing) return ''
  if (timing.status === 'unknown') return timing.name + ' · 证据不足'
  return (
    timing.name +
    ' · L' +
    timing.startLine +
    ' → ' +
    timing.elapsedMs +
    ' ms' +
    (timing.status === 'slow' ? ' · 超限' : '')
  )
}
async function logs(useTemplate = false) {
  if (!files.value.length) return diagnosticSources(props.rows, useTemplate)
  if (files.value.length > 32 || files.value.reduce((a, b) => a + b.size, 0) > 8 * 1024 * 1024)
    throw Error('最多 32 个文件，合计 8 MiB')
  return Promise.all(files.value.map((f) => f.text()))
}
async function diagnose(save) {
  const version = rev
  const summary = save
    ? {
        devices: props.targets.map((t) => ({
          protocol: t.protocol,
          encoding: t.encoding,
          baud: t.baud
        })),
        capture: props.trace?.frames.map(({ atUs, tx, bytes }) => ({ atUs, tx, bytes })),
        tests: props.stats,
        suites: (await tool(invoke, { action: 'history' }))
          .slice(0, 20)
          .map(({ status, elapsedMs, at }) => ({ status, elapsedMs, at }))
      }
    : null
  const result = await tool(invoke, {
    action: 'diagnostics',
    template: template.value,
    files: await logs(template.value !== null),
    anchor: anchor.value,
    context: context.value,
    summary
  })
  if (save) {
    if (result) notify.success('诊断包已保存 ' + result)
  } else if (version === rev) {
    eventKind.value = ''
    report.value = result
    diff.value = null
  }
}
async function compare() {
  const version = rev
  const rows = await tool(invoke, {
    action: 'trace',
    files: await logs(),
    compare: true,
    ignoreTime: true
  })
  if (version === rev) diff.value = rows.slice(0, 1)
}
</script>
<template>
  <fieldset v-if="page === '协议'" :disabled="waiting">
    <h4>协议模板 <small>偏移从帧首 0 开始 · 与 cx decode 共用</small></h4>
    <div class="lab-row">
      <label class="lab-file"
        >导入模板<input
          type="file"
          accept=".json"
          @change="action(() => load($event.target.files[0]))"
      /></label>
      <button @click="action(() => exportLab(invoke, JSON.parse(protocol)))">导出模板</button>
      <button @click="emit('page', '示波')">打开示波</button>
    </div>
    <textarea v-model="protocol" aria-label="协议模板 JSON" rows="10" spellcheck="false" />
    <p>
      size 是含帧头和校验的总长，可换成 lengthAt 指定单字节负载长度位置。little 为小端，bit 和 bits
      设置起始位和位数。
    </p>
    <h4>
      报文解析 <label><input v-model="direction" type="checkbox" />使用抓包 TX</label>
    </h4>
    <textarea v-model="raw" aria-label="原始报文 HEX" rows="2" maxlength="49152" />
    <div class="lab-row">
      <button class="primary" @click="action(() => decode())">解析 HEX</button>
      <button :disabled="!trace?.frames.length" @click="action(() => decode(trace))">
        解析当前抓包
      </button>
      <label class="lab-file"
        >解析 .scx<input
          type="file"
          accept=".scx,.json"
          @change="action(async () => decode(await fileData($event.target.files[0])))"
      /></label>
    </div>
    <template v-if="decoded">
      <h4>
        {{ decoded.frames.length }} 帧
        <button @click="action(() => exportLab(invoke, decoded))">导出解析</button>
      </h4>
      <p>
        跳过 {{ decoded.skipped }} B · 校验失败 {{ decoded.invalid }} · 抓包丢失
        {{ decoded.dropped }} · 待拼 {{ decoded.pending || '无' }}
      </p>
      <div v-for="r in decoded.frames.slice(0, 100)" :key="r.offset" class="lab-line">
        <small>+{{ r.offset }}　{{ r.hex }}</small>
        <div>{{ JSON.stringify(r.fields) }}</div>
      </div>
    </template>
    <h4>逐字节对比 <small>仅列出不同位置</small></h4>
    <input v-model="other" aria-label="对比 HEX" placeholder="第二条报文 HEX" maxlength="49152" />
    <p v-if="other && !bytes">请输入完整的两位 HEX 字节</p>
    <p v-if="bytes">{{ bytes.length }} 字节不同</p>
    <div v-for="r in bytes?.slice(0, 128)" :key="r.index" class="lab-line">
      +{{ r.index }}　<mark>{{ r.a || '—' }}</mark> → <mark>{{ r.b || '—' }}</mark>
    </div>
    <h4>CRC 计算 <small>使用上方原始 HEX，不加行尾</small></h4>
    <div class="lab-row">
      <select v-model="kind" aria-label="CRC 参数">
        <option v-for="r in crc" :key="r.name">{{ r.name }}</option></select
      ><button @click="action(checksum)">计算 CRC</button><b>{{ check }}</b>
    </div>
    <p>
      {{ selected.hashSize }} 位 · poly {{ selected.poly }} · init {{ selected.init }} · xorOut
      {{ selected.xorOut }} · refIn {{ selected.refIn }} · refOut {{ selected.refOut }}
    </p>
  </fieldset>
  <fieldset v-if="page === '诊断'" :disabled="waiting">
    <h4>日志对齐与异常事件 <small>未选文件时使用监视时间线</small></h4>
    <div class="lab-row">
      <input
        ref="logPicker"
        multiple
        type="file"
        aria-label="诊断日志"
        @change="files = Array.from($event.target.files)"
      />
      <button v-if="files.length" @click="clearFiles">改用监视</button>
    </div>
    <p v-for="(f, i) in files" :key="i">#{{ i + 1 }}　{{ f.name }}</p>
    <section class="log-template">
      <div class="lab-row">
        <strong>{{ template === null ? '默认诊断' : 'JSON 模板' }}</strong>
        <small v-if="checked" role="status"
          >已校验 · {{ checked.formats }} 种格式 · {{ checked.rules }} 条规则 ·
          {{ checked.metrics }} 项指标</small
        >
        <button v-if="template === null" @click="action(useExample)">使用通用模板</button>
        <button v-else @click="templateOpen = !templateOpen">
          {{ templateOpen ? '收起编辑' : '编辑模板' }}
        </button>
        <label class="lab-file"
          >导入 JSON<input
            type="file"
            aria-label="导入日志模板"
            accept=".json"
            @change="action(() => importTemplate($event.target))"
        /></label>
        <button v-if="template !== null" @click="template = null">移除模板</button>
      </div>
      <template v-if="template !== null">
        <p>仅在本窗口使用。按设备原文识别时间，移除后恢复默认诊断。</p>
        <template v-if="templateOpen">
          <textarea
            v-model="template"
            aria-label="日志模板 JSON"
            rows="10"
            spellcheck="false"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
          />
          <div class="lab-row">
            <button @click="action(() => validateTemplate())">校验模板</button>
            <button @click="action(() => validateTemplate(true))">导出日志模板</button>
          </div>
        </template>
      </template>
    </section>
    <LabDashboard
      v-if="visible && (report?.dashboard || (!report && !files.length && checked?.metrics))"
      :template="template"
      :current-id="currentId"
      :report="report"
      :files="files"
      @error="emit('error', $event)"
      @resume="report = null"
    />
    <div class="lab-row">
      <input v-model="anchor" placeholder="各日志中只出现一次的共同标记，可留空" /><label
        >前后<input v-model.number="context" type="number" min="0" max="100" />行</label
      >
    </div>
    <div class="lab-row">
      <button class="primary" @click="action(() => diagnose(false))">分析事件</button>
      <button :disabled="files.length !== 2" @click="action(compare)">首处差异</button
      ><button @click="action(() => diagnose(true))">保存诊断 ZIP</button>
    </div>
    <p>
      诊断包包含脱敏日志、异常上下文、在线设备参数、抓包长度和测试统计。自定义敏感字段仍需在分享前检查。
    </p>
    <div v-if="diff" class="lab-line">
      {{ diff.length ? '忽略时间戳后的首处差异（原文）' : '忽略时间戳后内容一致' }}
      <pre v-if="diff.length">{{ JSON.stringify(diff[0], null, 2) }}</pre>
    </div>
    <template v-if="report">
      <section v-if="report.analysis" class="log-template" aria-label="模板分析结果">
        <strong>识别 {{ report.analysis.matched }} / {{ report.timeline.length }} 行</strong>
        <p>有时间 {{ report.analysis.timed }} 行 · 计时分段 {{ report.analysis.resets }} 次</p>
        <p v-if="!report.analysis.matched">未匹配格式，请检查行首、命名组和模板顺序。</p>
        <p v-for="t in report.analysis.timings" :key="t.name">
          {{ t.name }} · 正常 {{ t.ok }} · 超限 {{ t.slow }} · 证据不足 {{ t.unknown
          }}<template v-if="t.maxMs != null"> · {{ t.minMs }}–{{ t.maxMs }} ms</template>
        </p>
        <div v-if="Object.keys(report.analysis.counts).length" class="lab-row">
          <button
            v-for="(count, eventName) in report.analysis.counts"
            :key="eventName"
            :aria-pressed="eventKind === eventName"
            @click="eventKind = eventKind === eventName ? '' : eventName"
          >
            {{ eventName }} · {{ count }}
          </button>
        </div>
        <small v-if="report.hasMore"
          >上方为全部计数，事件详情已截断。下方时间线仍可筛选全部记录。</small
        >
      </section>
      <h4>
        {{ report.analysis ? '事件详情' : '异常事件' }} {{ events.length }}
        {{ report.hasMore ? '（已截断）' : '' }}
        <button @click="action(() => exportLab(invoke, events))">导出现场</button>
      </h4>
      <input v-model="filter" placeholder="按事件、级别、模块或正文筛选" />
      <details v-for="r in events.slice(0, detailsLimit)" :key="r.source + '-' + r.line">
        <summary>
          <strong v-if="report.analysis"
            >{{ [r.kind, r.level, r.module].filter(Boolean).join(' · ') }}　</strong
          >
          #{{ r.source + 1 }} · L{{ r.line }} · {{ r.text }}
          <mark v-if="r.timing">{{ timingLabel(r.timing) }}</mark>
        </summary>
        <div v-for="c in r.context" :key="c.line" class="lab-line">
          <small>{{ c.line }}　</small>{{ c.text }}
        </div>
      </details>
      <button v-if="events.length > detailsLimit" @click="detailsLimit += pageSize">
        更多事件
      </button>
      <h4>
        时间线 · {{ timeline.length }} 行
        <button @click="action(() => exportLab(invoke, timeline))">
          {{ timeline === report.timeline ? '导出时间线' : '导出筛选结果' }}
        </button>
      </h4>
      <div v-if="timeline.length > pageSize" class="lab-row">
        <button :disabled="timelinePage === 0" @click="timelinePage--">上一页</button>
        <small>{{ timelinePage + 1 }} / {{ Math.ceil(timeline.length / pageSize) }}</small>
        <button
          :disabled="(timelinePage + 1) * pageSize >= timeline.length"
          @click="timelinePage++"
        >
          下一页
        </button>
      </div>
      <div v-for="r in visibleTimeline" :key="r.source + '-' + r.line" class="lab-line">
        <small
          >#{{ r.source + 1 }}　<template v-if="report.analysis?.resets"
            >第 {{ r.segment + 1 }} 段　</template
          >{{ r.ms ?? '—' }} ms　{{
            [r.level, r.module, r.kind].filter(Boolean).join(' · ')
          }}</small
        >
        {{ r.text }}
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.log-template {
  margin: 12px 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  overflow-wrap: anywhere;
}
.log-template .lab-row {
  margin: 3px 0;
}
.log-template strong {
  margin-right: auto;
}
.log-template textarea {
  font:
    12px/1.5 ui-monospace,
    monospace;
}
.log-template button[aria-pressed='true'] {
  color: var(--lab-accent);
  border-color: currentColor;
}
summary {
  cursor: pointer;
  overflow-wrap: anywhere;
}
</style>
