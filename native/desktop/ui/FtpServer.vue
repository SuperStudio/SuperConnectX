<script setup>
import CredentialChoice from './CredentialChoice.vue'
import { onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
const options = reactive({
  credential: 'once',
  bind: '127.0.0.1',
  port: 2121,
  passiveHost: '',
  permissions: ['get', 'put', 'delete', 'rename'],
  anonymous: false,
  user: '',
  password: ''
})
const message = ref(''),
  target = ref('broadcast')
const service = ref({}),
  busy = ref(false),
  error = ref('')
const props = defineProps({ profile: Object })
const emit = defineEmits(['consumed'])
watch(
  () => props.profile,
  (p) => {
    if (p?.ftpMode !== 'server') return
    emit('consumed')
    if (busy.value || service.value.address) {
      error.value = '请先停止当前 FTP 服务'
      return
    }
    Object.assign(options, {
      credential: 'once',
      bind: p.host,
      port: p.port,
      user: p.user,
      password: '',
      anonymous: false,
      passiveHost: '',
      permissions: [...p.permissions]
    })
  },
  { immediate: true }
)
async function request(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    service.value = await window.__TAURI__.core.invoke('ftp_server', {
      action,
      message: action === 'send' ? message.value : null,
      target: action === 'send' ? target.value : null,
      options: action === 'start' ? options : null
    })
    if (action === 'send') message.value = ''
  } catch (e) {
    error.value = String(e)
  } finally {
    if (action === 'start') {
      options.password = ''
      options.credential = 'once'
    }
    busy.value = false
  }
}
onMounted(() => request('status'))
const poll = setInterval(() => {
  if (service.value.address && !error.value) request('status')
}, 2000)
onBeforeUnmount(() => clearInterval(poll))
</script>
<template>
  <article data-ftp-server>
    <h2>FTP 服务端</h2>
    <p>
      {{ $t('desktop.serverNote') }}
    </p>
    <p>
      {{ $t('desktop.share') }}　{{ service.root || $t('desktop.empty') }}
      <button class="scx-button" :disabled="busy || !!service.address" @click="request('pick')">
        {{ $t('desktop.choose') }}
      </button>
    </p>
    <form v-if="!service.address" @submit.prevent="request('start')">
      <fieldset :disabled="busy">
        <label>{{ $t('desktop.listen') }}<input v-model.trim="options.bind" required /></label>
        <label
          >{{ $t('desktop.port')
          }}<input v-model.number="options.port" required type="number" min="1" max="65535"
        /></label>
        <label
          v-for="(label, key) in {
            get: $t('desktop.download'),
            put: $t('desktop.write'),
            delete: $t('desktop.remove'),
            rename: $t('desktop.rename')
          }"
          :key="key"
          ><input v-model="options.permissions" type="checkbox" :value="key" />{{ label }}</label
        >
        <label
          >{{ $t('desktop.passive')
          }}<input v-model.trim="options.passiveHost" :placeholder="$t('desktop.auto')"
        /></label>
        <label
          ><input v-model="options.anonymous" type="checkbox" />{{ $t('desktop.anonymous') }}</label
        >
        <template v-if="!options.anonymous">
          <label
            >{{ $t('desktop.user') }}<input v-model="options.user" required autocomplete="off"
          /></label>
          <CredentialChoice
            v-model="options.credential"
            @update:model-value="options.password = ''"
          />
          <label v-if="['once', 'save'].includes(options.credential)"
            >{{ $t('desktop.password')
            }}<input
              v-model="options.password"
              type="password"
              required
              autocomplete="new-password"
          /></label>
        </template>
      </fieldset>
      <button class="scx-button primary" :disabled="busy || !service.root">
        {{ $t('desktop.start') }}
      </button>
    </form>
    <template v-else>
      <p>
        正在监听 {{ service.address }}　累计登录 {{ service.logins }} 次。关闭标签后服务仍会运行。
      </p>
      <button class="scx-button" :disabled="busy" @click="request('stop')">
        {{ $t('desktop.stop') }}
      </button>
      <h3>在线客户端（{{ service.online?.length }}）</h3>
      <form @submit.prevent="request('send')">
        <select v-model="target" aria-label="目标客户端">
          <option value="broadcast">{{ $t('desktop.broadcast') }}</option>
          <option v-for="id in service.online" :key="id" :value="id">{{ id }}</option>
        </select>
        <input
          v-model="message"
          required
          maxlength="510"
          aria-label="控制消息"
          placeholder="单行 FTP 响应，例如 200 OK"
        />
        <button class="scx-button" :disabled="busy || !service.online?.length">
          {{ $t('desktop.send') }}
        </button>
      </form>
      <p>{{ $t('desktop.response') }}</p>
      <ol>
        <li v-for="(event, i) in service.events?.slice().reverse()" :key="i">{{ event }}</li>
      </ol>
    </template>
    <button class="scx-button" :disabled="busy" @click="request('status')">
      {{ $t('desktop.status') }}
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
  </article>
</template>
<style scoped>
fieldset {
  display: grid;
  gap: 12px;
  border: 0;
  padding: 12px 0;
}
label {
  display: flex;
  align-items: center;
  gap: 12px;
}
label input:not([type='checkbox']) {
  width: 200px;
}
p {
  overflow-wrap: anywhere;
}
</style>
