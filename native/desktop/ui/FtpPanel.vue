<script setup>
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import CredentialChoice from './CredentialChoice.vue'
const credential = ref('once')
import { ref, computed, watch } from 'vue'
const { invoke } = window.__TAURI__.core
const host = ref('127.0.0.1'),
  port = ref(21),
  user = ref(''),
  password = ref('')
const listing = ref(null),
  busy = ref(false),
  status = ref(''),
  error = ref('')
const props = defineProps({ profile: Object })
const emit = defineEmits(['consumed'])
watch(
  () => props.profile,
  (p) => {
    if (p?.ftpMode !== 'client') return
    emit('consumed')
    if (busy.value || listing.value) {
      error.value = '请先断开当前 FTP 连接'
      return
    }
    credential.value = 'once'
    host.value = p.host
    port.value = p.port
    user.value = p.user
    password.value = error.value = status.value = ''
  },
  { immediate: true }
)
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
        credential: credential.value,
        password: password.value
      })
      credential.value = 'once'
      password.value = ''
    }
    const result = await invoke('ftp_request', { request })
    if (action === 'disconnect') listing.value = null
    else if (action !== 'download') listing.value = result
    status.value = result.message
    if (action === 'upload' || action === 'download') void notify.event('transfer', result.message)
    if (action === 'connect' || action === 'disconnect')
      void notify.event(action === 'connect' ? 'connected' : 'manualDisconnect', 'FTP ' + host.value)
  } catch (e) {
    error.value = String(e)
    if (error.value === '已取消选择') {
      error.value = ''
      return
    }
    if (action === 'upload' || action === 'download') void notify.event('transferFailed', error.value)
    if (action === 'connect') void notify.event('connectFailed', error.value)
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
    <h2>{{ $t('desktop.ftpTransfer') }}</h2>
    <p>{{ $t('desktop.warning') }}</p>
    <form v-if="!listing" @submit.prevent="request('connect')">
      <input
        v-model.trim="host"
        required
        :aria-label="$t('desktop.host')"
        :placeholder="$t('desktop.address')"
      />
      <input
        v-model.number="port"
        required
        type="number"
        min="1"
        max="65535"
        :aria-label="$t('desktop.port')"
      />
      <input
        v-model="user"
        required
        :placeholder="$t('desktop.user')"
        :aria-label="$t('desktop.user')"
      />
      <CredentialChoice v-model="credential" :disabled="busy" @update:model-value="password = ''" />
      <input
        v-if="credential === 'once' || credential === 'save'"
        v-model="password"
        autocomplete="off"
        type="password"
        :aria-label="$t('desktop.password')"
        :placeholder="$t('desktop.password')"
      />
      <button class="scx-button primary" :disabled="busy">{{ $t('desktop.connect') }}</button>
    </form>
    <form v-else class="ftp-actions" @submit.prevent>
      <strong>{{ listing.path }}</strong>
      <button class="scx-button" :disabled="busy" @click="request('cd', '..')">
        {{ $t('desktop.up') }}
      </button>
      <button class="scx-button" :disabled="busy" @click="request('list')">
        {{ $t('desktop.refresh') }}
      </button>
      <button class="scx-button push primary" :disabled="busy" @click="request('upload')">
        {{ $t('desktop.upload') }}
      </button>
      <button class="scx-button danger" :disabled="busy" @click="request('disconnect')">
        {{ $t('desktop.disconnect') }}
      </button>
    </form>
    <p role="status">{{ busy ? $t('desktop.working') : status }}</p>
    <div v-if="error" role="alert">{{ error }}</div>
  </article>
  <div v-if="listing" class="results">
    <table>
      <thead>
        <tr>
          <th>{{ $t('desktop.name') }}</th>
          <th>{{ $t('desktop.size') }}</th>
          <th>{{ $t('desktop.actions') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry in listing.entries" :key="entry.name">
          <td>{{ entry.name }}</td>
          <td>{{ entry.dir ? $t('desktop.folder') : entry.size + ' B' }}</td>
          <td>
            <button
              class="scx-button"
              :disabled="busy"
              @click="request(entry.dir ? 'cd' : 'download', entry.name)"
            >
              {{ entry.dir ? $t('desktop.enter') : $t('desktop.download') }}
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
