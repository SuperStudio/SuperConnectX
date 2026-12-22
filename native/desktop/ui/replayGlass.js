// 解析 CSS rgb()/rgba() 的前三个通道。用于设置页控件和终端主题的特征颜色判断。
export function colorRgb(color) {
  const match = color.match(/^rgba?\(([^)]+)\)$/)
  const channels =
    match?.[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .slice(0, 3)
      .map(Number) ?? []
  if (channels.length !== 3 || channels.some((n) => Number.isNaN(n)))
    throw Error('无法解析颜色 ' + color)
  return channels
}

export function colorMean(color) {
  const channels = colorRgb(color)
  return channels.reduce((sum, value) => sum + value, 0) / channels.length
}

// 从 CSS 颜色文本取 alpha。只接受 rgb()/rgba()；无法匹配时按不透明处理，与原断言一致。
export function colorAlpha(color) {
  const match = color.match(/^rgba?\(([^)]+)\)$/)
  const parts = match?.[1].split(/[\s,/]+/).filter(Boolean) ?? []
  const rawAlpha = parts.length > 3 ? parts[3] : '1'
  return rawAlpha.endsWith('%') ? Number.parseFloat(rawAlpha) / 100 : Number(rawAlpha)
}

export function glassStyleState(style) {
  const alpha = colorAlpha(style.backgroundColor)
  const blur = (style.backdropFilter || style.webkitBackdropFilter || '').trim()
  return { alpha, blur, normalized: blur.replace(/\s+/g, ' ').toLowerCase() }
}

// 普通模式要求半透明底色加背景模糊；系统要求降低透明度时必须是不透明底色且没有模糊。
export function glassAppearanceValid({ alpha, blur }, reduced) {
  return reduced ? alpha === 1 && blur === 'none' : alpha > 0 && alpha < 1 && /blur\(/i.test(blur)
}

// 按钮统一为半透明毛玻璃：核对计算后的底色透明度和背景模糊，系统要求降低透明度时核对不透明回退。
export function checkGlass(
  style,
  selector,
  reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches
) {
  const state = glassStyleState(style)
  if (!glassAppearanceValid(state, reduced))
    throw Error(
      '操作按钮未使用统一的毛玻璃外观 ' +
        selector +
        ' ' +
        style.backgroundColor +
        ' / ' +
        state.blur
    )
  return state.normalized
}

export function nativeSelectAppearanceValid(style) {
  return (
    (style.appearance || style.webkitAppearance) === 'none' &&
    style.backgroundImage.includes('linear-gradient')
  )
}

export function isSelectedBlue(color) {
  const [red, , blue] = colorRgb(color)
  return blue > red + 80
}

export function isDangerRed(color) {
  const [red, , blue] = colorRgb(color)
  return red > blue + 80
}

export function hasDangerTextContrast(color) {
  return Math.min(...colorRgb(color)) >= 200
}

// 将半透明前景叠到弹层底色上，返回用户实际看到的混合色。只比较 raw RGB 会把 7% 白玻璃误判成纯白。
export function compositeColor(foreground, background) {
  const alpha = colorAlpha(foreground)
  const front = colorRgb(foreground)
  const back = colorRgb(background)
  const channels = front.map((value, index) =>
    Math.round(value * alpha + back[index] * (1 - alpha))
  )
  return `rgb(${channels.join(', ')})`
}

// 弹层内控件只允许比弹层底色略亮（深色主题）或略暗（浅色主题），避免薄玻璃控件变成醒目的黑白块。
export function popupControlSurfaceValid(control, surface, theme) {
  const delta = colorMean(compositeColor(control, surface)) - colorMean(surface)
  return theme === 'dark' ? delta >= 0 && delta <= 24 : delta <= 0 && delta >= -24
}

export function isDarkNeutralSurface(color) {
  return colorMean(color) < 150
}

export function isLightNeutralSurface(color) {
  return colorMean(color) > 190
}

export function surfaceFacesConflict(face, reference) {
  return Boolean(face && reference && face === reference)
}
