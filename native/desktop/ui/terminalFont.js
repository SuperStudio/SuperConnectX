import { ref } from 'vue'
import {
  getDefaultTerminalFont,
  normalizeFontFamily
} from '../../../apps/superconnectx/src/renderer/src/utils/FontDetector'
import { terminalFontSize } from './shortcuts'
import { nativeMenu, fontSizeItems } from './nativeMenu'

// 字号与字体的响应式状态、菜单和缩放手势。字号持久化顺序和网格重排由调用方回调注入：
// persistSerial 写串口偏好，fit 重算画布网格；canFit 决定当前是否处于需要重排的可见终端。
export function createTerminalFont({ persistSerial, fit, canFit, report }) {
  const fontSize = ref(14)
  const defaultFont = getDefaultTerminalFont()
  const fontFamily = ref(defaultFont)

  // 打开菜单时才检测常用等宽字体。字宽必须和两个后备字体无关，避免列出系统未安装的字体。
  function chooseFont(anchor) {
    const ctx = document.createElement('canvas').getContext('2d')
    const fonts = [
      'Menlo',
      'Monaco',
      'SF Mono',
      'Cascadia Mono',
      'Consolas',
      'Courier New',
      'Ubuntu Mono',
      'Liberation Mono',
      'DejaVu Sans Mono',
      'Noto Sans Mono',
      'Fira Code',
      'JetBrains Mono',
      'Source Code Pro',
      'Roboto Mono'
    ].filter((name) => {
      const measure = (fallback) => {
        ctx.font = "32px '" + name + "', " + fallback
        return ctx.measureText('iiiWWWW0123').width
      }
      return measure('serif') === measure('sans-serif')
    })
    const current =
      fontFamily.value === defaultFont ? 'default' : normalizeFontFamily(fontFamily.value)
    const items = [
      ['default', '系统默认', true, current === 'default'],
      ...fonts.map((name) => [name, name, true, current === name])
    ]
    return nativeMenu(
      items,
      (name) => {
        fontFamily.value = name === 'default' ? defaultFont : "'" + name + "', monospace"
        persistSerial()
        fit()?.catch(report)
      },
      anchor
    ).catch(report)
  }

  function chooseFontSize(anchor) {
    return nativeMenu(
      fontSizeItems(fontSize.value),
      (key) => {
        if (key === 'bigger' || key === 'smaller') zoom(key === 'bigger' ? 1 : -1)
        else setFontSize(Number(key))
      },
      anchor
    ).catch(report)
  }
  function zoom(step) {
    setFontSize(step === 0 ? 14 : fontSize.value + step)
  }
  // 字号只属于当前面板。菜单和快捷键共用持久化与网格重排逻辑。
  function setFontSize(size) {
    const next = terminalFontSize(size)
    if (next === fontSize.value) return
    fontSize.value = next
    persistSerial()
    if (canFit()) fit()?.catch(report)
  }
  // 在捕获阶段拦截缩放手势，保留普通滚轮用于浏览日志和 VT 回滚。
  function guardWheel(event) {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  function resetProtocolState() {
    fontSize.value = 14
    fontFamily.value = defaultFont
  }
  return {
    fontSize,
    defaultFont,
    fontFamily,
    chooseFont,
    chooseFontSize,
    zoom,
    setFontSize,
    guardWheel,
    resetProtocolState
  }
}
