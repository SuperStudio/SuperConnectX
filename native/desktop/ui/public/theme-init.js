// 首屏主题在样式和 Vue 挂载前同步落地，避免保存浅色主题时先按默认深色绘制一帧。
// 独立脚本而不是内联脚本，确保打包后的 CSP（default-src 'self'）允许执行。
;(() => {
  let saved = null
  try {
    saved = localStorage.getItem('scx.theme')
  } catch {
    // 存储不可用时沿用 useTheme 的默认深色主题。
  }
  document.documentElement.dataset.theme = saved === 'light' || saved === 'dark' ? saved : 'dark'
})()
