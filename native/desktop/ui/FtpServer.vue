<script setup>
import { onMounted, onBeforeUnmount, reactive, ref } from 'vue'
const options = reactive({
  bind: '127.0.0.1',
  port: 2121,
  passiveHost: '',
  anonymous: false,
  user: '',
  password: ''
})
const message = ref(''),
  target = ref('broadcast')
const service = ref({}),
  busy = ref(false),
  error = ref('')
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
    if (action === 'start') options.password = ''
  } catch (e) {
    error.value = String(e)
  } finally {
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
      FTP 明文传输。请只在可信网络中共享专用目录，登录用户可读写和删除其中的文件。被动端口为
      50000–50100。
    </p>
    <p>
      共享目录　{{ service.root || '未选择' }}
      <button class="scx-button" :disabled="busy || !!service.address" @click="request('pick')">
        选择目录
      </button>
    </p>
    <form v-if="!service.address" @submit.prevent="request('start')">
      <fieldset :disabled="busy">
        <label>监听 IPv4<input v-model.trim="options.bind" required /></label>
        <label
          >端口<input v-model.number="options.port" required type="number" min="1" max="65535"
        /></label>
        <label>被动 IPv4<input v-model.trim="options.passiveHost" placeholder="自动" /></label>
        <label><input v-model="options.anonymous" type="checkbox" />匿名访问（仅本机）</label>
        <template v-if="!options.anonymous">
          <label>用户名<input v-model="options.user" required autocomplete="off" /></label>
          <label
            >密码<input
              v-model="options.password"
              type="password"
              required
              autocomplete="new-password"
          /></label>
        </template>
      </fieldset>
      <button class="scx-button primary" :disabled="busy || !service.root">启动服务</button>
    </form>
    <template v-else>
      <p>
        正在监听 {{ service.address }}　累计登录 {{ service.logins }} 次。关闭标签后服务仍会运行。
      </p>
      <button class="scx-button" :disabled="busy" @click="request('stop')">停止服务</button>
      <h3>在线客户端（{{ service.online?.length }}）</h3>
      <form @submit.prevent="request('send')">
        <select v-model="target" aria-label="目标客户端">
          <option value="broadcast">全部在线客户端</option>
          <option v-for="id in service.online" :key="id" :value="id">{{ id }}</option>
        </select>
        <input
          v-model="message"
          required
          maxlength="510"
          aria-label="控制消息"
          placeholder="单行 FTP 响应，例如 200 OK"
        />
        <button class="scx-button" :disabled="busy || !service.online?.length">发送</button>
      </form>
      <p>主动发送响应可能打断客户端正在执行的命令。以下仅保留最近 100 条事件。</p>
      <ol>
        <li v-for="(event, i) in service.events?.slice().reverse()" :key="i">{{ event }}</li>
      </ol>
    </template>
    <button class="scx-button" :disabled="busy" @click="request('status')">刷新状态</button>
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
