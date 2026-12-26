<template>
  <div class="command-editor">
    <!-- 左边栏 -->
    <div class="sidebar">
      <!-- 添加组按钮 -->
      <div class="sidebar-header">
        <el-button class="btn-primary add-group-btn" @click="openGroupDialog">
          <el-icon><Plus /></el-icon>
          {{ t('commandEditor.newGroup') }}
        </el-button>
      </div>

      <!-- 搜索框 -->
      <div class="sidebar-search">
        <el-input v-model="searchKeyword" size="small" :placeholder="t('commandEditor.searchPlaceholder')" :prefix-icon="SearchIcon" clearable :spellcheck="false" />
      </div>

      <!-- 分组列表 -->
      <div class="sidebar-list">
        <div
          v-for="group in filteredGroups"
          :key="group.groupId"
          class="sidebar-item"
          :class="{ active: selectedGroupId === group.groupId }"
          @click="selectGroup(group.groupId)"
        >
          <span class="group-name">{{ group.name }}</span>
          <div class="group-actions">
            <el-icon size="14" @click.stop="editGroup(group)"><Edit /></el-icon>
            <el-icon size="14" @click.stop="deleteGroup(group)"><Delete /></el-icon>
          </div>
        </div>
      </div>
    </div>

    <!-- 右边栏 -->
    <div class="main-content">
      <!-- 工具栏 -->
      <div class="toolbar">
        <el-button size="small" class="btn-primary" style="width: auto !important" :disabled="!selectedGroupId || saving" @click="addCommand">
          <el-icon><Plus /></el-icon>
          {{ t('commandEditor.addCommand') }}
        </el-button>
        <el-button size="small" class="btn-primary" style="width: auto !important" :disabled="!currentRow || saving" @click="insertCommandAbove">
          <el-icon><Edit /></el-icon>
          {{ t('commandEditor.insertCommand') }}
        </el-button>
        <template v-if="storage.replaceGroupCommands">
          <el-button class="copy-rows" size="small" :disabled="!selectedIds.size || saving" @click="copyRows">{{ t('commandEditor.copyRows') }}{{ selectedIds.size ? ' (' + selectedIds.size + ')' : '' }}</el-button>
          <el-button class="paste-rows" size="small" :disabled="!selectedGroupId || !clipboard.length || saving" @click="pasteRows">{{ t('commandEditor.pasteRows') }}</el-button>
          <el-button class="undo-rows" size="small" :disabled="!canUndo || saving" @click="undoRows">{{ t('commandEditor.undoRows') }}</el-button>
          <el-button class="delete-rows" size="small" type="danger" plain :disabled="!selectedIds.size || saving" @click="deleteSelected">{{ t('commandEditor.deleteRows') }}</el-button>
          <span v-if="saveStatus !== 'idle'" class="save-state" :data-status="saveStatus" role="status">
            {{ t('commandEditor.' + saveStatus) }}
            <el-button v-if="saveStatus === 'failed'" size="small" @click="retrySave">{{ t('commandEditor.retry') }}</el-button>
          </span>
        </template>
      </div>

      <!-- 命令表格 -->
      <div ref="commandTableContainerRef" class="command-table" :inert="tableLocked">
        <el-table
          ref="commandTableRef"
          :data="commands"
          size="small"
          stripe
          style="width: 100%; height: 100%"
          row-key="id"
          :header-cell-style="{ background: 'var(--cmdeditor-table-header-bg)', color: 'var(--cmdeditor-table-header-text)', fontWeight: '600' }"
          :row-class-name="tableRowClassName"
          :highlight-current-row="true"
          :empty-text="t('commandEditor.emptyText')"
          @row-click="handleRowClick"
          @selection-change="selectRows"
        >
          <el-table-column v-if="storage.replaceGroupCommands" type="selection" width="42" align="center" />
          <el-table-column :label="t('commandEditor.columnDrag')" width="60" align="center">
            <template #default>
              <el-icon class="drag-handle"><Rank /></el-icon>
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.columnAction')" width="80" align="center">
            <template #default="{ row }">
              <el-tooltip :content="t('commandEditor.deleteCommand')" placement="top" effect="dark" :show-after="TOOLTIP_SHOW_AFTER" :enterable="false">
                <el-button type="danger" size="small" circle :disabled="saving" @click="deleteCommand(row)">
                  <el-icon><Delete /></el-icon>
                </el-button>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.columnSeqNum')" width="80" align="center" prop="seqNum">
            <template #default="{ row }">
              <el-input-number
                v-model="row.seqNum"
                size="small"
                :min="1"
                :max="999"
                :step="1"
                :controls="false"
                class="cell-seqnum"
                @change="updateCommand(row)"
                @click.stop
              />
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.columnName')" min-width="140" prop="name">
            <template #default="{ row }">
              <el-input
                v-model="row.name"
                size="small"
                class="cell-input"
                :spellcheck="false"
                @change="updateCommand(row)"
              />
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.columnDelay')" width="120" align="center" prop="delay">
            <template #default="{ row }">
              <el-input-number
                v-model="row.delay"
                size="small"
                :min="0"
                :step="100"
                :controls="false"
                class="cell-input cell-delay-input"
                @change="updateCommand(row)"
              />
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.sendOptions')" class-name="preset-options" width="200" align="center">
            <template #default="{ row }">
              <label><input type="checkbox" :checked="row.hexMode === true" @change="changeOption(row, 'hexMode', $event)" />HEX</label>
              <label><input type="checkbox" :checked="row.appendNewline ?? !row.hexMode" @change="changeOption(row, 'appendNewline', $event)" /> {{ t('commandEditor.newline') }}</label>
              <label><input type="checkbox" :disabled="!row.hexMode" :checked="row.hexMode && row.appendCrc" @change="changeOption(row, 'appendCrc', $event)" />CRC</label>
            </template>
          </el-table-column>
          <el-table-column :label="t('commandEditor.columnContent')" min-width="200">
            <template #default="{ row }">
              <el-input
                v-model="row.command"
                size="small"
                class="cell-command"
                :spellcheck="false"
                @change="updateCommand(row)"
              />
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 分组编辑对话框 -->
    <el-dialog v-model="showGroupDialog" :title="isEditingGroup ? t('commandEditor.editGroupTitle') : t('commandEditor.newGroupTitle')" width="400px" @opened="onGroupDialogOpened">
      <el-form :model="groupForm" label-width="80px" @submit.prevent @keydown.enter="saveGroup">
        <el-form-item :label="t('commandEditor.groupName')">
          <el-input ref="groupNameInputRef" v-model="groupForm.name" :placeholder="t('commandEditor.groupNamePlaceholder')" :spellcheck="false" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button class="btn-cancel" style="width: auto !important" size="small" @click="showGroupDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button size="small" class="btn-primary" style="width: auto !important" @click="saveGroup">{{ t('common.confirm') }}</el-button>
      </template>
    </el-dialog>

  </div>
</template>

<script setup lang="ts">
import { notify } from '../../notifications'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Search as SearchIcon } from '@element-plus/icons-vue'
import { ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import eventBus from '../../utils/EventBus'
import { TOOLTIP_SHOW_AFTER } from '../../utils/constants'
import type { CommandStorage, CommandTableRef } from './commandEditorTypes'
import { useCommandEditor } from './useCommandEditor'

// 只从当前工作区取得存储，禁止回退到旧宿主的全局 API。
const storage = inject<CommandStorage>('scxCommandStorage')!
if (!storage) throw new Error('未注册命令存储')
const { t } = useI18n()

const props = withDefaults(defineProps<{
  connectionType?: string
  isActive?: boolean
  revision?: number
}>(), {
  connectionType: 'telnet',
  isActive: false
})

const commandTableContainerRef = ref<HTMLElement | null>(null)
const commandTableRef = ref<CommandTableRef | null>(null)

const editor = useCommandEditor({
  connectionType: () => props.connectionType,
  isActive: () => props.isActive,
  storage,
  t: (key, params) => (params ? t(key, params) : t(key)),
  message: {
    warning: (message) => notify.warning(message),
    error: (message) => notify.error(message)
  },
  confirm: (message, title, options) => ElMessageBox.confirm(message, title, options),
  eventBus,
  getTableContainer: () => commandTableContainerRef.value,
  getTableRef: () => commandTableRef.value
})

const {
  searchKeyword,
  filteredGroups,
  selectedGroupId,
  selectGroup,
  editGroup,
  deleteGroup,
  openGroupDialog,
  showGroupDialog,
  isEditingGroup,
  groupNameInputRef,
  groupForm,
  saveGroup,
  commands,
  currentRow,
  tableRowClassName,
  handleRowClick,
  updateCommand,
  changeOption,
  addCommand,
  insertCommandAbove,
  deleteCommand,
  saveStatus, tableLocked, selectedIds, clipboard, canUndo, selectRows, copyRows,
  pasteRows, undoRows, deleteSelected, retrySave
} = editor
const saving = computed(() => saveStatus.value === 'saving')

const onGroupDialogOpened = () => {
  // 弹窗打开时，选中输入框内容
  nextTick(() => {
    groupNameInputRef.value?.select()
    groupNameInputRef.value?.focus()
  })
}

onMounted(editor.mount)
// ZIP 或旧版迁移完成后原地读取命令库，其他分屏的搜索框与正在编辑的分组表单也能保留。
watch(() => props.revision, editor.loadGroups)
onBeforeUnmount(editor.dispose)
</script>

<style scoped>
.command-editor {
  display: flex;
  height: 100%;
  background: var(--cmdeditor-bg);
  color: var(--cmdeditor-table-header-text);
}

.sidebar {
  width: 250px;
  background: var(--cmdeditor-sidebar-bg);
  border-right: 1px solid var(--cmdeditor-sidebar-border);
  display: flex;
  flex-direction: column;
}

.sidebar-header {
  padding: 12px;
  border-bottom: 1px solid var(--cmdeditor-sidebar-border);
}

.add-group-btn {
  width: 100%;
}

.add-group-btn:hover {
  transform: translateY(-1px);
}

.add-group-btn:disabled {
  cursor: not-allowed;
}

.sidebar-search {
  padding: 8px 12px;
  border-bottom: 1px solid var(--cmdeditor-sidebar-border);
}

.sidebar-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}

/* 左侧组列表滚动条美化 */
.sidebar-list::-webkit-scrollbar {
  width: 6px;
}

.sidebar-list::-webkit-scrollbar-track {
  background: var(--cmdeditor-sidebar-bg);
}

.sidebar-list::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 3px;
}

.sidebar-list::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}

.sidebar-item {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.sidebar-item:hover {
  background: var(--cmdeditor-sidebar-item-hover);
}

.sidebar-item.active {
  background: var(--cmdeditor-sidebar-item-active);
}

.sidebar-item .group-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-item .group-type {
  font-size: 10px;
  color: var(--cmdeditor-sidebar-group-type);
}

.sidebar-item .group-actions {
  display: none;
  margin-left: 8px;
  gap: 4px;
}

.sidebar-item:hover .group-actions {
  display: flex;
}

.sidebar-item .group-actions .el-icon {
  cursor: pointer;
  padding: 2px;
}

.sidebar-item .group-actions .el-icon:hover {
  color: var(--cmdeditor-sidebar-action-hover);
}

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.toolbar {
  padding: 12px;
  border-bottom: 1px solid var(--cmdeditor-sidebar-border);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.command-table :deep(.el-checkbox) {
  --el-checkbox-checked-bg-color: rgb(var(--action-primary));
  --el-checkbox-checked-input-border-color: rgb(var(--action-primary));
  --el-checkbox-checked-icon-color: white;
}

.command-table :deep(.preset-options label) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
}
.command-table :deep(.preset-options label + label) {
  margin-left: 10px;
}

.save-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.save-state[data-status="failed"] {
  color: var(--el-color-danger);
}
.toolbar .el-button + .el-button {
  margin-left: 0;
}

/* 按实际栏宽布局。窄分屏把分组移到表格上方，保留表格自身的横向滚动和编辑实例。 */
@container command-pane (max-width: 600px) {
  .command-editor {
    flex-direction: column;
  }

  .sidebar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    width: auto;
    align-items: center;
    border-right: 0;
    border-bottom: 1px solid var(--cmdeditor-sidebar-border);
  }

  .sidebar-header {
    padding: 8px 0 8px 10px;
    border: none;
  }

  .sidebar-search {
    padding: 8px 10px;
    border: none;
  }

  .sidebar-list {
    grid-column: 1 / -1;
    max-height: 80px;
    padding: 0;
  }

  .toolbar {
    padding: 8px 10px;
  }

  .command-table .el-table :deep(.el-table__empty-text) {
    width: 100%;
    line-height: 1.6;
    padding: 8px;
  }
}

.toolbar .el-button:hover {
  transform: translateY(-1px);
}

.toolbar .el-button:disabled {
  cursor: not-allowed;
}

.command-table {
  flex: 1;
  padding: 12px;
  overflow: hidden;
  min-height: 0;
}

.command-table .el-table {
  height: 100%;
  background: var(--cmdeditor-bg);
  color: var(--cmdeditor-table-header-text);
  border-radius: 0;
  border: none !important;
  box-shadow: none !important;
  --el-table-border: none !important;
  --el-table-border-color: transparent !important;
  border-spacing: 0 !important;
  display: flex;
  flex-direction: column;
}

.command-table .el-table * {
  border: none !important;
  border-color: transparent !important;
}

.command-table .el-table::before,
.command-table .el-table::after,
.command-table .el-table__body-wrapper::before,
.command-table .el-table__header-wrapper::before,
.command-table .el-table__header-wrapper::after,
.command-table .el-table__header th::before,
.command-table .el-table__header th::after,
.command-table td::before,
.command-table td::after,
.command-table .el-table__row::before,
.command-table .el-table__row::after,
.command-table .el-table .el-table__body .el-table__row:last-child td {
  display: none !important;
  height: 0 !important;
  padding-top: 0 !important;
  padding-bottom: 0 !important;
}

/* 隐藏 gutter 列 */
.command-table .el-table .el-table__body .el-table__row td:first-child,
.command-table .el-table .el-table__header th:first-child {
  border-left: none !important;
}

/* 确保表格没有任何底部边框 */
.command-table .el-table,
.command-table .el-table__body,
.command-table .el-table__body-wrapper,
.command-table .el-table__inner-wrapper {
  border-bottom: none !important;
}

.command-table .el-table :deep(.el-table__header-wrapper) {
  border-bottom: none !important;
}

.command-table .el-table :deep(.el-table__header) {
  background: var(--cmdeditor-table-header-bg) !important;
  border-bottom: none !important;
}

.command-table .el-table :deep(.el-table__header th) {
  background: var(--cmdeditor-table-header-bg) !important;
  color: var(--cmdeditor-table-header-text);
  font-weight: 600;
  padding: 12px 8px;
  border: none !important;
  border-bottom: none !important;
}

.command-table .el-table :deep(.el-table__body-wrapper) {
  flex: 1;
  overflow-y: auto;
}

.command-table .el-table :deep(.el-table__body) {
  background: var(--cmdeditor-table-body-bg) !important;
}

.command-table .el-table :deep(.el-table__body td) {
  background: var(--cmdeditor-table-body-bg) !important;
  padding: 10px 8px;
  border: none !important;
  border-bottom: none !important;
}

.command-table .el-table :deep(.el-table__body tr) {
  background: var(--cmdeditor-table-body-bg) !important;
}

.command-table .el-table :deep(.el-table__body .el-table__row--striped) {
  background: var(--cmdeditor-table-stripe-bg) !important;
}

.command-table .el-table :deep(.el-table__body .el-table__row--striped td) {
  background: var(--cmdeditor-table-stripe-bg) !important;
}

.command-table .el-table :deep(.stripe-row) {
  background: var(--cmdeditor-table-stripe-bg) !important;
}

/* 拖拽手柄样式 */
.drag-handle {
  cursor: grab;
  color: var(--cmdeditor-drag-handle-color);
  font-size: 16px;
  transition: color 0.2s;
  vertical-align: middle;
}

.drag-handle:hover {
  color: var(--cmdeditor-drag-handle-hover);
}

.drag-handle:active {
  cursor: grabbing;
  color: var(--cmdeditor-drag-handle-hover);
}

/* SortableJS 拖拽动画样式 */
:deep(.sortable-ghost) {
  opacity: 0.4;
  background: var(--cmdeditor-table-hover-bg) !important;
}

:deep(.sortable-ghost td) {
  background: var(--cmdeditor-table-hover-bg) !important;
}

:deep(.sortable-drag) {
  opacity: 0.9;
  background: var(--cmdeditor-table-header-bg) !important;
}

:deep(.sortable-drag td) {
  background: var(--cmdeditor-table-header-bg) !important;
}

/* 隐藏表格空状态下的分隔线 */
.command-table .el-table__empty-block {
  display: none !important;
}

/* 选中行背景 */
.command-table .el-table :deep(.el-table__body tr:hover > td),
.command-table .el-table :deep(.el-table__body .current-row > td) {
  background: var(--cmdeditor-table-hover-bg) !important;
}

/* 单元格输入框统一样式 */
.command-table .el-table :deep(.cell-input .el-input__wrapper),
.command-table .el-table :deep(.cell-seqnum .el-input__wrapper),
.command-table .el-table :deep(.cell-command .el-input__wrapper) {
  background: transparent;
  box-shadow: none;
  padding: 6px 0;
  height: auto;
}

.command-table .el-table :deep(.cell-input .el-input__inner),
.command-table .el-table :deep(.cell-seqnum .el-input__inner),
.command-table .el-table :deep(.cell-command .el-input__inner) {
  background: transparent;
  padding: 0 12px;
  height: auto;
  line-height: 20px;
}

/* el-input-number 样式 */
.command-table .el-table :deep(.cell-seqnum .el-input-number) {
  padding: 6px 0;
  height: auto;
}

.command-table .el-table :deep(.cell-seqnum .el-input-number__inner) {
  padding: 6px 0 !important;
  height: auto !important;
  line-height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.command-table .el-table :deep(.cell-input .el-input__inner:focus),
.command-table .el-table :deep(.cell-seqnum .el-input__inner:focus),
.command-table .el-table :deep(.cell-command .el-input__inner:focus) {
  background: transparent;
}

.command-table .el-table :deep(.cell-input .el-input__inner) {
  color: var(--cmdeditor-table-header-text);
}

.command-table .el-table :deep(.cell-seqnum) {
  width: 40px;
}

.command-table .el-table :deep(.cell-seqnum .el-input-number__inner) {
  width: 40px;
}

.command-table .el-table :deep(.cell-input .el-input-number) {
  width: 60px !important;
  min-width: 60px !important;
  max-width: 60px !important;
}

.command-table .el-table :deep(.cell-input .el-input-number__inner) {
  width: 60px !important;
  min-width: 60px !important;
}

.command-table .el-table :deep(.cell-delay-input) {
  width: 80px !important;
}

.command-table .el-table :deep(.cell-delay-input .el-input-number__inner) {
  width: 60px !important;
}

.command-table .el-table :deep(.cell-seqnum .el-input__inner) {
  color: var(--cmdeditor-seqnum-color);
  text-align: center;
  width: 20px;
}

.command-table .el-table :deep(.cell-command .el-input__inner) {
  color: var(--cmdeditor-command-color);
  font-family: 'Consolas', 'Monaco', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
}

.command-table .el-table :deep(.cell-command .el-input__inner:focus) {
  background: transparent;
}

.command-table .el-table__empty-text {
  color: var(--cmdeditor-empty-text);
  padding: 40px 0;
}

.cmd-name {
  font-weight: 500;
  color: var(--cmdeditor-cmd-name);
}

.cmd-delay {
  font-family: 'Consolas', 'Monaco', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  color: var(--cmdeditor-seqnum-color);
}

.command-content {
  display: flex;
  align-items: center;
}

.command-text {
  display: block;
  max-width: 500px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'Consolas', 'Monaco', 'Ubuntu Mono', 'Noto Sans Mono CJK SC', monospace;
  color: var(--cmdeditor-command-color);
  background: var(--cmdeditor-command-bg);
  padding: 2px 8px;
  border-radius: 4px;
}

/* 滚动条美化 */
.command-table::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.command-table::-webkit-scrollbar-track {
  background: var(--cmdeditor-table-body-bg);
}

.command-table::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 4px;
}

.command-table::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}

/* 对话框样式 */
:deep(.el-dialog) {
  background: var(--cmdeditor-dialog-bg);
  border: 1px solid var(--cmdeditor-dialog-border);
}

:deep(.el-dialog__header) {
  border-bottom: 1px solid var(--cmdeditor-dialog-border);
}

:deep(.el-dialog__title) {
  color: var(--cmdeditor-table-header-text);
}

:deep(.el-form-item__label) {
  color: var(--cmdeditor-table-header-text);
}

:deep(.el-input__wrapper) {
  background: var(--cmdeditor-dialog-input-bg);
  box-shadow: 0 0 0 1px var(--cmdeditor-dialog-input-border) inset;
}

:deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
}

:deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
}

:deep(.el-input__inner) {
  color: var(--cmdeditor-table-header-text);
}

:deep(.el-textarea__inner) {
  background: var(--cmdeditor-dialog-input-bg);
  box-shadow: 0 0 0 1px var(--cmdeditor-dialog-input-border) inset;
  color: var(--cmdeditor-table-header-text);
  resize: vertical;
}

:deep(.el-textarea__inner:hover) {
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
}

:deep(.el-textarea__inner:focus) {
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
}

:deep(.el-select .el-input__wrapper) {
  background: var(--cmdeditor-dialog-input-bg);
}
</style>
