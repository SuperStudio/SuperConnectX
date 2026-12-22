// 工具页和连接共用同一条标签序列。这里只负责工具页标签的创建与切换，
// 标签列表、选中项和命令编辑器协议由工作区持有。
export function createToolLabels(platform = '') {
  return {
    doc: '使用说明',
    settings: '设置',
    shortcuts: '快捷键',
    ascii: 'ASCII 码表',
    commands: '预设命令',
    logs: '日志检索',
    ftp: 'FTP 客户端',
    ftpServer: 'FTP 服务端',
    ...(/^Win/.test(platform) ? { virtualPorts: '虚拟串口' } : {})
  }
}

export function createWorkspaceTools({ tools, tabs, selected, commandKind, select, translate }) {
  function toolTab(id) {
    return {
      id,
      key: id,
      tool: true,
      get title() {
        return translate('desktop.' + id, tools[id])
      },
      connectionType: id === 'commands' ? 'commandEditor' : id
    }
  }
  function showTool(id) {
    // 打开命令编辑器前记住当前会话协议，新命令默认沿用该协议。
    if (id === 'commands') {
      const kind = tabs.value.find((t) => t.key === selected.value)?.connectionType
      if (['com', 'telnet', 'ssh', 'tcp', 'udp', 'loop'].includes(kind)) commandKind.value = kind
    }
    if (!Object.hasOwn(tools, id)) return
    if (!tabs.value.some((tab) => tab.id === id)) tabs.value.push(toolTab(id))
    select(id)
  }
  function switchTab(id) {
    const tab = tabs.value.find((t) => t.id === id)
    if (tab) select(tab.key)
  }
  return { toolTab, showTool, switchTab }
}
