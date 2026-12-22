<script setup>
import { observeTheme, restoreTerminalTheme, toggleBlack } from './terminalTheme'
import { editableLog } from './journalEdit'
import { preferences, loadSettings, maintenance } from './settings'
import { defineAsyncComponent, nextTick, onMounted, onBeforeUnmount, ref } from 'vue'

import WindowTitleBar from '@superx/foundation/shell/WindowTitleBar.vue'
import ThemeSwitcher from '@superx/foundation/theme/ThemeSwitcher.vue'
import LayoutToggle from '@superx/foundation/shell/LayoutToggle.vue'
import StatusBar from '@superx/foundation/shell/StatusBar.vue'
import AboutDialog from '@renderer/components/AboutDialog.vue'
import UpdateDialog from './UpdateDialog.vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import ResourceMonitor from '@superx/foundation/shell/ResourceMonitor.vue'
import DesktopMenu from './DesktopMenu.vue'
import { portsMonitor } from './serialPorts'
import AppShell from '@superx/foundation/shell/AppShell.vue'
import FtpPanel from './FtpPanel.vue'
import Workspace from './Workspace.vue'
import { changeBook, restoreCommands } from './commands'
const FtpServer = defineAsyncComponent(() => import('./FtpServer.vue'))
const VirtualPorts = defineAsyncComponent(() => import('./VirtualPorts.vue'))
const Guide = defineAsyncComponent(() => import('./Guide.vue'))
const AsciiTable = defineAsyncComponent(() => import('@renderer/components/AsciiTable.vue'))
const desktop = ref(false),
  smokeMode = ref(false)
const visible = ref(!document.hidden)
function visibilityChanged() {
  visible.value = !document.hidden
}
onMounted(() => document.addEventListener('visibilitychange', visibilityChanged))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibilityChanged))
const stopTheme = observeTheme()
onBeforeUnmount(stopTheme)
const devices = portsMonitor.devices
const version = __SCX_VERSION__
const ConfigZip = defineAsyncComponent(() => import('./ConfigZip.vue'))
const transferVisible = ref(false)
const LegacyImport = defineAsyncComponent(() => import('./LegacyImport.vue'))
const migrating = ref(false),
  commandRevision = ref(0)
const CommandPage = defineAsyncComponent(() => import('./CommandPage.vue'))
const ftpPanel = ref(null),
  ftpProfile = ref(null)
const about = ref(false),
  update = ref(false),
  updater = ref(null)
const panel = ref(null)
const { invoke } = window.__TAURI__.core
const file = ref(null)
const input = ref('')
const active = ref('')
const page = ref(null)
const pages = ref([])
const busy = ref('')
const error = ref('')
const body = ref(null)
const count = (value) => value.toLocaleString('zh-CN')

const lastSent = ref('')
const fetchResources = () => invoke('resources')
const help = ref('')
const wiki = __APP_WIKI_URL__
async function openLink(link) {
  try {
    await invoke('open_project_link', { link })
  } catch (e) {
    ElMessage.error(String(e))
  }
}
// 复用正在进行的手动检查。启动后只在前台空闲时提示新版，不激活窗口。
let pendingCheck,
  backgroundTimer,
  manualCheck = false
function checkRelease() {
  pendingCheck ??= invoke('check_release').finally(() => {
    pendingCheck = null
  })
  return pendingCheck
}
function scheduleUpdate() {
  backgroundTimer = setTimeout(async () => {
    if (manualCheck || !preferences.value.autoCheckUpdate) return
    try {
      const info = await checkRelease()
      if (
        info.version !== version &&
        preferences.value.autoCheckUpdate &&
        !manualCheck &&
        document.hasFocus() &&
        !document.querySelector('.el-overlay:not([style*="display: none"])')
      ) {
        await updater.value.open(info)
      }
    } catch {
      /* 后台断网静默处理，手动检查时显示错误和重试。 */
    }
  }, 3000)
}
onBeforeUnmount(() => clearTimeout(backgroundTimer))
const updates = {
  version,
  check: checkRelease,
  open: (link, version, releaseTag) => invoke('open_project_link', { link, version, releaseTag })
}
async function menuAction(action, anchor) {
  if (['appDir', 'dataDir', 'enableCx', 'exit'].includes(action)) {
    return invoke('desktop_action', { action }).catch((e) => ElMessage.error(String(e)))
  }
  if (action === 'font') return panel.value.chooseFont(anchor)
  if (action === 'fontSize') return panel.value.chooseFontSize(anchor)
  if (['supercom', 'legacyBackup'].includes(action)) {
    try {
      await ElMessageBox.confirm(
        action === 'supercom'
          ? '合并预设命令并覆盖同名高亮规则。导入前自动备份，完成后重新加载。'
          : '选择可信的 1.x 日期备份目录。合并连接和命令，覆盖设置、快捷键、普通发送历史和过滤条件。历史可能含明文。导入前自动备份，完成后重新加载。',
        '确认导入'
      )
      const result = await maintenance(action)
      if (result?.success) {
        for (const [key, value] of Object.entries(result.ui || {}))
          localStorage.setItem(key, JSON.stringify(value))
        window.location.reload()
      }
    } catch (e) {
      if (e !== 'cancel' && e !== 'close') ElMessage.error(String(e))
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
    manualCheck = true
    return updater.value.open()
  }
  if (action === 'feedback') return openLink(__APP_ISSUES_URL__)
  if (action === 'open') {
    panel.value.showTool('logs')
    return open(false)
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
async function open(demo) {
  if (busy.value) return
  busy.value = '正在建立索引…'
  error.value = ''
  try {
    const selected = await invoke('open_log', { demo })
    if (!selected) return
    file.value = selected
    page.value = null
    pages.value = []
    input.value = demo ? 'ERROR' : ''
  } catch (e) {
    error.value = String(e)
    return
  } finally {
    busy.value = ''
  }
  if (demo) await search()
}

async function search(direction = 0) {
  const query = direction ? active.value : input.value
  if (busy.value || !query || !file.value) return
  // 保存每一页第一条命中的行号，返回上一页时无需从头扫描。
  const history =
    direction === 0
      ? [1]
      : direction > 0
        ? [...pages.value, page.value.next]
        : pages.value.slice(0, -1)
  busy.value = '检索中…'
  error.value = ''
  try {
    const result = await invoke('search_log', { query, from: history.at(-1) })
    active.value = input.value = query
    pages.value = history
    page.value = result
    await nextTick()
    if (body.value) body.value.scrollTop = 0
  } catch (e) {
    error.value = String(e)
    page.value = null
  } finally {
    busy.value = ''
  }
}

onMounted(async () => {
  const mode = await invoke('boot')
  if (mode === 'desktop')
    window.addEventListener('settings-save-failed', (e) => ElMessage.error(String(e.detail)))
  smokeMode.value = mode === 'smoke'
  if (mode === 'desktop' || mode === 'smoke') {
    try {
      await loadSettings(mode === 'desktop')
    } catch (e) {
      help.value = 'error'
      error.value = String(e)
    }
  }
  if (mode !== 'smoke') {
    // 挂载后恢复列表，串口枚举延后执行，禁止自动连接。
    desktop.value = mode === 'desktop'
    if (desktop.value) {
      restoreTerminalTheme()
      await Promise.allSettled([panel.value.restore(), restoreCommands()])
      if (!help.value) scheduleUpdate()
    }
    return
  }
  panel.value.showTool('logs')
  await nextTick()
  // 隐藏窗口内执行真实 Vue → Tauri → Rust 调用，核对分页、中文和渲染结果。
  let ok = false
  let detail = '日志检索检查失败'
  const failures = []
  window.addEventListener('error', (e) => failures.push(detail + ' · ' + e.message))
  window.addEventListener('unhandledrejection', (e) => {
    const trace = failures.length ? '' : (e.reason?.stack || '').slice(0, 400)
    failures.push(String(e.reason) + ' ' + trace)
  })
  window.addEventListener('settings-save-failed', (e) => failures.push(String(e.detail)))
  try {
    if (await invoke('restoring')) {
      detail = '配置跨进程恢复失败'
      const { items } = await invoke('profiles', { change: { action: 'list' } })
      const book = await changeBook({ action: 'list' })
      ok =
        preferences.value.visiblePortTypes.at(-1) === 'usb' &&
        preferences.value.terminalHistoryLines === 3000 &&
        preferences.value.supportedBaudRates.at(-1) === 3000000 &&
        !preferences.value.supportedBaudRates.includes(9600) &&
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
        preferences.value.supportedBaudRates.includes(250000) &&
        items[0].endpoint.name === 'fixture' &&
        items[0].endpoint.dataBits === 7 &&
        items[0].endpoint.parity === 'even' &&
        items[0].endpoint.stopBits === 2 &&
        items[0].endpoint.encoding === 'gbk' &&
        items[0].endpoint.flowControl === 'software' &&
        items[0].endpoint.hexDisplayMode === true
      return
    }
    await open(true)
    const { checkActionStyles, replayMenus, clickMenu } = await import('./replay')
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
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    detail = '快捷键表格未加载'
    await menuAction('shortcuts')
    const keyDeadline = performance.now() + 5000
    while (!document.querySelector('.shortcuts-page .action-command')) {
      if (performance.now() > keyDeadline) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    document.querySelector('[data-tab-id=shortcuts] .tab-action-btn').click()
    await nextTick()
    detail = '设置页面或串口过滤保存失败'
    await menuAction('settings')
    const limit = performance.now() + 6000
    while (!document.querySelector('.settings-nav .nav-item:nth-child(2)')) {
      if (performance.now() > limit) return
      await new Promise((resolve) => setTimeout(resolve, 25))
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
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if ((await invoke('desktop_settings', { value: null })).visiblePortTypes.includes('usb')) return
    boxes[0].click()
    detail = '重新显示 USB 后未保存'
    while (preferences.value.visiblePortTypes.length !== 4) {
      if (performance.now() > limit) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    detail = '终端回滚选项或默认 3,000 行异常'
    // 第二项是串口分类；切回第一项基本设置，等待终端回滚下拉挂载后再核对。
    document.querySelector('.settings-nav .nav-item:nth-child(1)').click()
    const historyDeadline = () => performance.now() + 6000
    const historyWait = historyDeadline()
    while (!document.querySelector('[data-setting-id="basic.terminalHistoryLines"] select')) {
      if (performance.now() > historyWait) throw Error('基本设置页或终端回滚下拉未挂载')
      await new Promise((resolve) => setTimeout(resolve, 25))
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
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if ((await invoke('desktop_settings', { value: null })).terminalHistoryLines !== 1000)
      throw Error('设置页回滚档位未保存')
    historySelect.value = '3000'
    historySelect.dispatchEvent(new Event('change', { bubbles: true }))
    const savedDefault = historyDeadline()
    while (preferences.value.terminalHistoryLines !== 3000) {
      if (performance.now() > savedDefault) throw Error('设置页回滚档位未恢复')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if ((await invoke('desktop_settings', { value: null })).terminalHistoryLines !== 3000)
      throw Error('设置页恢复默认档位未保存')
    // 用打包后的资源实际打开 JSON 编辑器，防止裁剪其他语言服务时一并删掉 JSON。
    detail = '设置 JSON 编辑器无法加载'
    document.querySelector('.json-mode-toggle').click()
    const editorLimit = performance.now() + 6000
    while (!document.querySelector('.settings-json-editor-host .monaco-editor')) {
      if (performance.now() > editorLimit) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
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
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    model.setValue(originalJson)
    detail = '恢复有效 JSON 后仍有错误'
    while (document.querySelector('.settings-json-error') || diagnostics().length) {
      if (performance.now() > editorLimit) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    document.querySelector('.settings-json-toolbar button').click()
    await nextTick()
    if (document.querySelector('.settings-json-editor-host') || !model.isDisposed()) return
    await (await import('./replay')).checkSyntax(preferences, nextTick)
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
      await new Promise((resolve) => setTimeout(resolve, 25))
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
      await new Promise((resolve) => setTimeout(resolve, 20))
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
      await new Promise((resolve) => setTimeout(resolve, 20))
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
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await mainMenu('工具', 'checkUpdate')
    const until = performance.now() + 3000
    while (!document.querySelector('.update-content')?.textContent.includes('2.99.0')) {
      if (performance.now() > until) return
      await new Promise((resolve) => setTimeout(resolve, 20))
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
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    document.querySelector('.install-upgrade').click()
    while (
      !document
        .querySelector('.update-content [role=alert]')
        ?.textContent.includes('测试模式禁止安装')
    ) {
      if (performance.now() > updateLimit) throw Error('升级安装保护没有生效')
      await new Promise((resolve) => setTimeout(resolve, 20))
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
    // 已通过的断言不能掩盖异步渲染错误或设置写入失败。
    await invoke('finish_smoke', {
      ok: ok && !failures.length,
      detail: [...(ok ? [] : [detail]), ...failures].join(' / ')
    })
  }
})
</script>

<template>
  <AppShell>
    <template #titlebar>
      <WindowTitleBar :is-maximized="false" :show-window-controls="false">
        <template #left>
          <DesktopMenu :has-tabs="panel?.hasTabs" @action="menuAction" />
        </template>
        <template #right>
          <LayoutToggle
            variant="sidebar"
            :visible="panel?.sidebarVisible"
            title="切换侧栏"
            @toggle="panel.toggleSidebar()"
          />
          <LayoutToggle
            variant="bottom"
            :visible="panel?.bottomVisible"
            title="切换底部面板"
            @toggle="panel.toggleBottom()"
          />
          <ThemeSwitcher
            v-if="desktop"
            title="切换主题"
            panel-title="主题"
            dark-label="深色"
            light-label="浅色"
            storage-key="scx.theme"
          />
        </template>
      </WindowTitleBar>
    </template>
    <template #statusbar>
      <StatusBar>
        <template #left
          ><div class="resource-info">
            <ResourceMonitor
              v-if="(desktop && visible) || smokeMode"
              mem-label="内存"
              show-breakdown
              :fetcher="fetchResources"
            /></div
        ></template>
        <template #center
          ><span
            class="summary port-count"
            title="当前列表中的串口数 / 检测到的串口总数，已连接数包含网络终端"
          >
            串口 {{ panel?.visiblePorts ?? 0
            }}<template v-if="panel?.visiblePorts !== devices.length"
              >/{{ devices.length }}</template
            >　已连接 {{ panel?.connectedCount || 0 }}
          </span></template
        >
        <template #right
          ><span v-if="lastSent" class="command-status">已发送 {{ lastSent }}</span
          ><span v-else class="summary">SuperConnectX {{ version }}</span></template
        >
      </StatusBar>
    </template>
    <div class="desktop">
      <datalist id="scx-baud-rates">
        <option v-for="rate in preferences.supportedBaudRates" :key="rate" :value="rate" />
      </datalist>

      <Workspace
        ref="panel"
        :active="!desktop || visible"
        :ftp-locked="ftpPanel?.locked"
        @ftp-profile="ftpProfile = $event"
        @sent="lastSent = $event"
        @action="menuAction"
      >
        <template #doc><Guide @online="openLink(wiki)" /></template>
        <template #ascii><AsciiTable /></template>
        <template #commands="{ protocol, active: commandsActive }"
          ><CommandPage
            :key="protocol + commandRevision"
            :initial="protocol"
            :active="commandsActive"
        /></template>
        <template #ftpServer
          ><FtpServer :profile="ftpProfile" @consumed="ftpProfile = null"
        /></template>
        <template #virtualPorts><VirtualPorts /></template>
        <template #ftp
          ><FtpPanel ref="ftpPanel" :profile="ftpProfile" @consumed="ftpProfile = null"
        /></template>
        <template #logs>
          <div class="topbar">
            <button class="scx-button push" :disabled="!!busy" @click="open(true)">示例日志</button>
            <button class="scx-button primary" :disabled="!!busy" @click="open(false)">
              打开日志
            </button>
          </div>
          <div v-if="error" role="alert">{{ error }}</div>
          <section v-if="!file" class="empty">
            <div class="sample" aria-hidden="true">
              <span>01</span> INFO　设备正常<br /><span>02</span>
              <mark>ERROR</mark> 接收超时<br /><span>03</span>
              INFO　恢复连接
            </div>
            <h1>在日志中定位问题</h1>
            <p>选择本地 UTF-8 文本文件，按关键词查找原始行号和字节偏移。</p>
            <button :disabled="!!busy" class="scx-button primary" @click="open(false)">
              {{ busy || '选择日志文件' }}
            </button>
            <button class="scx-button" :disabled="!!busy" @click="open(true)">
              试用 10 万行示例
            </button>
          </section>
          <template v-else>
            <article>
              <h2 :title="file.name">{{ file.name }}</h2>
              <p>
                {{ count(file.lines) }} 行　 ·　{{ count(file.bytes) }} 字节　 ·　索引耗时
                {{ file.millis }} ms
              </p>
              <form @submit.prevent="search()">
                <input
                  v-model="input"
                  :disabled="!!busy"
                  aria-label="关键词"
                  placeholder="输入关键词，区分大小写"
                />
                <button class="scx-button primary" :disabled="!!busy || !input">
                  {{ busy || '检索' }}
                </button>
              </form>
            </article>
            <div ref="body" class="results">
              <table v-if="page?.hits.length">
                <thead>
                  <tr>
                    <th>行号</th>
                    <th>字节偏移</th>
                    <th>匹配内容</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="hit in page.hits" :key="hit.line">
                    <td>{{ hit.line }}</td>
                    <td>{{ hit.offset }}</td>
                    <td>
                      {{ hit.before }}<mark>{{ active }}</mark
                      >{{ hit.after }}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p v-else class="center">
                {{ busy || (page ? '未找到匹配的行' : '输入关键词开始检索') }}
              </p>
            </div>
            <footer v-if="page">
              <span
                >本页 {{ page.hits.length }} 行　 ·　检索耗时
                {{ (page.micros / 1000).toFixed(2) }} ms</span
              >
              <button
                class="scx-button push"
                :disabled="!!busy || pages.length < 2"
                @click="search(-1)"
              >
                上一页
              </button>
              第 {{ pages.length }} 页
              <button class="scx-button" :disabled="!!busy || !page.next" @click="search(1)">
                下一页
              </button>
            </footer>
          </template>
        </template>
      </Workspace>
    </div>
  </AppShell>
  <!-- 隐藏 WebView 会暂停动画帧，回归时保留关闭事件并禁用过渡动画。 -->
  <AboutDialog
    v-model="about"
    :transition="desktop ? undefined : { name: 'dialog-fade', css: false }"
    :app-version="version"
    :open-link="openLink"
  />
  <ConfigZip v-if="transferVisible" v-model="transferVisible" />
  <LegacyImport
    v-if="migrating"
    v-model="migrating"
    :testing="smokeMode"
    :restore-tabs="panel.importSerialTabs"
    @commands="commandRevision++"
  />
  <UpdateDialog ref="updater" v-model="update" :desktop="updates" />
  <el-dialog :model-value="!!help" title="设置读取失败" width="400px" @close="help = ''">
    <p>{{ error }}</p>
  </el-dialog>
</template>

<style>
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font:
    14px/1.5 system-ui,
    sans-serif;
  color: var(--text-primary);
  background: var(--bg-primary);
}
@media (max-width: 790px) {
  .status-bar .status-bar-right {
    display: none;
  }
  .status-bar .status-bar-center {
    justify-content: flex-end;
  }
}
.resource-info {
  padding: 0 10px 0 5px;
  font-size: 11px;
  color: var(--statusbar-text);
}
.command-status {
  font-size: 12px;
  max-width: 32vw;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  margin-right: 16px;
  color: var(--statusbar-command-text);
}
.desktop {
  min-height: 0;
  min-width: 0;
  flex: 1;
  color: var(--text-primary);
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
}
.topbar,
.desktop footer:not(.sidebar-layout-footer),
form:not(.el-form) {
  display: flex;
  align-items: center;
  gap: 10px;
}
.topbar,
.desktop footer:not(.sidebar-layout-footer) {
  background: var(--bg-secondary);
  color: var(--text-primary);
  flex-wrap: wrap;
  padding: 10px 18px;
  border-bottom: 1px solid var(--border-primary);
}
.summary {
  white-space: nowrap;
  font-size: 12px;
  padding: 0 10px;
  font-weight: 500;
}
.summary {
  color: var(--statusbar-text);
}
.desktop select,
.el-dialog select {
  color-scheme: dark;
  height: 28px;
  font: 12px system-ui;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--border-input);
}
:root[data-theme='light'] :is(.desktop, .el-dialog) select {
  color-scheme: light;
}
.desktop select,
.el-dialog select {
  box-sizing: border-box;
  background: var(--bg-input);
  color: var(--text-primary);
  border-color: var(--border-input);
}
.tag {
  border-left: 1px solid var(--border-primary);
  padding-left: 12px;
  color: #546480;
}
.push {
  margin-left: auto;
}
:where(input:not(.search-input, .el-input__inner, [type='checkbox'], [type='radio'])) {
  font: inherit;
  border: 1px solid var(--border-input);
  background: var(--bg-secondary);
  padding: 7px 15px;
  border-radius: 7px;
  color: inherit;
}
.empty {
  margin: auto;
  text-align: center;
  padding: 32px;
}
.sample {
  font: 14px/2 monospace;
  text-align: left;
  background: var(--bg-secondary);
  border: 1px solid #dce4f0;
  border-radius: 12px;
  padding: 14px 26px;
  width: 280px;
  margin: 0 auto 26px;
  box-shadow: 0 12px 32px #1c467810;
}
.sample span {
  color: #93a0b4;
  margin-right: 12px;
}
.empty button + button {
  margin-left: 12px;
}
h1,
h2 {
  margin: 0;
  letter-spacing: -0.5px;
}
h2 {
  font-size: 19px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
p,
footer {
  color: var(--text-secondary);
  font-size: 13px;
}
p {
  margin: 6px 0 20px;
}
article {
  padding: 18px 24px;
}
input {
  flex: 1;
  min-width: 0;
  outline-color: #2365d3;
}
.results {
  flex: 1;
  overflow: auto;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-primary);
}
.results table {
  width: 100%;
  border-spacing: 0;
  font:
    13px/1.6 ui-monospace,
    monospace;
}
.results th,
.results td {
  border-bottom: 1px solid var(--border-primary);
  text-align: left;
  padding: 8px 14px;
  vertical-align: top;
}
.results th {
  position: sticky;
  top: 0;
  background: var(--bg-tertiary);
  font: 600 12px system-ui;
  color: var(--text-secondary);
}
.results td:nth-child(-n + 2),
.results th:nth-child(-n + 2) {
  color: var(--text-muted);
  text-align: right;
  width: 100px;
}
.results td:last-child {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
mark {
  background: #ffe298;
  color: #603600;
  border-radius: 2px;
}
footer {
  border-top: 1px solid var(--border-primary);
}
.center {
  text-align: center;
  padding: 40px;
}
[role='alert'] {
  color: #952d18;
  background: #ffece6;
  padding: 10px 24px;
}
</style>
