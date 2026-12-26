import { nextTick } from 'vue'
import { decodeHistory } from './terminalActions'
import { nativeMenu, journalItems, endingItems } from './nativeMenu'
import { showChoiceMenu } from './choicePopup'
import { editableLog } from './journalEdit'
import { sleep, deadlineAfter, waitUntil } from './wait'

// 用真实底栏入口检查菜单。操作日志只验证导航和取消，避免打开文件或改变当前分卷。
function checkBottomMenus(root, serial, checkChoiceStyles) {
  const log = root.querySelector('button.log-menu[aria-haspopup=menu]')
  const ending = root.querySelector('.input-controls .el-switch')
  const popup = () => document.querySelector('.scx-choice[data-side] > [role=menu]')?.parentElement
  const key = (name) =>
    popup()
      .querySelector('.pointed')
      .dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  if (!log || !ending) throw Error('底栏菜单入口缺失')
  const before = serial.ending.value
  const newline = serial.newline.value
  ending.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  checkChoiceStyles(popup(), false)
  if (popup().querySelector('[aria-checked=true]')?.textContent !== before)
    throw Error('行尾菜单未勾选当前值')
  key('ArrowDown')
  key('Escape')
  if (popup() || serial.ending.value !== before) throw Error('取消后行尾改变或菜单未关闭')
  ending.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true
    })
  )
  key(before === 'LF' ? 'ArrowUp' : 'ArrowDown')
  key('Enter')
  if (popup() || serial.ending.value === before || serial.newline.value !== newline)
    throw Error('行尾键盘选择失败或误切换追加开关')
  serial.ending.value = before
  log.click()
  checkChoiceStyles(popup(), false)
  if (!popup().querySelector('[role=menuitem].menu-divider')) throw Error('日志菜单缺少分组')
  key('Escape')
  if (popup()) throw Error('日志菜单没有关闭')

  // 模拟离线状态，鼠标点击与键盘导航都不能执行“新分卷”。
  let action
  showChoiceMenu(log, journalItems(false, false), (value) => {
    action = value
  })
  popup().querySelector('[aria-disabled=true]').click()
  if (action || !popup()) throw Error('点击禁用日志项触发操作或关闭菜单')
  key('ArrowDown')
  key('ArrowDown')
  key('Enter')
  if (action !== 'save' || popup()) throw Error('日志菜单未跳过禁用项')
}

// 隐藏窗口 smoke 测试脚本：通过真实 DOM 事件、Tauri 回环连接和画布校验日志/终端行为。
// 这里只编排各模块与组件的公开操作，不拥有连接状态；runtime.testing 在测试模式开启后
// 让子模块跳过持久化/后台绘制，并走 Windows 隐藏窗口允许的测试传输层。
export function createTerminalSmoke({
  session,
  serial,
  font,
  journal,
  viewport,
  send,
  find,
  connection,
  bottom,
  preferences,
  profiles,
  runtime,
  invoke,
  input
}) {
  const root = bottom.root

  // 隐藏窗口由测试进程注入独占 PTY。通过实际的事件、回显和导出验证日志模式。
  async function smokeJournal(picker) {
    session.name.value = session.ports.value[0] ?? 'scx-test-loop'
    const {
      checkButtons,
      checkChoiceStyles,
      checkTerminalKeys,
      replayJournal,
      checkTerminalTheme,
      checkSerialLayout,
      checkLiveSerial,
      checkBaud
    } = await import('./replay')
    await nextTick()
    async function checkToolbar(connected) {
      const bar = root.value.querySelector('.header-left')
      if (
        bar.querySelector('.find-btn, .scroll-btn') ||
        root.value.querySelectorAll('.screen .scroll-btn').length !== 2
      )
        throw Error('查找或滚动按钮错误地占用底栏')
      const order = [
        '.connect',
        '.clear-btn',
        '.auto-scroll-btn',
        '.open-folder',
        '.open-file',
        '.log-filter',
        '.timestamp-switch',
        '.show-log',
        '.log-btn',
        'select[aria-label="语法高亮"]',
        '.edit-syntax',
        '.serial-actions'
      ]
      for (const [index, selector] of order.entries()) {
        const control = bar.children[index]
        if (!control?.matches(selector) || !control.getClientRects().length)
          throw Error('底栏缺失或顺序不符 ' + selector)
      }
      const bottom = bar.closest('.bottom-controls')
      const previous = bottom.style.width
      try {
        bottom.style.width = '720px'
        for (const row of [bar, bottom.querySelector('.param-row')]) {
          const visible = [...row.children].filter((el) => el.getClientRects().length)
          const centers = visible.map((el) => el.getBoundingClientRect().top + el.offsetHeight / 2)
          if (
            Math.max(...centers) - Math.min(...centers) > 12 ||
            row.scrollWidth > row.clientWidth + 1
          )
            throw Error(
              '默认窗口串口控件换行或溢出 ' + row.className + ' ' + row.clientWidth + ' ' + centers
            )
        }
      } finally {
        bottom.style.width = previous
      }
      const pin = bar.querySelector('.auto-scroll-btn')
      pin.click()
      await nextTick()
      if (journal.follow.value) throw Error('暂停自动滚屏失败')
      checkButtons(root.value, connected)
      pin.click()
      await nextTick()
      if (!journal.follow.value) throw Error('恢复自动滚屏失败')
    }
    // Windows 无 PTY 时，回环只替代传输层，空枚举仍会让连接按钮进入离线态。
    // 在所有平台先复现空枚举 → 插入测试端口 → 还原原列表，再走本平台的真实连接路径。
    const devices = session.devices.value
    const selected = session.name.value
    const connectButton = () => root.value.querySelector('.connect.primary')
    try {
      session.name.value = 'scx-test-loop'
      session.devices.value = []
      await nextTick()
      if (session.phase.value !== 'offline' || !connectButton()?.disabled)
        throw Error('空枚举时连接按钮没有按离线状态禁用')
      session.devices.value = [{ path: 'scx-test-loop' }]
      await nextTick()
      if (session.phase.value !== 'disconnected' || connectButton()?.disabled !== false)
        throw Error('测试端口出现后未恢复连接操作')
      await checkToolbar(false)
    } finally {
      session.devices.value = devices
      session.name.value = selected
      await nextTick()
    }
    if (devices.length) await checkToolbar(false)
    if (journal.journalView.value?.getEditor()) throw Error('未连接的空标签不应创建编辑器')
    await connection.connect()
    try {
      await nextTick()
      const log = root.value.querySelector('.journal-editor')
      const ready = () => journal.journalView.value?.getEditor()
      const until = (test, message) =>
        waitUntil(test, deadlineAfter(6000), { interval: 20, message })
      await until(ready, '日志 Monaco 未加载')
      const editor = ready()
      const model = editor.getModel()
      const render = () => editor.render(true)
      if (!log || !journal.logging.value || (await send.submit()))
        throw Error('日志模式未开启或空白被发送')
      await checkToolbar(true)
      for (const visible of [false, true]) {
        root.value.querySelector('.show-log .el-switch__core').click()
        await waitUntil(() => journal.showLog.value === visible, deadlineAfter(3000), {
          interval: 20,
          message: '显示日志开关未同步到当前会话'
        })
        if (!journal.follow.value || !journal.logging.value)
          throw Error('显示日志改变滚屏或存储状态')
      }
      checkSerialLayout(root.value)
      const onlineRate = serial.baud.value,
        onlineSession = session.id.value
      await checkBaud(root.value, nextTick, () => preferences.value.supportedBaudRates)
      if (serial.baud.value !== onlineRate || onlineSession !== session.id.value)
        throw Error('在线新增波特率改变了当前连接')
      checkBottomMenus(root.value, serial, checkChoiceStyles)
      await nativeMenu(journalItems(true, true), () => {})
      await nativeMenu(endingItems('CRLF'), () => {})
      await font.chooseFont()
      await checkTerminalTheme(root.value, nextTick)
      serial.toggleNumbers()
      await nextTick()
      if (editor.getRawOptions().lineNumbers !== 'off') throw Error('隐藏行号无效')
      serial.toggleNumbers()
      const field = await checkTerminalKeys(root.value, log, nextTick)
      if (!field.closest('.find-widget')) throw Error('未使用 Monaco 搜索')
      if (!field.closest('.find-widget').getAttribute('aria-label')?.includes('查找'))
        throw Error('Monaco 查找未汉化')
      editor.trigger('keyboard', 'closeFindWidget', null)
      await nextTick()
      await until(() => !log.querySelector('.find-widget.visible'), '未关闭编辑器搜索')
      let expected = 0
      async function echo(text) {
        expected += new TextEncoder().encode(text + '\r\n').length
        const deadline = performance.now() + 4000
        while (viewport.rx.value < expected || send.sending.value) {
          if (performance.now() > deadline || !session.id.value)
            throw Error('串口日志回显超时 ' + session.error.value)
          await viewport.draw()
        }
        if (viewport.rx.value !== expected || viewport.tx.value !== expected)
          throw Error('串口重复发送或字节数错误')
      }
      const long = '串口<b>原文</b>' + '0123456789'.repeat(64)
      input.value = long
      if (!(await send.submit())) throw Error('手动发送失败 ' + session.error.value)
      await echo(long)
      if (session.ports.value.length) {
        const snapshot = await invoke('session_recent', { id: session.id.value })
        if (!decodeHistory(Uint8Array.from(snapshot), 'utf8').includes(long))
          throw Error('串口接收快照内容不一致')
      }
      if (!model.getLineContent(2).includes(long) || log.querySelector('b'))
        throw Error('串口日志长行丢失或被当作 HTML')
      const rulesPicker = root.value.querySelector('select[aria-label="语法高亮"]')
      if (!rulesPicker || rulesPicker.options.length < 2) throw Error('高亮规则未同步到底栏')
      rulesPicker.selectedIndex = 1
      rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
      await until(
        () => {
          render()
          return (
            model.getAllDecorations().filter((d) => d.options.inlineClassName?.includes('log-rule'))
              .length === 2
          )
        },
        () =>
          '规则未同时标记收发两行 ' +
          [
            log.clientWidth,
            log.clientHeight,
            model.getLineCount(),
            model
              .getAllDecorations()
              .map((d) => d.options.inlineClassName)
              .join(','),
            document.querySelector('.notification-item.error')?.textContent
          ].join('/')
      )
      const matchesInEditor = () => model.findMatches('原文', false, false, true, null, false)
      const selected = matchesInEditor()
      if (selected.length !== 2) throw Error('编辑器同词定位错误')
      editor.setSelection(selected[0].range)
      await until(
        () =>
          model
            .getAllDecorations()
            .some((d) => d.options.className?.includes('selectionHighlight')),
        '选中同词未高亮'
      )
      editor.setPosition({ lineNumber: 1, column: 1 })
      rulesPicker.selectedIndex = 0
      rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
      await until(
        () =>
          !model.getAllDecorations().some((d) => d.options.inlineClassName?.includes('log-rule')),
        '关闭规则后仍有残留'
      )
      const fieldFind = await checkTerminalKeys(root.value, log, nextTick)
      fieldFind.value = '原文'
      fieldFind.dispatchEvent(new Event('input', { bubbles: true }))
      await until(
        () => model.getValueInRange(editor.getSelection()) === '原文',
        '编辑器搜索未选中原文'
      )
      const initial = editor.getSelection().startLineNumber
      for (const [action, expected] of [
        ['editor.action.nextMatchFindAction', 3 - initial],
        ['editor.action.previousMatchFindAction', initial]
      ]) {
        editor.trigger('keyboard', action, null)
        await until(
          () =>
            editor.getSelection().startLineNumber === expected &&
            model.getValueInRange(editor.getSelection()) === '原文',
          '编辑器搜索跳转失败'
        )
      }
      editor.trigger('keyboard', 'closeFindWidget', null)
      await until(() => !log.querySelector('.find-widget.visible'), '搜索高亮未清除')
      journal.followEnd(true)
      const box = root.value.querySelector('.command-input')
      input.value = '原文'
      await nextTick()
      box.setSelectionRange(2, 2)
      const key = (key) =>
        box.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
      key('ArrowUp')
      if (input.value !== long) throw Error('历史召回失败')
      key('Escape')
      if (input.value !== '原文') throw Error('未恢复输入草稿')
      // 上游 #349，召回后在中间插入字符，方向键不再抢占行内编辑。
      await nextTick()
      box.setSelectionRange(2, 2)
      key('ArrowUp')
      await nextTick()
      if (box.value !== long || box.selectionStart !== long.length)
        throw Error('命令历史未定位到末尾')
      key('ArrowLeft')
      box.setSelectionRange(1, 1)
      if (!key('ArrowUp')) throw Error('历史抢占行内编辑')
      box.setRangeText('始', 1, 1, 'end')
      box.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      if (input.value !== '串始' + long.slice(1) || box.selectionStart !== 2)
        throw Error('历史覆盖光标或输入内容')
      input.value = '原文'
      send.hideHistory()
      await serial.toggleWrap()
      await serial.toggleWrap()
      root.value.querySelector('.log-filter').click()
      const filterDeadline = performance.now() + 4000
      while (!root.value.querySelector('.filter-input input')) {
        if (performance.now() > filterDeadline) throw Error('日志过滤未加载')
        await sleep(15)
      }
      const pattern = root.value.querySelector('.filter-input input')
      async function search(value) {
        pattern.value = value
        pattern.dispatchEvent(new Event('input', { bubbles: true }))
        await nextTick()
      }
      await search('[')
      if (!root.value.querySelector('.filter-error')) throw Error('无效正则未提示')
      await search('原.')
      const matches = root.value.querySelectorAll('.filter-item')
      if (matches.length !== 2) throw Error('过滤结果未包含收发两行')
      matches[1].click()
      await nextTick()
      if (editor.getPosition().lineNumber !== 2 || journal.follow.value) throw Error('过滤定位失败')
      // 使用内存剪贴板校验整段复制，隐藏测试不得改写用户的系统剪贴板。
      const list = root.value.querySelector('.filter-list')
      matches[0].dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }))
      await nextTick()
      if (list.querySelectorAll('.filter-item-selected').length !== 2) throw Error('筛选多选失败')
      const copied = new Event('copy', { bubbles: true, cancelable: true })
      let content = ''
      Object.defineProperty(copied, 'clipboardData', {
        value: {
          setData: (_, text) => {
            content = text
          }
        }
      })
      list.dispatchEvent(copied)
      if (
        !copied.defaultPrevented ||
        content.split('\n').length !== 2 ||
        !content.split('\n').every((row) => row.includes(long))
      )
        throw Error('筛选复制未包含所选原文')
      journal.filter.value = false
      // 编辑后跨一次完整视口重绘，原始设备回显仍须从 Rust 中读到。
      editableLog.value = true
      await nextTick()
      const received = root.value.querySelector('.journal [data-seq]:not(.sent)')
      if (!received?.isContentEditable) throw Error('日志未进入编辑状态')
      received.textContent = '编辑副本 <b>'
      received.dispatchEvent(new Event('input', { bubbles: true }))
      editableLog.value = false
      await nextTick()
      if (!model.getValue().includes('编辑副本 <b>') || log.querySelector('b'))
        throw Error('日志编辑重绘失败')
      if (
        session.ports.value.length &&
        !decodeHistory(
          Uint8Array.from(await invoke('session_recent', { id: session.id.value })),
          'utf8'
        ).includes(long)
      )
        throw Error('编辑改变了原始快照')
      journal.followEnd(true)
      await viewport.view('rotate')
      picker.click()
      await echo('AT+TEST')
      if (send.inputHistory.value.length !== 1 || input.value !== '原文')
        throw Error('预设污染历史或覆盖草稿')
      picker.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      if (!send.repeating.value) throw Error('未启动单条循环')
      // 回执尚未返回时停止，已经在途的第一包仍需正常落盘。
      root.value.querySelector('.group-loop').click()
      if (send.repeating.value) throw Error('停止循环失败')
      await echo('AT+TEST')
      // 底栏仍为文本、换行和 CRC 都开启。预设自身已含 CRLF，只能发三个字节。
      serial.crcEnabled.value = true
      if (!(await send.submit({ command: '410D0A', hexMode: true })))
        throw Error('HEX 预设发送失败')
      await echo('A')
      if (serial.hex.value || !serial.newline.value || !serial.crcEnabled.value)
        throw Error('预设覆盖了底栏设置')
      // 必须验证实际收发的字节数，避免只改了表单，Rust 仍以 UTF-8 编码。
      const restoreEncoding = await checkLiveSerial(root.value, nextTick, () => ({
        ...connection.endpoint(),
        id: session.id.value,
        packetTimeout: serial.packetTimeout.value,
        saving: serial.configuring.value,
        error: serial.configError.value
      }))
      await invoke('session_send', { id: onlineSession, text: '在线中文\r\n' })
      expected += 10
      const limit = performance.now() + 3000
      while (viewport.rx.value < expected) {
        if (performance.now() > limit || session.id.value !== onlineSession)
          throw Error('在线切换参数后回显超时')
        await viewport.draw()
      }
      if (
        viewport.rx.value !== expected ||
        viewport.tx.value !== expected ||
        !model.getLineContent(model.getLineCount()).includes('在线中文')
      )
        throw Error('在线 GBK 收发不匹配')
      await restoreEncoding()
      await viewport.clear()
      await nextTick()
      const cleared = document.querySelector('.notification-item.success')
      if (!cleared?.textContent.includes(session.address.value))
        throw Error('清空成功后未提示当前会话')
      cleared.querySelector('.notice-close').click()
      if (model.getValueLength()) throw Error('日志清屏失败')
      await replayJournal(journal.journalView.value, log, invoke)
      const view = journal.journalView.value
      view.top()
      await nextTick()
      view.append([1, 2].map((seq) => ({ seq, tx: false, time: '', text: '暂停期间 ' + seq })))
      await nextTick()
      const unread = root.value.querySelector('.unseen-rows')
      if (!unread?.textContent.includes('2 条新消息')) throw Error('暂停后新增计数不正确')
      unread.click()
      await nextTick()
      if (!journal.follow.value || view.unseen || unread.isConnected)
        throw Error('返回最新未清除新增提示')
      view.reset()
      view.append([
        { seq: 1, time: '23:59:59.880', text: 'A' },
        { seq: 2, time: '00:00:00.020', text: 'B' }
      ])
      view.mark(1)
      view.mark(2)
      await nextTick()
      if (!root.value.querySelector('.marks')?.textContent.includes('140 ms'))
        throw Error('跨日书签时间差错误')
      view.reset()
      await nextTick()
      if (root.value.querySelector('.marks')) throw Error('清屏未清理书签')
    } finally {
      await connection.disconnect()
    }
    await invoke('save_terminal', { id: journal.archived.value })
    input.value = '41 42'
    serial.hex.value = serial.crcEnabled.value = true
    session.kind.value = 'telnet'
    connection.protocolChanged()
    if (
      input.value ||
      serial.hex.value ||
      serial.crcEnabled.value ||
      send.inputHistory.value.length ||
      journal.archived.value
    )
      throw Error('切换协议后沿用了前一个设备的命令或发送设置')
    session.kind.value = 'serial'
    connection.protocolChanged()
    if (input.value !== '41 42' || !serial.hex.value || !serial.crcEnabled.value)
      throw Error('返回串口未恢复同标签的草稿与发送设置')
    session.kind.value = 'telnet'
    connection.protocolChanged()
  }

  // 用同一套命令和画布回放带颜色的中文。隐藏窗口不依赖动画帧调度。
  async function smoke() {
    runtime.testing = true
    await profiles.value.smoke()
    if (session.kind.value !== 'serial' || session.name.value !== 'fixture')
      throw Error('应用串口配置失败')
    if (connection.snapshot().history !== 3000) throw Error('新终端默认回滚行数不是 3,000')
    await connection.refresh()
    await nextTick()
    if (
      document.querySelectorAll('.serial-port-card').length !== session.ports.value.length ||
      session.name.value !== 'fixture'
    )
      throw Error('侧栏与串口列表不同步，或覆盖了离线配置')
    if (document.querySelectorAll('.param-row .param-item').length < 5) throw Error('缺少串口参数')
    const picker = document.querySelector('.preset-command')
    if (!picker) throw Error('未找到串口命令')
    picker.click()
    if (input.value !== 'AT+TEST' || session.id.value) throw Error('填入预设失败')
    const [newlineSwitch, hexSwitch] = root.value.querySelectorAll('.input-controls .el-switch')
    // 复现两种开启顺序。切格式只改变编码，CRLF 开关及最终字节必须与选择次序无关。
    const toggle = async (control) => {
      control.click()
      await nextTick()
    }
    if (serial.hex.value) await toggle(hexSwitch)
    if (serial.newline.value) await toggle(newlineSwitch)
    await toggle(newlineSwitch)
    await toggle(hexSwitch)
    if (!serial.hex.value || !serial.newline.value) throw Error('先开 CRLF 再开 HEX，换行被关闭')
    if (!root.value.querySelector('.send-error')?.textContent.includes('第 2 位'))
      throw Error('无效 HEX 未显示原文位置')
    serial.crcEnabled.value = false
    input.value = '41'
    await nextTick()
    const assertCrlf = () => {
      if (
        !root.value.querySelector('.hex-warning')?.textContent.includes('0D 0A') ||
        serial.payload.value?.bytes !== '410D0A' ||
        !root.value.querySelector('.crc-bar .byte-count')?.textContent.includes('3 B')
      )
        throw Error('HEX 换行预览与附加字节不一致')
    }
    assertCrlf()
    const previewToggle = root.value.querySelector('.preview-toggle')
    previewToggle.click()
    await waitUntil(
      () => root.value.querySelector('.preview-wire')?.textContent.includes('41 0D 0A'),
      deadlineAfter(3000),
      { message: '实际发送字节预览缺少 CRLF' }
    )
    if (!root.value.querySelector('.preview-wire').textContent.includes('A··'))
      throw Error('发送预览 ASCII 错误')
    previewToggle.click()
    await toggle(newlineSwitch)
    await toggle(hexSwitch)
    if (serial.hex.value || serial.newline.value) throw Error('切回 STR 意外开启换行')
    await toggle(hexSwitch)
    if (serial.newline.value || serial.payload.value?.bytes !== '41')
      throw Error('HEX 裸发被追加行尾')
    await toggle(newlineSwitch)
    assertCrlf()
    input.value = '313233343536373839'
    serial.hex.value = serial.crcEnabled.value = true
    serial.newline.value = false
    if (serial.payload.value?.checksum !== '4B37') throw Error('CRC 校验不一致')
    await nextTick()
    if (!root.value.querySelector('.crc-bar .byte-count')?.textContent.includes('11 B'))
      throw Error('发送预览未包含 CRC 后缀')
    const { checkChoiceStyles, checkSelectLists } = await import('./replay')
    const checkBottomLists = () => checkSelectLists(root.value.querySelector('.bottom-controls'))
    checkBottomLists()
    const crc = root.value.querySelector('[aria-label="CRC 算法"]')
    crc.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    const popup =
      document.querySelector('.scx-choice[popover]') || document.querySelector('.scx-choice')
    const bounds = popup?.getBoundingClientRect()
    if (
      !bounds ||
      bounds.height <= 0 ||
      bounds.height > 280 ||
      bounds.bottom > innerHeight ||
      bounds.top < 0 ||
      bounds.right > innerWidth
    )
      throw Error('CRC 列表超出窗口')
    checkChoiceStyles(popup)
    const filterInput = popup.querySelector('input')
    filterInput.value = 'modbus'
    filterInput.dispatchEvent(new Event('input', { bubbles: true }))
    if (!popup.querySelector('[role=option]')?.textContent.includes('MODBUS'))
      throw Error('CRC 搜索失效')
    filterInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    if (popup.isConnected) throw Error('CRC 列表未关闭')
    serial.hex.value = false
    input.value = ''
    serial.newline.value = true
    await smokeJournal(picker)
    const local = await invoke('smoke_ports')
    delete local.ftp
    // 用不同于默认值的编码跑一轮真实协商，同时核对字节计数和解码结果。
    session.port.value = local.telnet
    session.telnetEncoding.value = 'gbk'
    await nextTick()
    checkBottomLists()
    await connection.connect()
    try {
      input.value = '中文'
      await waitUntil(() => serial.preview.value.bytes === 6, deadlineAfter(3000), {
        message: 'Telnet GBK 预览与实际编码不一致'
      })
      if (!(await send.submit()) || send.inputHistory.value.length)
        throw Error('Telnet 发送或历史隔离失败')
      const until = performance.now() + 3000
      let frame
      do {
        frame = await viewport.draw()
        if (performance.now() > until) throw Error('Telnet GBK 回显超时')
      } while (viewport.rx.value < 6)
      if (viewport.rx.value !== 6 || viewport.tx.value !== 6 || !frame?.text.includes('中文'))
        throw Error('Telnet 编码未应用')
    } finally {
      await connection.disconnect()
      connection.protocolChanged()
    }
    for (const device of [
      { kind: 'loop' },
      ...session.ports.value.map((name) => ({ kind: 'serial', name })),
      ...Object.entries(local).map(([kind, port]) => ({ kind, port })),
      { kind: 'ssh', port: local.ssh, useKey: true }
    ]) {
      // 这段录制流程沿用 16 批回显验证固定 1,000 行档位，避免改变录制样本。
      const fixedHistory = 1000
      session.history.value = fixedHistory
      serial.interactive.value = true
      session.kind.value = device.kind
      session.name.value = device.name ?? ''
      session.port.value = device.port ?? 23
      if (device.kind === 'ssh') {
        session.useKey.value = !!device.useKey
        await nextTick()
        checkBottomLists()
        session.user.value = 'lab'
        session.pin.value = 'SHA256:' + 'A'.repeat(43)
        session.password.value = 'loopback'
        session.record.value = false
        let rejected = false
        try {
          await connection.connect()
        } catch (e) {
          rejected = String(e).includes('握手失败')
        }
        if (!rejected) throw Error('错误主机指纹未被拒绝')
        session.pin.value = await invoke('ssh_fingerprint', {
          host: session.host.value,
          port: session.port.value
        })
        if (session.pin.value !== (await invoke('smoke_pin'))) throw Error('SSH 指纹探测错误')
        if (session.useKey.value) {
          session.password.value = 'incorrect'
          const result = await connection.connect().then(() => '', String)
          if (
            !result.includes('私钥口令错误') ||
            session.password.value ||
            result.includes('incorrect')
          )
            throw Error('SSH 私钥错误口令处理异常')
        }
        session.password.value = 'loopback'
      }
      session.networkLog.value = ['ssh', 'telnet'].includes(device.kind)
      session.record.value = true
      await connection.connect()
      if (session.networkLog.value && !journal.logging.value) throw Error('网络日志未开启')
      try {
        // 先验证字号再填满回滚。满容量时缩放会改变网格行数并触发正常的历史淘汰。
        if (device.kind === 'loop') {
          await nextTick()
          const { checkTerminalKeys } = await import('./replay')
          const field = await checkTerminalKeys(root.value, viewport.keyboard.value, nextTick)
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          await find.searchQueue
          await send.outgoing
        }
        let expected = 0
        for (let batch = 0; batch < 16; batch++) {
          const text = `\x1b[32m串口🚀${batch}\x1b[0m\r\n`.repeat(128)
          expected += new TextEncoder().encode(text).length
          // 首批经 HEX 输入路径发送，之后改回 UTF-8，落盘字节应完全相同。
          serial.hex.value = batch === 0
          await send.send(
            serial.hex.value
              ? Array.from(new TextEncoder().encode(text), (b) =>
                  b.toString(16).padStart(2, '0')
                ).join(' ')
              : text
          )
          // 分批等待回显，避免不同系统伪终端的缓冲区容量影响测试。
          // 一批可能分成多次读写，按时间判定超时，避免按帧数误判慢设备。
          const deadline = performance.now() + 4000
          for (;;) {
            const f = await viewport.draw()
            if (f?.error) throw Error(f.error)
            if (f?.rx === expected) {
              if (f.tx !== expected || !f.text.includes('串口🚀' + batch) || f.spans[3] !== 2)
                throw Error(`第 ${batch} 批收发计数、内容或颜色不一致`)
              break
            }
            if (performance.now() >= deadline)
              throw Error(`批次 ${batch} 超时，期望 ${expected} B，实收 ${viewport.rx.value} B`)
          }
        }
        const ctx = viewport.canvas.value.getContext('2d')
        const pixels = ctx.getImageData(
          0,
          0,
          viewport.canvas.value.width,
          viewport.canvas.value.height
        ).data
        if (pixels[0] !== 30 || pixels[1] !== 30 || pixels[2] !== 30 || pixels[3] !== 255)
          throw Error('画布背景未使用应用主题 ' + pixels.slice(0, 4))
        if (device.kind === 'loop') {
          const { checkTerminalTheme } = await import('./replay')
          await checkTerminalTheme(root.value, nextTick)
          await serial.toggleWrap()
          await serial.toggleWrap()
          if (!(await viewport.draw(false))) throw Error('自动换行未刷新')
          await invoke('save_terminal', { id: session.id.value })
        }
        if (!pixels.some((v, i) => i % 4 === 1 && v > 120 && v > pixels[i - 1] + 20)) return false
        if (await viewport.draw(false)) throw Error('无变化时重复绘制')
        if (device.kind === 'loop') {
          find.showFind()
          await nextTick()
          const field = find.findInput.value
          field.value = '串口🚀15'
          field.dispatchEvent(new Event('input', { bubbles: true }))
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          await find.searchQueue
          await send.outgoing
          const found = await viewport.draw(false)
          if (
            !found?.highlight ||
            found.tx !== expected ||
            find.hitCount.value !== 128 ||
            found.offset < 1
          )
            throw Error('交互终端搜索未定位回滚或快捷键误发到设备 ' + find.hitCount.value)
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          await find.searchQueue
          if ((await viewport.draw(false))?.highlight) throw Error('交互终端残留高亮')
          if (found.size[0] !== viewport.metrics.cols || found.size[1] !== viewport.metrics.rows)
            throw Error(
              '终端网格与字号不一致，实际 ' +
                found.size.join('×') +
                '，预期 ' +
                viewport.metrics.cols +
                '×' +
                viewport.metrics.rows
            )
          const [from, to] = found.highlight
          const rect = viewport.canvas.value.getBoundingClientRect()
          for (const [type, p] of [
            ['pointerdown', from],
            ['pointermove', to],
            ['pointerup', to]
          ]) {
            viewport.canvas.value.dispatchEvent(
              new PointerEvent(type, {
                button: 0,
                pointerId: 3,
                clientX:
                  rect.left +
                  viewport.metrics.padding +
                  ((p % viewport.metrics.cols) + 0.5) * viewport.metrics.cell,
                clientY:
                  rect.top +
                  viewport.metrics.padding +
                  (Math.floor(p / viewport.metrics.cols) + 0.5) * viewport.metrics.height
              })
            )
          }
          const ctrlC = new KeyboardEvent('keydown', {
            key: 'c',
            ctrlKey: true,
            cancelable: true
          })
          viewport.keyboard.value.dispatchEvent(ctrlC)
          if (
            viewport.selection.value !== '串口🚀15' ||
            !ctrlC.defaultPrevented ||
            viewport.selection.drag.hits.length < 2
          )
            throw Error(
              '终端拖选、同词高亮或复制失败 ' +
                JSON.stringify({
                  from,
                  to,
                  cols: viewport.metrics.cols,
                  rows: viewport.metrics.rows,
                  start: viewport.selection.drag?.start,
                  end: viewport.selection.drag?.end,
                  value: viewport.selection.value,
                  frame: viewport.selection.drag?.frame.offset,
                  found: found.offset,
                  hits: viewport.selection.drag?.hits.length
                })
            )
          viewport.clearSelection()
        }
        await viewport.view('scroll', 10000)
        const historyFrame = await viewport.draw()
        if (historyFrame?.offset !== fixedHistory)
          throw Error('历史行数不一致 ' + device.kind + ' ' + historyFrame?.offset)
        await viewport.view('resize')
        await viewport.view('clear')
        const empty = await viewport.draw()
        if (!empty || empty.offset || empty.text.trim()) throw Error('清屏失败')
      } finally {
        await connection.disconnect()
      }
    }
    // 回滚档位和自动预算都由终端内核换算。界面只透传 history 与 maxDisplayText；
    // 写入超过档位的行数，核对固定 3,000 行、自动小容量和大容量下的真实回看行数。
    const restoreDisplay = preferences.value.maxDisplayText
    const historyOffset = async ({ limit, maxDisplayText, batches }) => {
      preferences.value.maxDisplayText = maxDisplayText
      session.history.value = limit
      session.kind.value = 'loop'
      session.name.value = ''
      session.port.value = ''
      session.record.value = false
      serial.interactive.value = true
      serial.hex.value = false
      await connection.connect()
      try {
        let expected = 0
        for (let batch = 0; batch < batches; batch++) {
          const text = `自动回滚${batch}\r\n`.repeat(128)
          expected += new TextEncoder().encode(text).length
          await send.send(text)
          const deadline = performance.now() + 4000
          for (;;) {
            const f = await viewport.draw()
            if (f?.error) throw Error(f.error)
            if (f?.rx === expected) break
            if (performance.now() >= deadline)
              throw Error(
                `自动回滚批次 ${batch} 超时，期望 ${expected} B，实收 ${viewport.rx.value} B`
              )
          }
        }
        await viewport.view('scroll', 100000)
        const frame = await viewport.draw()
        return frame?.offset ?? -1
      } finally {
        await connection.disconnect()
      }
    }
    try {
      const fixed = await historyOffset({
        limit: 3000,
        maxDisplayText: restoreDisplay,
        batches: 32
      })
      if (fixed !== 3000) throw Error('新终端默认 3,000 行档位未生效 ' + fixed)
      const small = await historyOffset({ limit: -1, maxDisplayText: 1, batches: 32 })
      const large = await historyOffset({ limit: -1, maxDisplayText: 100, batches: 32 })
      if (small < 1000 || large > 10000 || large <= small)
        throw Error('自动回滚未透传显示容量或内核预算未生效 ' + small + '/' + large)
    } finally {
      preferences.value.maxDisplayText = restoreDisplay
    }
    session.history.value = 3000
    // 在隔离的回环里通过 DOM 事件验证中文输入、方向键和 Ctrl+C。
    session.kind.value = 'loop'
    session.record.value = false
    await connection.connect()
    try {
      await nextTick()
      viewport.keyboard.value.value = '键盘'
      viewport.keyboard.value.dispatchEvent(new Event('input'))
      viewport.keyboard.value.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
      viewport.keyboard.value.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })
      )
      await send.outgoing
      const deadline = performance.now() + 3000
      while (performance.now() < deadline) {
        const f = await viewport.draw()
        if (f?.rx === 10 && f.tx === 10) return true
      }
      return false
    } finally {
      await connection.disconnect()
    }
  }

  return { smoke, smokeJournal }
}
