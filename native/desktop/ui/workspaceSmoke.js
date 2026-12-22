// 隐藏窗口回归编排：驱动真实 Vue/Tauri/DOM 走完多协议、侧栏、分屏、
// 旧版导入与离线布局恢复链路。状态仍由 Workspace 组件持有，这里只按步骤检查和操作。
import { portLabel, portsMonitor } from './serialPorts'
import { stateText } from './connectionState'
import { shortcutStore } from './shortcuts'
import { maxSessions, workspaceState } from './workspaceState'
import { sleep } from './wait'

export async function runWorkspaceSmoke(ctx) {
  const {
    invoke,
    nextTick,
    message,
    tabs,
    fixed,
    selected,
    pinned,
    ratio,
    panels,
    terminals,
    bottomVisible,
    connectedCount,
    sidebar,
    visible,
    add,
    remove,
    open,
    split,
    showTool,
    select,
    action,
    pin,
    disconnect,
    snapshot,
    restoreLayout,
    tools,
    checkFailures,
    profiles,
    changeProfiles,
    preferences,
    mcp
  } = ctx
  // 交错写入八个独立网格，验证断开一路不会清掉其他会话或复用旧句柄。
  const ids = []
  const openLoop = () =>
    invoke('session_open', { endpoint: { kind: 'loop' }, record: false, size: [64, 8] })
  try {
    for (let i = 0; i < maxSessions; i++) ids.push(await openLoop())
    if (
      await openLoop().then(
        () => true,
        () => false
      )
    )
      throw Error('连接上限失效')
    // 校验并发上限后保留八路进行高流量回放。
    while (ids.length > 8) await invoke('session_close', { id: ids.pop() })
    // 八路同时积累回滚，按会话核对末行和字节计数，后台不需要持续拉帧。
    const bytes = Array.from({ length: 8 }, (_, i) =>
      Array.from(new TextEncoder().encode((String.fromCharCode(65 + i) + '\r\n').repeat(2048)))
    )
    for (let round = 0; round < 8; round++) {
      await Promise.all(ids.map((id, i) => invoke('session_send', { id, data: bytes[i] })))
    }
    const first = ids.shift()
    await invoke('session_close', { id: first })
    if (
      await invoke('session_send', { id: first, data: [88] }).then(
        () => true,
        () => false
      )
    )
      throw Error('旧连接仍可写入')
    for (const [i, id] of ids.entries()) {
      let seen = 1
      const expected = bytes[i + 1].length * 8
      const deadline = performance.now() + 5000
      for (;;) {
        const f = await invoke('session_frame', { id, seen, wait: true })
        if (f?.error) throw Error(f.error)
        if (f?.rx === expected) {
          const lines = f.text.replace(/\s/g, '')
          if (f.tx !== expected || lines !== String.fromCharCode(66 + i).repeat(7))
            throw Error('终端内容串线')
          break
        }
        if (f) seen = f.revision
        if (performance.now() >= deadline) throw Error('多路回放计数超时')
      }
    }
  } finally {
    await Promise.all(ids.map((id) => invoke('session_close', { id })))
  }
  if (!document.querySelector('.empty-tabs-placeholder')) throw Error('启动没有显示原版空工作区')
  add()
  await nextTick()
  // 默认键按平台区分：macOS 应用操作使用 Command，Windows/Linux 使用 Ctrl。
  const shortcutEvent = async (action) => {
    const keys = (await shortcutStore.getDefaultShortcuts()).find(
      (row) => row.action === action
    ).keys
    const last = keys.at(-1)
    const code = /^[A-Z]$/.test(last) ? 'Key' + last : /^[0-9]$/.test(last) ? 'Digit' + last : last
    return new KeyboardEvent('keydown', {
      key: last,
      code,
      ctrlKey: keys.includes('Ctrl'),
      metaKey: keys.includes('Meta'),
      altKey: keys.includes('Alt'),
      shiftKey: keys.includes('Shift'),
      cancelable: true
    })
  }
  window.dispatchEvent(await shortcutEvent('Tab:loop'))
  await nextTick()
  if (tabs.value.length !== 2) throw Error('快捷键新建标签失败')
  const first = panels.get(tabs.value[0].key)
  const tab = document.querySelector('[data-tab-id]')
  const { clickMenu, chooseNativeItem } = await import('./replay')
  await clickMenu(tab, 'pin', ['close', 'moveToLast', 'splitToNewPanel'], 'contextmenu')
  await nextTick()
  if (!fixed.value.has(tabs.value[0].id)) throw Error('标签固定失败')
  select(tabs.value[0].key)
  window.dispatchEvent(await shortcutEvent('Tab:close'))
  if (tabs.value.length !== 2 || !fixed.value.has(tabs.value[0].id))
    throw Error('关闭标签快捷键误关固定标签')
  action(tabs.value[0].id)
  if (fixed.value.size || tabs.value.length !== 2) throw Error('取消固定误关标签')
  const toggle = document.querySelector('.layout-toggle:nth-child(2)')
  toggle.click()
  await nextTick()
  if (
    bottomVisible.value ||
    getComputedStyle(document.querySelector('.serial .bottom-controls')).display !== 'none'
  )
    throw Error('底栏未隐藏')
  toggle.click()
  await nextTick()
  showTool('ascii')
  showTool('ascii')
  await nextTick()
  if (document.querySelectorAll('[data-tab-id=ascii]').length !== 1) throw Error('工具标签重复')
  window.dispatchEvent(await shortcutEvent('Tab:close'))
  await nextTick()
  if (tabs.value.length !== 2 || first !== panels.get(tabs.value[0].key))
    throw Error('关闭工具标签重建了终端')
  // 分屏默认键按平台区分：macOS Command+D，Linux Ctrl+Alt+R，Windows Alt+Shift++。
  window.dispatchEvent(await shortcutEvent('Tab:split'))
  await nextTick()
  if (document.querySelectorAll('.panes .serial').length !== 2 || !tabs.value.every(visible))
    throw Error('双面板挂载失败')
  const divider = document.querySelector('.pane-divider')
  divider.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
  )
  await nextTick()
  if (divider.getAttribute('aria-valuenow') !== '55') throw Error('分屏比例按键无效')
  const firstPanel = document.querySelector('[data-panel-key="' + pinned.value + '"]')
  // 标题菜单移走焦点后仍应只修改固定面板。快捷键可恢复默认值。
  const otherPanel = panels.get(selected.value)
  const otherSize = otherPanel.snapshot().fontSize
  firstPanel.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  const editMenu = document.querySelector('[data-menu="编辑"]')
  editMenu.focus()
  await clickMenu(editMenu, 'fontSize')
  await chooseNativeItem('18', ['bigger', 'smaller', '14'])
  await nextTick()
  if (firstPanel.dataset.fontSize !== '18' || otherPanel.snapshot().fontSize !== otherSize)
    throw Error('分屏字号菜单修改了错误的终端')
  window.dispatchEvent(await shortcutEvent('Terminal:zoomReset'))
  await nextTick()
  if (firstPanel.dataset.fontSize !== '14' || otherPanel.snapshot().fontSize !== otherSize)
    throw Error('分屏字号重置失败')
  firstPanel.dispatchEvent(await shortcutEvent('Terminal:find'))
  await nextTick()
  if (
    !firstPanel.querySelector('.terminal-find') ||
    document.querySelectorAll('.terminal-find').length !== 1
  )
    throw Error('分屏搜索串到另一面板')
  firstPanel.querySelector('[aria-label="关闭搜索"]').click()
  // 分屏两侧连接状态不同时底栏仍共用同一高度；切换横竖分屏后按最矮面板的可用空间重新对齐。
  const assertSplitBottomAligned = async (label, expected = null) => {
    const deadline = performance.now() + 2000
    for (;;) {
      const panes = [...document.querySelectorAll('.panes.split .serial')].filter(
        (el) => el.getClientRects().length
      )
      if (panes.length === 2) {
        const rows = panes.map((el) => {
          const root = el.getBoundingClientRect()
          const bar = el.querySelector('.bottom-controls').getBoundingClientRect()
          const info = el.querySelector('.screen')
          return {
            state: el.dataset.state,
            height: bar.height,
            top: bar.top,
            bottom: root.bottom - bar.bottom,
            infoBottom: root.bottom - info.getBoundingClientRect().bottom
          }
        })
        const equal = (key) => rows.every((row) => Math.abs(row[key] - rows[0][key]) < 1)
        const expectedHeight = expected === null || Math.abs(rows[0].height - expected) < 1
        if (
          equal('height') &&
          equal('bottom') &&
          equal('infoBottom') &&
          expectedHeight &&
          rows.some((row) => row.state === 'connected') &&
          rows.some((row) => row.state === 'disconnected')
        )
          return rows
        if (performance.now() > deadline)
          throw Error(label + '分屏底栏高度或底边不一致 ' + JSON.stringify(rows))
      } else if (performance.now() > deadline) {
        throw Error(label + '分屏面板数量异常 ' + panes.length)
      }
      await sleep(20)
    }
  }
  const splitTabs = terminals.value.filter(visible)
  await panels.get(splitTabs[0].key).toggle()
  await nextTick()
  if (!splitTabs[0].connected || splitTabs[1].connected)
    throw Error('分屏对齐用例的连接状态准备失败')
  await assertSplitBottomAligned('左右')
  // 手动高度同样共享；双击分隔条后两侧一起回到自动高度。
  panels.get(pinned.value).setBottomHeight(320)
  await nextTick()
  await assertSplitBottomAligned('左右共享手动高度', 320)
  firstPanel
    .querySelector('.vertical-splitter')
    .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await nextTick()
  const resetBars = await assertSplitBottomAligned('左右双击重置')
  if (Math.abs(resetBars[0].height - 320) < 1) throw Error('分屏底栏双击未重置高度')
  split('column')
  await nextTick()
  if (getComputedStyle(document.querySelector('.panes')).flexDirection !== 'column')
    throw Error('上下分屏失败')
  await assertSplitBottomAligned('上下')
  split('column')
  await nextTick()
  if (pinned.value !== null || first !== panels.get(tabs.value[0].key))
    throw Error('分屏重建了终端')
  remove(tabs.value[0])
  await nextTick()
  if (!(await panels.get(selected.value).smoke())) return false
  // MCP 回归独占内存回环，不访问真实设备或开发者的服务。
  await open({ label: 'MCP 回环', endpoint: { kind: 'loop' } })
  const lab = tabs.value.find((t) => t.key === selected.value)
  const label = 'MCP 临时配置'
  await changeProfiles('add', { profile: { label, endpoint: { kind: 'loop' } } })
  try {
    await mcp.smoke()
  } finally {
    await changeProfiles('delete', { label })
    await remove(lab)
  }
  // 切走后由独立的后台检查释放会话，不能依赖活动画布的轮询。
  const { tcp } = await invoke('smoke_ports')
  await open({ label: '断线回归', endpoint: { kind: 'tcp', host: '127.0.0.1', port: tcp } })
  await nextTick()
  const remote = tabs.value.find((t) => t.key === selected.value)
  if (!remote.session || !remote.locked) throw Error('后台测试未建立连接')
  showTool('ascii')
  await nextTick()
  await invoke('session_send', { id: remote.session, data: [0] })
  const releasedBy = performance.now() + 4000
  while (remote.locked) {
    if (performance.now() > releasedBy) throw Error('后台设备断线未释放占用')
    await checkFailures()
    await sleep(20)
  }
  const lost = [...document.querySelectorAll('.notification-item.warning')].find((card) =>
    card.textContent.includes('127.0.0.1:' + tcp)
  )
  if (remote.session || remote.connected || !lost || message.value || selected.value !== 'ascii')
    throw Error('后台断线未提示或抢占了活动标签')
  remove(tabs.value.find((t) => t.id === 'ascii'))
  message.value = ''
  await panels.get(remote.key).toggle()
  await nextTick()
  if (!remote.connected) throw Error('断线后重连失败')
  const lastId = remote.session
  await remove(remote)
  await nextTick()
  if (
    tabs.value.includes(remote) ||
    (await invoke('session_send', { id: lastId, data: [1] }).then(
      () => true,
      () => false
    ))
  )
    throw Error('关闭连接标签后会话仍可写入')
  // 同一个端口的双击事件可能在建连完成前到达。断开重开也只能保留一张标签。
  const device = portsMonitor.devices.value[0]?.path
  if (device) {
    const fixture = { label: '伪串口', endpoint: { kind: 'serial', name: device, baud: 9600 } }
    await Promise.all([open(fixture), open(fixture)])
    await nextTick()
    const ports = () => tabs.value.filter((t) => t.comName === device)
    const port = ports()[0]
    if (ports().length !== 1 || !port.connected) throw Error('重复打开串口未复用会话')
    const session = port.session
    const assertPort = (phase) => {
      const card = document.querySelector('.serial-port-card')
      const tab = document.querySelector('.tab-item.active')
      const state = document.querySelector('[data-panel-key="' + port.key + '"]')
      if (
        portLabel(device) !== 'COM1' ||
        card?.querySelector('.conn-name')?.textContent !== 'COM1' ||
        card.querySelector('.conn-name').title !== device ||
        card.dataset.state !== phase ||
        !tab?.querySelector('.connection-dot.' + phase) ||
        state?.dataset.state !== phase ||
        state.querySelector('.session-info') ||
        !document.querySelector('.session-counters')?.title.includes(portLabel(device)) ||
        !tab?.querySelector('.tab-device-name')?.textContent.includes(portLabel(device)) ||
        document.querySelector('.serial-port-card .port-state')?.textContent !== stateText[phase] ||
        connectedCount.value !== Number(phase === 'connected')
      )
        throw Error(
          '侧栏、标签与收发计数的串口状态不一致 ' +
            [phase, state?.dataset.state, document.querySelector('.session-counters')?.title].join(
              ' / '
            )
        )
    }
    assertPort('connected')
    const group = document.querySelector('.serial-port-card').closest('.connection-group')
    const list = group.querySelector('.connection-group-list')
    for (const expanded of [false, true]) {
      group.querySelector('.section-header').click()
      await nextTick()
      if ((getComputedStyle(list).display !== 'none') !== expanded || port.session !== session)
        throw Error('串口分组折叠状态或会话异常')
    }
    document.querySelector('[data-panel-key="' + port.key + '"] .edit-syntax').click()
    const deadline = performance.now() + 6000
    while (
      !document.querySelector('.syntax-page .left-panel-header button')?.getClientRects().length
    ) {
      if (performance.now() > deadline) throw Error('底栏没有打开高亮规则编辑器')
      await sleep(25)
    }
    select(port.key)
    await nextTick()
    assertPort('connected')
    // 模拟设备暂时漏扫，已经建立的会话仍由驱动决定何时结束。
    const devices = portsMonitor.devices.value
    portsMonitor.devices.value = []
    await nextTick()
    if (
      !port.connected ||
      portLabel(device) !== 'COM1' ||
      !document.querySelector('.serial[data-state="connected"]')
    )
      throw Error('设备漏扫误断开串口')
    portsMonitor.devices.value = devices
    await nextTick()
    await open(fixture)
    if (port.session !== session) throw Error('打开已连接串口时重新拨号')
    await disconnect(device)
    await nextTick()
    assertPort('disconnected')
    await open({ ...fixture, endpoint: { ...fixture.endpoint, baud: 230400 } })
    await nextTick()
    assertPort('connected')
    if (
      ports().length !== 1 ||
      !port.connected ||
      port.session === session ||
      panels.get(port.key).snapshot().endpoint.baud !== 230400
    )
      throw Error('断开后重连未复用原标签或未应用新配置')
    // 隐藏串口类型时，已保存的同设备连接从侧栏消失；离线配置保留，已打开会话不断开。
    const savedSerial = {
      label: '串口配置',
      endpoint: { kind: 'serial', name: device, baud: 230400 }
    }
    await changeProfiles('add', { profile: savedSerial })
    await nextTick()
    const previousPreferences = preferences.value
    const connectionNames = () =>
      [...document.querySelectorAll('.connection-card:not(.serial-port-card) .conn-name')].map(
        (node) => node.textContent
      )
    try {
      if (!connectionNames().includes('串口配置') || !connectionNames().includes('测试端口'))
        throw Error('串口配置未出现在侧栏')
      preferences.value = { ...previousPreferences, visiblePortTypes: [] }
      await nextTick()
      if (
        connectionNames().includes('串口配置') ||
        !connectionNames().includes('测试端口') ||
        document.querySelector('.serial-port-card') ||
        !port.connected
      )
        throw Error('隐藏串口类型后连接列表未同步或误断开')
      // 当前会话的串口仍保留为唯一选中项，其他隐藏设备不进入下拉；新建连接下拉全部按类型过滤。
      const picker = document.querySelector('[data-panel-key="' + port.key + '"] .port-picker')
      if (
        !picker ||
        picker.options.length !== 2 ||
        !picker.selectedOptions[0]?.textContent.includes('COM1')
      )
        throw Error('隐藏串口类型后终端串口选择器未保留当前设备或未过滤')
      await sidebar.value.edit()
      const dialogDeadline = performance.now() + 4000
      while (!document.querySelector('.connection-dialog select[aria-label="配置串口"]')) {
        if (performance.now() > dialogDeadline) throw Error('新建连接串口下拉未挂载')
        await sleep(20)
      }
      const dialogOptions = [
        ...document.querySelector('.connection-dialog select[aria-label="配置串口"]').options
      ].map((option) => option.textContent.trim())
      if (dialogOptions.length !== 1 || !dialogOptions[0].includes('没有可显示的串口'))
        throw Error('新建连接串口下拉未跟随类型筛选 ' + JSON.stringify(dialogOptions))
      const newHistory = document.querySelector('.connection-dialog select[aria-label="终端回滚"]')
      const newHistoryValues = [...(newHistory?.options ?? [])].map((option) => option.value)
      if (
        !newHistory ||
        newHistoryValues.join(',') !== '-1,0,1000,3000,10000' ||
        newHistory.value !== '3000'
      )
        throw Error(
          '新建连接终端回滚选项或默认 3,000 行异常 ' +
            newHistory?.value +
            ' ' +
            newHistoryValues.join(',')
        )
      document.querySelector('.connection-dialog .el-dialog__footer button:first-of-type').click()
      await nextTick()
      preferences.value = previousPreferences
      await nextTick()
      if (!connectionNames().includes('串口配置') || !document.querySelector('.serial-port-card'))
        throw Error('重新显示串口类型后连接未恢复')
    } finally {
      preferences.value = previousPreferences
      await changeProfiles('delete', { label: '串口配置' })
      await nextTick()
    }
    await remove(port)
  }
  // 验证共享侧栏真实 DOM 与 Rust 配置同步，搜索结果和编辑动作跨标签可见。
  const test = { label: '工作区回环', endpoint: { kind: 'loop' }, history: 1000 }
  await changeProfiles('add', { profile: test })
  await nextTick()
  const search = document.querySelector('.sidebar-search input')
  search.value = '工作区'
  search.dispatchEvent(new Event('input'))
  await nextTick()
  if (document.querySelectorAll('.connection-card').length !== 1) throw Error('连接搜索失败')
  const item = document.querySelector('.connection-card')
  item.dispatchEvent(new MouseEvent('dblclick'))
  await nextTick()
  const until = performance.now() + 3500
  while (!tabs.value.some((t) => t.connected)) {
    if (performance.now() > until) throw Error('侧栏回环启动失败')
    await invoke('profiles', { change: { action: 'list' } })
  }
  await panels.get(selected.value).toggle()
  // 走真实的编辑弹窗和提交事件，确认 Rust 落盘后才检查筛选结果。
  await sidebar.value.edit(test)
  const deadline = performance.now() + 3000
  while (!document.querySelector('.connection-dialog .profile-name input')) {
    if (performance.now() > deadline) throw Error('连接弹窗未挂载')
    await sleep(15)
  }
  const { checkActionStyles } = await import('./replay')
  checkActionStyles(
    '.connection-dialog .submit-btn',
    '.connection-dialog .el-dialog__footer button:first-of-type'
  )
  const field = document.querySelector('.connection-dialog .profile-name input')
  const historySelect = document.querySelector('.connection-dialog select[aria-label="终端回滚"]')
  if (!historySelect || historySelect.value !== '1000')
    throw Error('编辑连接未保留单连接回滚档位 ' + historySelect?.value)
  field.value = '新名称'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  historySelect.value = '10000'
  historySelect.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  document.querySelector('.connection-dialog .submit-btn').click()
  while (document.querySelectorAll('.connection-card').length) {
    if (performance.now() > deadline) throw Error('连接弹窗保存失败')
    await sleep(15)
  }
  await nextTick()
  if (document.querySelectorAll('.connection-card').length) throw Error('配置改名未同步')
  if (profiles.value.find((p) => p.label === '新名称')?.history !== 10000)
    throw Error('连接弹窗回滚档位未写入配置')
  await changeProfiles('delete', { label: '新名称' })
  // 从旧版导入的离线端口可以直接编辑。走实际表单，防止数字字段被浏览器转成字符串。
  await sidebar.value.edit(profiles.value.find((p) => p.label === '测试端口'))
  await nextTick()
  const { checkSerialDialog } = await import('./replay')
  await checkSerialDialog(
    nextTick,
    () => profiles.value.find((p) => p.label === '测试端口')?.endpoint
  )
  // 用与正式启动相同的序列化和重建过程，不接触用户的本地存储。
  for (const tab of [...tabs.value]) await remove(tab)
  if (tabs.value.length) throw Error('用例结束后有未清理连接')
  add()
  await nextTick()
  pin(tabs.value[0])
  panels.get(selected.value).zoom(1)
  split('row')
  showTool('doc')
  await nextTick()
  const saved = JSON.stringify(snapshot())
  fixed.value.clear()
  for (const tab of [...tabs.value]) await remove(tab)
  await nextTick()
  await restoreLayout(workspaceState(JSON.parse(saved), tools))
  await nextTick()
  if (
    selected.value !== 'doc' ||
    pinned.value !== tabs.value[0].key ||
    ratio.value !== 0.55 ||
    !fixed.value.has(tabs.value[0].id) ||
    panels.get(pinned.value).snapshot().fontSize !== 15 ||
    tabs.value.some((t) => t.session || t.locked)
  )
    throw Error('离线工作区恢复失败')
  await remove(tabs.value.at(-1))
  await nextTick()
  if (selected.value !== tabs.value[1].key) throw Error('工具关闭后未返回原活动标签')
  return true
}
