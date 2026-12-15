<script setup>
import { ref } from 'vue'
import { profiles as items, changeProfiles } from './profileStore'
const original = ref('')
const props = defineProps({ endpoint: Function, history: Number, disabled: Boolean })
const emit = defineEmits(['load'])
const label = ref(''),
  busy = ref(false),
  message = ref(''),
  confirm = ref(''),
  opened = ref(false)
async function change(action, extra = {}) {
  if (busy.value) return
  busy.value = true
  confirm.value = ''
  message.value = ''
  try {
    const report = await changeProfiles(action, extra)
    if (action === 'import') message.value = `导入 ${report.added} 项，跳过 ${report.skipped} 项`
    if (action === 'add' || action === 'edit') {
      original.value = label.value = ''
      opened.value = false
    }
    return report
  } catch (e) {
    message.value = String(e)
  } finally {
    busy.value = false
  }
}
function edit(name) {
  label.value = original.value = name
  opened.value = true
  message.value = ''
}
function toggle() {
  original.value = label.value = ''

  opened.value = !opened.value
  if (opened.value) change('list')
}
function apply(profile) {
  original.value = label.value = ''
  emit('load', profile.endpoint, profile.history, profile.label)
  opened.value = false
}
// 回归只写进脚本创建的临时目录，第二次启动再校验导入项。
async function smoke() {
  const profile = { label: '临时配置', endpoint: props.endpoint(), history: props.history }
  if ((await change('add', { profile }))?.added !== 1) throw Error('保存连接失败')
  const r = await change('import')
  if (r?.added !== 1 || r.skipped !== 2 || JSON.stringify(r).includes('discard-me'))
    throw Error('导入不一致')
  await change('delete', { label: profile.label })
  if (items.value.length !== 1) throw Error('删除失败')
  apply(items.value[0])
}
defineExpose({ smoke, edit, change })
</script>
<template>
  <div class="profiles">
    <button class="scx-button" :disabled="disabled" @click="toggle">
      {{ $t('desktop.connectProfile') }}
    </button>
    <el-dialog
      v-if="!disabled"
      v-model="opened"
      width="min(480px,94vw)"
      :title="$t('desktop.connectProfile')"
      append-to-body
      class="profiles-dialog"
      :close-on-click-modal="false"
      :show-close="!busy"
    >
      <form
        @submit.prevent="
          change(original ? 'edit' : 'add', {
            original,
            profile: { label: label.trim(), endpoint: endpoint(), history }
          })
        "
      >
        <input v-model="label" maxlength="64" placeholder="当前连接名称" aria-label="配置名称" />
        <button class="scx-button primary" :disabled="busy || !label.trim()">
          {{ original ? $t('desktop.update') : $t('desktop.saveProfile') }}
        </button>
        <button class="scx-button" type="button" :disabled="busy" @click="change('import')">
          {{ $t('desktop.import') }}
        </button>
      </form>
      <p>可导入 Electron 的 ZIP 或 connections.json。不会保存密码，也不会自动连接。</p>
      <div v-if="message" role="status">{{ message }}</div>
      <div
        v-for="p in items.filter((item) => item.endpoint.kind !== 'ftp')"
        :key="p.label"
        class="row"
      >
        <button class="scx-button pick" :disabled="busy" @click="apply(p)">
          {{ p.label }} · {{ p.endpoint.kind.toUpperCase() }}
        </button>
        <button
          class="scx-button danger"
          :disabled="busy"
          @click="confirm === p.label ? change('delete', { label: p.label }) : (confirm = p.label)"
        >
          {{ confirm === p.label ? $t('desktop.confirmDelete') : $t('desktop.remove') }}
        </button>
      </div>
    </el-dialog>
  </div>
</template>
<style scoped>
form {
  display: flex;
  align-items: center;
  gap: 8px;
}
form input {
  min-width: 0;
  flex: 1;
  height: 28px;
  padding: 0 8px;
  color: var(--text-primary);
  background: var(--bg-input);
  border: 1px solid var(--border-input);
  border-radius: 6px;
}
.row {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.pick {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
p {
  margin: 10px 0;
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
