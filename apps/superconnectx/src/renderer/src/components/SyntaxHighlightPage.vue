<template>
  <div class="syntax-page">
    <div class="syntax-page-body">
      <!-- 左侧规则组列表 -->
      <div class="syntax-left-panel">
        <div class="left-panel-header">
          <span class="left-panel-title">{{ t('syntaxSettings.ruleGroups') }}</span>
          <el-button
            class="btn-primary"
            size="small"
            @click="addGroup"
          >
            <el-icon><Plus /></el-icon>
          </el-button>
        </div>
        <div class="left-panel-list">
          <div v-if="!groups || groups.length === 0" class="empty-hint">
            {{ t('syntaxSettings.noRuleGroups') }}
          </div>
          <div
            v-for="group in groups"
            :key="group.id"
            class="group-list-item"
            :class="{ active: activeGroupId === group.id }"
            @click="selectGroup(group)"
            @contextmenu.prevent="showGroupContextMenu($event, group)"
          >
            <span class="group-list-name">{{ group.name }}</span>
            <span class="group-list-count">{{ group.subRules?.length || 0 }}</span>
          </div>
        </div>
      </div>

      <!-- 右侧规则表格 -->
      <div class="syntax-right-panel">
        <template v-if="activeGroup">
          <div class="right-panel-header">
            <span class="right-panel-title">{{ activeGroup.name }}</span>
            <div class="right-panel-actions">
              <el-button
                class="btn-primary"
                size="small"
                @click="addRule"
                >{{ t('syntaxSettings.addRule') }}</el-button
              >
            </div>
          </div>

          <div class="rules-table-wrapper">
            <table
              v-if="activeGroup.subRules && activeGroup.subRules.length > 0"
              class="rules-table"
            >
              <thead>
                <tr>
                  <th class="col-del"></th>
                  <th class="col-type">{{ t('syntaxSettings.matchType') }}</th>
                  <th class="col-style">{{ t('syntaxSettings.fontStyle') }}</th>
                  <th class="col-pattern">{{ t('syntaxSettings.expression') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(rule, idx) in activeGroup.subRules" :key="rule.id">
                  <td class="col-del">
                    <el-button size="small" type="danger" text @click="deleteRule(idx)">
                      <el-icon><Delete /></el-icon>
                    </el-button>
                  </td>
                  <td class="col-type">
                    <select
                      v-model="rule.matchType"
                      aria-label="匹配方式"
                      @change="onPatternChanged"
                    >
                      <option value="regex">{{ t('syntaxSettings.regex') }}</option>
                      <option value="keyword">{{ t('syntaxSettings.keyword') }}</option>
                    </select>
                  </td>
                  <td class="col-style">
                    <div class="style-edit-cell">
                      <button
                        type="button"
                        class="style-toggle"
                        :aria-pressed="rule.caseSensitive"
                        :class="{ active: rule.caseSensitive }"
                        title="区分大小写"
                        @click="
                          () => {
                            rule.caseSensitive = !rule.caseSensitive
                            onPatternChanged()
                          }
                        "
                      >
                        Aa
                      </button>
                      <el-tooltip
                        :content="t('syntaxSettings.foreground')"
                        placement="top"
                        effect="dark"
                        :show-after="TOOLTIP_SHOW_AFTER"
                        :enterable="false"
                      >
                        <span class="color-picker-wrap"
                          ><el-color-picker
                            v-model="rule.foreground"
                            size="small"
                            :predefine="predefineColors"
                            @change="onStyleChanged"
                        /></span>
                      </el-tooltip>
                      <el-tooltip
                        :content="t('syntaxSettings.background')"
                        placement="top"
                        effect="dark"
                        :show-after="TOOLTIP_SHOW_AFTER"
                        :enterable="false"
                      >
                        <span class="color-picker-wrap"
                          ><el-color-picker
                            v-model="rule.background"
                            size="small"
                            class="bg-color-picker"
                            :predefine="predefineColors"
                            @change="onStyleChanged"
                        /></span>
                      </el-tooltip>
                      <el-tooltip
                        :content="t('syntaxSettings.bold')"
                        placement="top"
                        effect="dark"
                        :show-after="TOOLTIP_SHOW_AFTER"
                        :enterable="false"
                      >
                        <span
                          class="style-toggle"
                          :class="{ active: rule.bold }"
                          @click="
                            () => {
                              rule.bold = !rule.bold
                              onStyleChanged()
                            }
                          "
                          >B</span
                        >
                      </el-tooltip>
                      <el-tooltip
                        :content="t('syntaxSettings.italic')"
                        placement="top"
                        effect="dark"
                        :show-after="TOOLTIP_SHOW_AFTER"
                        :enterable="false"
                      >
                        <span
                          class="style-toggle"
                          :class="{ active: rule.italic }"
                          @click="
                            () => {
                              rule.italic = !rule.italic
                              onStyleChanged()
                            }
                          "
                          >I</span
                        >
                      </el-tooltip>
                      <el-tooltip
                        :content="t('syntaxSettings.underline')"
                        placement="top"
                        effect="dark"
                        :show-after="TOOLTIP_SHOW_AFTER"
                        :enterable="false"
                      >
                        <span
                          class="style-toggle"
                          :class="{ active: rule.underline }"
                          @click="
                            () => {
                              rule.underline = !rule.underline
                              onStyleChanged()
                            }
                          "
                          >U</span
                        >
                      </el-tooltip>
                    </div>
                  </td>
                  <td class="col-pattern">
                    <el-input
                      v-model="rule.pattern"
                      size="small"
                      :placeholder="t('syntaxSettings.patternPlaceholder')"
                      :spellcheck="false"
                      @input="onPatternChanged"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-else class="empty-hint">
              {{ t('syntaxSettings.noRules') }}
            </div>
          </div>

          <!-- 预览区域 -->
          <div class="preview-section" :class="{ 'preview-focused': previewFocused }">
            <div class="preview-header">
              <span class="preview-title">{{ t('syntaxSettings.preview') }}</span>
              <el-button
                class="btn-primary apply-preview-btn"
                :disabled="!previewPending"
                size="small"
                @click="applyPreviewNow"
              >
                {{ t('syntaxSettings.applyPreview') }}
              </el-button>
            </div>
            <div ref="previewEditorContainer" class="preview-editor"></div>
          </div>
        </template>
        <div
          v-else
          class="empty-hint"
          style="flex: 1; display: flex; align-items: center; justify-content: center"
        >
          {{ t('syntaxSettings.selectGroupHint') }}
        </div>
      </div>
    </div>

    <!-- 右键菜单 -->
    <div
      v-if="contextMenuVisible"
      class="context-menu"
      :style="{ left: contextMenuLeft + 'px', top: contextMenuTop + 'px' }"
      @click.stop
      @contextmenu.prevent
    >
      <div class="menu-item" @click="handleContextMenuEdit">
        {{ t('common.edit') }}
      </div>
      <div class="menu-item" @click="handleContextMenuCopy">
        {{ t('common.copy') }}
      </div>
      <div class="menu-item danger" @click="handleContextMenuDelete">
        {{ t('common.delete') }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElColorPicker } from 'element-plus'
import * as monaco from '../utils/MonacoJson'
import { Plus, Delete } from '@element-plus/icons-vue'
import { getMonacoTheme } from '../utils/MonacoTheme'
import { getDefaultTerminalFont } from '../utils/FontDetector'
import { TOOLTIP_SHOW_AFTER } from '../utils/constants'
import { useSyntaxHighlight } from '../features/settings/useSyntaxHighlight'
import type { SyntaxRuleGroup } from '../features/settings/syntaxHighlightModel'

const { t } = useI18n()

// 数据只通过设置页的串行保存队列落盘，避免切换分类时两个写入者互相覆盖。
const props = defineProps<{
  initial: SyntaxRuleGroup[]
  match: (rules: unknown[], lines: string[]) => Promise<number[][]>
}>()
const emit = defineEmits<{ save: [groups: SyntaxRuleGroup[]] }>()

// 预览容器模板 ref 由组件持有，初始化时机仍由 useSyntaxHighlight 控制。
const previewEditorContainer = ref<HTMLElement | null>(null)
const {
  groups,
  activeGroupId,
  activeGroup,
  previewFocused,
  previewPending,
  contextMenuVisible,
  contextMenuLeft,
  contextMenuTop,
  predefineColors,
  addGroup,
  selectGroup,
  showGroupContextMenu,
  addRule,
  deleteRule,
  onPatternChanged,
  onStyleChanged,
  applyPreviewNow,
  handleContextMenuEdit,
  handleContextMenuCopy,
  handleContextMenuDelete
} = useSyntaxHighlight({
  props,
  onSave: (groups) => emit('save', groups),
  monaco,
  getMonacoTheme,
  getDefaultTerminalFont,
  t,
  previewEditorContainer
})
</script>

<style scoped>
.syntax-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--syntax-page-bg);
}

.syntax-page-body {
  display: flex;
  flex: 1;
  overflow: hidden;
}

/* 左侧面板 */
.syntax-left-panel {
  width: 200px;
  background: var(--syntax-left-panel-bg);
  border-right: 1px solid var(--syntax-left-panel-border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.left-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--syntax-left-panel-border);
}

.left-panel-title {
  color: var(--syntax-left-panel-title);
  font-size: 13px;
  font-weight: 600;
}

.left-panel-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}

.group-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  cursor: pointer;
  transition: background 0.15s;
}

.group-list-item:hover {
  background: var(--syntax-group-item-hover);
}

.group-list-item.active {
  background: var(--syntax-group-item-active);
}

.group-list-name {
  color: var(--syntax-group-name);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-list-count {
  color: var(--syntax-group-count);
  font-size: 11px;
  background: var(--syntax-group-count-bg);
  padding: 1px 6px;
  border-radius: 10px;
  min-width: 18px;
  text-align: center;
}

.group-list-item.active .group-list-count {
  background: var(--syntax-group-count-active-bg);
  color: var(--syntax-group-count-active-color);
}

/* 右侧面板 */
.syntax-right-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.right-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--syntax-right-header-border);
  background: var(--syntax-right-header-bg);
  flex-shrink: 0;
}

.right-panel-title {
  color: var(--syntax-right-title);
  font-size: 14px;
  font-weight: 600;
}

.right-panel-actions {
  display: flex;
  gap: 8px;
}

.rules-table-wrapper {
  flex: 1;
  overflow-y: auto;
  padding: 0;
  min-height: 0;
}

.rules-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.rules-table thead {
  position: sticky;
  top: 0;
  z-index: 1;
}

.rules-table th {
  background: var(--syntax-table-header-bg);
  color: var(--syntax-table-header-color);
  font-size: 12px;
  font-weight: 600;
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--syntax-table-header-border);
}

.rules-table td {
  padding: 10px 10px;
  border-bottom: 1px solid var(--syntax-table-row-border);
  vertical-align: middle;
}

.rules-table tbody tr:hover {
  background: var(--syntax-table-row-hover);
}

.col-del {
  width: 40px;
  text-align: center;
}

.col-type {
  width: 110px;
}

.col-style {
  width: 180px;
}

.col-pattern {
  /* auto */
}

.style-edit-cell {
  display: flex;
  align-items: center;
  gap: 4px;
}

.color-picker-wrap {
  display: inline-flex;
  line-height: 1;
}

.style-toggle {
  cursor: pointer;
  user-select: none;
}

.empty-hint {
  color: var(--syntax-empty-hint);
  font-size: 13px;
  padding: 24px;
  text-align: center;
}

/* 预览区域 */
.preview-section {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  height: 200px;
  margin: 16px 16px 16px 16px;
  border: 1px solid var(--syntax-left-panel-border);
  border-radius: 6px;
  overflow: hidden;
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
  background: var(--syntax-preview-bg);
}

.preview-section.preview-focused {
  border-color: var(--syntax-preview-focus-border);
  box-shadow: 0 0 0 1px var(--syntax-preview-focus-border);
}

.preview-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  background: var(--syntax-preview-header);
  border-bottom: 1px solid var(--syntax-left-panel-border);
  flex-shrink: 0;
}

.preview-title {
  color: var(--syntax-table-header-color);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.preview-editor {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 滚动条 */
.syntax-left-panel .left-panel-list::-webkit-scrollbar,
.rules-table-wrapper::-webkit-scrollbar {
  width: 6px;
}

.syntax-left-panel .left-panel-list::-webkit-scrollbar-track,
.rules-table-wrapper::-webkit-scrollbar-track {
  background: transparent;
}

.syntax-left-panel .left-panel-list::-webkit-scrollbar-thumb,
.rules-table-wrapper::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-light);
  border-radius: 3px;
}

.syntax-left-panel .left-panel-list::-webkit-scrollbar-thumb:hover,
.rules-table-wrapper::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb);
}

/* 右键菜单定位（main.css 提供其余样式） */
.syntax-page > .context-menu {
  position: fixed;
  z-index: 9999;
}
</style>
