export function isSelectAllShortcut(event) {
  return Boolean(
    (event?.ctrlKey || event?.metaKey) && String(event?.key ?? '').toLowerCase() === 'a'
  )
}

// 全选覆盖可回看的全部行，不能只复制视口内已挂载的节点。
export function applySelectAll(event, output, getSelection) {
  if (!isSelectAllShortcut(event)) return false
  event.preventDefault()
  getSelection().selectAllChildren(output)
  return true
}

export function copySelectedText(event, selectedAll, textProvider) {
  if (!selectedAll || !event?.clipboardData) return false
  event.preventDefault()
  const text = typeof textProvider === 'function' ? textProvider() : textProvider
  event.clipboardData.setData('text/plain', text)
  return true
}
