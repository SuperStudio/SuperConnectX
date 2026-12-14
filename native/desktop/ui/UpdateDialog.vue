<script setup>
import { computed, ref } from 'vue'
const props = defineProps({ desktop: Object })
const visible = defineModel({ type: Boolean })
const { invoke, Channel } = window.__TAURI__.core
const state = ref('checking'),
  info = ref(null),
  error = ref(''),
  progress = ref(null)
const working = computed(() => ['downloading', 'installing'].includes(state.value))
let serial = 0
// 每次操作绑定请求号，关闭窗口或取消下载后，迟到的结果不能覆盖当前界面。
async function open(cached) {
  if (working.value) return
  visible.value = true
  const token = ++serial
  error.value = ''
  info.value = null
  state.value = 'checking'
  try {
    const result = cached ?? (await props.desktop.check())
    if (token !== serial) return
    info.value = result
    state.value = result.version === props.desktop.version ? 'current' : 'available'
  } catch (e) {
    if (token !== serial) return
    state.value = 'failed'
    error.value = String(e)
  }
}
async function download() {
  if (working.value || !info.value?.inApp) return
  const token = ++serial
  state.value = 'downloading'
  progress.value = null
  error.value = ''
  const channel = new Channel()
  channel.onmessage = (value) => {
    if (serial === token) progress.value = value
  }
  try {
    await invoke('download_upgrade', {
      version: info.value.version,
      releaseTag: info.value.releaseTag,
      progress: channel
    })
    if (serial === token) state.value = 'ready'
  } catch (e) {
    if (serial !== token) return
    error.value = String(e)
    state.value = 'available'
  }
}
async function install() {
  if (state.value !== 'ready') return
  state.value = 'installing'
  error.value = ''
  try {
    await invoke('install_upgrade', { version: info.value.version })
  } catch (e) {
    state.value = 'ready'
    error.value = String(e)
  }
}
async function cancel() {
  ++serial
  await invoke('cancel_upgrade')
  state.value = 'available'
  progress.value = null
}
async function close() {
  if (state.value === 'installing') return
  ++serial
  visible.value = false
  if (['downloading', 'ready'].includes(state.value)) await cancel()
}
function visit(link) {
  props.desktop
    .open(link, info.value?.version || props.desktop.version, info.value?.releaseTag)
    .catch((e) => (error.value = String(e)))
}
defineExpose({ open })
</script>
<template>
  <el-dialog
    v-model="visible"
    title="检查更新"
    width="min(500px,94vw)"
    class="desktop-update"
    :close-on-click-modal="false"
    :show-close="state !== 'installing'"
    :close-on-press-escape="state !== 'installing'"
    @close="close"
  >
    <div class="update-content">
      <strong v-if="state === 'checking'">正在检查更新…</strong>
      <strong v-else-if="state === 'failed'">检查失败</strong>
      <strong v-else-if="state === 'current'"
        >{{ info.notice || '已是最新版本' }}　{{ desktop.version }}</strong
      >
      <strong v-else>{{ desktop.version }} → {{ info?.version }}</strong>
      <p v-if="info">
        {{ info.repository }} · {{ info.inApp ? '已启用签名验证' : '当前构建仅支持手动安装' }}
      </p>
      <p v-if="state === 'ready'">更新包已验证。请先断开连接并保存工作，再安装并重启。</p>
      <p v-if="state === 'installing'">正在安装，请勿关闭应用…</p>
      <div v-if="state === 'downloading'">
        <progress max="100" :value="progress?.percent" />
        {{ progress ? progress.percent + '%' : '正在读取升级清单…' }}
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <div v-if="info?.releaseNotes" class="release-notes-content">{{ info.releaseNotes }}</div>
    </div>
    <template #footer>
      <el-button v-if="state === 'downloading'" @click="cancel">取消下载</el-button>
      <template v-else-if="state !== 'installing'">
        <el-button v-if="state === 'failed' || info?.notice" @click="visit('releases')"
          >发布页</el-button
        >
        <el-button v-if="state === 'available'" @click="visit('download')">浏览器下载</el-button>
        <el-button @click="visible = false">{{
          state === 'ready' ? '暂不安装' : '关闭'
        }}</el-button>
        <el-button v-if="state === 'failed'" type="primary" @click="open()">重试</el-button>
        <el-button
          v-if="state === 'available' && info?.inApp"
          type="primary"
          class="fetch-upgrade"
          @click="download"
          >下载更新</el-button
        >
        <el-button v-if="state === 'ready'" type="primary" class="install-upgrade" @click="install"
          >安装并重启</el-button
        >
      </template>
    </template>
  </el-dialog>
</template>
<style scoped>
.update-content {
  overflow-wrap: anywhere;
}
.release-notes-content {
  white-space: pre-wrap;
  max-height: min(38vh, 300px);
  overflow: auto;
  padding: 10px;
  background: var(--bg-input);
  border-radius: 6px;
}
progress {
  width: 75%;
  margin-right: 12px;
  accent-color: var(--action-focus);
}
</style>
