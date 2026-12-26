<script setup>
import { computed, ref, onBeforeUnmount, watch, shallowRef } from 'vue'
import { ElMessageBox } from 'element-plus'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { bounded, exportLab, tool } from './lab'
const props = defineProps({ active: Boolean, targets: Array, script: Array, locked: Boolean })
const emit = defineEmits(['error', 'status'])
const { invoke } = window.__TAURI__.core
const type = ref('自动应答'),
  busy = ref(false),
  stopping = ref(false),
  jobs = shallowRef([]),
  reports = shallowRef([]),
  history = shallowRef([]),
  message = ref('')
const working = computed(() => jobs.value.length > 0)
const makeRule = () => ({
  kind: 'text',
  match: 'READY',
  priority: 0,
  send: 'AT',
  hex: false,
  count: 1,
  delay: 300
})
const rules = ref([makeRule()])
const suite = ref(
  JSON.stringify(
    {
      name: '回归测试',
      cases: [
        { name: '连通性', steps: [{ send: 'AT', expect: 'OK', failOn: ['FAIL'], timeoutMs: 2000 }] }
      ]
    },
    null,
    2
  )
)
const sn = ref(''),
  firmware = ref(''),
  file = shallowRef(null),
  y = ref(true)
const tcp = ref(false),
  reg = ref({ function: 3, address: 1, start: 0, value: 1 })
const left = ref(0),
  right = ref(1),
  scan = ref(false)
let disposed = false
const tasks = ['自动应答', '串口桥接', '测试套件', '寄存器', '文件握手', '历史报告']
const config = computed(() => (type.value === '自动应答' ? rules.value : JSON.parse(suite.value)))
const fail = (e) => {
  if (e !== 'cancel' && e !== 'close') emit('error', e)
}
async function refresh() {
  try {
    history.value = await tool(invoke, { action: 'history' })
  } catch (e) {
    fail(e)
  }
}
watch(type, (t) => {
  message.value = ''
  reports.value = []
  if (t === '历史报告') void refresh()
})
watch([working, type], () => emit('status', working.value ? type.value + '中' : ''))

async function load(input) {
  if (!input) return
  try {
    bounded(input.size, 1, 1024 * 1024)
    const value = JSON.parse(await input.text())
    if (type.value === '自动应答') {
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.length > 16 ||
        value.some((r) => typeof r?.send !== 'string' || typeof r.match !== 'string')
      )
        throw Error('需要 1–16 条应答规则')
      rules.value = value.map((r) => ({ ...makeRule(), ...r }))
    } else {
      await validate(value)
      suite.value = JSON.stringify(value, null, 2)
    }
  } catch (e) {
    fail(e)
  }
}
async function save() {
  try {
    const path = await exportLab(invoke, config.value)
    if (path) notify.success('配置已保存')
  } catch (e) {
    fail(e)
  }
}
async function append(input) {
  try {
    const s = JSON.parse(suite.value)
    let steps = props.script
    if (input) {
      bounded(input.size, 1, 1024 * 1024)
      steps = JSON.parse(await input.text())
    }
    if (!Array.isArray(steps) || !steps.length || !steps[0]?.send) throw Error('请先填写或导入脚本')
    s.cases.push({ name: input?.name || '脚本 ' + (s.cases.length + 1), steps })
    suite.value = JSON.stringify(s, null, 2)
  } catch (e) {
    fail(e)
  }
}
async function validate(value) {
  await Promise.all(
    (props.targets.length ? props.targets : [{}]).map((t) =>
      tool(invoke, {
        action: 'checkSuite',
        suite: value,
        sn: sn.value,
        firmware: firmware.value,
        encoding: t.encoding || 'utf8'
      })
    )
  )
  message.value = '套件校验通过'
}
async function check() {
  try {
    await validate(JSON.parse(suite.value))
  } catch (e) {
    fail(e)
  }
}
function cancel() {
  stopping.value = true
  for (const { id, token } of jobs.value)
    void tool(invoke, { action: 'cancelTask', id, token }).catch(fail)
}
onBeforeUnmount(() => {
  disposed = true
  cancel()
})
async function plan(list) {
  const name = type.value
  if (!list.length || list.some((t) => ['ssh', 'telnet'].includes(t.protocol)))
    throw Error('请选择串口、TCP 或 UDP 会话')
  if (name === '串口桥接') {
    if (list.length !== 2) throw Error('请选择两个不同的会话')
    return [{ kind: 'bridge', peer: list[1].id }, '双向转发原始接收字节，请确认对端不会循环回显。']
  }
  if (name === '测试套件') {
    const value = JSON.parse(suite.value)
    await validate(value)
    return [
      { kind: 'suite', suite: value, sn: sn.value, firmware: firmware.value },
      value.name + ' · ' + value.cases.length + ' 个用例。各设备独立执行并记录本地报告。'
    ]
  }
  if (list.length !== 1) throw Error('请只选择一个会话')
  if (name === '自动应答') {
    const rows = JSON.parse(JSON.stringify(rules.value))
    return [
      { kind: 'respond', rules: rows },
      rows.map((r) => r.match + ' → ' + r.send + ' × ' + r.count).join('，')
    ]
  }
  if (name === '寄存器') {
    const r = { ...reg.value, transaction: tcp.value ? Date.now() % 65536 : null }
    return [
      { kind: 'registers', request: r },
      '从站 ' +
        r.address +
        '，地址 ' +
        r.start +
        (r.function === 6
          ? ' 写入 ' + r.value + '，请确认设备允许修改。'
          : ' 读取 ' + r.value + ' 个寄存器。')
    ]
  }
  const f = file.value
  if (!f || list[0].protocol === 'udp') throw Error('请选择文件和一个串口或 TCP 连接')
  bounded(f.size, 1, 16 * 1024 * 1024)
  return [
    { kind: 'modem', name: f.name, y: y.value },
    (y.value ? 'YModem' : 'XModem') +
      ' · ' +
      f.name +
      ' · ' +
      f.size +
      ' B。接收端需已进入 CRC 接收模式。'
  ]
}
async function execute() {
  if (busy.value || working.value || props.locked) return
  busy.value = true
  stopping.value = false
  reports.value = []
  message.value = ''
  try {
    const list = props.targets.map((t) => ({ ...t }))
    const [job, description] = await plan(list)
    await ElMessageBox.confirm(
      list.map((t) => '#' + t.id + ' ' + t.name).join('、') + '　' + description,
      '开始' + type.value
    )
    if (job.kind === 'modem') {
      const data = new Uint8Array(await file.value.arrayBuffer())
      const parts = []
      for (let i = 0; i < data.length; i += 12288)
        parts.push(btoa(String.fromCharCode(...data.subarray(i, i + 12288))))
      job.base64 = parts.join('')
    }
    if (
      disposed ||
      props.locked ||
      list.length !== props.targets.length ||
      list.some(
        (t, i) => t.id !== props.targets[i]?.id || t.encoding !== props.targets[i]?.encoding
      )
    )
      throw Error('目标已变更')
    const batch = (job.kind === 'bridge' ? list.slice(0, 1) : list).map((t) => ({
      id: t.id,
      token: 'job-' + t.id + '-' + Date.now(),
      encoding: t.encoding || 'utf8'
    }))
    jobs.value = batch
    // 不能用 Promise.all 提前退出。一个目标失败时仍需保留其他任务的取消入口和最终报告。
    await Promise.allSettled(
      batch.map(async (spec) => {
        try {
          const value = await tool(invoke, { action: 'task', ...spec, job })
          reports.value = [...reports.value, { id: spec.id, ...value }]
        } catch (e) {
          reports.value = [...reports.value, { id: spec.id, status: 'FAIL', error: String(e) }]
          fail(e)
        }
      })
    )
    if (job.kind === 'suite' && scan.value && reports.value.every((r) => r.status === 'PASS'))
      sn.value = ''
  } catch (e) {
    fail(e)
  } finally {
    jobs.value = []
    busy.value = false
    stopping.value = false
  }
}
defineExpose({ cancel, working })
</script>
<template>
  <section v-if="active" class="lab-tasks">
    <h4>
      设备任务<select v-model="type" :disabled="busy" aria-label="任务类型">
        <option v-for="t in tasks" :key="t">{{ t }}</option>
      </select>
    </h4>
    <fieldset :disabled="busy">
      <div v-if="['自动应答', '测试套件'].includes(type)" class="lab-row">
        <label class="lab-file"
          >导入配置<input type="file" accept=".json" @change="load($event.target.files[0])"
        /></label>
        <button @click="save">导出配置</button>
        <button
          v-if="type === '自动应答'"
          :disabled="rules.length === 16"
          @click="rules.push(makeRule())"
        >
          ＋ 添加规则
        </button>
      </div>
      <template v-if="type === '自动应答'">
        <p>
          按优先级从高到低匹配，同级按顺序。文本按行匹配，纯 HEX
          按读取批次匹配，每次至多触发一条。HEX 匹配原始字节，文本和正则等待完整行。
        </p>
        <div v-for="(r, i) in rules" :key="i" class="lab-step">
          <div class="lab-row">
            <select v-model="r.kind" aria-label="应答匹配类型">
              <option value="text">关键词</option>
              <option value="regex">正则</option>
              <option value="hex">HEX</option>
            </select>
            <input v-model="r.match" placeholder="匹配内容" /><label
              >优先级<input v-model.number="r.priority" type="number"
            /></label>
            <button :disabled="rules.length === 1" @click="rules.splice(i, 1)">删除</button>
          </div>
          <div class="lab-row">
            <input v-model="r.send" placeholder="应答内容" /><label
              ><input v-model="r.hex" type="checkbox" />HEX</label
            >
            <select v-model="r.eol" aria-label="应答行尾">
              <option :value="undefined">默认行尾</option>
              <option v-for="v in ['crlf', 'lf', 'cr', 'none']" :key="v">{{ v }}</option>
            </select>
          </div>
          <div class="lab-row">
            <label
              >延迟<input v-model.number="r.delay" type="number" min="100" max="60000" />ms</label
            >
            <label>上限<input v-model.number="r.count" type="number" min="1" max="1000" />次</label>
          </div>
        </div>
      </template>
      <template v-else-if="type === '串口桥接'">
        <p>勾选两个已连接的会话，原始字节双向透传。任务期间独占写入，断线立即结束。</p>
        <h4>{{ targets[0]?.name || '会话 A' }} ↔ {{ targets[1]?.name || '会话 B' }}</h4>
      </template>
      <template v-else-if="type === '寄存器'">
        <div class="lab-row">
          <select v-model="tcp" aria-label="Modbus 类型">
            <option :value="false">Modbus RTU</option>
            <option :value="true">Modbus TCP</option>
          </select>
          <select v-model="reg.function" aria-label="寄存器功能">
            <option :value="3">03 读保持</option>
            <option :value="4">04 读输入</option>
            <option :value="6">06 写单个</option>
          </select>
        </div>
        <div class="lab-row">
          <label>从站<input v-model.number="reg.address" type="number" min="1" max="247" /></label>
          <label>地址<input v-model.number="reg.start" type="number" min="0" max="65535" /></label>
          <label
            >{{ reg.function === 6 ? '数值' : '数量'
            }}<input v-model.number="reg.value" type="number" min="0" max="65535"
          /></label>
        </div>
        <p>仅执行一次，回执超时 2 秒。检查回执后再进行下一次读写。</p>
      </template>
      <template v-else-if="type === '文件握手'">
        <div class="lab-row">
          <select v-model="y" aria-label="传输协议">
            <option :value="true">YModem</option>
            <option :value="false">XModem</option>
          </select>
          <input type="file" @change="file = $event.target.files[0]" />
        </div>
        <p>发送单个文件，CRC 模式，128 B 数据块。最大 16 MiB，接收端须先就绪。</p>
      </template>
      <template v-else-if="type === '测试套件'">
        <div class="lab-row">
          <input
            v-model="sn"
            placeholder="扫描 / 输入 SN"
            @keydown.enter.prevent="scan && sn && execute()"
          /><input v-model="firmware" placeholder="固件版本" />
          <label><input v-model="scan" type="checkbox" />扫码回车发起</label>
        </div>
        <textarea
          v-model="suite"
          aria-label="测试套件 JSON"
          rows="12"
          spellcheck="false"
          @input="message = ''"
        />
        <div class="lab-row">
          <label class="lab-file"
            >追加脚本<input type="file" accept=".json" @change="append($event.target.files[0])"
          /></label>
          <button @click="append()">追加当前脚本</button><button @click="check">校验套件</button>
        </div>
        <p>使用已勾选设备并行测试。报告含 SN 和固件版本，默认只保存在本机。</p>
      </template>
      <template v-else>
        <div class="lab-row">
          <button @click="refresh">刷新报告</button
          ><button :disabled="!history.length" @click="exportLab(invoke, history).catch(fail)">
            导出全部报告
          </button>
        </div>
        <p v-if="!history.length">暂无测试记录</p>
        <div v-else>
          <div v-for="k in ['基准', '对照']" :key="k" class="lab-row">
            <label>{{ k }}</label>
            <select
              :value="k === '基准' ? left : right"
              :aria-label="k"
              @change="
                k === '基准' ? (left = +$event.target.value) : (right = +$event.target.value)
              "
            >
              <option v-for="(r, i) in history" :key="i" :value="i">
                {{ new Date(r.at).toLocaleString() }} {{ r.name }} {{ r.sn }} {{ r.firmware }} ·
                {{ r.status }}
              </option>
            </select>
          </div>
          <p v-if="history[left] && history[right]">
            耗时变化 {{ history[right].elapsedMs - history[left].elapsedMs }} ms ·
            {{ history[left].status }} → {{ history[right].status }}
          </p>
          <details v-for="(r, i) in history" :key="i">
            <summary>
              {{ r.status }} · {{ r.name }} · {{ r.sn }} {{ r.firmware }} · {{ r.elapsedMs }} ms
            </summary>
            <pre>{{ JSON.stringify(r.records, null, 2) }}</pre>
          </details>
        </div>
      </template>
    </fieldset>
    <div v-if="type !== '历史报告'" class="lab-row">
      <button
        v-if="!working"
        class="primary"
        :disabled="locked || busy || !targets.length"
        @click="execute"
      >
        开始{{ type }}
      </button>
      <button v-else :disabled="stopping" @click="cancel">
        {{ stopping ? '正在停止…' : '停止任务' }}
      </button>
      <button v-if="reports.length" @click="exportLab(invoke, reports).catch(fail)">导出结果</button
      ><small>{{ message }}</small>
    </div>
    <details v-for="r in reports" :key="r.id" open>
      <summary>#{{ r.id }} · {{ r.status || '完成' }}</summary>
      <pre>{{ JSON.stringify(r, null, 2) }}</pre>
    </details>
  </section>
</template>
