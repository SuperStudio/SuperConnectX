import { observeMenus } from './nativeMenu'
import { shortcutPlatform } from './shortcuts'

let menu
export function replayMenus() {
  observeMenus((items, select) => {
    menu = { items, select }
  })
}
// 验证真实标题与浮层之间的过渡、换菜单、离开和中途折返，不替换计时器。
export async function checkSyntax(preferences, tick) {
  const deadline = performance.now() + 5500
  async function waitFor(test, label) {
    while (!test()) {
      if (performance.now() > deadline) throw Error('语法高亮' + label)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  const entry = [...document.querySelectorAll('.settings-nav .nav-item')].find((el) =>
    el.textContent.includes('高亮')
  )
  if (!entry) throw Error('缺少高亮规则设置')
  entry.click()
  await waitFor(
    () => document.querySelector('.syntax-page .left-panel-header button'),
    '编辑器未加载'
  )
  document.querySelector('.syntax-page .left-panel-header button').click()
  await tick()
  document.querySelector('.syntax-page .right-panel-actions button').click()
  await tick()
  const pattern = document.querySelector('.rules-table .col-pattern input')
  pattern.value = '原文'
  pattern.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(
    () => preferences.value.syntaxRuleGroups?.[0]?.subRules[0]?.pattern === '原文',
    '保存失败'
  )
  await waitFor(() => document.querySelector('.syntax-page .monaco-editor'), '预览未加载')
}

export async function checkMenuHover() {
  const file = document.querySelector('[data-menu="文件"]')
  const edit = document.querySelector('[data-menu="编辑"]')
  const panel = () => document.querySelector('.title-actions')
  const mouse = (target, type) => target.dispatchEvent(new MouseEvent(type))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  mouse(file, 'mouseenter')
  mouse(file, 'mouseleave')
  await wait(230)
  if (panel()) throw Error('掠过菜单后仍然弹出')
  mouse(file, 'mouseenter')
  await wait(230)
  if (!panel()?.querySelector('[data-action="create"]')) throw Error('悬停文件未展开')
  mouse(file, 'mouseleave')
  mouse(panel(), 'mouseenter')
  await wait(170)
  if (!panel()) throw Error('移入菜单时误关闭')
  mouse(panel(), 'mouseleave')
  mouse(edit, 'mouseenter')
  await Promise.resolve()
  if (!panel()?.querySelector('[data-action="showFind"]')) throw Error('切换菜单仍显示旧项')
  mouse(edit, 'mouseleave')
  await wait(170)
  if (panel()) throw Error('离开标题后未自动关闭')
}

export async function clickMenu(target, key, expected = [], type = 'click') {
  menu = null
  const label = key || expected.join('/')
  if (!target?.getClientRects().length) throw Error('菜单按钮不可见 ' + label)
  // 等待前一个对话框的遮罩退场，再按真实鼠标命中区域检查。
  const ready = performance.now() + 1200
  for (;;) {
    const rect = target.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    const hit = document.elementFromPoint(x, y)
    if (target.contains(hit)) break
    if (performance.now() > ready) {
      const reason = hit ? `被 ${hit.tagName}.${hit.className} 遮挡` : '未命中页面元素'
      throw Error(`菜单 ${label} ${reason}，坐标 (${x},${y})，视口 ${innerWidth}×${innerHeight}`)
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  if (type === 'click') target.click()
  else
    target.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true }))
  const deadline = performance.now() + 3000
  if (target.dataset.menu) {
    while (!document.querySelector('.title-actions')) {
      if (performance.now() > deadline)
        throw Error('顶部菜单未展开 ' + label + ' ' + target.getAttribute('aria-expanded'))
      await new Promise((r) => setTimeout(r, 10))
    }
    const panel = document.querySelector('.title-actions')
    for (const name of expected)
      if (!panel.querySelector('[data-action="' + name + '"]')) throw Error('顶部菜单缺少 ' + name)
    if (key) {
      const option = panel.querySelector('[data-action="' + key + '"]')
      if (!option || option.disabled) throw Error('标题栏操作不可用 ' + key)
      option.click()
    } else {
      panel.dispatchEvent(new MouseEvent('mouseleave'))
      while (panel.isConnected) {
        if (performance.now() > deadline) throw Error('移出后菜单未关闭')
        await new Promise((r) => setTimeout(r, 15))
      }
    }
    await Promise.resolve()
    return
  }
  return chooseNativeItem(key, expected)
}

// 标题菜单还可以打开系统子菜单，等 Tauri 创建完成后再触发同一个回调。
export async function chooseNativeItem(key, expected = []) {
  const deadline = performance.now() + 3000
  const label = key || expected.join('/')
  while (!menu) {
    if (performance.now() > deadline) throw Error('未创建系统菜单 ' + label)
    await new Promise((r) => setTimeout(r, 10))
  }
  for (const id of expected) {
    if (!menu.items.some((item) => item?.[0] === id)) throw Error('缺少菜单项 ' + id)
  }
  if (key) {
    const action = menu.items.find((item) => item?.[0] === key)
    if (!action || action[2] === false) throw Error('菜单项不可用 ' + key)
    await menu.select(key)
  }
  menu = null
}

// 固定数据回放只操作隐藏窗口内的真实日志组件。每批读取布局，避免只测到 JS 入队。
export async function replayJournal(view, log, invoke) {
  const batchSize = 80
  const rows = Array.from({ length: 12000 }, (_, i) => ({
    seq: i + 1,
    time: '2026-12-12 08:00:00.000',
    tx: i % 16 === 0,
    text: '\x1b[32m设备🚀\x1b[0m 连接正常 input=0A 0B 0C 0D seq=' + (i + 1)
  }))
  const start = performance.now()
  for (let i = 0; i < rows.length; i += batchSize) {
    view.append(rows.slice(i, i + batchSize))
    if (!log.scrollHeight) throw Error('日志视图无有效布局')
  }
  const millis = Math.round(performance.now() - start)
  const mounted = log.querySelectorAll('[data-seq]').length
  if (!log.querySelector('[data-seq="12000"]')?.textContent.includes('seq=12000'))
    throw Error('回放末行丢失')
  await invoke('journal_replay', { rows: rows.length, batchSize, mounted, millis })
  // 用内存接收复制结果，验证全选包含屏外历史，同时不触碰系统剪贴板。
  log.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
  )
  let text = ''
  const copy = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(copy, 'clipboardData', {
    value: {
      setData: (_, value) => {
        text = value
      }
    }
  })
  log.dispatchEvent(copy)
  window.getSelection()?.removeAllRanges()
  if (
    !copy.defaultPrevented ||
    text.split('\n').length !== 10000 ||
    !text.includes('seq=2001\n') ||
    !text.endsWith('seq=12000')
  )
    throw Error('全选复制遗漏日志历史')
  const [, count] = view.find('seq=4000', true, 0)
  if (count !== 1 || log.querySelector('[data-seq="4000"] mark')?.textContent !== 'seq=4000')
    throw Error('未能搜索和挂载屏外的历史行')
  view.find('', false, 0)
  view.top()
  if (!log.querySelector('[data-seq="2001"]') || log.querySelector('[data-seq="2000"]'))
    throw Error('回放历史淘汰错误')
  view.bottom()
  view.reset()
}

// 用隐藏窗口中的真实 DOM 事件覆盖捕获阶段。按键冒泡到发送逻辑会造成回显计数不一致。
export async function checkTerminalKeys(root, target, tick) {
  // 默认缩放键跟随平台主修饰键：macOS 是 Command，Windows/Linux 是 Ctrl。
  const primary = shortcutPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true }
  const modified = (key, code, extra = {}) => {
    if (
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...primary,
          key,
          code,
          ...extra
        })
      )
    )
      throw Error('终端未拦截组合键 ' + key)
  }
  for (const option of [{ ctrlKey: true }, { metaKey: true }]) {
    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -50,
      ...option
    })
    if (target.dispatchEvent(wheel)) throw Error('修饰键加滚轮仍能缩放')
  }
  await tick()
  if (root.dataset.fontSize !== '14') throw Error('滚轮改变了终端字号')
  for (const [key, code, size, extra] of [
    ['+', 'Equal', '15', { shiftKey: true }],
    ['-', 'Minus', '14', {}],
    ['=', 'Equal', '15'],
    ['0', 'Digit0', '14']
  ]) {
    modified(key, code, extra)
    await tick()
    if (
      root.dataset.fontSize !== size ||
      (target.matches('.journal') && getComputedStyle(target).fontSize !== size + 'px')
    )
      throw Error('终端字号错误 ' + key)
  }
  modified('f', 'KeyF')
  await tick()
  const field = root.querySelector('.terminal-find input')
  if (!field) throw Error('未打开终端搜索')
  return field
}

// 按钮统一为半透明毛玻璃：核对计算后的底色透明度和背景模糊，系统要求降低透明度时核对不透明回退。
function checkGlass(style, selector) {
  const color = style.backgroundColor.match(/^rgba?\(([^)]+)\)$/)
  const parts = color?.[1].split(/[\s,/]+/).filter(Boolean) ?? []
  const rawAlpha = parts.length > 3 ? parts[3] : '1'
  const alpha = rawAlpha.endsWith('%') ? Number.parseFloat(rawAlpha) / 100 : Number(rawAlpha)
  const blur = (style.backdropFilter || style.webkitBackdropFilter || '').trim()
  const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches
  if (reduced ? alpha !== 1 || blur !== 'none' : !(alpha > 0 && alpha < 1) || !/blur\(/i.test(blur))
    throw Error(
      '操作按钮未使用统一的毛玻璃外观 ' + selector + ' ' + style.backgroundColor + ' / ' + blur
    )
  return blur.replace(/\s+/g, ' ').toLowerCase()
}

export function checkButtons(root, connected) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  let glass
  const button = (selector) => {
    const el = root.querySelector(selector)
    if (!el) throw Error('操作按钮缺失 ' + selector)
    const style = getComputedStyle(el)
    if (style.height !== '28px' || style.borderRadius !== '6px' || style.borderTopWidth !== '1px')
      throw Error(
        '按钮外观不一致 ' +
          selector +
          ' ' +
          [style.height, style.borderRadius, style.borderTopWidth].join('/')
      )
    const filter = checkGlass(style, selector)
    if (glass && filter !== glass) throw Error('按钮背景模糊不一致 ' + selector)
    glass ??= filter
    return style.backgroundColor
  }
  let dark
  try {
    for (const theme of ['dark', 'light']) {
      html.setAttribute('data-theme', theme)
      const normal = button('.find-btn')
      const connect = button(connected ? '.connect.danger' : '.connect.primary')
      const selected = button('.header-left [aria-pressed=true]')
      const disabled = button('.send-btn:disabled')
      // WebKit 会延后计算 display:none 子树的样式。连接配置应在断开时检查。
      if (
        button('.preset-command') !== normal ||
        (!connected && button('.profiles > button') !== normal) ||
        button('.header-left .icon-only') !== normal ||
        normal === selected ||
        (connected ? connect === selected || connect === normal : connect !== selected) ||
        disabled !== selected ||
        Number(getComputedStyle(root.querySelector('.send-btn')).opacity) >= 1
      )
        throw Error('主题下的普通、选中、危险或禁用按钮不一致 ' + theme)
      if (theme === 'dark') dark = normal
      else if (normal === dark) throw Error('按钮未跟随主题')
    }
  } finally {
    if (original === null) html.removeAttribute('data-theme')
    else html.setAttribute('data-theme', original)
  }
}
// 对比当前可见的原生按钮与 Element Plus 操作按钮。菜单、链接和开关各用自身语义。
export function checkActionStyles(primary, secondary) {
  const style = (selector) => {
    const node = document.querySelector(selector)
    if (!node?.getClientRects().length) throw Error('缺少可见操作 ' + selector)
    const css = getComputedStyle(node)
    if (css.height !== '28px' || css.borderRadius !== '6px' || css.borderTopWidth !== '1px')
      throw Error('按钮尺寸不一致 ' + selector)
    return {
      value: [css.backgroundColor, css.borderTopColor, css.color, css.fontSize].join('/'),
      glass: checkGlass(css, selector)
    }
  }
  const first = style(primary)
  const second = style(secondary)
  if (first.glass !== second.glass) throw Error('侧栏与页面的背景模糊不一致 ' + primary)
  if (
    first.value !== style('.connection-list-fixed .btn-primary').value ||
    second.value !== style('.connection-toolbar .sidebar-icon-btn').value ||
    first.value === second.value
  )
    throw Error('侧栏与页面的操作按钮外观不一致 ' + primary)
}

export async function checkSerialDialog(tick, saved) {
  const dialog = document.querySelector('.connection-dialog')
  if (!dialog.querySelector('.baud-picker .add-rate')) throw Error('连接弹窗缺少新建波特率')
  // 在离线编辑页走下拉框首项。确认新值自动被选中并随连接一起持久化。
  const select = dialog.querySelector('select[aria-label="波特率"]')
  if (!select?.options[0].textContent.includes('新建波特率'))
    throw Error('波特率下拉框缺少新建入口')
  select.value = '__add__'
  select.dispatchEvent(new Event('change', { bubbles: true }))
  const deadline = performance.now() + 4000
  const input = () => document.querySelector('.baud-dialog .rate-value')
  while (!input()) {
    if (performance.now() > deadline) throw Error('下拉新建波特率未打开')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  input().value = '250000'
  input().dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  input().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  )
  while (select.value !== '250000') {
    if (performance.now() > deadline) throw Error('新增后未选中自定义波特率')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  const fields = { 数据位: '7', 校验位: 'even', 停止位: '2', 编码: 'gbk', 流控: 'software' }
  for (const [label, value] of Object.entries(fields)) {
    const field = dialog.querySelector('select[aria-label="' + label + '"]')
    if (!field) throw Error('串口表单缺少' + label)
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  dialog.querySelector('.serial-fields .el-switch').click()
  await tick()
  dialog.querySelector('.submit-btn').click()
  const end = performance.now() + 3500
  while (saved()?.dataBits !== 7) {
    if (performance.now() > end)
      throw Error('串口参数未保存 ' + (dialog.querySelector('[role=alert]')?.textContent ?? ''))
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

// 用真实布局测触点和标签文字，避免只验证开关存在，漏掉 CRLF 被圆点遮住的问题。
export function checkSerialLayout(root) {
  const flags = root.querySelectorAll('.format-switch .el-switch__core')
  if (flags.length !== 3) throw Error('接收、行尾或发送开关缺失')
  for (const core of flags) {
    const text = core.querySelector('.el-switch__inner-wrapper')
    const thumb = core.querySelector('.el-switch__action')
    const label = text?.getBoundingClientRect()
    const knob = thumb?.getBoundingClientRect()
    if (
      !label?.width ||
      !knob?.width ||
      text.scrollWidth > text.clientWidth + 1 ||
      (label.left < knob.right - 1 && label.right > knob.left + 1)
    )
      throw Error('开关标签被遮挡 ' + text?.textContent)
  }
  const fields = root.querySelectorAll('.param-row select, .preset-commands-row select')
  if (fields.length !== 6 || root.querySelector('.bottom-controls .el-select'))
    throw Error('串口底栏未统一原生选择器')
  for (const field of fields) {
    if (field.disabled) throw Error('连接后参数无法选择 ' + field.getAttribute('aria-label'))
    if (field.getBoundingClientRect().height !== 28) throw Error('底栏输入框高度不一致')
  }
  const info = root.querySelector('.session-info')
  if (
    info.getBoundingClientRect().top <
      root.querySelector('.screen').getBoundingClientRect().bottom - 1 ||
    !info.querySelector('.session-name').textContent.trim()
  )
    throw Error('端口名称缺失或状态遮挡终端')
}

// 切换真实 CSS 主题，核对画布像素和日志颜色。整个过程不发送新数据，不保存测试偏好。
export async function checkTerminalTheme(root, tick) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  const canvas = root.querySelector('canvas')
  const journal = root.querySelector('.journal')
  const { toggleBlack, blackTerminal } = await import('./terminalTheme')
  const before = blackTerminal.value
  const check = async (rgb) => {
    await Promise.resolve()
    await tick()
    const target = root.querySelector('.stream') ?? canvas
    if (getComputedStyle(target).backgroundColor !== 'rgb(' + rgb.join(', ') + ')')
      throw Error('终端背景未跟随主题 ' + getComputedStyle(target).backgroundColor)
    if (journal) {
      const foreground = getComputedStyle(journal).color
      if (foreground === getComputedStyle(target).backgroundColor) throw Error('日志前景不可见')
    } else {
      const pixel = canvas.getContext('2d').getImageData(0, 0, 1, 1).data
      if (pixel[3] !== 255 || rgb.some((value, i) => pixel[i] !== value))
        throw Error('静态 VT 画布切换主题未重绘 ' + pixel)
    }
  }
  try {
    html.dataset.theme = 'light'
    await check([255, 255, 255])
    toggleBlack(false)
    await check([0, 0, 0])
    html.dataset.theme = 'dark'
    await check([0, 0, 0])
    toggleBlack(false)
    await check([30, 30, 30])
  } finally {
    if (before !== blackTerminal.value) toggleBlack(false)
    if (original === null) html.removeAttribute('data-theme')
    else html.setAttribute('data-theme', original)
    await Promise.resolve()
    await tick()
  }
}

// 使用正式入口导入临时目录，再次点击应跳过重复记录且活动标签不变。
export async function checkLegacyImport(tick) {
  async function until(test, message) {
    // 隐藏窗口的 WebKit 会对计时器限流，每个异步操作单独计时。
    const deadline = performance.now() + 5000
    while (!test()) {
      if (performance.now() > deadline) throw Error(message)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const active = document.querySelector('.tab-item.active')?.dataset.tabId
  await until(() => document.querySelector('.legacy-import [data-import]'), '迁移弹窗未加载')
  for (const name of ['connections', 'commands', 'tabs']) {
    const row = document.querySelector('.legacy-import [data-import="' + name + '"]')
    for (const expected of [1, 0]) {
      row.querySelector('button').click()
      await tick()
      await until(() => !row.querySelector('button').disabled, '迁移超时 ' + name)
      const text = row.querySelector('[role=status]').textContent
      if (
        !(name === 'commands'
          ? text.includes(expected + ' 条命令')
          : text.startsWith('新增 ' + expected))
      )
        throw Error('本机迁移数量不一致 ' + name + ' ' + text)
    }
  }
  const tabs = [...document.querySelectorAll('.tab-item')].filter((t) =>
    t.textContent.includes('usbserial-SCX12345')
  )
  if (
    tabs.length !== 1 ||
    !tabs[0].classList.contains('pinned') ||
    !tabs[0].querySelector('.connection-dot.offline') ||
    document.querySelector('.tab-item.active')?.dataset.tabId !== active ||
    document.querySelector('.session-info[data-state=connected]') ||
    document.body.textContent.includes('discard-me')
  )
    throw Error('旧串口标签未离线恢复、泄露私密字段或抢占当前页面')
  document.querySelector('.legacy-import .el-dialog__footer button').click()
  await tick()
}

// 用实际弹窗和配置文件覆盖非法输入、删除及新增，保持正在回显的串口参数不变。
export async function checkBaud(root, tick, rates) {
  const button = root.querySelector('.baud-picker .add-rate')
  if (!button?.getClientRects().length || button.disabled) throw Error('底栏新建波特率不可用')
  button.click()
  const deadline = performance.now() + 4500
  async function until(test, message) {
    while (!test()) {
      if (performance.now() > deadline)
        throw Error(
          message +
            ' ' +
            rates().join(',') +
            ' ' +
            (document.querySelector('.baud-dialog [role=alert]')?.textContent || '')
        )
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
  }
  const dialog = () => document.querySelector('.baud-dialog')
  await until(() => dialog()?.querySelector('.rate-value'), '新建波特率弹窗未显示')
  checkActionStyles('.baud-dialog .confirm-rate', '.baud-dialog .cancel-rate')
  const before = [...rates()]
  dialog().querySelector('.el-tag__close').click()
  await tick()
  dialog().querySelector('.cancel-rate').click()
  await until(() => !dialog()?.getClientRects().length, '取消后仍有波特率弹窗')
  if (JSON.stringify(before) !== JSON.stringify(rates())) throw Error('波特率取消改写了列表')
  button.click()
  await until(() => dialog()?.getClientRects().length, '新建波特率未重新打开')
  const input = dialog().querySelector('.rate-value')
  async function submit(value) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    dialog().querySelector('.confirm-rate').click()
    await tick()
  }
  await submit('100.22')
  if (!dialog().querySelector('[role=alert]')) throw Error('波特率格式校验缺失')
  const first = rates()[0]
  dialog().querySelector('.el-tag__close').click()
  await tick()
  await submit('3000000')
  await until(() => !rates().includes(first) && rates().at(-1) === 3000000, '新增波特率未保存')
  await until(() => !dialog()?.getClientRects().length, '波特率弹窗没有关闭')
}

// 只操作隐藏回归的独占 PTY 或内存回环。原生 select 不会在后台打开系统菜单，直接触发用户选择事件。
export async function checkLiveSerial(root, tick, read) {
  const until = async (test, message) => {
    const deadline = performance.now() + 3000
    while (!test()) {
      if (performance.now() > deadline) throw Error(message)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  async function choose(field, value) {
    if (!field || field.disabled) throw Error('在线参数被锁定')
    field.value = String(value)
    if (field.value !== String(value)) throw Error('缺少串口参数候选值 ' + value)
    field.dispatchEvent(new Event('change', { bubbles: true }))
    await tick()
    await until(() => !read().saving, '在线参数更新无回执')
    await tick()
  }
  const baud = root.querySelector('select[aria-label="波特率"]')
  const before = read()
  await choose(baud, 230400)
  if (read().error) {
    // macOS 的 PTY 不支持硬件变速，Windows 用内存回环。失败必须回到原值且可以继续修改。
    if (
      baud.value !== String(before.baud) ||
      read().baud !== before.baud ||
      !root.querySelector('.serial-error')
    )
      throw Error('驱动拒绝后没有恢复波特率')
    if (navigator.userAgent.includes('Linux'))
      throw Error('Linux PTY 波特率切换失败 ' + read().error)
  } else if (baud.value !== '230400' || read().baud !== 230400) throw Error('在线波特率未生效')
  root.querySelector('.serial-more').click()
  await until(() => document.querySelector('.serial-advanced input'), '在线更多设置未打开')
  const dialog = document.querySelector('.serial-advanced')
  if (dialog.querySelector('select[aria-label="流控"]')?.disabled !== false)
    throw Error('在线流控不可用')
  for (const key of ['打开超时', '写超时', '分包超时', '流控', 'DTR', 'RTS']) {
    if (!dialog.querySelector('[aria-label="' + key + '"]')) throw Error('缺少高级参数 ' + key)
  }
  await choose(dialog.querySelector('input[aria-label="分包超时"]'), 12)
  if (read().packetTimeout !== 12 || read().error)
    throw Error('分包超时没有在线应用 ' + read().error)
  dialog.querySelector('.el-dialog__footer button').click()
  await tick()
  const encoding = root.querySelector('select[aria-label="编码"]')
  await choose(encoding, 'gbk')
  if (read().encoding !== 'gbk' || read().id !== before.id || read().error)
    throw Error('在线切换编码失败 ' + read().error)
  return async () => {
    await choose(encoding, 'utf8')
    if (read().encoding !== 'utf8' || read().id !== before.id || read().error)
      throw Error('编码恢复失败')
  }
}
