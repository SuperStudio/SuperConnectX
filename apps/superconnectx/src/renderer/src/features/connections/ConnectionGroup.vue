<template>
  <div class="connection-group">
    <div class="section-header" @click="$emit('toggle', type)">
      <span class="section-title">
        <el-icon class="expand-icon" :class="{ collapsed: !expanded }"><ArrowRight /></el-icon>
        {{ protocolGroupLabel(type) }} ({{ connections.length }})
      </span>
    </div>
    <div v-show="expanded" class="connection-group-list">
      <el-card
        v-for="conn in connections"
        :key="conn.id"
        class="connection-card"
        :class="{ 'has-ribbon': conn.connectionType === 'ftp' && conn.ftpMode === 'server' }"
        shadow="never"
        @dblclick="$emit('connectToServer', conn)"
      >
        <div v-if="conn.connectionType === 'ftp' && conn.ftpMode === 'server'" class="ribbon-badge">服务端</div>
        <div class="connection-info">
          <div class="conn-name">{{ conn.name }}</div>
          <div class="conn-detail">
            <span :title="conn.host">{{ t('sidebar.address') }}: {{ connectionDisplayHost(conn, portLabel) }}<template v-if="conn.port">:{{ conn.port }}</template></span>
            <span v-if="conn.username">{{ t('sidebar.user') }}: {{ conn.username }}</span>
          </div>
        </div>
        <div class="connection-actions" @dblclick.stop>
          <div class="connection-btn">
            <el-button type="primary" icon="Link" @click="$event.detail < 2 && $emit('connectToServer', conn)">
              {{ t('common.connect') }}
            </el-button>
          </div>
          <div class="connection-btn">
            <el-button icon="Edit" @click="$emit('editCreateDialog', conn)">
              {{ t('common.edit') }}
            </el-button>
          </div>
          <div class="connection-btn">
            <el-button type="danger" icon="Delete" @click="$emit('deleteConnection', conn)">
              {{ t('common.delete') }}
            </el-button>
          </div>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { connectionDisplayHost, protocolGroupLabel } from './connectionSidebarDisplay'
import type { SidebarConnection } from './connectionSidebarModel'

const { t } = useI18n()

defineProps<{
  type: string
  connections: SidebarConnection[]
  expanded: boolean
  portLabel?: (path: string) => string
}>()

defineEmits<{
  toggle: [type: string]
  connectToServer: [connection: SidebarConnection]
  editCreateDialog: [connection: SidebarConnection]
  deleteConnection: [connection: SidebarConnection]
}>()
</script>

<style scoped>
.connection-group {
  margin-bottom: 8px;
}

.connection-group-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-x: hidden;
}

.connection-card {
  background: var(--sidebar-card-bg) !important;
  border: 1px solid var(--sidebar-card-border) !important;
  margin-top: 12px;
  border-radius: 8px !important;
  overflow: hidden;
  position: relative;
  cursor: pointer;
  transition: border-color 0.2s ease !important;
}

.connection-card :deep(.el-card__body) {
  padding: 12px 12px 0 12px !important;
  overflow-x: hidden;
}

.connection-card:hover {
  border: 1px solid var(--sidebar-card-hover-border) !important;
}

.connection-info {
  user-select: none;
  overflow-x: hidden;
}

.conn-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  display: inline-block;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conn-detail {
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.6;
  overflow-x: hidden;
}

.conn-detail span {
  display: block;
  margin-bottom: 4px;
}

.connection-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 0;
  margin-top: 8px;
  border-top: 1px solid var(--divider-dark);
  flex-shrink: 0;
}

/* 斜角绑带式标签 */
.connection-card.has-ribbon {
  overflow: hidden;
}

.ribbon-badge {
  position: absolute;
  top: 8px;
  right: -28px;
  width: 110px;
  padding: 2px 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--sidebar-ribbon-text);
  background-color: var(--sidebar-ribbon-bg);
  text-align: center;
  transform: rotate(45deg);
  transform-origin: center;
  z-index: 1;
  box-shadow: var(--sidebar-ribbon-shadow);
  letter-spacing: 1px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  cursor: pointer;
  user-select: none;
}

.section-header:hover .section-title {
  color: var(--sidebar-section-header-hover);
}

.section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.expand-icon {
  transition: transform 0.2s;
  margin-right: 4px;
}

.expand-icon.collapsed {
  transform: rotate(0deg);
}

.expand-icon:not(.collapsed) {
  transform: rotate(90deg);
}
</style>
