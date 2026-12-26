<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { commandProtocols } from './workspaceTools'
import { tabColors } from './workspaceState'
import { optionsFor } from './commands'
const props = defineProps({
  api: Object,
  current: Object,
  targets: Array,
  page: String,
  request: Object,
  storageReady: Boolean
})
const emit = defineEmits(['close', 'error'])
const name = ref(''),
  layouts = ref([])
const key = ref(null),
  nickname = ref(''),
  color = ref('')
const query = ref(''),
  history = ref([]),
  stars = ref([])
const layoutKey = 'scx.workspaces.v1'
function read(key) {
  if (!props.storageReady) return []
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(value)) return value
  } catch (e) {
    emit('error', e)
  }
  return []
}
function persist(key, value) {
  if (!props.storageReady) return
  localStorage.setItem(key, JSON.stringify(value))
}
watch(
  () => props.storageReady,
  () => {
    layouts.value = read(layoutKey).filter(
      (l) => typeof l?.name === 'string' && l.layout?.tabs?.length
    )
  },
  { immediate: true }
)
async function manage(action, item) {
  try {
    const label = item?.name || name.value.trim()
    if (!label) return
    if (action === 'apply') {
      await ElMessageBox.confirm(
        '用「' + label + '」替换当前标签和未发送草稿？已保存的设备将离线打开。',
        '切换工作区'
      )
      await props.api.applySaved(item.layout)
      emit('close')
      return
    }
    if (layouts.value.some((l) => l.name === label))
      await ElMessageBox.confirm(
        (action === 'delete' ? '删除' : '覆盖') + '「' + label + '」？',
        '工作区'
      )
    const list = layouts.value.filter((l) => l.name !== label)
    if (action === 'save') {
      const layout = props.api.snapshot()
      if (!layout?.tabs.length) throw new Error('请先打开终端')
      list.unshift({ name: label, layout })
    }
    persist(layoutKey, list)
    layouts.value = list
    name.value = ''
  } catch (e) {
    emit('error', e)
  }
}
function applyAppearance() {
  props.api.rename(key.value, nickname.value, color.value)
  notify.success('已更新标签')
}
function choose(target) {
  const tab = props.targets.find((t) => t.key === target)
  key.value = tab?.key
  nickname.value = tab?.nickname || ''
  color.value = tab?.color || ''
}
const protocol = computed(() => props.current?.protocol)
const matches = (text) => text.toLowerCase().includes(query.value.toLowerCase().trim())
const presets = computed(() =>
  Object.keys(commandProtocols)
    .flatMap((type) => optionsFor(type).map((row) => ({ ...row, type })))
    .filter((row) => matches(row.label + ' ' + row.command + ' ' + commandProtocols[row.type]))
    .sort((a, b) => Number(b.type === protocol.value) - Number(a.type === protocol.value))
)
const visible = ref(100)
const entries = computed(() =>
  history.value
    .filter(matches)
    .sort((a, b) => Number(stars.value.includes(b)) - Number(stars.value.includes(a)))
)
function refresh() {
  history.value = props.api.activePanel()?.historyRows() || []
  stars.value = props.api.activePanel()?.readFavorites() || []
}
watch(
  [() => props.page, () => props.request, () => props.current?.key, protocol],
  () => {
    if (props.page === '工作区')
      choose((props.request.section === '工作区' && props.request.value) || props.current?.key)
    if (props.page === '命令') refresh()
  },
  { immediate: true }
)
watch(query, () => {
  visible.value = 100
})
function fill(row) {
  props.api.activePanel()?.fill(row)
  emit('close')
}
async function update(action, text) {
  const target = props.api.activePanel()
  const scope = protocol.value
  try {
    let replacement
    if (action === 'clear')
      await ElMessageBox.confirm('清空此协议全部发送历史及收藏？', '清空发送历史')
    if (action === 'edit') {
      const result = await ElMessageBox.prompt('修改这条历史，不会自动发送。', '编辑命令', {
        inputValue: text,
        inputType: 'textarea'
      })
      replacement = result.value
      if (!replacement?.trim()) return
    }
    if (target !== props.api.activePanel() || scope !== protocol.value)
      throw new Error('目标已切换')
    refresh()
    if (action === 'star') {
      stars.value = stars.value.includes(text)
        ? stars.value.filter((t) => t !== text)
        : [...stars.value, text]
    } else {
      history.value =
        action === 'clear'
          ? []
          : [...new Set(history.value.map((t) => (t === text ? replacement : t)).filter(Boolean))]
      stars.value = stars.value
        .map((t) => (t === text ? replacement : t))
        .filter((t) => history.value.includes(t))
    }
    target.saveRows(history.value, stars.value)
  } catch (e) {
    emit('error', e)
  }
}
</script>
<template>
  <div v-if="page === '工作区'">
    <h4>标签外观</h4>
    <select :value="key" aria-label="目标标签" @change="choose(Number($event.target.value))">
      <option v-for="t in targets" :key="t.key" :value="t.key">{{ t.name }}</option>
    </select>
    <input v-model="nickname" maxlength="48" placeholder="标签名称，留空恢复默认" />
    <div class="lab-row">
      <button
        v-for="c in ['', ...tabColors]"
        :key="c"
        class="swatch"
        :style="{ backgroundColor: c }"
        :aria-label="c || '默认'"
        :aria-pressed="color === c"
        @click="color = c"
      >
        {{ c ? '' : '×' }}
      </button>
      <button :disabled="!key" @click="applyAppearance">应用</button>
    </div>
    <h4>工作区</h4>
    <p>保存当前设备、分屏、命令分组和标签外观。恢复后手动连接。</p>
    <div class="lab-row">
      <input
        v-model="name"
        maxlength="64"
        placeholder="工作区名称"
        @keydown.enter="manage('save')"
      />
      <button class="primary" :disabled="!name.trim()" @click="manage('save')">保存当前</button>
    </div>
    <div v-for="item in layouts" :key="item.name" class="lab-row lab-line">
      <span>{{ item.name }} · {{ item.layout.tabs.length }} 页</span>
      <button @click="manage('apply', item)">切换</button
      ><button @click="manage('delete', item)">删除</button>
    </div>
  </div>
  <div v-else>
    <input v-model="query" type="search" placeholder="搜索命令、分组、协议或历史" />
    <p>{{ current ? '填入 ' + current.name + '，按发送键执行' : '请选择终端后填入命令' }}</p>
    <h4>
      发送历史 · {{ entries.length }}
      <button :disabled="!history.length" @click="update('clear')">清空</button>
    </h4>
    <p v-if="['ssh', 'telnet'].includes(protocol)">SSH、Telnet 不保存输入历史。</p>
    <div v-for="t in entries.slice(0, visible)" :key="t" class="lab-row lab-line">
      <button :aria-label="stars.includes(t) ? '取消收藏' : '收藏'" @click="update('star', t)">
        {{ stars.includes(t) ? '★' : '☆' }}
      </button>
      <button class="plain" @click="fill({ command: t })">{{ t }}</button>
      <button @click="update('edit', t)">编辑</button
      ><button aria-label="删除" @click="update('delete', t)">×</button>
    </div>
    <h4>所有预设 · {{ presets.length }}</h4>
    <div v-for="(row, i) in presets.slice(0, visible)" :key="i" class="lab-line">
      <small>{{ commandProtocols[row.type] }} · {{ row.label }}</small>
      <button class="plain" :disabled="protocol !== row.type" @click="fill(row)">
        {{ row.command }}
      </button>
    </div>
    <button v-if="Math.max(entries.length, presets.length) > visible" @click="visible += 100">
      查看更多
    </button>
  </div>
</template>
