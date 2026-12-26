// 隐藏窗口回归编排：驱动真实 Vue/Tauri/DOM 走完多协议、侧栏、分屏、
// 旧版导入与离线布局恢复链路。状态仍由 Workspace 组件持有，这里只按步骤检查和操作。
import { portLabel, portsMonitor } from './serialPorts'
import { stateText } from './connectionState'
import { shortcutStore } from './shortcuts'
import { maxSessions, workspaceState } from './workspaceState'
import { deadlineAfter, sleep, waitUntil } from './wait'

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
    preferences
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
  // 单独 click 无法复现关闭按钮的 mousedown 冒泡导致先切页的问题。
  const secondKey = selected.value
  add(false)
  await nextTick()
  const tabButton = (id) => document.querySelector('[data-tab-id="' + id + '"]')
  const closeButton = tabButton(tabs.value.at(-1).id).querySelector('.tab-action-btn')
  closeButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  if (selected.value !== secondKey) throw Error('按下后台关闭按钮切换了当前页')
  closeButton.click()
  await nextTick()
  if (selected.value !== secondKey || tabs.value.length !== 2)
    throw Error('关闭后台标签抢走了活动页')
  await replayPaneDrag(ctx, tabButton, shortcutEvent)
  const tab = document.querySelector('[data-tab-id]')
  const { clickMenu, chooseNativeItem } = await import('./replay')
  await clickMenu(
    tab,
    'pin',
    ['close', 'moveToLast', 'splitToNewPanel', 'appearance'],
    'contextmenu'
  )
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
  const otherKey = selected.value
  const otherPanel = panels.get(otherKey)
  const otherSize = otherPanel.snapshot().fontSize
  firstPanel.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  const editMenu = document.querySelector('[data-menu="编辑"]')
  editMenu.focus()
  await clickMenu(editMenu, 'fontSize')
  await chooseNativeItem('18', ['bigger', 'smaller', '14'])
  await nextTick()
  if (firstPanel.dataset.fontSize !== '18' || otherPanel.snapshot().fontSize !== otherSize)
    throw Error('分屏字号菜单修改了错误的终端')
  const beforeWrap = first.snapshot().wrap
  const otherWrap = otherPanel.snapshot().wrap
  await clickMenu(editMenu, 'toggleWrap')
  await nextTick()
  if (first.snapshot().wrap === beforeWrap || otherPanel.snapshot().wrap !== otherWrap)
    throw Error('分屏菜单换行串到另一侧')
  window.dispatchEvent(await shortcutEvent('Terminal:toggleWordWrap'))
  await nextTick()
  if (first.snapshot().wrap !== beforeWrap || otherPanel.snapshot().wrap !== otherWrap)
    throw Error('分屏换行快捷键未跟随操作侧')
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
  const lower = document.querySelector('[data-panel-key="' + otherKey + '"]')
  if (lower.getBoundingClientRect().top < firstPanel.getBoundingClientRect().bottom + 32)
    throw Error('上下分屏未给第二栏留出标签高度')
  await assertSplitBottomAligned('上下')
  lower.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  split('column')
  await nextTick()
  if (pinned.value !== null || first !== panels.get(tabs.value[0].key))
    throw Error('分屏重建了终端')
  remove(tabs.value[0])
  await nextTick()
  if (!(await panels.get(selected.value).smoke())) return false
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
    await invoke('smoke_cli', { opened: true })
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
    await invoke('smoke_cli', { opened: false })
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
  await nextTick()
  const recent = document.querySelector('.frequent')
  const favorite = recent?.querySelector('button[aria-label="收藏"]')
  if (!favorite || !recent.textContent.includes(test.label)) throw Error('最近连接未同步')
  favorite.click()
  await nextTick()
  if (!recent.querySelector('button[aria-label="取消收藏"]')) throw Error('设备收藏未保留')
  recent.querySelector('button[title="置顶"]').click()
  await nextTick()
  if (!recent.querySelector('button[title="取消置顶"]')) throw Error('设备置顶未保留')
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
  tabs.value[0].nickname = '调试设备'
  tabs.value[0].color = '#17977a'
  const saved = JSON.stringify(snapshot())
  fixed.value.clear()
  for (const tab of [...tabs.value]) await remove(tab)
  await nextTick()
  await restoreLayout(workspaceState(JSON.parse(saved), tools))
  await nextTick()
  if (
    selected.value !== 'doc' ||
    pinned.value !== tabs.value[1].key ||
    !tabs.value[1].secondary ||
    !document.querySelector('.tool-pane[data-pane="panel-0"]')?.getClientRects().length ||
    ratio.value !== 0.55 ||
    !fixed.value.has(tabs.value[0].id) ||
    tabs.value[0].nickname !== '调试设备' ||
    tabs.value[0].color !== '#17977a' ||
    panels.get(tabs.value[0].key).snapshot().fontSize !== 15 ||
    tabs.value.some((t) => t.session || t.locked)
  )
    throw Error('离线工作区恢复失败')
  await remove(tabs.value.at(-1))
  await nextTick()
  if (selected.value !== tabs.value[0].key || pinned.value !== tabs.value[1].key)
    throw Error('关闭工具页没有恢复同栏终端或影响了另一栏')
  return true
}

// 复用真实回环与菜单，验证从 UI 到共享核心的往返以及离线预演不产生写入。
// 后台 WebView 可以一直不派发动画帧，Vue 的确认框因此停在 enter-from 或 leave-from。
// 测试期间保留原生帧调度，用计时器给未收到帧的回调补一次机会。两条路径只执行一次，
// 仍要等真实遮罩消失并检查后续菜单命中，不能手动移除弹层。
async function withDialogFrames(action) {
  const request = window.requestAnimationFrame
  const cancel = window.cancelAnimationFrame
  const pending = new Map()
  const release = (id) => {
    cancel.call(window, id)
    clearTimeout(pending.get(id))
    pending.delete(id)
  }
  window.requestAnimationFrame = (callback) => {
    const run = (time) => {
      if (!pending.has(id)) return
      release(id)
      callback(time)
    }
    const id = request.call(window, run)
    pending.set(
      id,
      setTimeout(() => run(performance.now()), 32)
    )
    return id
  }
  window.cancelAnimationFrame = release
  try {
    await action()
  } finally {
    window.requestAnimationFrame = request
    window.cancelAnimationFrame = cancel
  }
}

async function replayLab({ openLab, invoke, nextTick, session, original, terminal, clickMenu }) {
  openLab('监视')
  await waitUntil(() => document.querySelector('.lab .targets input'), deadlineAfter(6000), {
    message: '调试台目标未挂载'
  })
  const lab = document.querySelector('.lab')
  const checkbox = lab.querySelector('.targets input')
  if (!checkbox.checked) checkbox.click()
  await nextTick()
  lab.querySelector('button.primary').click()
  await waitUntil(
    () => lab.querySelector('header').textContent.includes('停止监视'),
    deadlineAfter(3000)
  )
  const [packet] = await invoke('lab_tool', {
    request: {
      action: 'prepare',
      encoding: 'utf8',
      variables: [],
      steps: [{ send: 'temp=42', expect: 'temp=42' }]
    }
  })
  await invoke('lab_feed', { id: session, action: 'capture' })
  const verdict = await invoke('lab_step', { id: session, packet: { ...packet, keepReply: true } })
  if (verdict.status !== 'passed' || !verdict.reply?.includes('temp=42'))
    throw Error('调试台回环等待应答失败')
  const data = await invoke('lab_feed', { id: session, action: 'finish' })
  const generated = await invoke('lab_tool', {
    request: { action: 'recording', data, script: true }
  })
  if (
    data.frames.length !== 2 ||
    !data.frames[0].tx ||
    data.frames[1].tx ||
    generated[0]?.send !== '74 65 6D 70 3D 34 32 0D 0A'
  )
    throw Error('抓包转脚本字节不符')
  await waitUntil(
    () => lab.querySelector('.scope')?.textContent.includes('当前 42'),
    deadlineAfter(5000),
    { message: '调试台回环曲线未更新' }
  )
  lab.querySelector('header button').click()
  await nextTick()
  const press = (name) => {
    const button = [...lab.querySelectorAll('button')].find((b) => b.textContent.trim() === name)
    if (!button || button.disabled) throw Error('调试台按钮不可用 ' + name)
    button.click()
  }
  await waitUntil(() => original.tx > 0, deadlineAfter(3000), { message: '回环未收到写回执' })
  const priorBytes = original.tx
  const secondary = (op) =>
    invoke('lab_tool', { request: { action: 'terminalWindow', op, id: session } })
  await secondary('open')
  try {
    await secondary('open')
    const deadline = deadlineAfter(9000)
    while (!(await secondary('status'))) {
      if (performance.now() > deadline) throw Error('独立窗口未能读取同一会话')
      await sleep(40)
    }
  } finally {
    await secondary('close')
  }
  if (original.tx !== priorBytes) throw Error('打开独立窗口意外发送了数据')
  press('CLI')
  await waitUntil(
    () => lab.querySelector('.cli-empty') || lab.querySelector('[aria-label="CLI 后台会话"]'),
    deadlineAfter(4000),
    { message: 'CLI 会话列表未就绪' }
  )
  if (!lab.querySelector('.cli-sessions')?.textContent.includes('cx guide agent --json'))
    throw Error('调试台缺少离线 AI 指南入口')
  const hasBackground = !!lab.querySelector('[aria-label="CLI 后台会话"]')
  if (hasBackground) {
    press('开始查看')
    await waitUntil(
      () => lab.querySelector('.cli-output')?.textContent.includes('CX-READ'),
      deadlineAfter(4500),
      { message: '没有读到 CLI 伪串口的接收数据' }
    )
    lab.querySelector('.cli-sessions input[type=checkbox]').click()
    await waitUntil(
      () => lab.querySelector('.cli-output')?.textContent.includes('43 58 2D 52 45 41 44'),
      deadlineAfter(2000),
      { message: 'CLI 原始字节转换不一致' }
    )
    press('停止查看')
  }
  if (original.tx !== priorBytes) throw Error('查看 CLI 时意外写入原会话')
  press('示波')
  await nextTick()
  press('开始示波')
  await waitUntil(
    () => lab.querySelector('header').textContent.includes('示波中'),
    deadlineAfter(3500),
    { message: '示波订阅未启动' }
  )
  const watchTx = await invoke('lab_step', { id: session, packet })
  if (watchTx.status !== 'passed') throw Error('旁路示波影响原会话的应答')
  await waitUntil(
    () => lab.querySelector('.instrument .measures')?.textContent.includes('9 B'),
    deadlineAfter(4500),
    { message: '接收字节未进入示波图' }
  )
  for (const label of ['频次', '间隔', '字节', '分布']) {
    press(label)
    await nextTick()
    if (!lab.querySelector('[aria-label="' + label + '图"]')) throw Error('未切换到' + label)
  }
  press('暂停显示')
  await nextTick()
  press('继续显示')
  await nextTick()
  press('停止示波')
  await waitUntil(() => original.tx === priorBytes + 9, deadlineAfter(3500), {
    message: '示波过程中发生额外写入'
  })
  const source = lab.querySelector('[aria-label=示波数据源]')
  await waitUntil(() => !source.disabled, deadlineAfter(3000))
  // 不带换行的双通道 i16 小端样本，4096 点/秒。设备静默后换通道也必须立即重算，不能沿用 A 的频谱。
  source.value = 'raw'
  source.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  press('开始示波')
  await waitUntil(
    () => lab.querySelector('header').textContent.includes('示波中'),
    deadlineAfter(3500)
  )
  const raw = Array.from({ length: 64 }, (_, i) => [
    [67, 68, 67, 66][i % 4],
    0,
    [67, 68, 69, 68, 67, 66, 65, 66][i % 8],
    0
  ]).flat()
  await invoke('session_send', { id: session, data: raw })
  const measurements = () => lab.querySelector('.instrument .measures')?.textContent
  await waitUntil(() => measurements()?.includes('1024 Hz'), deadlineAfter(4500), {
    message: '二进制示波 A 通道主频有误'
  })
  press('测量通道')
  await nextTick()
  const channel = lab.querySelector('select[aria-label="测量通道"]')
  channel.value = 'B'
  channel.dispatchEvent(new Event('change', { bubbles: true }))
  await waitUntil(() => measurements()?.includes('512 Hz'), deadlineAfter(3500), {
    message: '静默切换后测量仍为 A 通道'
  })
  press('停止示波')
  await nextTick()
  await waitUntil(() => !source.disabled, deadlineAfter(3000))
  source.value = 'demo'
  source.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  press('开始示波')
  await waitUntil(
    () => lab.querySelector('.instrument .measures')?.textContent.includes('128 Hz'),
    deadlineAfter(3500),
    { message: '演示信号主频异常' }
  )
  press('频谱')
  await nextTick()
  if (!lab.querySelector('[aria-label="频谱图"] path')) throw Error('未渲染 FFT')
  press('停止示波')
  press('协议')
  await nextTick()
  press('解析 HEX')
  await waitUntil(() => lab.textContent.includes('"A":1'), deadlineAfter(3500), {
    message: '协议字段解析错误'
  })
  press('诊断')
  await nextTick()
  press('使用通用模板')
  await nextTick()
  const editor = lab.querySelector('[aria-label="日志模板 JSON"]')
  const sample = JSON.parse(editor.value)
  if (sample.version !== 1 || sample.timings[0].name !== 'job') throw Error('通用模板缺失')
  await waitUntil(() => lab.textContent.includes('已校验'), deadlineAfter(3500))
  editor.value = JSON.stringify(sample)
  editor.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  press('校验模板')
  await waitUntil(() => lab.textContent.includes('已校验'), deadlineAfter(3500))
  // 用内存文件走浏览器读取、Tauri 校验和分析全链路。避免触发系统文件选择框。
  const pick = (label, text) => {
    const input = lab.querySelector('[aria-label="' + label + '"]')
    Object.defineProperty(input, 'files', {
      value: [new File([text], 'test.txt')],
      configurable: true
    })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    Reflect.deleteProperty(input, 'files')
  }
  sample.timings[0].limitMs = 1
  sample.metrics.push({ name: '回环状态', type: 'text', pattern: '^(?P<value>CX-READ)$' })
  pick('导入日志模板', JSON.stringify(sample))
  await waitUntil(() => !editor.isConnected, deadlineAfter(3500))
  const dashboard = () => lab.querySelector('[aria-label="设备仪表盘"]')
  if (hasBackground) {
    const select = () => lab.querySelector('[aria-label="仪表盘会话"]')
    const background = () =>
      Array.from(select()?.options || []).find((o) => o.textContent.includes('CLI ·'))
    await waitUntil(background, deadlineAfter(3500), { message: '仪表盘未列出后台会话' })
    select().value = background().value
    select().dispatchEvent(new Event('change', { bubbles: true }))
    await waitUntil(() => dashboard()?.textContent.includes('CX-READ'), deadlineAfter(3500), {
      message: '仪表盘未从 CLI 后台读取完整行'
    })
  }
  pick(
    '诊断日志',
    '2000 INFO [pump] temp=25\n10 INFO [pump] begin job=1 temp=20\n12 INFO [pump] done job=1 temp=81 mode=2'
  )
  await nextTick()
  press('分析事件')
  const templateResult = () => lab.querySelector('[aria-label="模板分析结果"]')
  await waitUntil(() => templateResult()?.textContent.includes('超限 1'), deadlineAfter(3500), {
    message: '外部模板的任务耗时未生效'
  })
  if (
    !dashboard()?.textContent.includes('故障') ||
    !dashboard().textContent.includes('超过上限') ||
    !dashboard().querySelector('svg path') ||
    dashboard().textContent.includes('CX-READ')
  )
    throw Error('仪表盘告警、曲线或离线来源隔离错误')
  const segment = dashboard().querySelector('[aria-label="仪表盘来源"]')
  segment.selectedIndex = 1
  segment.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  if (!dashboard().textContent.includes('25') || dashboard().textContent.includes('故障'))
    throw Error('切换计时段后仪表盘沿用了其他段的读数')
  press('done · 1')
  await nextTick()
  if (!lab.textContent.includes('时间线 · 1 行') || !lab.textContent.includes('2 ms · 超限'))
    throw Error('模板事件筛选或耗时显示错误')
  press('移除模板')
  await nextTick()
  if (dashboard() || templateResult() || !lab.textContent.includes('默认诊断'))
    throw Error('移除模板后仍显示旧结果')
  press('改用监视')
  await nextTick()
  press('任务')
  await nextTick()
  press('＋ 添加规则')
  await nextTick()
  if (lab.querySelectorAll('[aria-label=应答匹配类型]').length !== 2)
    throw Error('未创建多条应答规则')
  const suiteJob = {
    kind: 'suite',
    sn: 'TEST1',
    firmware: 'V1',
    suite: { name: 'check', cases: [{ name: 'loop', steps: [{ send: 'TEST', expect: 'TEST' }] }] }
  }
  // 强制停止先抵达，再发同一令牌的启动请求。后面的 TX 总量同时检查没有迟到的写入。
  const cancelled = { id: session, token: 'smoke-cancelled' }
  await invoke('lab_tool', { request: { action: 'cancelTask', ...cancelled } })
  let rejected = false
  try {
    await invoke('lab_tool', {
      request: { action: 'task', ...cancelled, encoding: 'utf8', job: suiteJob }
    })
  } catch (e) {
    if (!String(e).includes('任务已取消')) throw e
    rejected = true
  }
  if (!rejected) throw Error('停止先到的任务仍然启动')
  const result = await invoke('lab_tool', {
    request: { action: 'task', id: session, token: 'smoke', encoding: 'utf8', job: suiteJob }
  })
  if (result.status !== 'PASS') throw Error('测试套件回环失败 ' + JSON.stringify(result))
  await waitUntil(() => original.tx === priorBytes + raw.length + 15, deadlineAfter(3500), {
    message: '套件发送字节数不匹配'
  })
  const sentBytes = original.tx
  press('模拟')
  await nextTick()
  press('启动模拟器')
  await waitUntil(() => lab.querySelector('.simulator-address'), deadlineAfter(4000), {
    message: '本机模拟器未启动'
  })
  const port = Number(lab.querySelector('.simulator-address').textContent.split(':')[1])
  // 测试窗口只允许连父进程指定的端口。这里检查实际监听状态，动态端口的 TCP 收发由 MockHost 原生用例覆盖。
  const hostStatus = () => invoke('lab_tool', { request: { action: 'simulator', op: 'status' } })
  if (!port || (await hostStatus()) !== port) throw Error('模拟器地址与实际监听端口不一致')
  press('停止模拟器')
  await waitUntil(() => !lab.querySelector('.simulator-address'), deadlineAfter(4000))
  if ((await hostStatus()) !== null) throw Error('模拟器未释放监听')
  press('抓包')
  await nextTick()
  press('开始抓包')
  await waitUntil(
    () => lab.querySelector('header').textContent.includes('抓包中'),
    deadlineAfter(4000)
  )
  const response = await invoke('lab_step', { id: session, packet })
  if (response.status !== 'passed' || response.reply) throw Error('回环应答或默认隐私设置错误')
  press('停止抓包')
  await waitUntil(() => lab.querySelectorAll('.lab-block').length === 2, deadlineAfter(4000), {
    message: '未展示双向抓包'
  })
  press('转为脚本')
  await waitUntil(
    () => lab.querySelector('.lab-step input')?.value === generated[0].send,
    deadlineAfter(4000),
    { message: '录制内容未转到脚本编辑器' }
  )
  // 生成的脚本是原始 HEX，恢复普通文本步骤以继续核对默认行尾。
  const hex = lab.querySelector('.lab-step input[type=checkbox]')
  if (!hex.checked) throw Error('录制步骤应保留原始字节')
  hex.click()
  const ending = lab.querySelector('.lab-step select')
  ending.selectedIndex = 0
  ending.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  await waitUntil(() => original.tx > sentBytes, deadlineAfter(3000), {
    message: '没有收到录制用发送回执'
  })
  const recordedBytes = original.tx
  press('脚本')
  await nextTick()
  const step = lab.querySelector('.lab-step input')
  step.value = 'AT'
  step.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  press('预演')
  await waitUntil(
    () => lab.querySelector('pre')?.textContent.includes('4 B'),
    deadlineAfter(3000),
    { message: '脚本预演未包含 CRLF' }
  )
  press('报文')
  await nextTick()
  press('生成 / 解析')
  await waitUntil(() => lab.textContent.includes('01 03 00 00 00 02 C4 0B'), deadlineAfter(3000), {
    message: 'Modbus 生成的请求错误'
  })
  const offline = await invoke('lab_tool', {
    request: {
      action: 'trace',
      files: ['[12:01:00] OK', '[12:02:00] OK'],
      compare: true,
      ignoreTime: true
    }
  })
  if (offline.length || original.tx !== recordedBytes) throw Error('离线对比错误或发生写入')
  press('脚本')
  await nextTick()
  lab.querySelector('[aria-label="定时压测"]').click()
  lab.querySelector('[aria-label="报告包含应答"]').click()
  await nextTick()
  const fill = (selector, value) => {
    const field = lab.querySelector(selector)
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  press('24 小时')
  await nextTick()
  const duration = '[aria-label="压测时长（秒）"]'
  if (lab.querySelector(duration).value !== '86400') throw Error('24 小时压测快捷设置错误')
  fill(duration, '1')
  fill('[placeholder^="完整成功行"]', 'AT')
  await nextTick()
  await withDialogFrames(async () => {
    press('开始压测')
    const confirm = () => document.querySelector('.el-message-box__btns .el-button--primary')
    await waitUntil(
      () => confirm()?.getClientRects().length && !confirm().closest('.fade-in-linear-enter-from'),
      deadlineAfter(4000),
      { message: '压测没有要求确认' }
    )
    if (
      original.tx !== recordedBytes ||
      !confirm().closest('.el-message-box').textContent.includes('压测 1 秒')
    )
      throw Error('未确认即发送或时长错误')
    confirm().click()
    await waitUntil(() => !confirm()?.getClientRects().length, deadlineAfter(5000), {
      message: () => '压测确认框未退出 ' + confirm()?.closest('.el-overlay')?.className
    })
  })
  await waitUntil(
    () => lab.querySelector('details .lab-line')?.textContent.includes('AT'),
    deadlineAfter(6000),
    { message: '定时压测未结束或漏掉应答' }
  )
  if (!lab.textContent.includes('成功 100%') || !lab.textContent.includes('P95'))
    throw Error('压测统计结果错误')
  await waitUntil(() => original.tx === recordedBytes + 4, deadlineAfter(3000), {
    message: '到期后仍在下发或发送字节错误'
  })
  lab.querySelector('header button:last-child').click()
  await nextTick()
  if (lab.offsetWidth || lab.querySelector('header').textContent.includes('停止监视'))
    throw Error('收起或停止监视失败')
  await waitUntil(() => original.rx > 0, deadlineAfter(3000), { message: '回环未渲染接收计数' })
  await clickMenu(
    terminal.querySelector('canvas'),
    'all',
    ['copy', 'paste', 'clear'],
    'contextmenu'
  )
  let copied = ''
  const copy = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(copy, 'clipboardData', {
    value: {
      setData: (_, value) => {
        copied = value
      }
    }
  })
  terminal.querySelector('.keyboard').dispatchEvent(copy)
  if (!copied.includes('temp=42')) throw Error('右键全选未包含回环文本')
  terminal
    .querySelector('.keyboard')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
}

// 隐藏窗口没有系统拖动会话。只替代 DataTransfer，仍通过真实标签、工作区和 Vue 事件链移动。
async function replayPaneDrag(
  { tabs, panels, selected, add, nextTick, invoke, openLab },
  tabButton,
  shortcutEvent
) {
  const [left, right] = tabs.value
  const original = panels.get(right.key)
  await original.toggle()
  await nextTick()
  const session = right.session
  if (!session) throw Error('拖放测试未建立回环连接')
  const workspace = document.querySelector('.panes')
  const fileDrop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(fileDrop, 'dataTransfer', { value: { types: ['Files'] } })
  workspace.dispatchEvent(fileDrop)
  if (!fileDrop.defaultPrevented) throw Error('外部文件可能覆盖当前工作区')
  const drag = async (tab, target) => {
    const source = tabButton(tab.id)
    const data = new Map()
    const transfer = {
      types: [],
      setData(type, value) {
        data.set(type, value)
        this.types.push(type)
      },
      getData: (type) => data.get(type),
      setDragImage() {}
    }
    const fire = (element, type) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: target.getBoundingClientRect().right - 8
      })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      element.dispatchEvent(event)
    }
    fire(source, 'mousedown')
    fire(source, 'dragstart')
    fire(target, 'dragover')
    await nextTick()
    if (!workspace.querySelector('.split-drop-zone')) throw Error('缺少分屏拖动提示')
    fire(target, 'drop')
    fire(source, 'dragend')
    await nextTick()
    if (workspace.querySelector('.split-drop-zone')) throw Error('放下后仍有分屏提示')
  }
  const panel = (tab) => document.querySelector('[data-panel-key="' + tab.key + '"]')
  // 用真实菜单回调选择全屏，不读写系统剪贴板。切换后会话 ID 和画布实例保持不变。
  const { clickMenu } = await import('./replay')
  for (const [key, target] of [
    ['1', left],
    ['2', right]
  ]) {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true }))
    await nextTick()
    if (selected.value !== target.key) throw Error('数字快捷键未选中第 ' + key + ' 个标签')
  }
  await replayLab({
    openLab,
    invoke,
    nextTick,
    session,
    original,
    terminal: panel(right),
    clickMenu
  })
  await drag(right, panel(right))
  if (workspace.querySelectorAll('.tabs-nav').length !== 2 || !right.secondary)
    throw Error('向右拖动未生成独立标签栏')
  // 只改网格可见性，最大化往返和 F6 切焦点都不能重建或重连。
  const twice = (target) => target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  twice(tabButton(right.id))
  await nextTick()
  if (
    panel(left).getClientRects().length ||
    workspace.querySelector('.pane-divider') ||
    panel(right).clientWidth < workspace.clientWidth - 2
  )
    throw Error('双击标签没有最大化右栏')
  twice(tabButton(right.id))
  await nextTick()
  window.dispatchEvent(await shortcutEvent('Tab:focusOther'))
  await nextTick()
  if (selected.value !== left.key || !panel(left).getClientRects().length)
    throw Error('F6 没有切到另一栏')
  window.dispatchEvent(await shortcutEvent('Tab:focusOther'))
  await nextTick()
  if (
    document.activeElement !== panel(right).querySelector('.keyboard') ||
    session !== right.session
  )
    throw Error('换栏未恢复原会话键盘焦点')
  twice(tabButton(right.id).closest('.tabs-nav'))
  await nextTick()
  const temporary = tabs.value.at(-1)
  if (temporary === right || !temporary.secondary) throw Error('双击空白未在当前栏新建')
  const middle = (tab) =>
    tabButton(tab.id).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 1 }))
  middle(temporary)
  await nextTick()
  if (tabs.value.includes(temporary)) throw Error('中键关闭失败')
  window.dispatchEvent(await shortcutEvent('Tab:reopen'))
  await nextTick()
  const reopened = tabs.value.at(-1)
  if (
    !reopened.secondary ||
    reopened.key === temporary.key ||
    reopened === right ||
    reopened.session
  )
    throw Error('最近关闭的标签未按原栏离线恢复')
  middle(reopened)
  await nextTick()
  // Ctrl+Tab 换栏时原终端仍然可见，不能继续把用户接下来的按键发往它。
  tabButton(right.id).click()
  await nextTick()
  const keyboard = panel(right).querySelector('.keyboard')
  keyboard.focus()
  if (document.activeElement !== keyboard) throw Error('回环终端未取得键盘焦点')
  keyboard.dispatchEvent(await shortcutEvent('Tab:prev'))
  await nextTick()
  if (selected.value !== left.key || document.activeElement === keyboard)
    throw Error('跨栏切页后原终端仍占用键盘')
  await replayCommandTabs({
    left,
    right,
    panel,
    tabButton,
    drag,
    nextTick,
    selected,
    shortcutEvent
  })
  add()
  await nextTick()
  const extra = tabs.value.at(-1)
  await drag(extra, panel(right))
  if (
    !extra.secondary ||
    !panel(extra).getClientRects().length ||
    panel(right).getClientRects().length
  )
    throw Error('跨栏移动后目标侧未切页')
  tabButton(right.id).click()
  await nextTick()
  if (selected.value !== right.key || !panel(left).getClientRects().length)
    throw Error('切换右侧标签影响了左侧')
  await clickMenu(tabButton(right.id), 'closeOther', ['disconnectAll'], 'contextmenu')
  await nextTick()
  if (tabs.value.includes(extra) || !tabs.value.includes(left))
    throw Error('分屏关闭其他标签范围错误')
  await drag(right, panel(left))
  if (
    workspace.querySelectorAll('.tabs-nav').length !== 1 ||
    panels.get(right.key) !== original ||
    right.session !== session
  )
    throw Error('拖回最后一页未合并或重建了终端')
  await original.toggle()
  await nextTick()
  // 收窄标签栏后切到末页，不应滚动整个工作区。触控板的横向滚动也要生效。
  const header = workspace.querySelector('.tabs-header')
  header.style.width = '140px'
  tabButton(left.id).click()
  await nextTick()
  tabButton(right.id).click()
  await nextTick()
  if (tabButton(right.id).getBoundingClientRect().right > header.getBoundingClientRect().right + 1)
    throw Error('窄栏切换后当前标签仍在可视区域外')
  const before = header.scrollLeft
  header.dispatchEvent(new WheelEvent('wheel', { deltaX: -35, cancelable: true }))
  if (header.scrollLeft >= before) throw Error('标签栏未响应横向滚动')
  header.style.width = ''
}

// 两栏共用命令库。回环没有分组，串口有前面导入的测试组，借此识别协议或实例串用。
async function replayCommandTabs({
  left,
  right,
  panel,
  tabButton,
  drag,
  nextTick,
  selected,
  shortcutEvent
}) {
  const loop = { id: 'commands-loop', key: 'commands-loop' }
  const com = { id: 'commands', key: 'commands' }
  const picker = (tab) => panel(tab)?.querySelector('select[aria-label="命令协议"]')
  const change = async (tab, protocol) => {
    const field = picker(tab)
    field.value = protocol
    field.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
  }
  panel(right).querySelector('.edit-commands-btn').click()
  await waitUntil(() => picker(loop), deadlineAfter(4000), { message: '底栏未打开回环命令页' })
  const search = panel(loop).querySelector('.sidebar-search input')
  search.value = '回环筛选'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  await change(loop, 'com')
  await waitUntil(() => panel(com)?.querySelector('.group-name'), deadlineAfter(4000), {
    message: '切换协议未打开串口测试组'
  })
  await drag(com, panel(right))
  if (!panel(left).getClientRects().length || picker(com).value !== 'com')
    throw Error('移走命令页后未恢复原栏终端')
  tabButton(left.id).click()
  await nextTick()
  window.dispatchEvent(await shortcutEvent('CommandEditor:open'))
  await nextTick()
  if (
    selected.value !== loop.key ||
    !panel(com).getClientRects().length ||
    !panel(loop).getClientRects().length ||
    !search.isConnected ||
    search.value !== '回环筛选' ||
    picker(loop).value !== 'loop'
  )
    throw Error('命令快捷键未复用原页或覆盖了另一栏')
  await change(loop, 'com')
  if (
    selected.value !== com.key ||
    picker(loop).value !== 'loop' ||
    picker(com).value !== 'com' ||
    document.querySelectorAll('.command-editor').length !== 2
  )
    throw Error('目标协议已在另一栏打开时选择框与表格不一致')
  const { checkSelectLists } = await import('./replaySerial')
  checkSelectLists(panel(com))
  // 模拟极窄分屏，按钮应换行且仍在面板内。
  panel(com).style.maxWidth = '330px'
  const toolbar = panel(com).querySelector('.command-editor .toolbar')
  if (toolbar.scrollWidth > toolbar.clientWidth + 1) throw Error('窄栏命令表操作按钮被裁切')
  panel(com).style.maxWidth = ''
  for (const tab of [loop, com]) {
    tabButton(tab.id).querySelector('.tab-action-btn').click()
    await nextTick()
  }
  if (!panel(left).getClientRects().length || !panel(right).getClientRects().length)
    throw Error('关闭命令编辑器没有恢复两栏终端')
}
