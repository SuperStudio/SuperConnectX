<script setup>
import { onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
const rows = ref([]),
  busy = ref(false),
  error = ref(''),
  ports = ref({ PortName: '', other: '' })
const switches = {
  EmuBR: '模拟波特率',
  EmuOverrun: '模拟溢出',
  PlugInMode: '插拔模式',
  ExclusiveMode: '独占',
  HiddenMode: '隐藏'
}
async function request(action, params = {}) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (action === 'setup')
      await ElMessageBox.confirm(
        '启动随包的 com0com 安装程序？Windows 将请求管理员权限，安装后可能需要重启。',
        '安装虚拟串口驱动'
      )
    if (action === 'remove') {
      const names = rows.value
        .filter((r) => r.pair === params.pair)
        .map((r) => r.previous)
        .join(' ↔ ')
      params = {
        ...params,
        peer: rows.value.find((r) => r.pair === params.pair && r.id !== params.id)?.previous
      }
      await ElMessageBox.confirm('删除虚拟串口对 ' + names + '？', '删除端口对', {
        type: 'warning'
      })
    }
    const result = await window.__TAURI__.core.invoke('virtual_ports', { action, params })
    rows.value = result.map((row) => ({ ...row, previous: row.PortName }))
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') error.value = String(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => request('list'))
</script>
<template>
  <article>
    <h2>虚拟串口</h2>
    <p>需要安装 Windows com0com 驱动。修改前请断开相关连接，每次操作后会重新读取全部端口。</p>
    <button type="button" class="scx-button" :disabled="busy" @click="request('setup')">
      {{ $t('desktop.install') }}
    </button>
    <form @submit.prevent="request('install', ports)">
      <input v-model.trim="ports.PortName" placeholder="COM7" required aria-label="端口 A" /> ↔
      <input v-model.trim="ports.other" placeholder="COM8" required aria-label="端口 B" />
      <button class="scx-button primary" :disabled="busy">{{ $t('desktop.pair') }}</button>
      <button class="scx-button" type="button" :disabled="busy" @click="request('list')">
        {{ $t('desktop.refresh') }}
      </button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <form v-for="row in rows" :key="row.id" @submit.prevent="request('change', row)">
      <strong>{{ row.id }}</strong>
      <input v-model.trim="row.PortName" required aria-label="端口名" />
      <label v-for="(title, key) in switches" :key="key"
        ><input v-model="row[key]" type="checkbox" />{{ title }}</label
      >
      <label>附加总超时 (ms)<input v-model.number="row.AddRTTO" type="number" min="0" /></label>
      <label>附加间隔 (ms)<input v-model.number="row.AddRITO" type="number" min="0" /></label>
      <label
        >误码概率<input
          v-model.number="row.EmuNoise"
          type="number"
          min="0"
          max="0.99999999"
          step="any"
      /></label>
      <button class="scx-button" :disabled="busy">{{ $t('desktop.saveProfile') }}</button>
      <button type="button" class="scx-button" :disabled="busy" @click="request('remove', row)">
        删除端口对
      </button>
    </form>
  </article>
</template>
<style scoped>
form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 16px 0;
  padding: 12px;
  border: 1px solid var(--border-input);
}
input:not([type='checkbox']) {
  width: 105px;
}
</style>
