<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { tool } from './lab'
import { bytePath, cliText, createCliReader } from './labCli'

const props = defineProps({ active: Boolean, online: Array })
const { invoke } = window.__TAURI__.core
const background = shallowRef([])
const desktop = ref([])
const error = ref('')
const loading = ref(false)
const selected = ref('')
const watching = ref(false)
const data = shallowRef(null)
const output = ref()
const follow = ref(true)
const hex = ref(false)
const source = computed(() => background.value.find((t) => t.id === selected.value))
const text = computed(() => (data.value ? cliText(data.value.bytes, hex.value) : ''))
const reader = createCliReader(
  invoke,
  (row) => {
    data.value = row
  },
  (e) => {
    watching.value = false
    error.value = String(e)
  }
)
let revision = 0
function stop() {
  reader.stop()
  watching.value = false
}
function clear() {
  stop()
  data.value = null
  error.value = ''
}
function start() {
  if (!source.value) return
  clear()
  watching.value = true
  reader.start(selected.value)
}
async function refresh() {
  const generation = ++revision
  loading.value = true
  error.value = ''
  try {
    const list = await tool(invoke, { action: 'cliSessions' })
    if (generation !== revision) return
    background.value = list.background
    desktop.value = list.desktop
    if (!source.value) {
      const ended = watching.value
      clear()
      selected.value = background.value[0]?.id || ''
      if (ended) error.value = '原会话已结束。请重新选择并开始查看。'
    }
  } catch (e) {
    if (generation === revision) error.value = String(e)
  } finally {
    if (generation === revision) loading.value = false
  }
}

watch(
  () => props.active,
  (active) => {
    if (active) void refresh()
    else {
      revision++
      loading.value = false
      clear()
    }
  },
  { immediate: true }
)
watch(
  () => props.online.map((t) => t.id).join(','),
  () => {
    desktop.value = desktop.value.filter((t) => props.online.some((o) => o.id === t.id))
    if (props.active) void refresh()
  }
)
watch([text, follow], async () => {
  await nextTick()
  if (follow.value && output.value) output.value.scrollTop = output.value.scrollHeight
})
onBeforeUnmount(() => {
  revision++
  stop()
})
</script>

<template>
  <section v-if="active" class="cli-sessions">
    <h4>
      桌面串口与 CLI
      <button :disabled="loading" @click="refresh">
        {{ loading ? '刷新中…' : '刷新列表' }}
      </button>
    </h4>
    <p v-if="error" role="alert">{{ error }}</p>
    <p>
      桌面连接串口后，同一系统账户和配置目录下的 cx 可直接读取和发送。AI 可通过
      <code>cx ps --json</code> 查找目标。
    </p>
    <div v-for="row in desktop" :key="row.id" class="lab-line">
      <strong>{{ row.target }}</strong>
      <template v-if="row.shared">
        <small> · 已连接</small>
        <code>cx logs {{ row.shared }} --tail 20 --json</code>
        <code>cx send --session {{ row.shared }} AT --dry-run --json</code>
      </template>
      <p v-else role="alert">CLI 暂不可用 · {{ row.error }}</p>
    </div>
    <p v-if="desktop.length">以上发送示例只预演，实际命令请核对设备和内容后再去掉 --dry-run。</p>
    <h4>查看 CLI 后台会话</h4>
    <div v-if="background.length" class="lab-row">
      <select v-model="selected" aria-label="CLI 后台会话" @change="clear">
        <option v-for="row in background" :key="row.id" :value="row.id">
          {{ row.target }} · {{ row.baud }} · {{ row.id }}
        </option>
      </select>
      <button v-if="watching" @click="stop">停止查看</button>
      <button v-else :disabled="!source" @click="start">开始查看</button>
    </div>
    <div v-else-if="!loading" class="cli-empty">
      <strong>当前配置目录没有 CLI 后台会话</strong>
      <p>先用 <code>cx ls</code> 查找空闲串口，替换 PORT 和波特率后执行，再刷新列表。</p>
      <code>cx open PORT --baud 115200 -d --json</code>
    </div>
    <template v-if="watching || data">
      <div class="lab-row">
        <span>{{ watching ? '只读 · 接收中' : '已停止' }} · {{ data?.bytes.length || 0 }} B</span>
        <label><input v-model="hex" type="checkbox" />HEX</label>
        <label><input v-model="follow" type="checkbox" />跟随滚动</label>
      </div>
      <p v-if="data?.lost" class="cli-gap">
        窗口外或读取遗漏 {{ data.lost }} B，缺口处已断开曲线。
      </p>
      <div v-if="data?.bytes.length" class="cli-chart">
        <small>最新 {{ Math.min(256, data.bytes.length) }} 字节 · 码值 0–255</small>
        <svg
          viewBox="0 0 510 92"
          preserveAspectRatio="none"
          aria-label="串口接收字节曲线"
          role="img"
        >
          <path d="M0 6H510M0 46H510M0 86H510" stroke="currentColor" opacity=".15" />
          <polyline
            :points="bytePath(data.bytes)"
            fill="none"
            stroke="var(--lab-accent)"
            stroke-width="1.6"
            vector-effect="non-scaling-stroke"
          />
        </svg>
      </div>
      <pre ref="output" class="cli-output" tabindex="0">{{ text || '等待接收数据…' }}</pre>
      <p>仅显示接收窗口中的最近 64 KiB。切换页面或收起调试台时停止查看，后台继续运行。</p>
    </template>
    <h4>终端使用指南</h4>
    <p>可直接在终端查看，无需额外安装工具。点击命令可选中整行。</p>
    <code>cx guide sessions</code>
    <code>cx guide agent --json</code>
  </section>
</template>
<style scoped>
.cli-sessions code {
  user-select: all;
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 12px;
}
.cli-sessions code:not(p code) {
  display: block;
  padding: 6px 9px;
  margin: 4px 0;
  background: var(--bg-secondary);
  border-radius: 4px;
  overflow-wrap: anywhere;
}
.cli-empty,
.cli-chart {
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 10px;
}
.cli-chart svg {
  display: block;
  width: 100%;
  height: 88px;
}
.cli-sessions .cli-output {
  height: clamp(110px, 24vh, 270px);
  overflow: auto;
  margin: 8px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cli-sessions .cli-gap {
  color: #da8343;
}
</style>
