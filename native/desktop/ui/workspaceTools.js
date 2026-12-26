// 工具页和连接共用同一条标签序列。协议列表同时供下拉框、工作区入口和布局校验使用。
export const commandProtocols = {
  com: '串口',
  ssh: 'SSH',
  tcp: 'TCP',
  udp: 'UDP',
  telnet: 'Telnet',
  loop: '回环'
}

// 旧布局只有 commands，默认按串口恢复。其他协议用稳定 ID 去重，切换语言不改变标签身份。
export function commandTabId(protocol) {
  if (typeof protocol !== 'string' || !Object.hasOwn(commandProtocols, protocol)) return null
  return protocol === 'com' ? 'commands' : 'commands-' + protocol
}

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

export function createWorkspaceTools({ tools, tabs, selected, select, translate }) {
  let lastProtocol = 'com'
  function toolTab(tool, protocol = 'com') {
    const commands = tool === 'commands'
    const id = commands ? commandTabId(protocol) : tool
    return {
      id,
      key: id,
      tool: true,
      ...(commands ? { protocol } : {}),
      get title() {
        if (commands) return translate('desktop.editCommands', '编辑命令') + '-' + protocol.toUpperCase()
        return translate('desktop.' + id, tools[id])
      },
      connectionType: commands ? 'commandEditor' : id
    }
  }

  function openCommands(protocol, source) {
    const id = commandTabId(protocol)
    if (!id || !Object.hasOwn(tools, 'commands')) return
    lastProtocol = protocol
    // 下拉换协议 → 复用已有页或在原栏新开。不能修改原页的协议，否则会重建表格并丢失筛选。
    if (!tabs.value.some((tab) => tab.id === id)) {
      const tab = toolTab('commands', protocol)
      if (source?.secondary) tab.secondary = true
      tabs.value.push(tab)
    }
    select(id)
  }

  function showTool(id, pane) {
    if (!Object.hasOwn(tools, id)) return
    if (id === 'commands') {
      const current = tabs.value.find((t) => t.key === selected.value)
      const protocol = current?.tool ? current.protocol : current?.connectionType
      return openCommands(protocol ?? lastProtocol)
    }
    if (!tabs.value.some((tab) => tab.id === id)) {
      const tab = toolTab(id)
      if (pane?.secondary) tab.secondary = true
      tabs.value.push(tab)
    }
    select(id)
  }
  function switchTab(id) {
    const tab = tabs.value.find((t) => t.id === id)
    if (tab) select(tab.key)
  }
  return { toolTab, showTool, openCommands, switchTab }
}
