<script setup lang="ts">
import { ref } from 'vue'
import { Plus } from '@element-plus/icons-vue'
import { parseBaud, mergeRates } from './serialForm'

const props = defineProps<{
  modelValue: number | string
  rates: number[]
  save: (rates: number[]) => Promise<void>
  connected?: boolean
  busy?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [number] }>()
const pending = ref<number[]>([])
const show = ref(false),
  draft = ref(''),
  saving = ref(false),
  error = ref('')
const input = ref<HTMLInputElement>()
// 隐藏的 WebView 不调度动画帧，让弹窗仍能完成关闭和焦点归还。
const animate = ref(true)
function open() {
  if (saving.value || props.busy) return
  animate.value = !document.hidden
  pending.value = [...props.rates]
  draft.value = error.value = ''
  show.value = true
}
// 原生选择器会先改动显示值。应用参数之前恢复到已确认的状态，防止驱动拒绝后显示假值。
function selectRate(e: Event) {
  const select = e.target as HTMLSelectElement
  const choice = select.value
  select.value = String(props.modelValue)
  if (props.busy || saving.value) return
  if (choice === '__add__') return open()
  const rate = parseBaud(choice)
  if (rate && rate !== Number(props.modelValue)) emit('update:modelValue', rate)
}
// 在线新增只管理候选列表。只有用户明确选择速率时，终端才会提交驱动更新。
// 列表变更只留在本次草稿内。取消、Esc 和右上角关闭都不落盘。
function remove(rate: number) {
  if (saving.value || pending.value.length <= 1) return
  pending.value = pending.value.filter((n) => n !== rate)
  error.value = ''
}
async function commit(value: string) {
  if (saving.value || props.busy) return
  const rate = parseBaud(value)
  if (!rate && (value.trim() || pending.value.length === props.rates.length)) {
    error.value = '请输入 1 到 4294967295 的整数'
    return
  }
  if (rate && pending.value.includes(rate)) {
    error.value = '此波特率已存在'
    return
  }
  saving.value = true
  try {
    const rates = mergeRates(pending.value, rate ? [rate] : [])
    await props.save(rates)
    if (!props.connected && !props.busy) {
      if (rate) emit('update:modelValue', rate)
      else if (!rates.includes(Number(props.modelValue))) emit('update:modelValue', rates[0])
    }
    show.value = false
  } catch (e) {
    error.value = '保存波特率失败，' + String(e)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <div class="baud-picker">
    <select
      aria-label="波特率"
      class="param-select-baud"
      :value="String(modelValue)"
      :disabled="busy || saving"
      @change="selectRate"
    >
      <option value="__add__">＋ 新建波特率…</option>
      <option v-if="!rates.includes(Number(modelValue))" :value="String(modelValue)">
        {{ modelValue }}
      </option>
      <option v-for="rate in rates" :key="rate" :value="String(rate)">{{ rate }}</option>
    </select>
    <button
      type="button"
      class="add-rate scx-button icon-only"
      aria-label="新建波特率"
      title="新建波特率"
      :disabled="busy || saving"
      @click="open"
    >
      <el-icon><Plus /></el-icon>
    </button>
    <el-dialog
      v-model="show"
      append-to-body
      :transition="animate ? undefined : { name: 'dialog-fade', css: false }"
      class="baud-dialog"
      title="新建波特率"
      width="min(370px, 94vw)"
      :close-on-click-modal="false"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      @opened="input?.focus()"
    >
      <input
        ref="input"
        v-model="draft"
        class="rate-value"
        aria-label="新波特率"
        inputmode="numeric"
        placeholder="输入波特率，如 3000000"
        :disabled="saving"
        @keydown.enter.stop.prevent="commit(draft)"
      />
      <p v-if="connected">当前为 {{ modelValue }}。新增后从下拉框选择即可在线切换。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="saved-rates">
        <el-tag
          v-for="rate in pending"
          disable-transitions
          :key="rate"
          :closable="!saving && pending.length > 1"
          @close="remove(rate)"
          >{{ rate }}</el-tag
        >
      </div>
      <template #footer>
        <el-button
          class="cancel-rate scx-button"
          native-type="button"
          :disabled="saving"
          @click="show = false"
          >取消</el-button
        >
        <el-button
          class="btn-primary confirm-rate scx-button"
          type="primary"
          :loading="saving"
          @click="commit(draft)"
          >确认</el-button
        >
      </template>
    </el-dialog>
  </div>
</template>
<style scoped>
.baud-picker,
.saved-rates {
  display: flex;
  align-items: center;
  gap: 4px;
}
.baud-picker {
  flex: 1;
  min-width: 0;
}
.baud-picker .param-select-baud {
  width: 100px;
  flex: 1 1 auto;
  min-width: 88px;
}
.add-rate {
  flex: none;
}
.rate-value {
  width: 100%;
  box-sizing: border-box;
  border-radius: 5px;
  border: 1px solid var(--border-input);
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 8px;
}
.saved-rates {
  max-height: min(26vh, 148px);
  overflow: auto;
  flex-wrap: wrap;
  margin-top: 12px;
  gap: 6px;
}
[role='alert'] {
  color: var(--session-error);
}
</style>
