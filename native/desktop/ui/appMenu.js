import { editableLog } from './journalEdit'

// 桌面菜单动作分发。导入/退出等系统动作仍使用 invoke 契约；面板相关动作统一转发给 Workspace。
export function createAppActions({
  invoke,
  maintenance,
  confirm,
  reportError,
  importFailed = reportError,
  storage = globalThis.localStorage,
  reload,
  toggleBlack,
  desktop,
  about,
  transferVisible,
  migrating,
  panel,
  logViewer,
  startManualCheck,
  issuesUrl
}) {
  async function openLink(link) {
    try {
      await invoke('open_project_link', { link })
    } catch (e) {
      reportError(String(e))
    }
  }
  async function menuAction(action, anchor) {
    if (['appDir', 'dataDir', 'enableCx', 'exit'].includes(action)) {
      return invoke('desktop_action', { action }).catch((e) => reportError(String(e)))
    }
    if (action === 'lab' || action === 'palette') return panel.value.openLab(action === 'palette' ? '命令' : undefined)
    if (action === 'font') return panel.value.chooseFont(anchor)
    if (action === 'fontSize') return panel.value.chooseFontSize(anchor)
    if (['supercom', 'legacyBackup'].includes(action)) {
      try {
        await confirm(
          action === 'supercom'
            ? '合并预设命令并覆盖同名高亮规则。导入前自动备份，完成后重新加载。'
            : '选择可信的 1.x 日期备份目录。合并连接和命令，覆盖设置、快捷键、普通发送历史和过滤条件。历史可能含明文。导入前自动备份，完成后重新加载。',
          '确认导入'
        )
        const result = await maintenance(action)
        // 只有导入成功才写入界面配置并重载；取消或关闭确认框不算错误，不向用户报错。
        if (result?.success) {
          for (const [key, value] of Object.entries(result.ui || {}))
            storage.setItem(key, JSON.stringify(value))
          globalThis.sessionStorage?.setItem('scx.imported', '1')
          reload()
        }
      } catch (e) {
        if (e !== 'cancel' && e !== 'close') importFailed(String(e))
      }
      return
    }
    if (action === 'configZip') {
      transferVisible.value = true
      return
    }
    if (action === 'migrate') {
      migrating.value = true
      return
    }
    if (action === 'toggleEdit') {
      editableLog.value = !editableLog.value
      return
    }
    if (action === 'toggleBlack') return toggleBlack(desktop.value)
    if (action === 'about') {
      about.value = true
      return
    }
    if (action === 'checkUpdate') {
      return startManualCheck()
    }
    if (action === 'feedback') return openLink(issuesUrl)
    if (action === 'open') {
      panel.value.showTool('logs')
      return logViewer.open(false)
    }
    if (
      [
        'doc',
        'ascii',
        'logs',
        'ftp',
        'ftpServer',
        'virtualPorts',
        'commands',
        'settings',
        'shortcuts'
      ].includes(action)
    )
      return panel.value.showTool(action)
    if (['column', 'row'].includes(action)) panel.value.split(action)
    else if (
      [
        'create',
        'add',
        'reopen',
        'focusOther',
        'toggleSidebar',
        'toggleBottom',
        'saveLog',
        'showFind',
        'toggleWrap',
        'toggleMode',
        'toggleNumbers',
        'importConnections'
      ].includes(action)
    )
      await panel.value[action]()
  }
  return { openLink, menuAction }
}
