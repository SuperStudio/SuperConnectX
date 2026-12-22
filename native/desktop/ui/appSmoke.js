import { sleep } from './wait'
// 隐藏窗口 smoke 回归编排：日志分页、设置持久化、工具页、终端、FTP 与升级流程。
// 状态和命令入口全部由 App 注入，测试使用真实 Vue/Tauri/DOM 执行，结果统一上报 finish_smoke。
export function restoredConfigMatches(preferences, items, book) {
  return (
    preferences.visiblePortTypes.at(-1) === 'usb' &&
    preferences.terminalHistoryLines === 3000 &&
    preferences.supportedBaudRates.at(-1) === 3000000 &&
    !preferences.supportedBaudRates.includes(9600) &&
    book.groups.length === 1 &&
    book.commands.length === 2 &&
    book.commands[0].command === 'AT+TEST' &&
    book.commands[0].hexMode === false &&
    book.commands[0].appendNewline === true &&
    book.commands[0].appendCrc === false &&
    book.commands[1].command === 'AT+LOCAL' &&
    book.commands[1].groupId === book.groups[0].groupId &&
    items.length === 2 &&
    items[1].endpoint.kind === 'ssh' &&
    !JSON.stringify(items).includes('discard-me') &&
    items[0].label === '测试端口' &&
    items[0].endpoint.baud === 250000 &&
    preferences.supportedBaudRates.includes(250000) &&
    items[0].endpoint.name === 'fixture' &&
    items[0].endpoint.dataBits === 7 &&
    items[0].endpoint.parity === 'even' &&
    items[0].endpoint.stopBits === 2 &&
    items[0].endpoint.encoding === 'gbk' &&
    items[0].endpoint.flowControl === 'software' &&
    items[0].endpoint.hexDisplayMode === true
  )
}

export async function runAppSmoke({
  invoke,
  nextTick,
  preferences,
  changeBook,
  panel,
  ftpPanel,
  version,
  fetchResources,
  menuAction,
  file,
  page,
  error,
  input,
  open,
  search
}) {
  let ok = false
  let detail = '日志检索检查失败'
  const failures = []
  // 监听异常和设置写入失败；结束上报后清理监听，避免延长窗口生命周期。
  const onError = (e) => failures.push(detail + ' · ' + e.message)
  const onUnhandled = (e) => {
    const trace = failures.length ? '' : (e.reason?.stack || '').slice(0, 400)
    failures.push(String(e.reason) + ' ' + trace)
  }
  const onSettingsFailed = (e) => failures.push(String(e.detail))
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onUnhandled)
  window.addEventListener('settings-save-failed', onSettingsFailed)
  try {
    if (await invoke('restoring')) {
      detail = '配置跨进程恢复失败'
      const { items } = await invoke('profiles', { change: { action: 'list' } })
      const book = await changeBook({ action: 'list' })
      ok = restoredConfigMatches(preferences.value, items, book)
      return
    }
    await open(true)
    const { checkActionStyles, checkSettingsStyles, replayMenus, clickMenu } = await import(
      './replay'
    )
    replayMenus()
    const mainMenu = (name, key, expected = [], type) =>
      clickMenu(document.querySelector('[data-menu="' + name + '"]'), key, expected, type)
    checkActionStyles('.topbar .primary', '.topbar .push')
    if (
      file.value?.lines !== 100000 ||
      page.value?.next !== 51201 ||
      document.querySelectorAll('tbody tr').length !== 100
    )
      return
    await search(1)
    if (page.value.hits.length !== 96 || page.value.next || page.value.hits[0].line !== 51201)
      return
    await search(-1)
    if (page.value.hits[0].line !== 1) return
    input.value = '设备正常'
    await search()
    if (
      document.querySelector('mark')?.textContent !== input.value ||
      page.value.hits[0].line !== 2
    )
      return
    input.value = 'missing-query'
    await search()
    if (page.value?.hits.length || error.value) return
    detail = 'ASCII 码表加载失败'
    await clickMenu(document.querySelector('.sort-control button'), null, ['name', 'addOrder'])
    await clickMenu(document.querySelector('.sidebar-footer-gear'), null, [
      'settings',
      'import',
      'about'
    ])
    const expectedTools = ['settings', 'shortcuts', 'checkUpdate']
    if (/Mac/.test(navigator.platform)) expectedTools.push('enableCx')
    await mainMenu('工具', 'ascii', expectedTools, 'mouseenter')
    await nextTick()
    const asciiDeadline = performance.now() + 4000
    while (document.querySelectorAll('.ascii-table tbody tr').length < 128) {
      if (performance.now() > asciiDeadline) return
      await sleep(25)
    }
    detail = '快捷键表格未加载'
    await menuAction('shortcuts')
    const keyDeadline = performance.now() + 5000
    while (!document.querySelector('.shortcuts-page .action-command')) {
      if (performance.now() > keyDeadline) return
      await sleep(25)
    }
    detail = '快捷键页毛玻璃样式异常'
    checkSettingsStyles(document, '快捷键页')
    document.querySelector('[data-tab-id=shortcuts] .tab-action-btn').click()
    await nextTick()
    detail = '设置页面或串口过滤保存失败'
    await menuAction('settings')
    const limit = performance.now() + 6000
    while (!document.querySelector('.settings-nav .nav-item:nth-child(2)')) {
      if (performance.now() > limit) return
      await sleep(25)
    }
    document.querySelector('.settings-nav .nav-item:nth-child(2)').click()
    await nextTick()
    const boxes = document.querySelectorAll(
      '[data-setting-id="serial.visiblePortTypes"] input[type=checkbox]'
    )
    detail = '串口复选框状态异常 ' + JSON.stringify([...boxes].map((box) => box.checked))
    if (boxes.length !== 4 || ![...boxes].every((box) => box.checked)) return
    detail = '取消显示 USB 后未保存'
    boxes[0].click()
    while (preferences.value.visiblePortTypes.length !== 3) {
      if (performance.now() > limit) return
      await sleep(25)
    }
    if ((await invoke('desktop_settings', { value: null })).visiblePortTypes.includes('usb')) return
    detail = '串口设置毛玻璃样式异常'
    checkSettingsStyles(document, '串口设置')
    boxes[0].click()
    detail = '重新显示 USB 后未保存'
    while (preferences.value.visiblePortTypes.length !== 4) {
      if (performance.now() > limit) return
      await sleep(25)
    }
    detail = '终端回滚选项或默认 3,000 行异常'
    // 第二项是串口分类；切回第一项基本设置，等待终端回滚下拉挂载后再核对。
    document.querySelector('.settings-nav .nav-item:nth-child(1)').click()
    const historyDeadline = () => performance.now() + 6000
    const historyWait = historyDeadline()
    while (!document.querySelector('[data-setting-id="basic.terminalHistoryLines"] select')) {
      if (performance.now() > historyWait) throw Error('基本设置页或终端回滚下拉未挂载')
      await sleep(25)
    }
    const historySelect = document.querySelector(
      '[data-setting-id="basic.terminalHistoryLines"] select'
    )
    const historyValues = [...(historySelect?.options ?? [])].map((option) => option.value)
    if (
      !historySelect ||
      historyValues.join(',') !== '-1,0,1000,3000,10000' ||
      historySelect.value !== '3000' ||
      !historySelect.options[0].textContent.trim()
    )
      throw Error(detail + ' ' + historySelect?.value + ' ' + historyValues.join(','))
    // 实际修改一次并恢复，确认设置页选择会落盘且重新读取一致。
    historySelect.value = '1000'
    historySelect.dispatchEvent(new Event('change', { bubbles: true }))
    const savedSmall = historyDeadline()
    while (preferences.value.terminalHistoryLines !== 1000) {
      if (performance.now() > savedSmall) throw Error('设置页回滚档位未同步')
      await sleep(25)
    }
    if ((await invoke('desktop_settings', { value: null })).terminalHistoryLines !== 1000)
      throw Error('设置页回滚档位未保存')
    historySelect.value = '3000'
    historySelect.dispatchEvent(new Event('change', { bubbles: true }))
    const savedDefault = historyDeadline()
    while (preferences.value.terminalHistoryLines !== 3000) {
      if (performance.now() > savedDefault) throw Error('设置页回滚档位未恢复')
      await sleep(25)
    }
    if ((await invoke('desktop_settings', { value: null })).terminalHistoryLines !== 3000)
      throw Error('设置页恢复默认档位未保存')
    detail = '基本设置毛玻璃样式异常'
    checkSettingsStyles(document, '基本设置')
    // 用打包后的资源实际打开 JSON 编辑器，防止裁剪其他语言服务时一并删掉 JSON。
    detail = '设置 JSON 编辑器无法加载'
    document.querySelector('.json-mode-toggle').click()
    const editorLimit = performance.now() + 6000
    while (!document.querySelector('.settings-json-editor-host .monaco-editor')) {
      if (performance.now() > editorLimit) return
      await sleep(25)
    }
    detail = 'JSON 编辑器毛玻璃样式异常'
    checkSettingsStyles(document, 'JSON 编辑器')
    detail = '设置 JSON 编辑器无法加载'
    const { editor } = await import('@renderer/utils/MonacoJson')
    const model = editor.getModels().find((m) => m.getLanguageId() === 'json')
    if (!model || JSON.parse(model.getValue()).visiblePortTypes?.length !== 4) return
    // 等待语言服务完成一次真实诊断，再关闭编辑器。无效的草稿不能写入配置。
    const originalJson = model.getValue()
    const diagnostics = () => editor.getModelMarkers({ resource: model.uri })
    model.setValue('{')
    detail = 'JSON 错误诊断未生效'
    while (!document.querySelector('.settings-json-error') || !diagnostics().length) {
      if (performance.now() > editorLimit) return
      await sleep(25)
    }
    model.setValue(originalJson)
    detail = '恢复有效 JSON 后仍有错误'
    while (document.querySelector('.settings-json-error') || diagnostics().length) {
      if (performance.now() > editorLimit) return
      await sleep(25)
    }
    document.querySelector('.settings-json-toolbar button').click()
    await nextTick()
    if (document.querySelector('.settings-json-editor-host') || !model.isDisposed()) return
    await (await import('./replay')).checkSyntax(preferences, nextTick)
    detail = '语法高亮页毛玻璃样式异常'
    checkSettingsStyles(document, '语法高亮')
    detail = 'MCP 设置导航或控件缺失'
    const mcpTab = [...document.querySelectorAll('.settings-nav .nav-item')].find((b) =>
      b.textContent.includes('MCP')
    )
    if (!mcpTab) return
    mcpTab.click()
    await nextTick()
    for (const key of ['enable', 'port', 'accessMode', 'installSkill', 'importTemplate']) {
      if (!document.querySelector('[data-setting-id="mcp.' + key + '"]'))
        throw Error('MCP 未显示 ' + key)
    }
    if (
      !document.querySelector('[data-setting-id="mcp.allowExport"]') ||
      !document.querySelector('[data-setting-id="mcp.refreshTokenOnRestart"]')
    )
      return
    detail = 'MCP 设置毛玻璃样式异常'
    checkSettingsStyles(document, 'MCP 设置')
    document.querySelector('[data-tab-id=settings] .tab-action-btn').click()
    await nextTick()
    if (document.querySelector('.settings-page')) throw Error('设置标签关闭失败')
    detail = '命令导入、去重或编辑器挂载失败'
    await changeBook({ action: 'import' })
    const book = await changeBook({ action: 'import' })
    if (book.commands.length !== 1 || book.commands[0].groupId !== book.groups[0].groupId) return
    panel.value.showTool('commands')
    const deadline = performance.now() + 4000
    while (!document.querySelector('.command-editor .cell-command input')) {
      if (performance.now() > deadline) return
      await sleep(25)
    }
    if (document.querySelector('.command-editor .group-name').textContent !== '测试命令组') return
    detail = '编辑命令后保存失败'
    const cell = document.querySelector('.command-editor .cell-command input')
    if (cell.value !== 'AT') return
    cell.value = 'AT+TEST'
    cell.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    cell.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    if ((await changeBook({ action: 'list' })).commands[0].command !== cell.value) return
    detail = '命令表独立 HEX、换行与 CRC 保存失败'
    const [binary, newline, crc] = document.querySelectorAll(
      '.command-editor .preset-options input'
    )
    if (!binary || !newline.checked || !crc.disabled) return
    binary.click()
    await nextTick()
    if (newline.checked || crc.disabled) return
    crc.click()
    await nextTick()
    const saved = (await changeBook({ action: 'list' })).commands[0]
    if (!saved.hexMode || saved.appendNewline !== false || !saved.appendCrc) return
    binary.click()
    await nextTick()
    if (!newline.checked || !crc.disabled || crc.checked) return
    for (const id of ['commands', 'ascii', 'logs']) {
      document.querySelector('[data-tab-id=' + id + '] .tab-action-btn').click()
      await nextTick()
    }
    await nextTick()
    detail = '多协议画布、滚动或清屏检查失败'
    if (!(await panel.value.smoke())) return
    detail = 'FTP 服务端默认状态或工具页加载失败'
    panel.value.showTool('ftpServer')
    const serverDeadline = performance.now() + 4000
    while (!document.querySelector('[data-ftp-server] form')) {
      if (performance.now() > serverDeadline) return
      await sleep(20)
    }
    const service = await invoke('ftp_server', { action: 'status' })
    if (
      service.address ||
      service.root ||
      !document.querySelector('[data-ftp-server] form button:disabled')
    )
      return
    document.querySelector('[data-tab-id=ftpServer] .tab-action-btn').click()
    await nextTick()
    panel.value.showTool('ftp')
    await nextTick()
    detail = 'FTP 文件回归失败'
    if (!(await ftpPanel.value.smoke())) return
    detail = '帮助或检查更新弹窗失败'
    await (await import('./replay')).checkMenuHover()
    await mainMenu('编辑', null, ['font', 'fontSize', 'showFind'])
    await mainMenu('文件', 'migrate', ['appDir', 'dataDir', 'exit'])
    const { checkLegacyImport } = await import('./replay')
    await checkLegacyImport(nextTick)
    await mainMenu('帮助', 'doc', ['feedback'])
    const guideDeadline = performance.now() + 4000
    while (!document.querySelector('.guide section h2')) {
      if (performance.now() > guideDeadline) throw Error('离线帮助未加载')
      await sleep(20)
    }
    await mainMenu('帮助', 'about')
    await nextTick()
    await nextTick()
    if (
      !document.querySelector('.about-version')?.textContent.includes(version) ||
      !document.querySelector('.contributor-item')
    )
      return
    const aboutRect = document.querySelector('.about-dialog').getBoundingClientRect()
    if (aboutRect.top < 0 || aboutRect.bottom > innerHeight || aboutRect.right > innerWidth)
      throw Error('关于弹窗超出窗口')
    document.querySelector('.about-dialog .el-dialog__headerbtn').click()
    const closeDeadline = performance.now() + 3000
    while (document.querySelector('.about-dialog')?.getClientRects().length) {
      if (performance.now() > closeDeadline) throw Error('关于弹窗未关闭')
      await sleep(25)
    }
    await mainMenu('工具', 'checkUpdate')
    const until = performance.now() + 3000
    while (!document.querySelector('.update-content')?.textContent.includes('2.99.0')) {
      if (performance.now() > until) return
      await sleep(20)
    }
    await nextTick()
    if (
      !document.querySelector('.update-content')?.textContent.includes('2.99.0') ||
      document.querySelector('.release-notes-content b')
    )
      return
    // 只对脚本生成的虚拟包验签，明确断言测试进程拒绝安装。
    document.querySelector('.fetch-upgrade').click()
    const updateLimit = performance.now() + 5000
    while (!document.querySelector('.install-upgrade')) {
      const problem = document.querySelector('.update-content [role=alert]')
      if (problem || performance.now() > updateLimit)
        throw Error('升级包校验失败 ' + problem?.textContent)
      await sleep(20)
    }
    document.querySelector('.install-upgrade').click()
    while (
      !document
        .querySelector('.update-content [role=alert]')
        ?.textContent.includes('测试模式禁止安装')
    ) {
      if (performance.now() > updateLimit) throw Error('升级安装保护没有生效')
      await sleep(20)
    }
    const usage = await fetchResources()
    const monitor = document.querySelector('.resource-detail')
    const fills = [...document.querySelectorAll('.resource-detail .monitor-fill')]
    const widths = fills.map((bar) => Number.parseFloat(bar.style.width))
    // 进度条的 span 必须是块级，否则宽度按内联元素计算为 0；文本也按固定条宽摆放。
    const bars = [...document.querySelectorAll('.resource-detail .monitor-bar')]
    const texts = [...document.querySelectorAll('.resource-detail .monitor-text')]
    const barWidths = bars.map((bar) => bar.getBoundingClientRect().width)
    const fillWidths = fills.map((fill) => fill.getBoundingClientRect().width)
    if (
      document.querySelectorAll('.resource-monitor .monitor-item').length !== 2 ||
      fills.length !== 2 ||
      bars.length !== 2 ||
      texts.length !== 2 ||
      !monitor?.textContent.includes('/') ||
      !widths.every((n) => n >= 0 && n <= 100) ||
      ![usage.cpu, usage.memRate].every((n) => Number(n) >= 0 && Number(n) <= 100) ||
      !barWidths.every((width) => width >= 100) ||
      getComputedStyle(bars[0]).display === 'inline' ||
      !fillWidths.every((width, index) => width >= 0 && width <= barWidths[index] + 0.5) ||
      !texts.every((text, index) => {
        const rect = text.getBoundingClientRect()
        return rect.width > 0 && rect.width <= barWidths[index]
      })
    )
      throw Error('资源监视异常')
    ok = true
  } catch (e) {
    detail = String(e)
  } finally {
    try {
      // 已通过的断言不能掩盖异步渲染错误或设置写入失败。
      await invoke('finish_smoke', {
        ok: ok && !failures.length,
        detail: [...(ok ? [] : [detail]), ...failures].join(' / ')
      })
    } finally {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onUnhandled)
      window.removeEventListener('settings-save-failed', onSettingsFailed)
    }
  }
}
