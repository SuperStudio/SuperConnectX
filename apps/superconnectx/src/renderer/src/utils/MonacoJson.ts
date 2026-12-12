// 桌面设置只编辑 JSON，规则预览使用纯文本。保留查找、折叠、格式化等编辑能力，
// 避免默认入口把 TypeScript、HTML、CSS 语言服务及其 Worker 编入每个平台的安装包。
import 'monaco-editor/esm/vs/editor/edcore.main.js'
import 'monaco-editor/esm/vs/language/json/monaco.contribution.js'
import { editor } from 'monaco-editor/esm/vs/editor/editor.api.js'
import { createEditorClipboard } from './EditorClipboard'
export { editor, Range } from 'monaco-editor/esm/vs/editor/editor.api.js'

// Monaco 在第一个模型初始化时锁定服务。必须先传入覆盖项，再由编辑器创建并管理模型。
export function createTextEditor(
  host: HTMLElement,
  options: editor.IStandaloneEditorConstructionOptions
) {
  const instance = editor.create(
    host,
    { ...options, automaticLayout: false },
    {
      clipboardService: createEditorClipboard(() => navigator.clipboard)
    }
  )
  // WebKit 在同一轮 ResizeObserver 中写回布局时可能阻断其余通知。
  // 将同帧多次变化合并，隐藏和销毁的编辑器都不再重排。
  let frame = 0
  const observer = new ResizeObserver(() => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (host.isConnected && host.clientWidth && host.clientHeight) instance.layout()
    })
  })
  observer.observe(host)
  instance.onDidDispose(() => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  })
  return instance
}
