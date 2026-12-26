<script setup>
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { getCurrentInstance, provide } from 'vue'
import { ElInputNumber, ElTable, ElTableColumn } from 'element-plus'
import { Rank } from '@element-plus/icons-vue'
import CommandEditor from '@renderer/features/commands/CommandEditor.vue'
import { changeBook, commandStorage } from './commands'
import { commandProtocols } from './workspaceTools'
provide('scxCommandStorage', commandStorage)
// 延迟到首次打开命令页才加载表格和编辑控件。
const app = getCurrentInstance().appContext.app
if (!app.component('ElTable')) {
  for (const component of [ElInputNumber, ElTable, ElTableColumn]) app.use(component)
  app.component('Rank', Rank)
}
const props = defineProps({
  protocol: { type: String, required: true },
  active: Boolean,
  revision: Number
})
const emit = defineEmits(['openProtocol', 'imported'])
function openProtocol(event) {
  const next = event.target.value
  // 目标页可能已经在另一栏显示。原页仍可操作，选择框必须继续对应原表格。
  event.target.value = props.protocol
  emit('openProtocol', next)
}
async function importCommands() {
  try {
    const before = (await commandStorage.getPresetCommands()).length
    const result = await changeBook({ action: 'import' })
    // 一个 ZIP 可能同时包含多个协议，成功后通知所有已打开的编辑器刷新。
    emit('imported')
    notify.success('已新增 ' + (result.commands.length - before) + ' 条命令')
  } catch {
    /* 存储层统一显示错误 */
  }
}
</script>
<template>
  <div class="commands">
    <div class="tools">
      <select :value="protocol" aria-label="命令协议" @change="openProtocol">
        <option v-for="(name, key) in commandProtocols" :key="key" :value="key">
          {{ name }}
        </option>
      </select>
      <button class="scx-button" @click="importCommands">导入命令 ZIP</button>
    </div>
    <CommandEditor :connection-type="protocol" :is-active="active" :revision="revision" />
  </div>
</template>
<style scoped>
.commands {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  container: command-pane / inline-size;
  overflow: auto;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-bottom: 1px solid var(--cmdeditor-sidebar-border);
}
.tools select {
  min-width: 92px;
  cursor: pointer;
}
.command-editor {
  flex: 1;
  min-height: 0;
}
@container command-pane (max-width: 600px) {
  .command-editor {
    min-height: 280px;
  }
}
</style>
