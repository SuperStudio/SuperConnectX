import { lookupShortcut, zoomStep } from './shortcuts'

// 把快捷键事件解析成面板内动作或工作区命令。返回 null 表示不拦截，
// 面板动作只作用于事件焦点所在的分屏（或当前活动面板）。
export function resolveWorkspaceShortcut(
  event,
  { active, currentTool, panels, activePanel, documentRef, split }
) {
  if (
    !active ||
    event.isComposing ||
    event.defaultPrevented ||
    event.target?.closest?.('.el-message-box') ||
    event.target?.closest?.('.el-dialog') ||
    documentRef.querySelector('.el-overlay:not([style*="display: none"]) .el-dialog')
  )
    return null
  const command = lookupShortcut(event)
  if (!command && event.ctrlKey && !event.metaKey && !event.altKey &&
      ((!event.shiftKey && /^[1-9]$/.test(event.key)) || (event.shiftKey && event.key?.toLowerCase() === 'p'))) {
    event.preventDefault()
    event.stopPropagation()
    return event.repeat ? null : { kind: 'command', command: event.shiftKey ? 'Lab:commands' : 'Tab:index' + event.key }
  }
  if (!command || (command === 'Tab:focusOther' && !split)) return null
  const zoom = zoomStep(command)
  if ((zoom !== undefined || command === 'Terminal:find') && !currentTool) {
    // 分屏时按焦点找到目标，切换字号不会把按键发给设备或改变另一侧面板。
    const pane = event.target?.closest?.('[data-panel-key]')
    const panel = pane ? panels.get(Number(pane.dataset.panelKey)) : activePanel()
    if (!panel) return null
    event.preventDefault()
    event.stopPropagation()
    return { kind: 'panel', command, zoom, panel }
  }
  if (
    command === 'Terminal:find' ||
    zoom !== undefined ||
    (command !== 'Tab:focusOther' &&
      event.target?.closest?.(
        'input:not(.el-switch__input),textarea:not(.keyboard),select,[contenteditable=true]'
      ))
  )
    return null
  // 画布直接输入时，Ctrl+D、Ctrl+W 等仍传给远端，组合快捷键和 Command 交给宿主。
  if (
    event.target?.classList?.contains('keyboard') &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    event.key?.length === 1
  )
    return null
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat) return null
  return { kind: 'command', command }
}

export function runShortcutCommand(command, api) {
  const { tabs, terminals, selected, panels, sidebar, message, invoke } = api
  const { select, add, split, toggleAll, pin, move, remove, showTool } = api
  const tab = tabs.value.find((t) => t.key === selected.value)
  const terminal = panels.get(selected.value)
  if (command.startsWith('Tab:index')) {
    const target = tabs.value[Number(command.slice(-1)) - 1]
    if (target) select(target.key)
    return
  }
  switch (command) {
    case 'Lab:commands':
      return api.openLab('命令')
    case 'Tab:newConnection':
      return sidebar.value.edit()
    case 'Tab:loop':
      return add()
    case 'Tab:split':
      return split('row')
    case 'Tab:splitDown':
      return split('column')
    case 'View:toggleBottom':
      return sidebar.value.toggleBottom()
    case 'Terminal:toggleMode':
      return terminal?.toggleMode()
    case 'Tab:focusOther':
      return api.focusOther()
    case 'Tab:reopen':
      return api.reopen()
    case 'Tab:close':
      return remove(tab)
    case 'Tab:toggleConnection':
      return terminal?.toggle()
    case 'Tab:toggleAllConnections':
      return toggleAll(!terminals.value.some((t) => t.locked))
    case 'Window:toggleFullscreen':
      return invoke('fullscreen').catch((e) => (message.value = String(e)))
    case 'Terminal:toggleWordWrap':
      return terminal?.toggleWrap()
    case 'Terminal:saveLogAs':
      return terminal?.saveLog()
    case 'Terminal:clear':
      return terminal?.clear()
    case 'Tab:pinCurrent':
      if (tab) pin(tab)
      return
    case 'Tab:moveFirst':
    case 'Tab:moveLast':
      if (tab) {
        move(tab, command === 'Tab:moveFirst')
      }
      return
    case 'CommandEditor:open':
      return showTool('commands')
    case 'ConnectionList:toggle':
      return sidebar.value.toggle()
    case 'SerialPort:refresh':
      return sidebar.value.refresh()
    case 'Tab:prev':
    case 'Tab:next':
      if (tab) {
        const n = tabs.value.length
        select(
          tabs.value[(tabs.value.indexOf(tab) + n + (command === 'Tab:prev' ? -1 : 1)) % n].key
        )
      }
  }
}
