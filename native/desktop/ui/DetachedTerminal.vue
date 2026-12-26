<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue'
const props = defineProps({ id: { type: Number, required: true } })
const { invoke } = window.__TAURI__.core
const connected = ref(false),
  follow = ref(true),
  sending = ref(false),
  clipped = ref(false)
const view = ref(),
  body = ref(''),
  draft = ref(''),
  eol = ref('CRLF'),
  error = ref('')
let timer,
  disposed = false

async function read() {
  try {
    // 读取现有屏幕尾部，不重新打开端口，不消费主窗口的帧序列或滚动位置。
    const [rows, cut] = await invoke('session_tail', { id: props.id, maxLines: 500, maxBytes: 131072 })
    if (disposed) return
    clipped.value = cut
    const next = rows.join('\n')
    if (next !== body.value) {
      body.value = next
      await nextTick()
      if (follow.value && view.value) view.value.scrollTop = view.value.scrollHeight
    }
    if (!connected.value) {
      await invoke('lab_tool', { request: { action: 'terminalWindow', op: 'ready', id: props.id } })
      connected.value = true
    }
    if (!disposed) timer = setTimeout(read, 250)
  } catch (e) {
    connected.value = false
    error.value = '会话不可用，请从主窗口重新打开。' + String(e)
  }
}
function scroll() {
  const { scrollHeight, clientHeight, scrollTop } = view.value
  follow.value = scrollHeight - clientHeight - scrollTop < 5
}
function latest() {
  follow.value = true
  view.value.scrollTop = view.value.scrollHeight
}
async function send() {
  const text = draft.value
  if (!text || sending.value || !connected.value) return
  sending.value = true
  error.value = ''
  try {
    await invoke('session_send', {
      id: props.id,
      text: text + ({ CRLF: '\r\n', CR: '\r', LF: '\n' }[eol.value] || '')
    })
    if (draft.value === text) draft.value = ''
  } catch (e) {
    error.value = String(e)
  } finally {
    sending.value = false
  }
}
onMounted(read)
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
<template>
  <main class="detached">
    <header>
      <strong>终端 #{{ id }}</strong>
      <span>{{ connected ? '已连接' : '未连接' }}{{ clipped ? ' · 仅显示最近内容' : '' }}</span>
      <button :disabled="follow" @click="latest">{{ follow ? '自动滚动' : '回到最新' }}</button>
    </header>
    <pre ref="view" @scroll="scroll">{{ body }}</pre>
    <p v-if="error" role="alert">{{ error }}</p>
    <form @submit.prevent="send">
      <input
        v-model="draft"
        aria-label="文本命令"
        placeholder="输入文本，Enter 发送"
        :disabled="!connected"
      />
      <select v-model="eol" aria-label="行尾">
        <option>CRLF</option>
        <option>CR</option>
        <option>LF</option>
        <option>无</option>
      </select>
      <button class="primary" type="submit" :disabled="!connected || sending || !draft">
        发送
      </button>
    </form>
  </main>
</template>
<style scoped>
.detached {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 13px;
}
header,
form {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--bg-secondary);
  padding: 9px 12px;
}
header span {
  color: var(--text-secondary);
  font-size: 12px;
  flex: 1;
}
pre {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  font:
    13px/1.6 ui-monospace,
    Menlo,
    Consolas,
    monospace;
}
p {
  color: #df5462;
  padding: 6px 12px;
  overflow-wrap: anywhere;
}
input,
button,
select {
  color: inherit;
  border: 1px solid var(--border-primary);
  border-radius: 5px;
  background: var(--bg-primary);
  font: inherit;
  padding: 5px 9px;
}
input {
  flex: 1;
  min-width: 0;
}
.primary {
  background: var(--accent-blue, #247cce);
  color: white;
}
button:disabled {
  opacity: 0.6;
}
</style>
