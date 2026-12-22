<template>
  <SidebarLayout
    class="connection-list-wrapper"
    :visible="showConnectionList"
    :width="sidebarWidth"
  >
    <div class="connection-list">
      <!-- 固定区域：新建连接 + 搜索 -->
      <div class="connection-list-fixed">
        <el-button class="btn-primary" icon="Plus" @click="$emit('openCreateDialog')">
          {{ t('sidebar.newConnection') }}
        </el-button>
        <SearchInput @search="handleSearch" />
        <!-- 搜索下方工具栏：刷新、排序 -->
        <div class="connection-toolbar">
          <el-button
            class="sidebar-icon-btn"
            icon="Refresh"
            size="small"
            :title="t('common.refresh')"
            @click="$emit('loadSerialPorts')"
          />
          <div ref="sortControlRef" class="sort-control">
            <el-button
              class="sidebar-icon-btn"
              size="small"
              :title="t('sidebar.sort')"
              @click.stop="toggleSortMenu"
            >
              <el-icon><Sort /></el-icon>
            </el-button>
            <Teleport to="body">
              <div
                v-if="sortMenuVisible"
                class="context-menu sort-dropdown"
                :style="{ position: 'fixed', top: sortMenuPos.y + 'px', left: sortMenuPos.x + 'px', zIndex: 3000 }"
                @click.stop
                @contextmenu.stop.prevent
              >
                <div
                  v-for="opt in sortOptions"
                  :key="opt.value"
                  class="menu-item sort-option"
                  :class="{ 'is-active': connectionSortBy === opt.value }"
                  @click="setSortField(opt.value)"
                >
                  <span
                    class="sort-arrow"
                    :class="{ active: connectionSortBy === opt.value, 'is-asc': connectionSortBy === opt.value && connectionSortDir === 'asc', 'is-desc': connectionSortBy === opt.value && connectionSortDir === 'desc' }"
                  >{{ connectionSortBy === opt.value ? (connectionSortDir === 'asc' ? '↑' : '↓') : '↑' }}</span>
                  <span class="sort-label">{{ opt.label }}</span>
                </div>
              </div>
            </Teleport>
          </div>
        </div>
      </div>

      <!-- 可滚动区域：连接分组列表 -->
      <div class="connection-list-scroll">
        <div class="connection-groups">
          <!-- 串口分组（常驻显示：无串口时保留刷新入口和空态提示） -->
          <SerialPortGroup
            :serial-ports="serialPorts"
            :filtered-serial-ports="filteredSerialPorts"
            :serial-port-expanded="serialPortExpanded"
            :show-port-type="showPortType"
            :show-serial-port-friendly-name="showSerialPortFriendlyName"
            :show-serial-port-details="showSerialPortDetails"
            :serial-remarks="serialRemarks"
            :searching="searching"
            :is-serial-port-connected="isSerialPortConnected"
            :serial-status="serialStatus"
            @update:serial-port-expanded="$emit('update:serialPortExpanded', $event)"
            @connect-to-serial-port="$emit('connectToSerialPort', $event)"
            @disconnect-serial-port="$emit('disconnectSerialPort', $event)"
            @serial-port-context-menu="$emit('serialPortContextMenu', $event)"
            @sidebar-menu-command="$emit('sidebarMenuCommand', $event)"
          />

          <!-- 其他协议分组 -->
          <ConnectionGroup
            v-for="(conns, type) in connectionGroups"
            :key="type"
            :type="type"
            :connections="conns"
            :expanded="!!connectionGroupExpanded[type]"
            :port-label="portLabel"
            @toggle="toggleGroupExpanded"
            @connect-to-server="$emit('connectToServer', $event)"
            @edit-create-dialog="$emit('editCreateDialog', $event)"
            @delete-connection="$emit('deleteConnection', $event)"
          />
          <div
            v-if="Object.keys(connectionGroups).length === 0 && connections.length > (hiddenConnectionCount ?? 0)"
            class="no-ports-tip"
          >
            {{ t('sidebar.noConnections') }}
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <!-- 侧边栏底部工具栏：基础层 SidebarFooter（品牌 + 设置菜单，菜单项经 i18n 注入） -->
      <SidebarFooter
        brand="SuperStudio"
        :menu-title="t('sidebar.settings')"
        :items="props.menuItems ?? sidebarMenuItems"
        @command="handleSidebarMenuCommand"
      />
    </template>
  </SidebarLayout>
</template>

<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { popupKey } from '@superx/foundation/shell/popup'
import { useI18n } from 'vue-i18n'
import SearchInput from '../../components/SearchInput.vue'
import SidebarLayout from '@superx/foundation/shell/SidebarLayout.vue'
import SidebarFooter from '@superx/foundation/shell/SidebarFooter.vue'
import SerialPortGroup from './SerialPortGroup.vue'
import ConnectionGroup from './ConnectionGroup.vue'
import type { SidebarConnection } from './connectionSidebarModel'
import { createSidebarMenuItems } from './connectionSidebarDisplay'
import { useSidebarSortMenu } from './useSidebarSortMenu'

const { t } = useI18n()
const searching = ref(false)
function handleSearch(keyword: string) {
  searching.value = !!keyword
  emit('search', keyword)
}

const props = defineProps<{
  menuItems?: Array<{ id: string; label: string }>
  showConnectionList: boolean
  sidebarWidth: number
  serialPorts: SerialPortInfo[]
  filteredSerialPorts: SerialPortInfo[]
  serialPortExpanded: boolean
  showPortType: boolean
  showSerialPortFriendlyName: boolean
  showSerialPortDetails: boolean
  connectionGroups: Record<string, SidebarConnection[]>
  hiddenConnectionCount?: number
  connectionGroupExpanded: Record<string, boolean>
  serialRemarks: Record<string, string>
  connections: SidebarConnection[]
  isSerialPortConnected: (path: string) => boolean
  portLabel?: (path: string) => string
  serialStatus?: (path: string) => { phase: string; text: string; busy: boolean }
  connectionSortBy: 'name' | 'addOrder'
  connectionSortDir: 'asc' | 'desc'
}>()

const emit = defineEmits<{
  'update:serialPortExpanded': [value: boolean]
  openCreateDialog: []
  search: [keyword: string]
  loadSerialPorts: []
  connectToSerialPort: [port: SerialPortInfo]
  disconnectSerialPort: [path: string]
  connectToServer: [conn: SidebarConnection]
  editCreateDialog: [conn: SidebarConnection]
  deleteConnection: [conn: SidebarConnection]
  sidebarMenuCommand: [command: string]
  serialPortContextMenu: [data: { event: MouseEvent; port: SerialPortInfo }]
  'update:connectionSortBy': [value: 'name' | 'addOrder']
  'update:connectionSortDir': [value: 'asc' | 'desc']
}>()

// 排序菜单状态与逻辑
const sortControlRef = ref<HTMLElement | null>(null)
const popup = inject(popupKey, null)
const {
  sortMenuVisible,
  sortMenuPos,
  sortOptions,
  toggleSortMenu,
  setSortField
} = useSidebarSortMenu({
  sortBy: () => props.connectionSortBy,
  sortDir: () => props.connectionSortDir,
  t,
  popup,
  controlRef: sortControlRef,
  updateSortBy: value => emit('update:connectionSortBy', value),
  updateSortDir: value => emit('update:connectionSortDir', value)
})

const sidebarMenuItems = computed(() => createSidebarMenuItems(t))

const handleSidebarMenuCommand = (command: string) => {
  emit('sidebarMenuCommand', command)
}

const toggleGroupExpanded = (type: string) => {
  emit('sidebarMenuCommand', '__toggleGroup__' + type)
}
</script>

<style scoped>
.connection-list {
  width: 100%;
  flex: 1;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-primary);
  background: var(--bg-secondary);
  overflow-x: hidden;
  min-height: 0;
}

.connection-list-fixed {
  flex-shrink: 0;
  padding: 8px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}
.connection-list-fixed .btn-primary { grid-column: 1 / -1; }
.connection-list-fixed :deep(.sidebar-search) { margin-top: 0; }
.connection-list-fixed :deep(.search-inner) { height: 28px; }
.connection-list-fixed :deep(.search-input) { border-radius: 6px; }

.connection-list-scroll {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0 8px 8px 8px;
}

.connection-list-scroll::-webkit-scrollbar {
  width: 8px;
}

.connection-list-scroll::-webkit-scrollbar-track {
  background: transparent;
}

.connection-list-scroll::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-dark);
  border-radius: 4px;
}

.connection-list-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-dark-hover);
}

.connection-groups {
  margin-top: 4px;
}

.no-ports-tip {
  color: var(--sidebar-remark);
  font-size: 12px;
  text-align: center;
  padding: 8px 0;
}

/* 搜索下方工具栏：刷新 + 排序 */
.connection-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-start;
}

/* 工具栏图标按钮：参考“打开所在文件夹”图标按钮外观（28x28 透明方形、居中图标、悬停高亮） */
.connection-toolbar .sidebar-icon-btn {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 4px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background-color: transparent !important;
  border: 1px solid transparent !important;
  color: var(--text-white) !important;
  transition: all 0.2s ease !important;
}

.connection-toolbar .sidebar-icon-btn:hover {
  background-color: var(--overlay-btn-hover) !important;
  color: var(--text-white) !important;
}

.sort-control {
  position: relative;
  display: inline-flex;
}

.sort-dropdown {
  min-width: 180px;
  user-select: none;
}

.sort-option {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sort-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  flex-shrink: 0;
  font-size: 14px;
  line-height: 1;
  color: var(--text-muted, #888);
  transition: background-color 0.15s, color 0.15s;
}

.sort-arrow.active {
  background-color: var(--accent-blue, #409eff);
  color: #fff;
}

.sort-label {
  flex: 1;
  min-width: 0;
}

/* 侧边栏底部工具栏 */
</style>
