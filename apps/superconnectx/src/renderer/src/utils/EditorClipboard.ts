// 独立编辑器只处理纯文本。WebKit 默认适配器会在整个页面的每次点击和按键时
// 预先创建一次剪贴板写入，即使已经关闭设置页。这里仅在编辑命令明确请求时调用系统。
export function createEditorClipboard(system: () => Pick<Clipboard, 'readText' | 'writeText'>) {
  const internal = new Map<string, string>()
  let search = ''
  return {
    async readText(type?: string) {
      if (type) return internal.get(type) ?? ''
      try {
        return await system().readText()
      } catch {
        // WebView 可能拒绝菜单触发的读取，原生粘贴事件仍可正常使用。
        return ''
      }
    },
    async writeText(text: string, type?: string) {
      if (type) internal.set(type, text)
      else await system().writeText(text)
    },
    async readFindText() {
      return search
    },
    async writeFindText(text: string) {
      search = text
    },
    triggerPaste: () => undefined,
    readResources: async () => []
  }
}
