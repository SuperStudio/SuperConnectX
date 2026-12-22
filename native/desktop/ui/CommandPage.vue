<script setup>
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { provide, ref } from 'vue'
import { ElInputNumber, ElTable, ElTableColumn } from 'element-plus'
import { Rank } from '@element-plus/icons-vue'
import { getCurrentInstance } from 'vue'
import CommandEditor from '@renderer/features/commands/CommandEditor.vue'
import { changeBook, commandStorage } from './commands'
provide('scxCommandStorage', commandStorage)
// 延迟到首次打开命令页才加载表格和编辑控件。
const app = getCurrentInstance().appContext.app
if (!app.component('ElTable')) {
  for (const component of [ElInputNumber, ElTable, ElTableColumn]) app.use(component)
  app.component('Rank', Rank)
}
const props = defineProps({ initial: String, active: Boolean })
const protocol = ref(props.initial || 'com'),
  revision = ref(0)
async function importCommands() {
  try {
    const before = (await commandStorage.getPresetCommands()).length
    const result = await changeBook({ action: 'import' })
    revision.value++
    notify.success('已新增 ' + (result.commands.length - before) + ' 条命令')
  } catch {
    /* 存储层统一显示错误 */
  }
}
</script>
<template>
  <div class="commands">
    <div class="tools">
      <select v-model="protocol" aria-label="命令协议">
        <option
          v-for="(name, key) in {
            com: '串口',
            ssh: 'SSH',
            tcp: 'TCP',
            udp: 'UDP',
            telnet: 'Telnet',
            loop: '回环'
          }"
          :key="key"
          :value="key"
        >
          {{ name }}
        </option>
      </select>
      <button class="scx-button" @click="importCommands">导入命令 ZIP</button>
    </div>
    <CommandEditor :key="protocol + revision" :connection-type="protocol" :is-active="active" />
  </div>
</template>
<style scoped>
.commands {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.tools {
  display: flex;
  gap: 12px;
  padding: 10px;
}
.command-editor {
  flex: 1;
  min-height: 0;
}
</style>
