<template>
  <div class="settings-json-editor">
    <div ref="containerRef" class="settings-json-editor-host" />
    <div v-if="loading" class="settings-json-editor-mask">{{ t('settings.jsonLoading') }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { getMonacoTheme, prepareMonaco } from '../../utils/MonacoTheme'

const props = withDefaults(defineProps<{
  /** Current settings document, rendered as formatted JSON. */
  text: string
  readOnly?: boolean
  /** Debounce applied to change events while typing. */
  debounce?: number
}>(), {
  readOnly: false,
  debounce: 250
})

const emit = defineEmits<{ change: [text: string] }>()

const { t, locale } = useI18n()

const containerRef = ref<HTMLElement | null>(null)
const loading = ref(true)

let editor: import('../../utils/MonacoJson').editor.IStandaloneCodeEditor | null = null
let changeSub: { dispose: () => void } | null = null
let themeObserver: MutationObserver | null = null
/** Flag guarding the round-trip: text pushed from the host must not bounce back as a change. */
let syncingFromProps = false
let timer: ReturnType<typeof setTimeout> | null = null

const emitChange = (text: string) => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    emit('change', text)
  }, props.debounce)
}

const initEditor = async () => {
  if (!containerRef.value) return
  await prepareMonaco(locale.value)
  const monaco = await import('../../utils/MonacoJson')
  // 加载编辑器期间用户可能已退出 JSON 模式。
  if (!containerRef.value) return

  editor = monaco.createTextEditor(containerRef.value, {
    value: props.text,
    theme: getMonacoTheme(),
    language: 'json',
    readOnly: props.readOnly,
    fontSize: 13,
    fontFamily: 'Consolas, "Courier New", monospace',
    minimap: { enabled: false },
    lineNumbers: 'on',
    scrollBeyondLastLine: false,
    tabSize: 2,
    insertSpaces: true,
    fixedOverflowWidgets: true,
    renderWhitespace: 'selection',
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 }
  })

  changeSub = editor.onDidChangeModelContent(() => {
    if (syncingFromProps) return
    emitChange(editor?.getValue() ?? '')
  })

  themeObserver = new MutationObserver(() => {
    monaco.editor.setTheme(getMonacoTheme())
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  loading.value = false
}

onMounted(() => {
  void initEditor()
})

onBeforeUnmount(() => {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  changeSub?.dispose()
  changeSub = null
  themeObserver?.disconnect()
  themeObserver = null
  editor?.dispose()
  editor = null
})

// Keep the editor in sync when the host replaces the document (reset / external update).
watch(() => props.text, (next) => {
  if (!editor || editor.getValue() === next) return
  syncingFromProps = true
  const selection = editor.getSelection()
  editor.setValue(next)
  if (selection) editor.setSelection(selection)
  syncingFromProps = false
})

watch(() => props.readOnly, (value) => {
  editor?.updateOptions({ readOnly: value })
})
</script>

<style scoped>
/* 外框沿用设置页控件的玻璃描边和圆角；Monaco 仍按自己的主题绘制编辑区。 */
.settings-json-editor {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  border: 1px solid rgb(var(--action-edge) / var(--action-edge-alpha));
  border-radius: 6px;
  overflow: hidden;
  background: rgb(var(--action-face) / var(--action-face-alpha));
  box-shadow: var(--action-shadow);
  -webkit-backdrop-filter: var(--action-glass);
  backdrop-filter: var(--action-glass);
}

.settings-json-editor-host {
  flex: 1;
  min-height: 0;
}

/* 不展示 Monaco 自带的悬浮提示（查找框按钮等）：
   - monaco-hover / hover-content 是气泡本体
   - monaco-resizable-hover / monaco-sash 是可拖拽外壳与把手
   - workbench-hover-container / workbench-hover-pointer 是 tooltip 容器与其定位小箭头
     （气泡隐藏后 pointer 仍会渲染出一个 5x5 旋转方块，视觉上就是残留的小箭头） */
.settings-json-editor :deep(.monaco-resizable-hover),
.settings-json-editor :deep(.monaco-hover),
.settings-json-editor :deep(.monaco-hover-content),
.settings-json-editor :deep(.monaco-sash),
.settings-json-editor :deep(.workbench-hover-container),
.settings-json-editor :deep(.workbench-hover-pointer) {
  display: none !important;
}

.settings-json-editor-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--action-text);
  background: rgb(var(--action-face) / var(--action-face-alpha));
  -webkit-backdrop-filter: var(--action-glass);
  backdrop-filter: var(--action-glass);
}
</style>
