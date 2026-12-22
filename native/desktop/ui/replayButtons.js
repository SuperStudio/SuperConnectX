import {
  checkGlass,
  glassStyleState,
  colorAlpha,
  isDangerRed,
  isSelectedBlue,
  nativeSelectAppearanceValid
} from './replayGlass'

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

// 收起态按原版主题色核对，展开的菜单由 checkChoiceStyles 单独验证。
function checkBottomFields(root, theme) {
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
    const baseline = {
      backgroundColor: themeColor(style, el.matches('select') ? '--divider-dark' : '--bg-input'),
      borderTopColor: themeColor(style, '--border-input')
    }
    if (
      !bottomFieldSurfaceMatches(style, baseline) ||
      (el.matches('select, input') && style.height !== '28px')
    )
      throw Error(
        '底栏控件尺寸或主题色不一致 ' +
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
    if (glassStyleState(style).blur !== 'none') throw Error('收起态不应模糊 ' + selector)
    if (el.matches('select') && !nativeSelectAppearanceValid(style))
      throw Error('底栏下拉框仍使用系统原生外观 ' + selector)
  }
}

// 浏览器会把主题中的十六进制颜色序列化为 rgb，统一成同一种格式再比较。
function themeColor(style, name) {
  const hex = style.getPropertyValue(name).trim()
  const full =
    hex.length === 4
      ? hex
          .slice(1)
          .split('')
          .map((c) => c + c)
          .join('')
      : hex.slice(1)
  return (
    'rgb(' +
    full
      .match(/../g)
      .map((v) => parseInt(v, 16))
      .join(', ') +
    ')'
  )
}

export function checkButtons(root, connected) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  const button = (selector, height = '28px') => {
    const el = root.querySelector(selector)
    if (!el) throw Error('操作按钮缺失 ' + selector)
    const style = getComputedStyle(el)
    if (
      style.height !== height ||
      style.borderRadius !== '4px' ||
      style.boxShadow !== 'none' ||
      glassStyleState(style).blur !== 'none'
    )
      throw Error(
        '底栏按钮尺寸或阴影异常 ' +
          selector +
          ' ' +
          [style.height, style.borderRadius, style.boxShadow].join('/')
      )
    return style
  }
  let dark
  try {
    for (const theme of ['dark', 'light']) {
      html.setAttribute('data-theme', theme)
      const normal = ['.open-folder', '.open-file', '.log-filter', '.edit-syntax']
      if (!connected) normal.push('.profiles > button')
      for (const selector of normal) {
        const style = button(selector)
        if (colorAlpha(style.backgroundColor) !== 0 || colorAlpha(style.borderTopColor) !== 0)
          throw Error('底栏按钮应为透明底且无可见边框 ' + selector + ' ' + theme)
      }
      const connect = button(connected ? '.connect.danger' : '.connect.primary', '34px')
      const preset = button('.preset-command', '24px')
      if (preset.backgroundColor !== themeColor(preset, '--preset-btn-bg'))
        throw Error('命令按钮未沿用主题')
      const clear = button('.clear-btn', '34px')
      const selected = button('.auto-scroll-btn[aria-pressed=true]')
      const disabled = button('.send-btn:disabled')
      if (
        !isDangerRed(clear.backgroundColor) ||
        !isSelectedBlue(selected.backgroundColor) ||
        !(connected ? isDangerRed : isSelectedBlue)(connect.backgroundColor) ||
        Number(disabled.opacity) >= 1 ||
        disabled.backgroundColor === selected.backgroundColor ||
        !isSelectedBlue(button('.edit-commands-btn', '24px').backgroundColor) ||
        !isSelectedBlue(button('.serial-more', '24px').backgroundColor) ||
        (connected && !isSelectedBlue(button('.log-btn', '24px').backgroundColor))
      )
        throw Error(
          '底栏主操作、危险或选中状态异常 ' +
            theme +
            ' ' +
            [
              connect.backgroundColor,
              clear.backgroundColor,
              selected.backgroundColor,
              disabled.opacity
            ].join('/')
        )
      checkBottomFields(root, theme)
      if (theme === 'dark') dark = clear.backgroundColor
      else if (clear.backgroundColor === dark) throw Error('清空按钮未跟随主题')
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
  if (first.glass !== second.glass || first.value === second.value)
    throw Error('页面操作按钮主次样式异常 ' + primary)
  const header = document.querySelector('.connection-list-fixed')
  const create = header.querySelector('.btn-primary')
  const search = header.querySelector('.sidebar-search')
  const toolbar = header.querySelector('.connection-toolbar')
  const icons = toolbar.querySelectorAll('.sidebar-icon-btn')
  if (
    create.getBoundingClientRect().bottom > search.getBoundingClientRect().top ||
    search.getBoundingClientRect().bottom > toolbar.getBoundingClientRect().top ||
    !isSelectedBlue(getComputedStyle(create).backgroundColor) ||
    icons.length !== 2 ||
    [...icons].some((icon) => {
      const css = getComputedStyle(icon)
      return (
        css.width !== '28px' ||
        css.height !== '28px' ||
        css.borderRadius !== '4px' ||
        colorAlpha(css.backgroundColor) !== 0 ||
        /blur/.test(glassStyleState(css).blur)
      )
    })
  )
    throw Error('侧栏新建、搜索、工具栏顺序或原版按钮样式异常')
}
