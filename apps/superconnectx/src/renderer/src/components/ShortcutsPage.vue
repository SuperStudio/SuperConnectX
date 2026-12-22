<template>
  <div class="shortcuts-page">
    <!-- 搜索框 -->
    <div class="shortcuts-search">
      <div class="search-inner">
        <input
          v-model="searchKeyword"
          type="text"
          :placeholder="t('shortcutsPage.searchPlaceholder')"
          class="search-input"
        />
        <button v-if="searchKeyword" class="clear-btn" @click="clearSearch">×</button>
      </div>
      <div class="search-actions">
        <el-button class="btn-primary restore-btn" @click="restoreDefaults">
          {{ t('shortcutsPage.resetDefault') }}
        </el-button>
      </div>
    </div>

    <!-- 快捷键表格 -->
    <div class="shortcuts-table">
      <el-table
        :data="filteredShortcuts"
        size="small"
        stripe
        style="width: 100%; height: 100%"
        :header-cell-style="{ background: 'var(--shortcuts-table-header-bg)', color: 'var(--shortcuts-table-text)', fontWeight: '600' }"
        :empty-text="t('shortcutsPage.emptyText')"
        @row-dblclick="handleRowDblClick"
      >
        <el-table-column :label="t('shortcutsPage.columnAction')" min-width="200" prop="action">
          <template #default="{ row }">
            <div class="action-cell">
              <span class="action-name">{{ getActionName(row.action) }}</span>
              <span class="action-command">{{ row.action }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="t('shortcutsPage.columnShortcut')" width="220" align="center">
          <template #default="{ row }">
            <div class="shortcut-keys">
              <span
                v-for="(key, index) in row.keys"
                :key="index"
                class="key-badge"
              >{{ key }}</span>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 修改快捷键对话框 -->
    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="400px"
      :close-on-click-modal="false"
      class="shortcut-dialog"
    >
      <div class="dialog-content">
        <p class="dialog-tip">{{ t('shortcutsPage.editTip') }}</p>
        
        <input
          ref="keyInputRef"
          v-model="inputKeys"
          type="text"
          class="key-input"
          :placeholder="t('shortcutsPage.pressKeys')"
          autofocus
          @keydown="handleKeyDown"
        />
        
        <div class="preview-section">
          <div class="preview-label">{{ t('shortcutsPage.preview') }}</div>
          <div class="shortcut-keys preview-keys">
            <span
              v-for="(key, index) in previewKeys"
              :key="index"
              class="key-badge"
            >{{ key }}</span>
          </div>
        </div>
        
        <div v-if="validationStatus === 'conflict' || validationStatus === 'invalid'" class="validation-message" :class="validationStatus">
          {{ validationMessage }}
        </div>
      </div>
      
      <template #footer>
        <el-button class="btn-cancel" @click="dialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button class="btn-primary" :disabled="!canConfirm" @click="confirmShortcut">
          {{ t('common.confirm') }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElTable, ElTableColumn } from 'element-plus'
import { useShortcutsPage } from '../features/settings/useShortcutsPage'

const { t } = useI18n()
// 由桌面宿主注入快捷键存储，表格和冲突检测共用。
const props = defineProps<{ store?: Pick<Window['storageApi'], 'getShortcutActions' | 'getShortcuts' | 'getDefaultShortcuts' | 'saveShortcuts'> }>()
const storage = props.store ?? window.storageApi

// 录制输入框模板 ref 由组件持有，聚焦时机仍由 useShortcutsPage 控制。
const keyInputRef = ref<HTMLInputElement | null>(null)
const {
  searchKeyword,
  dialogVisible,
  dialogTitle,
  inputKeys,
  previewKeys,
  validationMessage,
  validationStatus,
  canConfirm,
  filteredShortcuts,
  getActionName,
  handleKeyDown,
  handleRowDblClick,
  confirmShortcut,
  restoreDefaults,
  clearSearch
} = useShortcutsPage({ storage, t, keyInputRef })
</script>

<style scoped>
.shortcuts-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 16px;
  background: var(--shortcuts-page-bg);
  gap: 12px;
  box-sizing: border-box;
}

.shortcuts-search {
  flex-shrink: 0;
  padding: 0;
  display: flex;
  align-items: center;
  gap: 12px;
}

.search-inner {
  position: relative;
  flex: 1;
  height: 28px;
}

.search-actions {
  flex-shrink: 0;
}

.clear-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--search-clear);
  font-size: 14px;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}

.clear-btn:hover {
  color: var(--search-clear-hover);
}

.shortcuts-table {
  flex: 1;
  min-height: 0;
  padding-bottom: 32px;
}

.shortcuts-table :deep(.el-table) {
  background: var(--shortcuts-table-bg);
  color: var(--shortcuts-table-text);
  border-radius: 4px;
  border: 1px solid var(--shortcuts-table-border);
  --el-table-border: none !important;
  --el-table-border-color: transparent !important;
}

.shortcuts-table :deep(.el-table__header-wrapper th) {
  background: var(--shortcuts-table-header-bg) !important;
  color: var(--shortcuts-table-text);
  font-weight: 600;
  border-bottom: 1px solid var(--shortcuts-table-header-border) !important;
}

.shortcuts-table :deep(.el-table__body-wrapper) {
  background: var(--shortcuts-table-bg);
}

.shortcuts-table :deep(.el-table__body tr) {
  background: var(--shortcuts-table-bg);
}

.shortcuts-table :deep(.el-table__body tr:hover > td) {
  background: var(--shortcuts-table-row-hover) !important;
}

.shortcuts-table :deep(.el-table__body td) {
  background: var(--shortcuts-table-bg);
  border-bottom: 1px solid var(--shortcuts-table-row-border) !important;
}

.shortcuts-table :deep(.el-table__body .el-table__row--striped td) {
  background: var(--shortcuts-table-stripe-bg) !important;
}

.shortcuts-table :deep(.el-table__empty-text) {
  color: var(--shortcuts-table-empty);
  padding: 40px 0;
}

.action-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.action-name {
  color: var(--shortcuts-action-name);
  font-size: 14px;
}

.action-command {
  color: var(--shortcuts-action-command);
  font-size: 11px;
}

.shortcut-keys {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-wrap: wrap;
}

.key-badge {
  display: inline-block;
  padding: 2px 8px;
  background: var(--shortcuts-table-border);
  color: var(--shortcuts-action-name);
  font-size: 12px;
  font-family: 'Consolas', 'Monaco', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  border-radius: 4px;
  border: 1px solid var(--key-badge-border);
  white-space: nowrap;
}

/* 滚动条美化 */
.shortcuts-table::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.shortcuts-table::-webkit-scrollbar-track {
  background: var(--shortcuts-table-bg);
}

.shortcuts-table::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 4px;
}

.shortcuts-table::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}

/* 对话框样式 */
.dialog-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dialog-tip {
  color: var(--shortcuts-dialog-tip);
  font-size: 13px;
  margin: 0;
}

.preview-section {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 32px;
}

.preview-label {
  color: var(--shortcuts-dialog-preview-label);
  font-size: 13px;
  flex-shrink: 0;
}

.preview-keys {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.validation-message {
  font-size: 13px;
  padding: 8px 12px;
  border-radius: 4px;
  background: var(--shortcuts-dialog-validation-bg);
}

.validation-message.valid {
  color: var(--shortcut-valid-color);
  background: var(--shortcut-valid-bg);
}

.validation-message.conflict {
  color: var(--shortcut-conflict-color);
  background: var(--shortcut-conflict-bg);
}

.validation-message.invalid {
  color: var(--shortcut-invalid-color);
  background: var(--shortcut-invalid-bg);
}
</style>
