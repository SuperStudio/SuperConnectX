<script setup>
import { ref, computed } from 'vue'
const { invoke } = window.__TAURI__.core
const host = ref('127.0.0.1'),
  port = ref(21),
  user = ref(''),
  password = ref('')
const listing = ref(null),
  busy = ref(false),
  status = ref(''),
  error = ref('')
async function request(action, name) {
  if (busy.value) return
  busy.value = true
  error.value = status.value = ''
  try {
    const request = { action, name }
    if (action === 'connect') {
      Object.assign(request, {
        host: host.value,
        port: port.value,
        user: user.value,
        password: password.value
      })
      password.value = ''
    }
    const result = await invoke('ftp_request', { request })
    if (action === 'disconnect') listing.value = null
    else if (action !== 'download') listing.value = result
    status.value = result.message
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
// 覆盖实际数据连接、拒绝同名上传、失败下载清理及正常退出。
async function smoke() {
  port.value = (await invoke('smoke_ports')).ftp
  user.value = 'lab'
  password.value = 'fixture'
  await request('connect')
  if (!listing.value?.entries.some((e) => e.name === 'sample.bin'))
    throw Error(error.value || '目录读取失败')
  try {
    const { checkActionStyles } = await import('./replay')
    checkActionStyles('.ftp-actions .primary', '.ftp-actions button:first-of-type')
    await request('cd', 'logs')
    if (listing.value.path !== '/logs') return false
    await request('cd', '..')
    if (listing.value.path !== '/') return false
    await request('download', 'sample.bin')
    if (error.value) throw Error(error.value)
    await request('upload')
    if (error.value) throw Error(error.value)
    await request('upload')
    if (!error.value.includes('同名')) return false
    await request('download', 'broken.bin')
    return !!error.value
  } finally {
    await request('disconnect')
  }
}
defineExpose({ smoke, locked: computed(() => busy.value || !!listing.value) })
</script>
<template>
  <article>
    <h2>FTP 文件传输</h2>
    <p>被动模式 · FTP 明文传输凭据和文件，请仅在可信网络使用。</p>
    <form v-if="!listing" @submit.prevent="request('connect')">
      <input v-model.trim="host" required aria-label="主机" placeholder="主机或 IP" />
      <input v-model.number="port" required type="number" min="1" max="65535" aria-label="端口" />
      <input v-model="user" required placeholder="用户名" aria-label="用户名" />
      <input
        v-model="password"
        autocomplete="off"
        type="password"
        aria-label="密码"
        placeholder="密码"
      />
      <button class="scx-button primary" :disabled="busy">连接</button>
    </form>
    <form v-else class="ftp-actions" @submit.prevent>
      <strong>{{ listing.path }}</strong>
      <button class="scx-button" :disabled="busy" @click="request('cd', '..')">上级目录</button>
      <button class="scx-button" :disabled="busy" @click="request('list')">刷新</button>
      <button class="scx-button push primary" :disabled="busy" @click="request('upload')">
        选择文件并上传
      </button>
      <button class="scx-button danger" :disabled="busy" @click="request('disconnect')">
        断开
      </button>
    </form>
    <p role="status">{{ busy ? '处理中…' : status }}</p>
    <div v-if="error" role="alert">{{ error }}</div>
  </article>
  <div v-if="listing" class="results">
    <table>
      <thead>
        <tr>
          <th>名称</th>
          <th>大小</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry in listing.entries" :key="entry.name">
          <td>{{ entry.name }}</td>
          <td>{{ entry.dir ? '目录' : entry.size + ' B' }}</td>
          <td>
            <button
              class="scx-button"
              :disabled="busy"
              @click="request(entry.dir ? 'cd' : 'download', entry.name)"
            >
              {{ entry.dir ? '打开' : '下载' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
<style scoped>
input[type='number'] {
  flex: 0 0 96px;
}
strong {
  max-width: 36%;
  overflow-wrap: anywhere;
}
td:first-child {
  text-align: left;
  color: inherit;
}
</style>
