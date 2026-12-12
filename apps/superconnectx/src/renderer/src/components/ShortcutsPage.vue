<template>
  <div class="shortcuts-page">
    <!-- 搜索框 -->
    <div class="shortcuts-search">
      <div class="search-inner">
        <input
          type="text"
          :placeholder="t('shortcutsPage.searchPlaceholder')"
          v-model="searchKeyword"
          class="search-input"
        />
        <button class="clear-btn" @click="clearSearch" v-if="searchKeyword">×</button>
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
          type="text"
          v-model="inputKeys"
          class="key-input"
          @keydown="handleKeyDown"
          :placeholder="t('shortcutsPage.pressKeys')"
          autofocus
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
        
        <div class="validation-message" :class="validationStatus" v-if="validationStatus === 'conflict' || validationStatus === 'invalid'">
          {{ validationMessage }}
        </div>
      </div>
      
      <template #footer>
        <el-button class="btn-cancel" @click="dialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button class="btn-primary" style="width: 100px !important" :disabled="!canConfirm" @click="confirmShortcut">
          {{ t('common.confirm') }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, nextTick, watch } from 'vue'
import { ElMessageBox, ElMessage, ElTable, ElTableColumn } from 'element-plus'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
// 由桌面宿主注入快捷键存储，表格和冲突检测共用。
const props = defineProps<{ store?: Pick<Window['storageApi'], 'getShortcutActions' | 'getShortcuts' | 'getDefaultShortcuts' | 'saveShortcuts'> }>()
const storage = props.store ?? window.storageApi

interface ShortcutItem {
  action: string
  keys: string[]
}

// 快捷键命令映射（从后端加载）
const shortcutActions = ref<Record<string, string>>({})

// 获取操作名称
const getActionName = (action: string): string => {
  return shortcutActions.value[action] || action
}

// 加载快捷键命令映射
const loadShortcutActions = async () => {
  try {
    const actions = await storage.getShortcutActions()
    if (actions && typeof actions === 'object') {
      shortcutActions.value = actions as unknown as Record<string, string>
    }
  } catch (error) {
    console.error('Failed to load shortcut command mappings:', error)
  }
}

const searchKeyword = ref('')

// 快捷键列表数据（从后端加载）
const shortcuts = ref<ShortcutItem[]>([])

// 对话框相关
const dialogVisible = ref(false)
const currentEditIndex = ref(-1)
const currentAction = ref('')
const inputKeys = ref('')
const previewKeys = ref<string[]>([])
const validationMessage = ref('')
const validationStatus = ref<'valid' | 'conflict' | 'invalid' | ''>('')
const keyInputRef = ref<HTMLInputElement | null>(null)

// 对话框标题
const dialogTitle = computed(() => {
  return currentAction.value ? `${t('shortcutsPage.editShortcut')} : ${getActionName(currentAction.value)}` : t('shortcutsPage.editShortcut')
})

// 有效的修饰键
const modifierKeys = ['Ctrl', 'Alt', 'Shift', 'Meta', 'Control', 'Cmd', 'Command', 'CommandOrControl', 'Super', 'Hyper', 'Meta']

// 标准化键名
const normalizeKey = (key: string): string => {
  const upperKey = key.toUpperCase()
  
  // 修饰键标准化
  if (['CONTROL', 'CMD', 'COMMAND', 'COMMANDORCONTROL', 'SUPER', 'HYPER'].includes(upperKey)) {
    return 'Ctrl'
  }
  if (['ALT', 'OPTION'].includes(upperKey)) {
    return 'Alt'
  }
  if (upperKey === 'META' || upperKey === 'WIN' || upperKey === 'WINDOWS') {
    return 'Meta'
  }
  
  // 特殊键标准化
  if (upperKey === 'ESCAPE' || upperKey === 'ESC') return 'Esc'
  
  // 数字小键盘标准化
  if (upperKey.startsWith('NUMPAD') || upperKey.startsWith('NUM')) {
    const num = upperKey.replace(/^NUM(PAD)?/, '')
    const numMap: Record<string, string> = {
      '0': 'Num0', '1': 'Num1', '2': 'Num2', '3': 'Num3', '4': 'Num4',
      '5': 'Num5', '6': 'Num6', '7': 'Num7', '8': 'Num8', '9': 'Num9',
      'ADD': 'NumAdd', 'SUBTRACT': 'NumSubtract', 'MULTIPLY': 'NumMultiply',
      'DIVIDE': 'NumDivide', 'DECIMAL': 'NumDecimal', 'ENTER': 'NumEnter',
    }
    return numMap[num] || key
  }
  
  // 如果是单字符字母，转为大写
  if (/^[a-zA-Z]$/.test(key)) {
    return key.toUpperCase()
  }
  
  return key
}

// 验证快捷键是否有效
const validateShortcut = (keys: string[]): { valid: boolean; message: string; status: 'valid' | 'conflict' | 'invalid' | '' } => {
  if (keys.length === 0) {
    return { valid: false, message: '', status: '' }
  }
  
  if (keys.length === 1) {
    const key = normalizeKey(keys[0])
    // 纯修饰键无效
    if (modifierKeys.map(k => k.toLowerCase()).includes(key.toLowerCase())) {
      return { valid: false, message: t('shortcutsPage.invalidModifierOnly'), status: 'invalid' }
    }
    // Enter 无效
    if (key.toLowerCase() === 'enter') {
      return { valid: false, message: t('shortcutsPage.invalidEnter'), status: 'invalid' }
    }
    // 单个字母或数字无效
    if (/^[A-Z0-9]$/.test(key)) {
      return { valid: false, message: t('shortcutsPage.invalidSingleKey'), status: 'invalid' }
    }
    // 单个功能键或特殊键有效
    const validKeys = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
      'space', 'tab', 'backspace', 'delete', 'insert', 'home', 'end',
      'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'escape', 'esc',
      'num0', 'num1', 'num2', 'num3', 'num4', 'num5', 'num6', 'num7', 'num8', 'num9',
      'numadd', 'numsubtract', 'nummultiply', 'numdivide', 'numdecimal', 'numenter',
      'volumeup', 'volumedown', 'volumemute', 'mediaplaypause', 'mediastop', 'medianext', 'mediaprevious',
      'capslock', 'numlock', 'scrolllock', 'printscreen', 'pause',
      '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`']
    if (!validKeys.includes(key.toLowerCase())) {
      return { valid: false, message: t('shortcutsPage.invalidShortcut'), status: 'invalid' }
    }
    // 单个功能键或特殊键直接返回有效
    return { valid: true, message: t('shortcutsPage.shortcutAvailable'), status: 'valid' }
  }
  
  // 检查是否至少有一个非修饰键
  const hasNonModifier = keys.some(k => {
    const key = normalizeKey(k)
    return !modifierKeys.map(m => m.toLowerCase()).includes(key.toLowerCase())
  })
  
  if (!hasNonModifier) {
    return { valid: false, message: t('shortcutsPage.mustIncludeNonModifier'), status: 'invalid' }
  }
  
  // 系统保留快捷键检查
  const normalizedKeys = keys.map(k => normalizeKey(k))
  
  // 系统保留的 Ctrl/Ctrl+Shift/Ctrl+Alt 组合
  const systemReservedCombos = [
    // Ctrl 系列
    ['Ctrl', 'C'], ['Ctrl', 'V'], ['Ctrl', 'X'],
    // Ctrl+Alt 系列
    ['Ctrl', 'Alt', 'Delete'], ['Ctrl', 'Alt', 'End'], ['Ctrl', 'Alt', 'Home'],
  ]
  
  for (const reserved of systemReservedCombos) {
    if (normalizedKeys.length === reserved.length &&
        reserved.every(k => normalizedKeys.includes(k))) {
      return { valid: false, message: t('shortcutsPage.systemReserved'), status: 'invalid' }
    }
  }
  
  // 检查冲突
  for (let i = 0; i < shortcuts.value.length; i++) {
    if (i === currentEditIndex.value) continue
    
    const existing = shortcuts.value[i].keys.map(k => normalizeKey(k))
    if (normalizedKeys.length === existing.length && 
        normalizedKeys.every(k => existing.includes(k))) {
      return { 
        valid: false, 
        message: t('shortcutsPage.shortcutConflict', { action: getActionName(shortcuts.value[i].action) }),
        status: 'conflict' 
      }
    }
  }
  
  return { valid: true, message: t('shortcutsPage.shortcutAvailable'), status: 'valid' }
}

// 处理键盘按下
const handleKeyDown = (e: KeyboardEvent) => {
  e.preventDefault()
  e.stopPropagation()
  
  const key = e.key
  
  // ESC 或 Backspace 清空输入框
  if (key === 'Escape' || key === 'Esc' || key === 'Backspace') {
    previewKeys.value = []
    inputKeys.value = ''
    validationMessage.value = ''
    validationStatus.value = ''
    return
  }
  
  // Enter 确认修改
  if (key === 'Enter') {
    if (canConfirm.value) {
      confirmShortcut()
    }
    return
  }
  
  const keys: string[] = []
  const isModifierKey = ['Control', 'Alt', 'Shift', 'Meta'].includes(key)
  
  // 收集修饰键
  if (e.ctrlKey) keys.push('Ctrl')
  if (e.altKey) keys.push('Alt')
  if (e.shiftKey) keys.push('Shift')
  if (e.metaKey) keys.push('Meta')
  
  // 如果只按了修饰键，显示修饰键即可
  if (isModifierKey && keys.length > 0) {
    previewKeys.value = keys
    inputKeys.value = keys.join(' + ')
    validationMessage.value = ''
    validationStatus.value = ''
    return
  }
  
  // 添加按下的非修饰键
  const normalizedKey = normalizeKey(key)
  if (!modifierKeys.map(k => k.toLowerCase()).includes(normalizedKey.toLowerCase())) {
    keys.push(normalizedKey)
  }
  
  if (keys.length > 0) {
    previewKeys.value = keys
    inputKeys.value = keys.join(' + ')
    
    const result = validateShortcut(keys)
    validationMessage.value = result.message
    validationStatus.value = result.status
  }
}

// 双击表格行
const handleRowDblClick = (row: ShortcutItem) => {
  currentEditIndex.value = shortcuts.value.findIndex(s => s.action === row.action)
  currentAction.value = row.action
  previewKeys.value = [...row.keys]
  inputKeys.value = row.keys.join(' + ')
  validationMessage.value = ''
  validationStatus.value = ''
  dialogVisible.value = true
  
  nextTick(() => {
    keyInputRef.value?.focus()
  })
}

// 确认修改
const confirmShortcut = async () => {
  if (!canConfirm.value) return
  
  const currentKeys = [...previewKeys.value]
  
  // 检查是否有冲突，将冲突的快捷键清空
  for (let i = 0; i < shortcuts.value.length; i++) {
    if (i === currentEditIndex.value) continue
    
    const existing = shortcuts.value[i].keys.map(k => normalizeKey(k))
    const normalizedKeys = currentKeys.map(k => normalizeKey(k))
    
    if (normalizedKeys.length === existing.length && 
        normalizedKeys.every(k => existing.includes(k))) {
      shortcuts.value[i].keys = []
    }
  }
  
  shortcuts.value[currentEditIndex.value].keys = currentKeys
  
  try {
    const dataToSave = shortcuts.value.map(item => ({
      action: item.action,
      keys: [...item.keys]
    }))
    await storage.saveShortcuts(dataToSave)
    // 通知其他组件快捷键已更新
    window.dispatchEvent(new CustomEvent('shortcuts-updated'))
  } catch (error) {
    console.error('Failed to save shortcuts:', error)
  }
  
  dialogVisible.value = false
}

// 是否为有效快捷键
const isValidShortcut = computed(() => {
  return validationStatus.value === 'valid' && previewKeys.value.length > 0
})

// 是否为系统保留快捷键
const isSystemReserved = computed(() => {
  if (previewKeys.value.length === 0) return false
  
  const normalizedKeys = previewKeys.value.map(k => normalizeKey(k))
  const systemReservedCombos = [
    ['Ctrl', 'C'], ['Ctrl', 'V'], ['Ctrl', 'X'],
    ['Ctrl', 'Alt', 'Delete'], ['Ctrl', 'Alt', 'End'], ['Ctrl', 'Alt', 'Home'],
  ]
  
  return systemReservedCombos.some(reserved => 
    normalizedKeys.length === reserved.length &&
    reserved.every(k => normalizedKeys.includes(k))
  )
})

// 是否可以确认
const canConfirm = computed(() => {
  return isValidShortcut.value && !isSystemReserved.value
})

// 加载快捷键数据
const loadShortcuts = async () => {
  try {
    const data = await storage.getShortcuts()
    if (Array.isArray(data) && data.length > 0) {
      shortcuts.value = data
    }
  } catch (error) {
    console.error('Failed to load shortcuts:', error)
  }
}

// 恢复默认设置
const restoreDefaults = async () => {
  try {
    await ElMessageBox.confirm(t('shortcutsPage.resetConfirm'), t('shortcutsPage.resetConfirmTitle'), {
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      type: 'warning',
      center: true,
      cancelButtonClass: 'el-button--danger'
    })
    
    // 获取默认快捷键并保存
    const defaultShortcuts = await storage.getDefaultShortcuts()
    if (Array.isArray(defaultShortcuts) && defaultShortcuts.length > 0) {
      await storage.saveShortcuts(defaultShortcuts)
      await loadShortcuts()
      // 通知其他组件快捷键已更新
      window.dispatchEvent(new CustomEvent('shortcuts-updated'))
      ElMessage.success(t('shortcutsPage.resetSuccess'))
    }
  } catch (error: any) {
    // 用户取消操作时不显示错误
    if (error !== 'cancel') {
      console.error('Failed to restore default settings:', error)
      ElMessage.error(t('shortcutsPage.resetFailed'))
    }
  }
}

onMounted(() => {
  loadShortcutActions()
  loadShortcuts()
})

// 监听对话框打开，获得焦点
watch(dialogVisible, (val) => {
  if (val) {
    setTimeout(() => {
      keyInputRef.value?.focus()
      keyInputRef.value?.select()
    }, 100)
  }
})

// 过滤后的快捷键列表
const filteredShortcuts = computed(() => {
  if (!searchKeyword.value.trim()) {
    return shortcuts.value
  }
  const keyword = searchKeyword.value.toLowerCase()
  return shortcuts.value.filter(item => {
    const actionName = getActionName(item.action).toLowerCase()
    return actionName.includes(keyword) ||
      item.action.toLowerCase().includes(keyword) ||
      item.keys.some(key => key.toLowerCase().includes(keyword))
  })
})

const clearSearch = () => {
  searchKeyword.value = ''
}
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
  height: 32px;
}

.search-actions {
  flex-shrink: 0;
}

.restore-btn {
  width: auto !important;
  padding: 6px 12px !important;
  font-size: 12px !important;
}

.search-input {
  width: 100%;
  height: 100%;
  padding: 0 28px 0 12px;
  border: 1px solid transparent;
  background-color: var(--shortcuts-dialog-input-bg);
  color: var(--shortcuts-dialog-input-color);
  border-radius: 4px;
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.2s;
}

.search-input:focus {
  border-color: var(--focus-border-color);
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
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

.key-input {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--shortcuts-dialog-input-border);
  background-color: var(--shortcuts-dialog-input-bg);
  color: var(--shortcuts-dialog-input-color);
  border-radius: 4px;
  font-size: 14px;
  outline: none;
  box-sizing: border-box;
}

.key-input:focus {
  border-color: var(--focus-border-color);
}

.key-input::placeholder {
  color: var(--shortcuts-dialog-input-placeholder);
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

/* 对话框深色主题覆盖 */
:deep(.shortcut-dialog) {
  --el-bg-color: var(--shortcuts-dialog-bg);
  --el-text-color-primary: var(--shortcuts-table-text);
  --el-border-color: var(--shortcuts-table-border);
}

:deep(.shortcut-dialog .el-dialog) {
  background: var(--shortcuts-dialog-bg);
  border: 1px solid var(--shortcuts-dialog-border);
}

:deep(.shortcut-dialog .el-dialog__header) {
  border-bottom: 1px solid var(--shortcuts-dialog-border);
}

:deep(.shortcut-dialog .el-dialog__title) {
  color: var(--shortcuts-table-text);
}

:deep(.shortcut-dialog .el-dialog__body) {
  color: var(--shortcuts-table-text);
}

:deep(.shortcut-dialog .el-dialog__footer) {
  border-top: 1px solid var(--shortcuts-dialog-border);
}
</style>
