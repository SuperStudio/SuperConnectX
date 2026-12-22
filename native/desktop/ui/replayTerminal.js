import { shortcutPlatform } from './shortcuts'

// 默认缩放键跟随平台主修饰键：macOS 是 Command，Windows/Linux 是 Ctrl。
export function zoomModifier(platform) {
  return platform === 'mac' ? { metaKey: true } : { ctrlKey: true }
}

export function terminalBackgroundMatches(computed, rgb) {
  return computed === 'rgb(' + rgb.join(', ') + ')'
}

export function terminalForegroundVisible(foreground, background) {
  return foreground !== background
}

// 静态 VT 画布像素必须是不透明且 RGB 三个通道全部匹配。
export function pixelMatchesColor(pixel, rgb) {
  return pixel[3] === 255 && !rgb.some((value, i) => pixel[i] !== value)
}

// 用隐藏窗口中的真实 DOM 事件覆盖捕获阶段。按键冒泡到发送逻辑会造成回显计数不一致。
export async function checkTerminalKeys(root, target, tick) {
  const primary = zoomModifier(shortcutPlatform())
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
      (target.matches('.journal-editor') && getComputedStyle(target).fontSize !== size + 'px')
    )
      throw Error('终端字号错误 ' + key)
  }
  modified('f', 'KeyF')
  await tick()
  if (target.matches('.journal-editor')) {
    const { waitUntil, deadlineAfter } = await import('./wait')
    const input = () =>
      target.querySelector('.find-widget.visible .monaco-findInput :is(textarea,input)')
    await waitUntil(input, deadlineAfter(4000), { message: '未打开 Monaco 查找框' })
    return input()
  }
  const field = root.querySelector('.terminal-find input')
  if (!field) throw Error('未打开终端搜索')
  return field
}

// 切换真实 CSS 主题，核对画布像素和日志颜色。整个过程不发送新数据，不保存测试偏好。
export async function checkTerminalTheme(root, tick) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  const canvas = root.querySelector('canvas')
  const journal = root.querySelector('.journal-editor')
  const { toggleBlack, blackTerminal } = await import('./terminalTheme')
  const before = blackTerminal.value
  const check = async (rgb) => {
    await Promise.resolve()
    await tick()
    const target = root.querySelector('.stream') ?? canvas
    if (!terminalBackgroundMatches(getComputedStyle(target).backgroundColor, rgb))
      throw Error('终端背景未跟随主题 ' + getComputedStyle(target).backgroundColor)
    if (journal) {
      const foreground = getComputedStyle(journal).color
      if (!terminalForegroundVisible(foreground, getComputedStyle(target).backgroundColor))
        throw Error('日志前景不可见')
    } else {
      const pixel = canvas.getContext('2d').getImageData(0, 0, 1, 1).data
      if (!pixelMatchesColor(pixel, rgb)) throw Error('静态 VT 画布切换主题未重绘 ' + pixel)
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
