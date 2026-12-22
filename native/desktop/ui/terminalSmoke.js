import { nextTick } from 'vue'
import { decodeHistory } from './terminalActions'
import { nativeMenu, journalItems, endingItems } from './nativeMenu'
import { editableLog } from './journalEdit'
import { sleep } from './wait'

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
      checkTerminalKeys,
      replayJournal,
      checkTerminalTheme,
      checkSerialLayout,
      checkLiveSerial,
      checkBaud
    } = await import('./replay')
    await nextTick()
    checkButtons(root.value, false)
    await connection.connect()
    try {
      await nextTick()
      const log = root.value.querySelector('.journal')
      if (!log || !journal.logging.value || (await send.submit()))
        throw Error('日志模式未开启或空白被发送')
      checkButtons(root.value, true)
      checkSerialLayout(root.value)
      const onlineRate = serial.baud.value,
        onlineSession = session.id.value
      await checkBaud(root.value, nextTick, () => preferences.value.supportedBaudRates)
      if (serial.baud.value !== onlineRate || onlineSession !== session.id.value)
        throw Error('在线新增波特率改变了当前连接')
      if (!root.value.querySelector('button.log-menu[aria-haspopup=menu]'))
        throw Error('日志菜单按钮缺失')
      await nativeMenu(journalItems(true, true), () => {})
      await nativeMenu(endingItems('CRLF'), () => {})
      await font.chooseFont()
      await checkTerminalTheme(root.value, nextTick)
      serial.toggleNumbers()
      await nextTick()
      if (log.classList.contains('numbered')) throw Error('隐藏行号无效')
      serial.toggleNumbers()
      const field = await checkTerminalKeys(root.value, log, nextTick)
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await nextTick()
      if (find.findOpen.value) throw Error('Esc 未关闭搜索')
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
      if (
        !log.querySelector('[data-seq]:not(.sent)')?.textContent.includes(long) ||
        log.querySelector('b')
      )
        throw Error(
          '串口日志长行丢失或被当作 HTML，实际行长 ' +
            Array.from(log.children, (line) => line.textContent.length).join(',')
        )
      const rulesPicker = root.value.querySelector('select[aria-label="语法高亮"]')
      if (!rulesPicker || rulesPicker.options.length < 2) throw Error('高亮规则未同步到底栏')
      rulesPicker.selectedIndex = 1
      rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
      const ruleLimit = performance.now() + 3500
      while (log.querySelectorAll('.log-rule').length !== 2) {
        if (performance.now() > ruleLimit) throw Error('未同时高亮接收与发送的匹配文本')
        await sleep(20)
      }
      if (window.CSS?.highlights && typeof Highlight === 'function') {
        const selected = window.getSelection()
        selected.selectAllChildren(log.querySelector('.log-rule'))
        document.dispatchEvent(new Event('selectionchange'))
        if (CSS.highlights.get('scx-occurrences')?.size !== 2) throw Error('选中同词未全部高亮')
        selected.removeAllRanges()
        document.dispatchEvent(new Event('selectionchange'))
        if (CSS.highlights.has('scx-occurrences')) throw Error('取消选中后仍有同词高亮')
      }
      rulesPicker.selectedIndex = 0
      rulesPicker.dispatchEvent(new Event('change', { bubbles: true }))
      await nextTick()
      if (log.querySelector('.log-rule')) throw Error('关闭高亮规则后仍有残留')
      root.value.querySelector('.find-btn').click()
      await nextTick()
      const fieldFind = find.findInput.value
      fieldFind.value = '原文'
      fieldFind.dispatchEvent(new Event('input', { bubbles: true }))
      for (const [key, shiftKey, which] of [
        ['Enter', false, 0],
        ['Enter', false, 1],
        ['Enter', true, 0]
      ]) {
        fieldFind.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
        await find.searchQueue
        if (
          find.hitCount.value !== 2 ||
          find.currentHit.value !== which ||
          log.querySelectorAll('mark').length !== 2 ||
          log.querySelector('mark.current')?.textContent !== '原文'
        )
          throw Error('串口搜索定位或跳转失败')
      }
      fieldFind.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await find.searchQueue
      if (log.querySelector('mark') || find.findOpen.value) throw Error('搜索高亮未清除')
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
      journal.filter.value = true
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
      if (!log.querySelector('.match:not(.sent)') || journal.follow.value) throw Error('过滤定位失败')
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
      const received = log.querySelector('[data-seq]:not(.sent)')
      if (!received?.isContentEditable) throw Error('日志未进入编辑状态')
      received.textContent = '编辑副本 <b>'
      received.dispatchEvent(new Event('input', { bubbles: true }))
      editableLog.value = false
      await nextTick()
      if (!log.textContent.includes('编辑副本 <b>') || log.querySelector('b'))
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
      picker.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      )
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
        !log.querySelector('[data-seq]:not(.sent):last-child')?.textContent.includes('在线中文')
      )
        throw Error('在线 GBK 收发不匹配')
      await restoreEncoding()
      await viewport.clear()
      if (log.querySelector('[data-seq]')) throw Error('日志清屏失败')
      await replayJournal(journal.journalView.value, log, invoke)
    } finally {
      await connection.disconnect()
    }
    await invoke('save_terminal', { id: journal.archived.value })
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
    if (document.querySelectorAll('.param-row .param-item').length < 5)
      throw Error('缺少串口参数')
    const picker = document.querySelector('.preset-command')
    if (!picker) throw Error('未找到串口命令')
    picker.click()
    if (input.value !== 'AT+TEST' || session.id.value) throw Error('填入预设失败')
    const [newlineSwitch, hexSwitch] = root.value.querySelectorAll('.input-controls .el-switch')
    hexSwitch.click()
    await nextTick()
    if (!serial.hex.value || serial.newline.value) throw Error('手动切换 HEX 未取消换行')
    newlineSwitch.click()
    await nextTick()
    if (!root.value.querySelector('.hex-warning')?.textContent.includes('0D 0A'))
      throw Error('HEX 换行未展示实际附加字节')
    input.value = '313233343536373839'
    serial.hex.value = serial.crcEnabled.value = true
    serial.newline.value = false
    if (serial.payload.value?.checksum !== '4B37') throw Error('CRC 校验不一致')
    await nextTick()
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
      if (!(await send.submit()) || send.inputHistory.value.length)
        throw Error('Telnet 发送或历史隔离失败')
      const until = performance.now() + 3000
      let frame
      do {
        frame = await viewport.draw()
        if (performance.now() > until) throw Error('Telnet GBK 回显超时')
      } while (viewport.rx.value < 6)
      if (
        viewport.rx.value !== 6 ||
        viewport.tx.value !== 6 ||
        !frame?.text.includes('中文')
      )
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
      if (session.networkLog.value && !journal.logging.value)
        throw Error('网络日志未开启')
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
              if (
                f.tx !== expected ||
                !f.text.includes('串口🚀' + batch) ||
                f.spans[3] !== 2
              )
                throw Error(`第 ${batch} 批收发计数、内容或颜色不一致`)
              break
            }
            if (performance.now() >= deadline)
              throw Error(
                `批次 ${batch} 超时，期望 ${expected} B，实收 ${viewport.rx.value} B`
              )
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
        if (!pixels.some((v, i) => i % 4 === 1 && v > 120 && v > pixels[i - 1] + 20))
          return false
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
          if (
            found.size[0] !== viewport.metrics.cols ||
            found.size[1] !== viewport.metrics.rows
          )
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
