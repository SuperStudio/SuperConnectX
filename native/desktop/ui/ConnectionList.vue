<script setup>
import { serialFor, restoreSerial, lookup, canonical } from './serialPreferences'
import { portTab, stateText } from './connectionState'
import { preferences, saveBaudRates } from './settings'
import { computed, ref, watch, onBeforeUnmount, nextTick } from 'vue'
import { portsMonitor, portLabel } from './serialPorts'
import { filterSerialPortsByType, serialPortTypes } from '../../../apps/superconnectx/src/shared/SerialPortType'
const portChanges = computed(() => filterSerialPortsByType(
  portsMonitor.changes.value, preferences.value.visiblePortTypes ?? serialPortTypes
))
import SidebarResizeHandle from '@superx/foundation/shell/SidebarResizeHandle.vue'
import { useSidebarResize } from '@superx/foundation/shell/useSidebarResize'
import SerialRemarkDialog from '@renderer/features/connections/SerialRemarkDialog.vue'
import ConnectionSidebar from '@renderer/features/connections/ConnectionSidebar.vue'
import { useConnectionSidebar } from '@renderer/features/connections/useConnectionSidebar'
import { changeProfiles, profiles } from './profileStore'
const props = defineProps({ tabs: Array, defaultHistory: Number, storageReady: Boolean })
const dialog = ref(null)
let component
const dialogReady = ref(false)
// 首次打开才加载协议表单，不占用首屏资源。
async function edit(profile) {
  if (!component)
    component = (await import('@renderer/features/connections/ConnectionDialog.vue')).default
  dialogReady.value = true
  await nextTick()
  if (profile)
    dialog.value.openEdit(
      profile.endpoint.kind === 'serial'
        ? {
            ...profile,
            endpoint: {
              ...profile.endpoint,
              name: canonical(profile.endpoint.name, serialPorts.value)
            }
          }
        : profile
    )
  else dialog.value.open()
}
async function save({ original, profile }) {
  try {
    await changeProfiles(original ? 'edit' : 'add', { original, profile })
    dialog.value.closeOnSuccess()
    if (original) emit('rename', original, profile.label)
  } catch (e) {
    dialog.value.onSaveError(String(e))
  }
}
const emit = defineEmits(['rename', 'open', 'disconnect', 'error', 'tool'])
let stopMonitor
const pendingDelete = ref(null)
let desktop = false
const remarks = ref({}),
  remarkVisible = ref(false),
  remark = ref(''),
  remarkPath = ref('')
function editRemark({ port }) {
  remarkPath.value = port.path
  remark.value = remarks.value[port.path] || ''
  remarkVisible.value = true
}
function saveRemark() {
  try {
    const next = { ...remarks.value, [remarkPath.value]: remark.value.trim() }
    if (desktop) localStorage.setItem('scx.portRemarks', JSON.stringify(next))
    remarks.value = next
    remarkVisible.value = false
  } catch (e) {
    emit('error', String(e))
  }
}
// 注入本端存储和串口枚举，搜索、排序、分组、设备类型识别沿用生产组件。
const sidebar = useConnectionSidebar({
  storage: {
    getConnections: async () => {
      await changeProfiles('list')
      return connections.value
    },
    getAppSettings: async () =>
      desktop ? JSON.parse(localStorage.getItem('scx.sidebar') || '{}') : {},
    saveAppSettings: async (state) => {
      if (desktop) localStorage.setItem('scx.sidebar', JSON.stringify(state))
    },
    getSettings: async () => preferences.value
  },
  listSerialPorts: portsMonitor.refresh
})
const {
  connections,
  sidebarWidth,
  serialPorts,
  filteredSerialPorts,
  connectionGroups,
  hiddenConnectionCount,
  connectionGroupExpanded,
  connectionSortBy,
  connectionSortDir,
  serialPortExpanded,
  showConnectionList,
  showPortType,
  handleSearch
} = sidebar
watch(preferences, sidebar.applySettings, { immediate: true })
const { isResizing, startResize, stopResize } = useSidebarResize({
  width: sidebarWidth,
  visible: showConnectionList
})
onBeforeUnmount(() => {
  stopMonitor?.()
  stopResize()
})
watch(portsMonitor.devices, sidebar.handleSerialPortsChanged, { immediate: true })
watch(
  profiles,
  (items) => {
    connections.value = items.map((p) => ({
      id: p.label,
      name: p.label,
      connectionType: p.endpoint.kind,
      host: p.endpoint.host || p.endpoint.name || '本机回环',
      port: p.endpoint.port || p.endpoint.baud,
      ftpMode: p.endpoint.ftpMode,
      username: p.endpoint.user,
      profile: p
    }))
    for (const item of connections.value)
      connectionGroupExpanded.value[item.connectionType] ??= true
  },
  { immediate: true }
)
function command(name) {
  if (name.startsWith('__toggleGroup__')) {
    const group = name.slice('__toggleGroup__'.length)
    connectionGroupExpanded.value[group] = !connectionGroupExpanded.value[group]
  } else if (name === 'import')
    changeProfiles('import')
      .then((r) => emit('error', `导入 ${r.added} 项，跳过 ${r.skipped} 项`))
      .catch((e) => emit('error', String(e)))
  else emit('tool', name)
}
function openPort(port) {
  emit('open', { label: '', endpoint: serialFor(port.path) })
}
function portStatus(path) {
  const tab = portTab(props.tabs, path, serialPorts.value)
  const phase = tab?.phase ?? 'disconnected'
  return { phase, text: stateText[phase], busy: !!tab?.busy || !!tab?.openingPath }
}
function connected(path) {
  return portStatus(path).phase === 'connected'
}
async function remove() {
  const label = pendingDelete.value
  pendingDelete.value = null
  try {
    await changeProfiles('delete', { label })
  } catch (e) {
    emit('error', String(e))
  }
}
async function refresh() {
  try {
    await portsMonitor.refresh()
  } catch (e) {
    emit('error', String(e))
  }
}
async function restore(legacy = {}) {
  await restoreSerial(legacy.ports, legacy.display)
  if (legacy.sidebar && !localStorage.getItem('scx.sidebar'))
    localStorage.setItem('scx.sidebar', JSON.stringify({ sidebar: legacy.sidebar }))
  desktop = true
  stopMonitor?.()
  stopMonitor = portsMonitor.start(document, (e) => emit('error', e))
  try {
    const previous = Object.fromEntries(
      Object.entries(legacy.ports || {})
        .filter(([, v]) => v?.remark)
        .map(([k, v]) => [k, v.remark])
    )
    remarks.value = { ...previous, ...JSON.parse(localStorage.getItem('scx.portRemarks') || '{}') }
    for (const path of Object.keys(remarks.value)) {
      if (path.startsWith('/dev/tty.')) {
        const key = path.replace('/dev/tty.', '/dev/cu.')
        remarks.value[key] ??= lookup(remarks.value, key)
      }
    }
  } catch {
    emit('error', '串口备注读取失败')
  }
  await sidebar.loadSidebarState()
  try {
    await changeProfiles('list')
  } catch (e) {
    emit('error', String(e))
  }
}
// 只保存端口路径或已保存配置的名称。每次从过滤后的可用设备中解析，不能绕过类型/搜索过滤。
const frequentKey = 'scx.frequent.v1'
const recentKeys = ref([]), favoriteKeys = ref([]), pinnedKeys = ref([])
const devices = computed(() => [
  ...filteredSerialPorts.value.map(port => ({ key:'port:'+port.path, label:portLabel(port.path), port })),
  ...Object.values(connectionGroups.value).flat().map(c=>({key:'profile:'+c.name,label:c.name,profile:c.profile}))
])
const frequent = computed(() => {
  const byKey = new Map(devices.value.map(t=>[t.key,t]))
  return [...new Set([...pinnedKeys.value,...favoriteKeys.value,...recentKeys.value])].map(k=>byKey.get(k)).filter(Boolean)
})
watch(() => props.storageReady, ready => {
  if (!ready) return
  try {
    const [recent,stars,pins] = JSON.parse(localStorage.getItem(frequentKey) || '[[],[],[]]')
    if ([recent,stars,pins].every(list=>Array.isArray(list) && list.every(v=>typeof v==='string'))) {
      recentKeys.value = recent.slice(0,8)
      favoriteKeys.value = stars
      pinnedKeys.value = pins
    }
  } catch { emit('error','无法读取常用设备') }
})
function saveFrequent() {
  if (!props.storageReady) return
  try { localStorage.setItem(frequentKey,JSON.stringify([recentKeys.value,favoriteKeys.value,pinnedKeys.value])) }
  catch { emit('error','常用设备未保存') }
}
function recent(label, path) {
  const key = profiles.value.some(p=>p.label===label) ? 'profile:'+label : path ? 'port:'+path : ''
  if (!key) return
  recentKeys.value = [key,...recentKeys.value.filter(k=>k!==key)].slice(0,8)
  saveFrequent()
}
function toggleKey(keys,key) {
  if (keys.includes(key)) keys.splice(keys.indexOf(key),1)
  else if (key) keys.unshift(key)
  saveFrequent()
}
defineExpose({
  recent,
  remarks,
  visiblePorts: computed(() => filteredSerialPorts.value.length),
  editRemark,
  command,
  edit,
  restore,
  toggle: sidebar.toggleConnectionList,
  showBottomPanel: sidebar.showBottomPanel,
  toggleBottom: sidebar.toggleBottomPanel,
  showConnectionList,
  refresh,
  showPortType
})
</script>
<template>
  <ConnectionSidebar
    v-model:serial-port-expanded="serialPortExpanded"
    v-model:connection-sort-by="connectionSortBy"
    v-model:connection-sort-dir="connectionSortDir"
    :show-connection-list="showConnectionList"
    :sidebar-width="sidebarWidth"
    :serial-ports="serialPorts"
    :filtered-serial-ports="filteredSerialPorts"
    :show-port-type="showPortType"
    :show-serial-port-friendly-name="preferences.showSerialPortFriendlyName"
    :show-serial-port-details="preferences.showSerialPortDetails"
    :connection-groups="connectionGroups"
    :hidden-connection-count="hiddenConnectionCount"
    :connection-group-expanded="connectionGroupExpanded"
    :serial-remarks="remarks"
    :connections="connections"
    :is-serial-port-connected="connected"
    :serial-status="portStatus"
    :port-label="portLabel"
    :menu-items="[
      { id: 'checkUpdate', label: '检查更新' },
      { id: 'shortcuts', label: '快捷键' },
      { id: 'about', label: '关于' },
      { id: 'settings', label: '设置' },
      { id: 'commands', label: '预设命令' },
      { id: 'import', label: '导入连接配置' }
    ]"
    @serial-port-context-menu="editRemark"
    @open-create-dialog="edit()"
    @search="handleSearch"
    @load-serial-ports="refresh"
    @connect-to-serial-port="openPort"
    @disconnect-serial-port="emit('disconnect', $event)"
    @connect-to-server="emit('open', $event.profile)"
    @edit-create-dialog="edit($event.profile)"
    @delete-connection="pendingDelete = $event.name"
    @sidebar-menu-command="command"
  >
    <template #portChanges>
      <details v-if="devices.length" class="frequent">
        <summary>常用与最近 {{ frequent.length || '' }}</summary>
        <select aria-label="收藏设备" @change="toggleKey(favoriteKeys,$event.target.value);$event.target.value=''">
          <option value="">＋ 收藏设备…</option>
          <option v-for="t in devices.filter(t=>!favoriteKeys.includes(t.key))" :key="t.key" :value="t.key">{{ t.label }}</option>
        </select>
        <div v-for="t in frequent" :key="t.key">
          <button :title="t.label" @click="t.port ? openPort(t.port) : emit('open',t.profile)">{{ t.label }}</button>
          <button :aria-label="favoriteKeys.includes(t.key)?'取消收藏':'收藏'" @click="toggleKey(favoriteKeys,t.key)">{{ favoriteKeys.includes(t.key)?'★':'☆' }}</button>
          <button :title="pinnedKeys.includes(t.key)?'取消置顶':'置顶'" @click="toggleKey(pinnedKeys,t.key)">{{ pinnedKeys.includes(t.key)?'↓':'↑' }}</button>
        </div>
      </details>
      <div v-if="portChanges.length" class="port-changes" role="status">
        <div v-for="port in portChanges" :key="port.path" :class="{ added: port.added }" :title="port.path">
          {{ port.added ? '＋ 已插入' : '− 已拔出' }} {{ portLabel(port.path) }}
        </div>
      </div>
    </template>
  </ConnectionSidebar>
  <component
    :is="component"
    v-if="dialogReady"
    ref="dialog"
    :ports="serialPorts"
    :serial-for="serialFor"
    :save-rates="saveBaudRates"
    :rates="preferences.supportedBaudRates"
    :port-label="portLabel"
    :show-friendly-name="preferences.showSerialPortFriendlyName"
    :visible-port-types="preferences.visiblePortTypes"
    :default-history="defaultHistory"
    @submit="save"
    @refresh="refresh"
  />
  <SidebarResizeHandle
    v-if="showConnectionList"
    :resizing="isResizing"
    @resize-start="startResize"
  />
  <SerialRemarkDialog
    v-if="remarkVisible"
    v-model:visible="remarkVisible"
    v-model:remark="remark"
    :com-name="remarkPath"
    @save="saveRemark"
  />
  <el-dialog
    :model-value="!!pendingDelete"
    title="删除连接配置"
    width="min(390px,94vw)"
    append-to-body
    @close="pendingDelete = null"
  >
    <p>删除配置「{{ pendingDelete }}」？</p>
    <template #footer>
      <el-button @click="pendingDelete = null">取消</el-button>
      <el-button type="danger" @click="remove">确认删除</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.frequent { padding:5px 11px; font-size:12px; color:var(--text-primary); }
.frequent summary { cursor:pointer; padding:3px 0; }
.frequent select { width:100%; font:inherit; background:var(--bg-secondary); color:inherit; border:1px solid var(--border-primary); }
.frequent div { display:flex; }
.frequent button { background:transparent; border:none; font:inherit; color:inherit; cursor:pointer; padding:4px; }
.frequent button:first-child { flex:1; text-align:left; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.frequent button:hover { background:var(--bg-hover); }
.port-changes {
  margin: 4px 8px;
  border-radius: 4px;
  padding: 5px 8px;
  background: var(--bg-secondary);
  font-size: 12px;
  max-height: 72px;
  overflow: auto;
  overflow-wrap: anywhere;
  color: var(--el-color-warning);
}
.port-changes .added {
  color: var(--el-color-success);
}
</style>
