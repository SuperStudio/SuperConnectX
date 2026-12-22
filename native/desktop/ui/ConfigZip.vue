<script setup>
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { ref } from 'vue'
import { maintenance } from './settings'
const visible = defineModel({ type: Boolean })
const items = {
  settings: '全局设置',
  commandGroups: '命令组',
  commands: '预设命令',
  comPorts: '串口偏好与波特率',
  connections: '连接配置'
}
const selection = ref(Object.keys(items)),
  busy = ref(false)
async function submit(action) {
  if (busy.value || !selection.value.length) return
  busy.value = true
  try {
    const result = await maintenance(action, { selection: selection.value })
    if (!result?.success) return
    visible.value = false
    if (action === 'importZip') {
      sessionStorage.setItem('scx.imported', '1')
      window.location.reload()
    } else void notify.event('config', '已导出配置')
  } catch (e) {
    void notify.event('configFailed', String(e))
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <el-dialog
    v-model="visible"
    title="导入或导出配置 ZIP"
    width="min(510px, 94vw)"
    :show-close="!busy"
    :close-on-press-escape="!busy"
    :close-on-click-modal="false"
  >
    <p>预设命令可能含明文。导出时请选择新文件。登录凭据、日志路径和清理策略不会随 ZIP 迁移。</p>
    <fieldset :disabled="busy">
      <label v-for="(label, id) in items" :key="id"
        ><input
          v-model="selection"
          type="checkbox"
          :value="id"
          :disabled="id === 'commandGroups' && selection.includes('commands')"
          @change="
            id === 'commands' &&
            selection.includes('commands') &&
            !selection.includes('commandGroups') &&
            selection.push('commandGroups')
          "
        />{{ label }}</label
      >
    </fieldset>
    <p>
      导入前请断开会话。导入会先备份当前配置，再覆盖所选设置、合并连接与命令，并重新加载工作区。只导入可信来源的文件。
    </p>
    <template #footer>
      <button class="scx-button" :disabled="busy || !selection.length" @click="submit('importZip')">
        选择 ZIP 并导入
      </button>
      <button
        class="scx-button primary"
        :disabled="busy || !selection.length"
        @click="submit('exportZip')"
      >
        导出 ZIP
      </button>
    </template>
  </el-dialog>
</template>
<style scoped>
fieldset {
  display: grid;
  gap: 10px;
  border: 0;
  padding: 12px 0;
}
input {
  margin-right: 8px;
}
</style>
