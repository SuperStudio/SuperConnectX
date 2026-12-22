import { checkGlass, nativeSelectAppearanceValid } from './replayGlass'

export function buttonSizeMatches(style) {
  return style.height === '28px' && style.borderRadius === '6px' && style.borderTopWidth === '1px'
}

export function actionStyleSignature(style) {
  return [style.backgroundColor, style.borderTopColor, style.color, style.fontSize].join('/')
}

export function bottomFieldSurfaceMatches(style, baseline) {
  return (
    style.borderRadius === '6px' &&
    style.borderTopWidth === '1px' &&
    style.borderTopColor === baseline.borderTopColor &&
    style.backgroundColor === baseline.backgroundColor
  )
}

// 底栏原生控件必须与相邻按钮导出同一表面，避免系统 select 继续显示为纯黑或原生白框。
function checkBottomFields(root, baseline, glass, theme) {
  const fields = [
    ...root.querySelectorAll(
      '.bottom-controls select, .bottom-controls input:not([type="checkbox"], [type="radio"]), .bottom-controls textarea'
    )
  ].filter((el) => el.getClientRects().length)
  if (!fields.length) throw Error('底栏输入控件缺失 ' + theme)
  for (const el of fields) {
    const selector =
      '底栏 ' +
      el.tagName.toLowerCase() +
      (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '') +
      ' ' +
      theme
    const style = getComputedStyle(el)
    if (
      !bottomFieldSurfaceMatches(style, baseline) ||
      (el.matches('select, input') && style.height !== '28px')
    )
      throw Error(
        '底栏控件与按钮尺寸或底色不一致 ' +
          selector +
          ' ' +
          [
            style.height,
            style.borderRadius,
            style.borderTopWidth,
            style.borderTopColor,
            style.backgroundColor
          ].join('/')
      )
    if (checkGlass(style, selector) !== glass) throw Error('底栏控件背景模糊不一致 ' + selector)
    if (el.matches('select') && !nativeSelectAppearanceValid(style))
      throw Error('底栏下拉框仍使用系统原生外观 ' + selector)
  }
}

export function checkButtons(root, connected) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  let glass
  const button = (selector) => {
    const el = root.querySelector(selector)
    if (!el) throw Error('操作按钮缺失 ' + selector)
    const style = getComputedStyle(el)
    if (!buttonSizeMatches(style))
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
      // .find-btn 是同栏操作按钮的最终计算样式基准；底栏原生控件必须与其描边、底色和模糊一致。
      // 只比较当前可见项：WebKit 会延迟计算 display:none 子树，断开时检查连接配置，连接后检查参数、命令和发送区。
      checkBottomFields(root, getComputedStyle(root.querySelector('.find-btn')), glass, theme)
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
    if (!buttonSizeMatches(css)) throw Error('按钮尺寸不一致 ' + selector)
    return {
      value: actionStyleSignature(css),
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
