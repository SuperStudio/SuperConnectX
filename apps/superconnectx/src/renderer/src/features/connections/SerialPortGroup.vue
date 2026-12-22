<template>
  <div class="connection-group" data-testid="serial-port-group">
    <div class="section-header" @click="$emit('update:serialPortExpanded', !serialPortExpanded)">
      <span class="section-title">
        <el-icon class="expand-icon" :class="{ collapsed: !serialPortExpanded }"><ArrowRight /></el-icon>
        COM ({{ filteredSerialPorts.length }})
      </span>
    </div>
    <div v-show="serialPortExpanded" class="connection-group-list">
      <el-card
        v-for="port in filteredSerialPorts"
        :key="port.path"
        :data-state="serialStatus?.(port.path)?.phase"
        class="connection-card serial-port-card"
        shadow="never"
        @dblclick="$emit('connectToSerialPort', port)"
        @contextmenu.prevent="$emit('serialPortContextMenu', { event: $event, port })"
      >
        <div class="serial-port-content">
          <div class="serial-port-left">
            <div class="serial-port-info">
              <el-tooltip
                :disabled="!showSerialPortDetails || !hasPortDetails(port)"
                :show-after="TOOLTIP_SHOW_AFTER"
                placement="right"
                effect="dark"
                :enterable="false"
              >
                <template #content>
                  <div class="port-detail-tooltip">
                    <div v-if="port.friendlyName" class="port-detail-row"><span class="port-detail-label">{{ t('sidebar.friendlyName') }}:</span> {{ port.friendlyName }}</div>
                    <div v-if="port.manufacturer" class="port-detail-row"><span class="port-detail-label">{{ t('sidebar.manufacturer') }}:</span> {{ port.manufacturer }}</div>
                    <div v-if="port.vendorId || port.productId" class="port-detail-row"><span class="port-detail-label">VID/PID:</span> {{ port.vendorId || '-' }}/{{ port.productId || '-' }}</div>
                    <div v-if="port.serialNumber" class="port-detail-row"><span class="port-detail-label">{{ t('sidebar.serialNumber') }}:</span> {{ port.serialNumber }}</div>
                    <div v-if="port.pnpId" class="port-detail-row"><span class="port-detail-label">PnP ID:</span> {{ port.pnpId }}</div>
                    <div v-if="port.locationId" class="port-detail-row"><span class="port-detail-label">{{ t('sidebar.locationId') }}:</span> {{ port.locationId }}</div>
                  </div>
                </template>
                <div class="serial-port-device" tabindex="0">
                  <div class="serial-port-row">
                    <span class="connection-dot" :class="isSerialPortConnected(port.path) ? 'connected' : 'disconnected'" />
                    <span class="conn-name" :title="port.path">{{ port.displayName || serialName(port.path) }}</span>
                    <span v-if="showPortType" class="serial-port-type">
                      <el-tag v-if="port.type === 'virtual'" type="info" size="small" effect="dark">{{ t('sidebar.virtual') }}</el-tag>
                      <el-tag v-else-if="port.type === 'usb'" type="success" size="small" effect="dark">{{ t('sidebar.usb') }}</el-tag>
                      <el-tag v-else-if="port.type === 'bluetooth'" class="bluetooth-tag" size="small" effect="dark">{{ t('sidebar.bluetooth') }}</el-tag>
                      <el-tag v-else type="info" size="small" effect="dark">{{ t(isSystemDebugPort(port.path) ? 'sidebar.systemDebug' : 'serialSettings.otherPorts') }}</el-tag>
                    </span>
                  </div>
                  <span
                    v-if="showSerialPortFriendlyName && getPortFriendlyName(port)"
                    class="serial-friendly-name"
                    :title="getPortFriendlyName(port)"
                  >{{ getPortFriendlyName(port) }}</span>
                </div>
              </el-tooltip>
              <el-tooltip v-if="serialRemarks[port.path]" :content="serialRemarks[port.path]" placement="top" effect="dark" :enterable="false" :show-after="TOOLTIP_SHOW_AFTER">
                <span class="serial-remark">{{ serialRemarks[port.path] }}</span>
              </el-tooltip>
            </div>
          </div>
          <div class="serial-port-right" @dblclick.stop>
            <span v-if="serialStatus" class="port-state">{{ serialStatus(port.path).text }}</span>
            <el-button
              v-if="!isSerialPortConnected(port.path)"
              class="serial-port-btn"
              type="primary"
              icon="Link"
              :disabled="serialStatus?.(port.path)?.busy"
              @click.stop="$event.detail < 2 && $emit('connectToSerialPort', port)"
            >{{ t('common.connect') }}</el-button>
            <el-button
              v-else
              class="serial-port-btn disconnect-btn"
              type="danger"
              icon="Close"
              :disabled="serialStatus?.(port.path)?.busy"
              @click.stop="$event.detail < 2 && $emit('disconnectSerialPort', port.path)"
            >{{ t('common.disconnect') }}</el-button>
          </div>
        </div>
      </el-card>
      <div v-if="!searching && serialPorts.length > filteredSerialPorts.length" class="no-ports-tip">
        <el-button link @click="$emit('sidebarMenuCommand', 'settings')">
          {{ t('sidebar.hiddenPorts', { count: serialPorts.length - filteredSerialPorts.length }) }}
        </el-button>
      </div>
      <div v-else-if="filteredSerialPorts.length === 0" class="no-ports-tip">{{ t('sidebar.noPorts') }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { serialName } from '../../../../shared/SerialPortName'
import { TOOLTIP_SHOW_AFTER } from '../../utils/constants'
import { isSystemDebugPort } from './connectionSidebarModel'
import { getPortFriendlyName, hasPortDetails } from './connectionSidebarDisplay'

const { t } = useI18n()

defineProps<{
  serialPorts: SerialPortInfo[]
  filteredSerialPorts: SerialPortInfo[]
  serialPortExpanded: boolean
  showPortType: boolean
  showSerialPortFriendlyName: boolean
  showSerialPortDetails: boolean
  serialRemarks: Record<string, string>
  searching: boolean
  isSerialPortConnected: (path: string) => boolean
  serialStatus?: (path: string) => { phase: string; text: string; busy: boolean }
}>()

defineEmits<{
  'update:serialPortExpanded': [value: boolean]
  connectToSerialPort: [port: SerialPortInfo]
  disconnectSerialPort: [path: string]
  serialPortContextMenu: [data: { event: MouseEvent; port: SerialPortInfo }]
  sidebarMenuCommand: [command: string]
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

/* 串口卡片样式 */
.serial-port-card {
  width: 100%;
  max-width: none;
  align-self: stretch;
  box-sizing: border-box;
  padding: 0 !important;
  margin-top: 6px;
  min-height: auto !important;
}

.serial-port-card :deep(.el-card__body) {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-height: 56px;
  padding: 8px 10px !important;
  overflow: hidden;
}

.serial-port-content {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
}
.serial-port-left {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 8px;
}

.serial-port-info {
  flex: 1;
  min-width: 0;
}

.serial-port-device {
  min-width: 0;
  overflow: hidden;
}

.serial-port-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.serial-port-left .connection-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.serial-port-left .connection-dot.connected {
  background-color: var(--connect-dot-connected);
}

.serial-port-left .connection-dot.disconnected {
  background-color: var(--connect-dot-disconnected);
}

/* 状态和操作占用自己的行，避免悬停按钮遮住识别设备用的后缀。 */
.serial-port-right {
  position: absolute;
  z-index: 2;
  top: 50%;
  right: -2px;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  padding-left: 14px;
  background: linear-gradient(90deg, transparent 0, var(--sidebar-card-bg) 14px);
  transition: opacity 0.2s ease, visibility 0.2s ease;
}

/* 键盘聚焦和触屏也必须能操作串口，连接中和失败时持续展示状态。 */
.serial-port-card:is(:hover, :focus-within) .serial-port-right,
.serial-port-card:is([data-state="connecting"], [data-state="disconnecting"], [data-state="failed"]) .serial-port-right {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

.serial-port-btn {
  padding: 4px 8px !important;
  font-size: 12px !important;
  background-color: transparent !important;
}

.disconnect-btn {
  color: var(--sidebar-disconnect-color) !important;
}

.disconnect-btn:hover {
  color: var(--sidebar-disconnect-hover) !important;
}

@media (hover: none) {
  .serial-port-right {
    position: static;
    transform: none;
    visibility: visible;
    opacity: 1;
    pointer-events: auto;
    justify-content: flex-end;
  }
}

.port-state {
  color: var(--text-secondary);
  font-size: 12px;
  margin-left: 14px;
}
.serial-port-card[data-state="connected"] .port-state { color: var(--session-online); }
.serial-port-card[data-state="failed"] .port-state { color: var(--session-error); }
.serial-port-card[data-state="failed"] .connection-dot { background: var(--session-error); }
.serial-port-card:is([data-state="connecting"], [data-state="disconnecting"]) .connection-dot {
  background: var(--accent-blue);
}
.serial-port-card[data-state="connected"] {
  border-color: var(--session-online) !important;
}
.serial-port-info :is(.serial-friendly-name, .serial-remark) {
  margin: 2px 0 0 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
.serial-port-card:hover {
  border: 1px solid var(--accent-blue) !important;
  box-shadow: var(--sidebar-card-hover-shadow) !important;
}

.serial-remark {
  display: block;
  color: var(--sidebar-remark);
  font-size: 13px;
  font-weight: normal;
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.serial-friendly-name {
  display: block;
  color: var(--sidebar-remark);
  font-size: 12px;
  font-weight: normal;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.port-detail-tooltip {
  max-width: 360px;
  font-size: 12px;
  line-height: 1.8;
}

.port-detail-row {
  overflow-wrap: anywhere;
}

.port-detail-label {
  color: var(--text-muted, #aaa);
}

.serial-port-type {
  flex-shrink: 0;
  font-size: 11px;
}

.serial-port-type .el-tag {
  font-size: 10px;
  padding: 0 4px;
  height: 16px;
  line-height: 14px;
}

.bluetooth-tag {
  background-color: var(--sidebar-bluetooth-bg) !important;
  border-color: var(--sidebar-bluetooth-border) !important;
  color: var(--text-white) !important;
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

.no-ports-tip {
  color: var(--sidebar-remark);
  font-size: 12px;
  text-align: center;
  padding: 8px 0;
}
</style>
