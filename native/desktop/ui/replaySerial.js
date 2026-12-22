import { checkActionStyles } from './replayButtons'
import {
  checkGlass,
  colorAlpha,
  compositeColor,
  isDarkNeutralSurface,
  isLightNeutralSurface,
  popupControlSurfaceValid
} from './replayGlass'
import { deadlineAfter, waitUntil } from './wait'

// 深/浅主题切换期间逐个核对弹层控件的尺寸、玻璃表面和主题底色。
// 弹窗底层遮罩与终端内容不同，固定浅色或低透明度表面会在一块弹窗里露出深浅断层。
function checkThemedGlass(element, theme, height, radius, name, baseColor) {
  const style = getComputedStyle(element)
  if (
    (height && style.height !== height) ||
    style.borderRadius !== radius ||
    style.borderTopWidth !== '1px'
  )
    throw Error(
      '弹窗控件尺寸不一致 ' +
        name +
        ' ' +
        [style.height, style.borderRadius, style.borderTopWidth].join('/')
    )
  checkGlass(style, name)
  const effective = baseColor
    ? compositeColor(style.backgroundColor, baseColor)
    : style.backgroundColor
  const surfaceMatches =
    theme === 'dark' ? isDarkNeutralSurface(effective) : isLightNeutralSurface(effective)
  if (!surfaceMatches) throw Error('弹窗控件未跟随主题 ' + name + ' ' + effective)
  if (baseColor && !popupControlSurfaceValid(style.backgroundColor, baseColor, theme))
    throw Error('弹窗控件与弹层明度差过大 ' + name + ' ' + effective + ' / ' + baseColor)
}

function withThemes(html, check) {
  const original = html.getAttribute('data-theme')
  try {
    for (const theme of ['dark', 'light']) {
      html.setAttribute('data-theme', theme)
      check(theme)
    }
  } finally {
    if (original === null) html.removeAttribute('data-theme')
    else html.setAttribute('data-theme', original)
  }
}

// 深/浅主题下核对新建波特率弹窗的玻璃表面、输入框和标签，防止默认浅色控件混入深色弹窗或反色残留。
export function checkPopupStyles(root = document) {
  withThemes(root.documentElement ?? document.documentElement, (theme) => {
    const dialog = root.querySelector('.baud-dialog')
    const input = dialog?.querySelector('.rate-value')
    const tag = dialog?.querySelector('.el-tag')
    if (!dialog || !input || !tag) throw Error('波特率弹窗缺少主题检查控件 ' + theme)
    const surface = getComputedStyle(dialog).backgroundColor
    for (const [selector, element, height, radius, base] of [
      ['.baud-dialog', dialog, null, '10px', undefined],
      ['.baud-dialog .rate-value', input, '28px', '6px', surface],
      ['.baud-dialog .el-tag', tag, '24px', '6px', surface]
    ])
      checkThemedGlass(element, theme, height, radius, selector + ' ' + theme, base)
  })
}

// 校验位和 CRC 共用主题弹层，只有长列表需要搜索框。
// 搜索框关闭原生 appearance 后只保留自定义单圈轮廓；隐藏窗口在 macOS 不是活动窗口，:focus 不生效，
// 聚焦规则本身由 desktopActionStyles.test.ts 约束。
export function checkChoiceStyles(popup, searchable = true, root = document) {
  if (!popup?.isConnected) throw Error('自定义选择弹层未打开')
  withThemes(root.documentElement ?? document.documentElement, (theme) => {
    const input = Array.from(popup.children).find((child) => child.tagName === 'INPUT')
    checkThemedGlass(popup, theme, null, '10px', '.scx-choice ' + theme)
    const surface = getComputedStyle(popup).backgroundColor
    if (
      !matchMedia('(prefers-reduced-transparency: reduce)').matches &&
      Math.abs(colorAlpha(surface) - 0.68) > 0.01
    )
      throw Error('选择弹层透明度不一致 ' + theme + ' ' + surface)
    if (!searchable) {
      if (input) throw Error('短列表不应显示搜索框 ' + theme)
      return
    }
    if (!input) throw Error('自定义选择弹层缺少搜索框 ' + theme)
    if (getComputedStyle(input).appearance !== 'none')
      throw Error('自定义选择弹层搜索框未关闭原生外观 ' + theme)
    checkThemedGlass(input, theme, '28px', '6px', '.scx-choice > input ' + theme, surface)
  })
}

// 遍历实际渲染的选择框，防止新增字段漏用主题弹层。只移动光标并取消，避免写入设备。
export function checkSelectLists(container) {
  const parent = container.closest('.el-dialog') || document.body
  for (const field of container.querySelectorAll('select')) {
    const label = field.getAttribute('aria-label')
    const index = field.selectedIndex
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    field.dispatchEvent(event)
    const popup = parent.querySelector(':scope > .scx-choice[data-side]')
    if (field.matches(':disabled')) {
      if (popup) throw Error('禁用项弹出了列表 ' + label)
      continue
    }
    if (!event.defaultPrevented || !popup) throw Error('未使用主题选择弹层 ' + label)
    checkChoiceStyles(popup, field.options.length > 8)
    const target = popup.querySelector('input, [role=listbox]')
    for (const key of ['ArrowDown', 'Escape'])
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    if (popup.isConnected || field.selectedIndex !== index)
      throw Error('取消后列表未关闭或原值被改变 ' + label)
  }
}

export function switchLabelOverflow(text) {
  return text.scrollWidth > text.clientWidth + 1
}

// 标签矩形与开关圆点实际相交才判定遮挡；允许 1px 的渲染取整误差。
export function switchLabelOverlapsKnob(label, knob) {
  return label.left < knob.right - 1 && label.right > knob.left + 1
}

export function sessionInfoOverlapsScreen(infoTop, screenBottom) {
  return infoTop < screenBottom - 1
}

export async function checkSerialDialog(tick, saved) {
  const dialog = document.querySelector('.connection-dialog')
  if (!dialog.querySelector('.baud-picker .add-rate')) throw Error('连接弹窗缺少新建波特率')
  checkSelectLists(dialog)
  // 在离线编辑页走下拉框首项。确认新值自动被选中并随连接一起持久化。
  const select = dialog.querySelector('select[aria-label="波特率"]')
  if (!select?.options[0].textContent.includes('新建波特率'))
    throw Error('波特率下拉框缺少新建入口')
  select.value = '__add__'
  select.dispatchEvent(new Event('change', { bubbles: true }))
  const deadline = deadlineAfter(4000)
  const input = () => document.querySelector('.baud-dialog .rate-value')
  await waitUntil(input, deadline, { interval: 15, message: '下拉新建波特率未打开' })
  input().value = '250000'
  input().dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  input().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  )
  await waitUntil(() => select.value === '250000', deadline, {
    interval: 15,
    message: '新增后未选中自定义波特率'
  })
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
  const end = deadlineAfter(3500)
  await waitUntil(() => saved()?.dataBits === 7, end, {
    interval: 15,
    message: () => '串口参数未保存 ' + (dialog.querySelector('[role=alert]')?.textContent ?? '')
  })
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
      switchLabelOverflow(text) ||
      switchLabelOverlapsKnob(label, knob)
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
  const info = root.querySelector('.bottom-controls')
  if (
    sessionInfoOverlapsScreen(
      info.getBoundingClientRect().top,
      root.querySelector('.screen').getBoundingClientRect().bottom
    ) ||
    root.querySelector('.session-info') ||
    !document.querySelector('.session-counters .rx') ||
    !document.querySelector('.session-counters .tx')
  )
    throw Error('收发计数缺失或底栏遮挡终端')
}

// 用实际弹窗和配置文件覆盖非法输入、删除及新增，保持正在回显的串口参数不变。
export async function checkBaud(root, tick, rates) {
  const button = root.querySelector('.baud-picker .add-rate')
  if (!button?.getClientRects().length || button.disabled) throw Error('底栏新建波特率不可用')
  button.click()
  const deadline = deadlineAfter(4500)
  const until = (test, message) =>
    waitUntil(test, deadline, {
      interval: 15,
      message: () =>
        message +
        ' ' +
        rates().join(',') +
        ' ' +
        (document.querySelector('.baud-dialog [role=alert]')?.textContent || '')
    })
  const dialog = () => document.querySelector('.baud-dialog')
  await until(() => dialog()?.querySelector('.rate-value'), '新建波特率弹窗未显示')
  checkActionStyles('.baud-dialog .confirm-rate', '.baud-dialog .cancel-rate')
  checkPopupStyles(document)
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
  const until = (test, message) => waitUntil(test, deadlineAfter(3000), { interval: 10, message })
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
      !document.querySelector('.notification-item.error')
    )
      throw Error('驱动拒绝后没有恢复波特率')
    if (navigator.userAgent.includes('Linux'))
      throw Error('Linux PTY 波特率切换失败 ' + read().error)
  } else if (baud.value !== '230400' || read().baud !== 230400) throw Error('在线波特率未生效')
  root.querySelector('.serial-more').click()
  await until(() => document.querySelector('.serial-advanced input'), '在线更多设置未打开')
  const dialog = document.querySelector('.serial-advanced')
  checkSelectLists(dialog)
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
