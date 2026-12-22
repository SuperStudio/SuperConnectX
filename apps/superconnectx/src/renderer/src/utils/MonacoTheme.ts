/**
 * Monaco Editor 主题工具
 * 根据 data-theme 属性自动返回对应的 Monaco 内置主题名
 */

export function getMonacoTheme(): string {
  const theme = document.documentElement.getAttribute('data-theme')
  return theme === 'light' ? 'vs' : 'vs-dark'
}

// Monaco 在模块求值时读取语言包。日志、规则预览和设置必须共用首次加载的语言。
let localeReady: Promise<unknown> | undefined
export function prepareMonaco(locale: string): Promise<unknown> {
  return (localeReady ??= locale === 'zh-CN'
    ? import('monaco-editor/esm/nls.messages.zh-cn.js')
    : Promise.resolve())
}
