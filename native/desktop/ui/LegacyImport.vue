<script setup>
import { ref } from 'vue'
import { changeProfiles } from './profileStore'
import { changeBook } from './commands'

const props = defineProps({ restoreTabs: Function, testing: Boolean })
const emit = defineEmits(['commands'])
const visible = defineModel({ type: Boolean })
const items = [
  { id: 'connections', title: '连接配置', hint: '保留已有同名配置，跳过不兼容的协议和参数。' },
  {
    id: 'commands',
    title: '预设命令',
    hint: '合并同协议的同名组。命令内容按明文保存，可能含敏感信息。'
  },
  { id: 'tabs', title: '上次的串口标签', hint: '追加尚未打开的串口，最多 32 路。保留当前会话。' }
]
const busy = ref('')
const results = ref({})
// 分项执行。每项单独报告，任意一项失败都允许重试，不影响另外两项。
async function migrate(id) {
  if (busy.value) return
  busy.value = id
  try {
    if (id === 'commands') {
      const before = await changeBook({ action: 'list' })
      const after = await changeBook({ action: 'local' })
      const groups = after.groups.length - before.groups.length
      const commands = after.commands.length - before.commands.length
      results.value[id] = '新增 ' + groups + ' 个组、' + commands + ' 条命令'
      if (groups || commands) emit('commands')
    } else {
      const { added, skipped } =
        id === 'connections' ? await changeProfiles('local') : await props.restoreTabs()
      results.value[id] = '新增 ' + added + ' 项，跳过 ' + skipped + ' 项'
    }
  } catch (e) {
    results.value[id] = '迁移失败，' + String(e)
  } finally {
    busy.value = ''
  }
}
</script>
<template>
  <el-dialog
    v-model="visible"
    title="从本机旧版迁移"
    width="min(510px, 94vw)"
    class="legacy-import"
    :show-close="!busy"
    :close-on-press-escape="!busy"
    :close-on-click-modal="false"
    :transition="testing ? { name: 'dialog-fade', css: false } : undefined"
  >
    <p>
      仅读取本机旧版数据，不改动原文件，不导入连接密码或私钥路径。迁移后不会自动连接或发送命令。
    </p>
    <div v-for="item in items" :key="item.id" class="source" :data-import="item.id">
      <div>
        <strong>{{ item.title }}</strong>
        <p>{{ item.hint }}</p>
        <span role="status">{{ results[item.id] }}</span>
      </div>
      <button
        type="button"
        class="scx-button"
        :aria-label="'迁移' + item.title"
        :disabled="!!busy"
        @click="migrate(item.id)"
      >
        {{ busy === item.id ? '迁移中…' : '迁移' }}
      </button>
    </div>
    <template #footer>
      <button type="button" class="scx-button primary" :disabled="!!busy" @click="visible = false">
        完成
      </button>
    </template>
  </el-dialog>
</template>
<style scoped>
.source {
  display: flex;
  gap: 16px;
  justify-content: space-between;
  align-items: center;
  border-top: 1px solid var(--border-primary);
  padding: 12px 0;
}
.source p {
  margin: 2px 0;
}
.source span {
  font-size: 12px;
  overflow-wrap: anywhere;
}
</style>
