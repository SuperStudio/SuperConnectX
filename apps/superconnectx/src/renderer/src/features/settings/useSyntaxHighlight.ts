import { notify } from '../../notifications'
import { cloneJson } from '../../../../shared/json'
import { getCurrentInstance, nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  SYNTAX_PREDEFINE_COLORS,
  buildSyntaxPreviewModel,
  createSyntaxIdState,
  createSyntaxRuleGroup,
  createSyntaxSubRule,
  duplicateSyntaxRuleGroup,
  normalizeLoadedSyntaxGroups,
  positionSyntaxContextMenu,
  type SyntaxRuleGroup,
  type SyntaxSubRule
} from './syntaxHighlightModel'
import type { SettingsTranslator } from './useSettingsPersistence'

type MonacoModule = typeof import('../../utils/MonacoJson')

export interface SyntaxPreviewModelLike {
  getValue: () => string
  setValue: (value: string) => void
  onDidChangeContent: (listener: () => void) => void
  getLinesContent: () => string[]
  dispose: () => void
}

export interface SyntaxPreviewEditorLike {
  getModel: () => SyntaxPreviewModelLike | null
  onDidFocusEditorText: (listener: () => void) => void
  onDidBlurEditorText: (listener: () => void) => void
  deltaDecorations: (
    oldDecorations: string[],
    newDecorations: Array<{ range: unknown; options: { inlineClassName: string } }>
  ) => string[]
  dispose: () => void
}

export interface SyntaxHighlightProps {
  initial: SyntaxRuleGroup[]
  match: (rules: unknown[], lines: string[]) => Promise<number[][]>
}

export interface UseSyntaxHighlightOptions {
  props: SyntaxHighlightProps
  onSave: (groups: SyntaxRuleGroup[]) => void
  monaco: MonacoModule
  getMonacoTheme: () => string
  getDefaultTerminalFont: () => string
  t: SettingsTranslator
  previewEditorContainer?: Ref<HTMLElement | null>
}

/**
 * 语法高亮页的规则编辑、保存防抖与 Monaco 预览同步。
 *
 * 状态所有权：
 * - groups / activeGroup 只由本模块维护；编辑通过防抖保存回传设置页串行队列。
 * - previewVersion 作为异步预览的版本令牌：切换规则或卸载后，旧的 match 结果必须丢弃。
 * - isSwitchingGroup 在切换组后保持一 tick，期间的文本变化不回写，避免替用户标记待保存。
 * - 卸载时若有防抖未落盘的修改，立即 publish 一次，防止切换分类丢编辑。
 * - 组件内自动注册 onMounted/onUnmounted；单测可显式调用 mount/cleanup。
 */
export function useSyntaxHighlight(options: UseSyntaxHighlightOptions) {
  const { props, onSave, monaco, getMonacoTheme, getDefaultTerminalFont, t } = options

  const groups = ref<SyntaxRuleGroup[]>([])
  const activeGroupId = ref<number | null>(null)
  const activeGroup = ref<SyntaxRuleGroup | null>(null)
  const idState = createSyntaxIdState()
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  // 预览 Monaco Editor；容器 DOM ref 由页面模板绑定并传入，便于保持 ref 生命周期清晰
  const previewEditorContainer = options.previewEditorContainer ?? ref<HTMLElement | null>(null)
  const previewFocused = ref(false)
  let previewEditor: SyntaxPreviewEditorLike | null = null
  let previewModel: SyntaxPreviewModelLike | null = null
  let themeObserver: MutationObserver | null = null
  let previewStyleEl: HTMLStyleElement | null = null
  let previewDecorationIds: string[] = []
  let previewApplyTimer: ReturnType<typeof setTimeout> | null = null
  let isSwitchingGroup = false
  let previewVersion = 0

  // 预览是否有待应用的更改
  const previewPending = ref(false)

  // 右键菜单
  const contextMenuVisible = ref(false)
  const contextMenuLeft = ref(0)
  const contextMenuTop = ref(0)

  const selectGroup = (group: SyntaxRuleGroup) => {
    activeGroupId.value = group.id
    activeGroup.value = group
  }

  const loadGroups = () => {
    const data = normalizeLoadedSyntaxGroups(props.initial, idState)
    groups.value = data
    if (data.length) selectGroup(data[0])
  }

  const publish = () => {
    saveTimer = null
    onSave(cloneJson(groups.value))
  }

  const saveGroups = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(publish, 180)
  }

  const addGroup = () => {
    const newGroup = createSyntaxRuleGroup(
      `${t('syntaxSettings.newGroup')} ${groups.value.length + 1}`,
      idState
    )
    groups.value.push(newGroup)
    selectGroup(newGroup)
    saveGroups()
  }

  const renameGroup = async () => {
    if (!activeGroup.value) return
    try {
      const { value } = await ElMessageBox.prompt(
        t('syntaxSettings.groupNamePlaceholder'),
        t('syntaxSettings.editGroup'),
        {
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
          inputValue: activeGroup.value.name
        }
      )
      if (value && value.trim()) {
        activeGroup.value.name = value.trim()
        saveGroups()
      }
    } catch {
      // cancelled
    }
  }

  const deleteGroup = async () => {
    if (!activeGroup.value) return
    try {
      await ElMessageBox.confirm(
        t('syntaxSettings.deleteGroupConfirm', { name: activeGroup.value.name }),
        t('syntaxSettings.deleteGroup'),
        {
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
          center: true
        }
      )
      const idx = groups.value.findIndex((g) => g.id === activeGroup.value!.id)
      if (idx !== -1) {
        groups.value.splice(idx, 1)
        activeGroup.value = null
        activeGroupId.value = null
        if (groups.value.length > 0) {
          selectGroup(groups.value[0])
        }
        saveGroups()
      }
    } catch {
      // cancelled
    }
  }

  const showGroupContextMenu = (event: MouseEvent, group: SyntaxRuleGroup) => {
    event.preventDefault()
    event.stopPropagation()
    selectGroup(group)

    const { left, top } = positionSyntaxContextMenu(
      event.clientX,
      event.clientY,
      window.innerWidth,
      window.innerHeight
    )
    contextMenuLeft.value = left
    contextMenuTop.value = top
    contextMenuVisible.value = true
  }

  const closeContextMenuOnClickOutside = (event: MouseEvent) => {
    const contextMenu = document.querySelector('.context-menu')
    if (contextMenu && !contextMenu.contains(event.target as Node)) {
      contextMenuVisible.value = false
    }
  }

  const handleContextMenuEdit = () => {
    contextMenuVisible.value = false
    void renameGroup()
  }

  const handleContextMenuDelete = () => {
    contextMenuVisible.value = false
    void deleteGroup()
  }

  const handleContextMenuCopy = () => {
    contextMenuVisible.value = false
    if (!activeGroup.value) return
    // 深拷贝整组数据，生成新的 id
    const copied = duplicateSyntaxRuleGroup(activeGroup.value, idState, t('common.copy'))
    groups.value.push(copied)
    selectGroup(copied)
    saveGroups()
    notify.success(t('common.success'))
  }

  const addRule = () => {
    if (!activeGroup.value) return
    const newRule: SyntaxSubRule = createSyntaxSubRule(idState)
    activeGroup.value.subRules.push(newRule)
    saveGroups()
    previewPending.value = true
  }

  const deleteRule = (idx: number) => {
    if (!activeGroup.value) return
    activeGroup.value.subRules.splice(idx, 1)
    saveGroups()
    schedulePreviewApply()
  }

  // 表达式/文本变化：标记待更新，需手动点击“立即预览”
  const onPatternChanged = () => {
    if (isSwitchingGroup) return
    previewVersion++
    saveGroups()
    previewPending.value = true
  }

  // 颜色/字体样式变化：立即应用预览
  const onStyleChanged = () => {
    if (isSwitchingGroup) return
    previewVersion++
    saveGroups()
    schedulePreviewApply()
  }

  // 手动点击“立即预览”按钮
  const applyPreviewNow = () => {
    previewPending.value = false
    void applyPreviewSyntax()
  }

  // ---- 预览 Monaco Editor ----

  const initPreviewEditor = () => {
    if (!previewEditorContainer.value || previewEditor) return

    previewEditor = monaco.createTextEditor(previewEditorContainer.value, {
      value: '',
      language: 'plaintext',
      readOnly: false,
      lineNumbers: 'on',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      theme: getMonacoTheme(),
      hover: { enabled: false },
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      codeLens: false,
      links: false,
      wordWrap: 'on',
      fontSize: 13,
      fontFamily: getDefaultTerminalFont()
    }) as unknown as SyntaxPreviewEditorLike

    previewModel = previewEditor.getModel()
    if (!previewModel) return
    // 监听文本变化，同步到 activeGroup.previewText
    previewModel.onDidChangeContent(() => {
      if (!activeGroup.value || !previewModel) return
      activeGroup.value.previewText = previewModel.getValue()
      // 切换组期间不保存，避免未修改就触发 saveGroups
      if (isSwitchingGroup) return
      saveGroups()
      // 预览文本变化时也标记待更新
      previewPending.value = true
    })

    // 监听焦点变化
    previewEditor.onDidFocusEditorText(() => {
      previewFocused.value = true
    })
    previewEditor.onDidBlurEditorText(() => {
      previewFocused.value = false
    })
  }

  const schedulePreviewApply = () => {
    if (previewApplyTimer) clearTimeout(previewApplyTimer)
    previewApplyTimer = setTimeout(() => {
      previewApplyTimer = null
      void applyPreviewSyntax()
    }, 150)
  }

  const applyPreviewSyntax = async () => {
    const version = ++previewVersion
    if (!previewEditor || !previewModel || !activeGroup.value) return

    // 清除旧的装饰与样式元素
    if (previewDecorationIds.length > 0) {
      previewDecorationIds = previewEditor.deltaDecorations(previewDecorationIds, [])
    }
    if (previewStyleEl) {
      previewStyleEl.remove()
      previewStyleEl = null
    }

    const rules = activeGroup.value.subRules
    if (!rules || rules.length === 0) return

    // 与真实串口按行匹配，避免 WebView 直接执行可能长时间回溯的表达式。
    const lines = previewModel.getLinesContent()
    let hits: number[][]
    try {
      hits = await props.match(rules, lines)
    } catch (e) {
      if (version === previewVersion) notify.error(String(e))
      return
    }
    // match 等待期间可能切组、再次编辑或卸载；旧结果必须丢弃。
    if (version !== previewVersion || !previewEditor || !previewModel) return

    const model = buildSyntaxPreviewModel(rules, hits)
    if (model.cssText) {
      previewStyleEl = document.createElement('style')
      previewStyleEl.textContent = model.cssText
      document.head.appendChild(previewStyleEl)
    }

    if (model.decorations.length > 0) {
      const decorations = model.decorations.map((item) => ({
        range: new monaco.Range(
          item.startLine,
          item.startColumn,
          item.endLine,
          item.endColumn
        ),
        options: { inlineClassName: item.className }
      }))
      previewDecorationIds = previewEditor.deltaDecorations([], decorations)
    }
  }

  const setPreviewText = (text: string) => {
    if (!previewModel) return
    // 避免循环触发 onDidChangeContent
    if (previewModel.getValue() === text) return
    previewModel.setValue(text)
  }

  // 切换组时同步预览文本并重新应用高亮；清空时释放编辑器资源
  const handleActiveGroupChange = async (newGroup: SyntaxRuleGroup | null) => {
    previewVersion++
    if (!newGroup) {
      previewEditor?.dispose()
      previewModel?.dispose()
      previewEditor = null
      previewModel = null
      return
    }
    await nextTick()
    initPreviewEditor()
    if (!previewModel) return
    isSwitchingGroup = true
    setPreviewText(newGroup.previewText || '')
    // 切换组时自动应用高亮（规则未变，只是换了组）
    previewPending.value = false
    schedulePreviewApply()
    // 下一个 tick 后重置标记
    nextTick(() => {
      isSwitchingGroup = false
    })
  }

  const stopActiveGroupWatch = watch(activeGroup, handleActiveGroupChange)

  const mount = async () => {
    loadGroups()
    // 初始化预览编辑器
    await nextTick()
    initPreviewEditor()
    // 初始化后应用一次语法高亮
    if (activeGroup.value && previewModel) {
      setPreviewText(activeGroup.value.previewText || '')
      schedulePreviewApply()
    }
    document.addEventListener('click', closeContextMenuOnClickOutside)
    document.addEventListener('contextmenu', closeContextMenuOnClickOutside)

    // 监听主题切换，动态更新 Monaco Editor 主题
    themeObserver = new MutationObserver(() => {
      if (previewEditor) {
        monaco.editor.setTheme(getMonacoTheme())
      }
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    })
  }

  const cleanup = () => {
    previewVersion++
    if (saveTimer) {
      clearTimeout(saveTimer)
      publish()
    }
    // 清理预览编辑器与定时器
    if (previewApplyTimer) {
      clearTimeout(previewApplyTimer)
      previewApplyTimer = null
    }
    if (previewStyleEl) {
      previewStyleEl.remove()
      previewStyleEl = null
    }
    if (previewEditor) {
      previewEditor.dispose()
      previewEditor = null
    }
    previewModel?.dispose()
    previewModel = null
    document.removeEventListener('click', closeContextMenuOnClickOutside)
    document.removeEventListener('contextmenu', closeContextMenuOnClickOutside)
    if (themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
    }
    stopActiveGroupWatch()
  }

  if (getCurrentInstance()) {
    onMounted(() => {
      void mount()
    })
    onUnmounted(cleanup)
  }

  return {
    groups,
    activeGroupId,
    activeGroup,
    previewEditorContainer,
    previewFocused,
    previewPending,
    contextMenuVisible,
    contextMenuLeft,
    contextMenuTop,
    predefineColors: SYNTAX_PREDEFINE_COLORS,
    loadGroups,
    publish,
    saveGroups,
    selectGroup,
    addGroup,
    renameGroup,
    deleteGroup,
    showGroupContextMenu,
    closeContextMenuOnClickOutside,
    handleContextMenuEdit,
    handleContextMenuDelete,
    handleContextMenuCopy,
    addRule,
    deleteRule,
    onPatternChanged,
    onStyleChanged,
    applyPreviewNow,
    initPreviewEditor,
    schedulePreviewApply,
    applyPreviewSyntax,
    setPreviewText,
    mount,
    cleanup
  }
}
