import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

const css = readFileSync('native/desktop/ui/buttons.css', 'utf8')
const mainCss = readFileSync('apps/superconnectx/src/renderer/src/assets/main.css', 'utf8')
const colorCss = readFileSync('apps/superconnectx/src/renderer/src/assets/color.css', 'utf8')
const indexHtml = readFileSync('native/desktop/ui/index.html', 'utf8')
const themeInit = readFileSync('native/desktop/ui/public/theme-init.js', 'utf8')
const terminal = readFileSync('native/desktop/ui/TerminalPanel.vue', 'utf8')
const settingsPage = readFileSync(
  'apps/superconnectx/src/renderer/src/components/SettingsPage.vue',
  'utf8'
)
const syntaxPage = readFileSync(
  'apps/superconnectx/src/renderer/src/components/SyntaxHighlightPage.vue',
  'utf8'
)
const shortcutsPage = readFileSync(
  'apps/superconnectx/src/renderer/src/components/ShortcutsPage.vue',
  'utf8'
)
const jsonView = readFileSync(
  'apps/superconnectx/src/renderer/src/components/settings/SettingsJsonView.vue',
  'utf8'
)
const jsonEditor = readFileSync(
  'apps/superconnectx/src/renderer/src/components/settings/SettingsJsonEditor.vue',
  'utf8'
)
const app = readFileSync('native/desktop/ui/App.vue', 'utf8')

function declarations(selector) {
  const start = css.indexOf(selector)
  expect(start, selector).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

function value(block, name) {
  return block.match(new RegExp(name + ':\\s*([^;]+);'))?.[1].trim()
}

it('终端查找和滚动操作只在输出区浮动，底栏收起后仍可用', () => {
  const screen = terminal.slice(
    terminal.indexOf('class="screen"'),
    terminal.indexOf('class="bottom-controls"')
  )
  const bottom = terminal.slice(
    terminal.indexOf('class="bottom-controls"'),
    terminal.indexOf('v-model="recentOpen"')
  )
  expect(screen).toContain('class="scroll-wrapper"')
  expect(screen).toContain('class="scroll-btn up-btn"')
  expect(screen).toContain('class="scroll-btn down-btn"')
  expect(screen).toContain('v-if="findOpen"')
  expect(screen).toContain('role="search"')
  expect(bottom).not.toMatch(/find-btn|showFind|回到顶部|回到底部|title="(顶部|底部)"/)
})

it('底栏图标默认透明，悬停复用原版颜色，主要操作复用原版按钮', () => {
  expect(css).toContain('.scx-button:not(:where(.bottom-controls *))')
  expect(value(declarations('.bottom-controls .scx-button {'), 'background')).toBe('transparent')
  const hover = declarations('.bottom-controls .scx-button:enabled:hover')
  expect(hover).toContain('var(--overlay-btn-hover)')
  expect(hover).not.toContain('backdrop-filter')
  expect(css).toContain('var(--preset-btn-hover-bg)')
  expect(css).toContain('var(--preset-run-bg)')
  expect(css).toContain('var(--preset-stop-bg)')
  for (const role of [
    'btn-primary log-btn',
    'btn-primary more-btn',
    'btn-primary edit-commands-btn',
    'btn-primary send-btn',
    'btn-cancel clear-btn',
    'btn-cancel close-btn',
    'btn-primary reconnect-btn'
  ])
    expect(terminal).toContain(role)
})

it('操作按钮在深色和浅色主题都使用半透明底色与背景模糊', () => {
  for (const selector of [':root {', ":root[data-theme='light'] {"]) {
    const block = declarations(selector)
    expect(Number(value(block, '--action-face-alpha'))).toBeGreaterThan(0)
    expect(Number(value(block, '--action-face-alpha'))).toBeLessThan(1)
  }
  const glass = value(declarations(':root {'), '--action-glass')
  expect(glass).toMatch(/^blur\(/)
  expect(glass).toContain('saturate(')
  expect(css).toContain('background: rgb(var(--action-face) / var(--action-face-alpha)) !important')
  expect(css).toContain(
    'background: rgb(var(--action-hover) / var(--action-hover-alpha)) !important'
  )
  expect(css).toContain('background: rgb(var(--action-down) / var(--action-down-alpha)) !important')
  expect(css).toContain('-webkit-backdrop-filter: var(--action-glass) !important')
  expect(css).toContain('backdrop-filter: var(--action-glass) !important')
})

it('底栏收起态和输入框沿用原版主题，毛玻璃留给展开的菜单', () => {
  const fields = css.slice(
    css.indexOf(':root body .bottom-controls :is(select,'),
    css.indexOf(':root body .bottom-controls select option')
  )
  expect(fields).toContain('background-color: var(--bottom-field-bg, var(--bg-input))')
  expect(fields).toContain('--bottom-field-bg: var(--divider-dark)')
  expect(fields).toContain('border: 1px solid var(--border-input)')
  expect(fields).toContain('box-shadow: none')
  expect(fields).not.toContain('backdrop-filter')
  expect(fields).toContain('appearance: none !important')
  expect(fields).toContain('-webkit-appearance: none !important')
  expect(fields).toContain('linear-gradient(45deg, transparent 50%, var(--text-primary) 50%)')
  expect(fields).toContain('border-color: var(--focus-border-color)')
  expect(fields).toContain('outline: 2px solid var(--action-focus) !important')
  expect(fields).toContain('opacity: 0.55 !important')
})

it('底栏模板中的操作按钮都使用统一按钮样式', () => {
  const start = terminal.indexOf('class="bottom-controls"')
  const end = terminal.indexOf('v-model="recentOpen"', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const buttons = [...terminal.slice(start, end).matchAll(/<button\b[^>]*>/g)]
  expect(buttons.length).toBeGreaterThan(10)
  for (const [tag] of buttons) expect(tag).toMatch(/class="scx-button(?:\s|")/)
})

it('系统要求降低透明度时按钮回退为不透明底色并关闭背景模糊', () => {
  const media = css.indexOf('@media (prefers-reduced-transparency: reduce)')
  expect(media).toBeGreaterThanOrEqual(0)
  const block = declarations(css.slice(media))
  for (const name of [
    '--action-face-alpha',
    '--action-hover-alpha',
    '--action-down-alpha',
    '--action-solid-alpha',
    '--action-solid-hover-alpha',
    '--action-solid-down-alpha'
  ])
    expect(value(block, name), name).toBe('1')
  expect(value(block, '--action-glass')).toBe('none')
})

it('设置页、快捷键页与底栏共用同一组深浅主题毛玻璃令牌', () => {
  const dark = declarations(':root {')
  const light = declarations(":root[data-theme='light'] {")
  expect(value(dark, '--action-face')).toBe('85 86 90')
  expect(value(dark, '--action-face-alpha')).toBe('0.72')
  expect(value(light, '--action-face')).toBe('247 247 248')
  expect(value(light, '--action-face-alpha')).toBe('0.76')
  expect(value(dark, '--action-primary')).toBe('11 86 204')
  expect(value(dark, '--action-danger')).toBe('184 48 44')
  expect(css).toContain('--action-face: var(--action-primary)')
  expect(css).toContain('--action-face: var(--action-danger)')

  const start = css.indexOf(':root body .settings-page select,')
  expect(start).toBeGreaterThan(0)
  const settings = css.slice(start)
  for (const selector of [
    '.shortcuts-page .search-input',
    '.shortcut-dialog .key-input',
    '.el-input__wrapper',
    '.el-select__wrapper',
    '.el-textarea__inner',
    '.el-switch__core',
    '.el-checkbox__inner',
    '.el-slider__runway',
    '.el-radio-button__inner',
    '.el-tag',
    '.style-toggle',
    '.el-color-picker__trigger',
    '.col-del .el-button'
  ]) {
    expect(settings, selector).toContain(selector)
  }
  expect(settings).toContain('height: 28px !important')
  expect(settings).toContain('border-radius: 6px !important')
  expect(settings).toContain(
    'background-color: rgb(var(--action-face) / var(--action-face-alpha)) !important'
  )
  expect(settings).toContain(
    'background: rgb(var(--action-face) / var(--action-face-alpha)) !important'
  )
  expect(settings).toContain('backdrop-filter: var(--action-glass) !important')
  expect(settings).toContain('appearance: none !important')
  expect(settings).toContain('linear-gradient(45deg, transparent 50%, var(--action-text) 50%)')
  expect(settings).toContain('rgb(var(--action-primary) / var(--action-solid-alpha))')
  expect(settings).toContain('rgb(var(--action-danger) / var(--action-solid-alpha))')
  expect(settings).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  for (const legacy of [
    'rgb(11 86 204',
    'rgb(184 48 44',
    '--btn-danger-bg',
    '--settings-baudrate-tag-bg',
    'color-mix('
  ])
    expect(settings, legacy).not.toContain(legacy)
})

it('设置页标签禁用底色过渡，主题切换时不会保留旧底色', () => {
  const tag = declarations(':root body .settings-page .el-tag {')
  expect(value(tag, 'transition')).toBe('none !important')
})

it('设置相关页面通过共享类名复用毛玻璃且不保留旧主题覆盖', () => {
  for (const source of [settingsPage, syntaxPage, shortcutsPage, jsonView, jsonEditor]) {
    expect(source).not.toContain('style="width: auto !important"')
    expect(source).not.toContain('style="width: 100px !important"')
    for (const legacy of [
      'var(--btn-danger',
      '--settings-baudrate-tag',
      '--terminal-control-switch-off',
      '--settings-slider-bar',
      '--shortcuts-dialog-bg',
      '--shortcuts-dialog-border',
      '--shortcuts-dialog-input',
      '--syntax-style-toggle',
      '--syntax-rule-delete',
      '--syntax-preview-apply'
    ])
      expect(source, legacy).not.toContain(legacy)
  }
  expect(settingsPage).toMatch(
    /<el-switch\s+class="terminal-switch"\s+v-model="mcpSettings\.refreshTokenOnRestart"/
  )
  expect(jsonView).toContain('--action-face: var(--action-danger)')
  expect(jsonView).toContain('background: rgb(var(--action-face) / var(--action-face-alpha))')
  expect(jsonView).toContain('backdrop-filter: var(--action-glass)')
  expect(jsonEditor).toContain('background: rgb(var(--action-face) / var(--action-face-alpha))')
  expect(jsonEditor).toContain('backdrop-filter: var(--action-glass)')
})

it('波特率与短列表共用更通透的选择层，缺少模糊支持或降低透明度时回退', () => {
  expect(css).toContain('--choice-surface: rgb(78 80 86 / 68%)')
  expect(css).toContain('--choice-surface: rgb(255 255 255 / 68%)')
  expect(css).toContain(
    '@supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))'
  )
  expect(value(declarations(':root body .scx-choice[data-side] {'), '--popup-surface')).toBe(
    'var(--choice-surface, var(--bg-secondary))'
  )
  const reduced = css.slice(
    css.indexOf('@media (prefers-reduced-transparency: reduce)', css.indexOf('--choice-surface:'))
  )
  expect(reduced).toContain('--choice-surface: var(--bg-secondary)')
})

it('设置弹窗复用共享弹出层表面和降低透明度回退', () => {
  const popupStart = css.indexOf('--popup-surface: rgb(48 49 53 / 94%)')
  expect(popupStart).toBeGreaterThanOrEqual(0)
  const popup = css.slice(popupStart)
  for (const selector of [
    '.dropdown-menu',
    '.context-menu',
    '.theme-switcher-panel',
    '.history-popup',
    '.el-select__popper',
    '.el-dropdown__popper',
    '.el-dialog',
    '.shortcut-dialog',
    '.el-message-box',
    '.scx-choice'
  ])
    expect(popup, selector).toContain(selector)
  expect(popup).toContain('background: var(--popup-surface) !important')
  expect(popup).toContain('border: 1px solid var(--popup-rim) !important')
  expect(popup).toContain('--popup-surface: rgb(249 249 250 / 94%)')
  expect(popup).toContain('--popup-rim: rgb(0 0 0 / 14%)')
  expect(popup).toContain('--popup-surface: var(--bg-secondary)')
  expect(popup).toContain('backdrop-filter: none !important')
  expect(popup).toContain('border-top: 1px solid var(--popup-rim) !important')
  expect(popup).toContain('border-bottom: 1px solid var(--popup-rim) !important')
})

it('弹窗和自定义选择弹层按主题统一 color-scheme、控件表面和错误提示', () => {
  expect(value(declarations(':root {'), 'color-scheme')).toBe('dark')
  expect(value(declarations(":root[data-theme='light'] {"), 'color-scheme')).toBe('light')

  const start = css.indexOf('对话框、确认框和自定义选择弹层内的表单控件')
  const end = css.indexOf(':root body :is(.settings-page, .shortcuts-page) button.el-button', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const controls = css.slice(start, end)
  for (const selector of [
    ':root body :is(.el-dialog, .shortcut-dialog, .el-message-box) :is(',
    ':root body .scx-choice > input',
    '.el-input__wrapper',
    '.el-textarea__inner',
    '.el-input-number__decrease',
    '.el-tag {',
    '.el-switch .el-switch__core',
    '.el-checkbox__input.is-checked .el-checkbox__inner',
    '.el-tabs__nav-wrap::after',
    '.el-tabs__item.is-active',
    "[role='alert']"
  ])
    expect(controls, selector).toContain(selector)
  for (const declaration of [
    'background-color: rgb(var(--popup-control) / var(--popup-control-alpha)) !important',
    'background: rgb(var(--popup-control) / var(--popup-control-alpha)) !important',
    'background: rgb(var(--action-primary) / var(--action-solid-alpha)) !important',
    'border: 1px solid rgb(var(--popup-control-edge) / var(--popup-control-edge-alpha)) !important',
    'border: 1px solid rgb(var(--action-danger) / 0.45) !important',
    'backdrop-filter: var(--action-glass) !important',
    'height: 28px !important',
    'height: 24px !important',
    'appearance: none !important'
  ])
    expect(controls, declaration).toContain(declaration)
  const fieldRule = controls.slice(
    controls.indexOf(':root body :is(.el-dialog, .shortcut-dialog, .el-message-box) :is('),
    controls.indexOf('height: 28px !important')
  )
  expect(fieldRule).toContain('appearance: none !important')
  expect(fieldRule).toContain('-webkit-appearance: none !important')
})

it('弹层内控件使用贴近弹层底色的上下文薄玻璃，避免搜索框和标签变成灰白块', () => {
  const popupStart = css.indexOf('--popup-surface: rgb(48 49 53 / 94%)')
  expect(popupStart).toBeGreaterThanOrEqual(0)
  const darkPopupStart = css.lastIndexOf('{', popupStart)
  const darkPopup = css.slice(darkPopupStart + 1, css.indexOf('}', darkPopupStart))
  const lightStart = css.indexOf('--popup-surface: rgb(249 249 250 / 94%)')
  const lightPopupStart = css.lastIndexOf('{', lightStart)
  const lightPopup = css.slice(lightPopupStart + 1, css.indexOf('}', lightPopupStart))
  expect(value(darkPopup, '--popup-control')).toBe('255 255 255')
  expect(value(darkPopup, '--popup-control-alpha')).toBe('0.07')
  expect(value(darkPopup, '--popup-control-edge-alpha')).toBe('0.16')
  expect(value(darkPopup, '--popup-control-hover-alpha')).toBe('0.12')
  expect(value(darkPopup, '--popup-control-down-alpha')).toBe('0.18')
  expect(value(lightPopup, '--popup-control')).toBe('0 0 0')
  expect(value(lightPopup, '--popup-control-alpha')).toBe('0.04')
  expect(value(lightPopup, '--popup-control-edge-alpha')).toBe('0.14')

  const controlsStart = css.indexOf(
    '对话框、确认框和自定义选择弹层内的表单控件直接使用弹层控件令牌'
  )
  expect(controlsStart).toBeGreaterThanOrEqual(0)
  const controls = css.slice(
    controlsStart,
    css.indexOf(':root body :is(.settings-page, .shortcuts-page) button.el-button', controlsStart)
  )
  for (const declaration of [
    'background-color: rgb(var(--popup-control) / var(--popup-control-alpha)) !important',
    'background: rgb(var(--popup-control) / var(--popup-control-alpha)) !important',
    'border: 1px solid rgb(var(--popup-control-edge) / var(--popup-control-edge-alpha)) !important',
    'box-shadow: var(--popup-control-shadow) !important',
    'background-color: rgb(var(--popup-control-hover) / var(--popup-control-hover-alpha)) !important',
    'background: rgb(var(--popup-control-hover) / var(--popup-control-hover-alpha)) !important'
  ])
    expect(controls, declaration).toContain(declaration)
  expect(css).not.toContain('--action-face: var(--popup-control)')
  expect(controls).not.toContain('rgb(var(--action-face)')
  expect(controls).not.toContain('rgb(var(--action-edge)')
  expect(controls).not.toContain('rgb(var(--action-hover)')

  const media = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)', popupStart))
  expect(media).toContain('--popup-control: 58 59 63;')
  expect(media).toContain('--popup-control: 220 221 224;')
  expect(media.match(/--popup-control-(?:alpha|hover-alpha|down-alpha): 1;/g)).toHaveLength(6)
})

it('输入框和选择弹层聚焦只保留单圈轮廓，避免双蓝边', () => {
  const controls = css.slice(
    css.indexOf('对话框、确认框和自定义选择弹层内的表单控件'),
    css.indexOf(':root body :is(.settings-page, .shortcuts-page) button.el-button')
  )
  const settingsFocus = css.slice(
    css.indexOf(':root body .settings-page select:focus-visible'),
    css.indexOf(':root body .settings-page select:disabled')
  )
  const settingsInputFocus = css.slice(
    css.indexOf(
      ':root body :is(.settings-page, .shortcuts-page, .shortcut-dialog, .el-message-box) .el-input__wrapper:focus-within'
    ),
    css.indexOf(
      ':root body :is(.settings-page, .shortcuts-page, .shortcut-dialog, .el-message-box) .el-input.is-disabled .el-input__wrapper'
    )
  )
  for (const block of [controls, settingsFocus, settingsInputFocus]) {
    expect(block).toContain('outline: 2px solid var(--action-focus) !important')
    expect(block).toContain('outline-offset: 2px')
    expect(block).not.toContain('border-color: var(--action-focus)')
    expect(block).not.toContain('0 0 0 1px var(--action-focus) inset')
  }
  expect(css).toContain('.scx-choice > input:is(:focus, :focus-visible)')
  expect(css).toContain('.el-textarea__inner:focus {')
})

it('全局错误提示跟随主题令牌，不再写死浅粉底和深红字', () => {
  const alert = app.slice(app.indexOf("[role='alert'] {"))
  expect(alert).toContain('color: var(--session-error)')
  expect(alert).toContain('background: rgb(var(--action-face) / var(--action-face-alpha))')
  expect(alert).toContain('border: 1px solid rgb(var(--action-danger) / 0.35)')
  expect(alert).not.toContain('#ffece6')
  expect(alert).not.toContain('#952d18')
})

it('Tooltip 使用当前 Element Plus 的真实弹层类名并跟随深浅主题变量', () => {
  const start = mainCss.indexOf('Tooltip 统一样式')
  expect(start).toBeGreaterThanOrEqual(0)
  const tooltip = mainCss.slice(start, mainCss.indexOf('Radio Button', start))
  for (const selector of ['.el-popper.is-dark {', '.el-popper.is-dark > .el-popper__arrow,']) {
    expect(tooltip, selector).toContain(selector)
  }
  for (const declaration of [
    'background-color: var(--bg-tooltip) !important',
    'border: 1px solid var(--border-secondary) !important',
    'color: var(--text-primary) !important',
    'box-shadow: var(--dialog-box-shadow) !important'
  ])
    expect(tooltip, declaration).toContain(declaration)
  expect(tooltip).not.toMatch(/^\.el-tooltip__popper\b/m)
  expect(colorCss).not.toContain('.el-popper.is-dark')
  expect(colorCss).toContain('--bg-tooltip: #2d2d2d')
  expect(colorCss).toContain('--bg-tooltip: #ffffff')
  expect(colorCss).toContain('--text-primary: #e8e8e8')
  expect(colorCss).toContain('--text-primary: #333333')
})

it('ElMessage 四种状态共用弹层表面并保留当前主题的语义图标色', () => {
  const popupStart = css.indexOf('--popup-surface: rgb(48 49 53 / 94%)')
  expect(popupStart).toBeGreaterThanOrEqual(0)
  const overlaySelector = css.slice(
    css.indexOf('body\n  :is(', popupStart),
    css.indexOf(') {\n  background: var(--popup-surface)', popupStart)
  )
  for (const selector of ['.el-dialog', '.el-message-box', '.el-message', '.scx-choice'])
    expect(overlaySelector, selector).toContain(selector)

  const messageStart = css.indexOf('ElMessage 的四种语义状态')
  expect(messageStart).toBeGreaterThanOrEqual(0)
  const message = css.slice(messageStart, css.indexOf('/* 长列表与确认弹窗', messageStart))
  expect(message).toContain(':root body .el-message .el-message__content')
  expect(message).toContain('color: var(--action-text) !important')
  expect(message).toContain(':root body .el-message .el-message__closeBtn')
  expect(message).toContain('rgb(var(--action-text) / 0.75) !important')
  for (const icon of [
    '.el-message-icon--success',
    '.el-message-icon--error',
    '.el-message-icon--warning',
    '.el-message-icon--primary, .el-message-icon--info'
  ])
    expect(message, icon).toContain(icon)
  for (const token of ['--session-online', '--session-error', '--session-warning', '--session-tx'])
    expect(message, token).toContain('var(' + token + ')')
  expect(message).not.toContain('--el-message-bg-color')
  expect(css).toContain('--session-warning: #eac67b')
  expect(css).toContain('--session-warning: #885500')

  const media = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)', popupStart))
  expect(media).toContain('.el-message,')
  expect(media).toContain('backdrop-filter: none !important')
})

it('首屏同步主题脚本先于应用脚本执行，并沿用保存值、非法值和默认深色规则', () => {
  const scriptIndex = indexHtml.indexOf('<script src="./theme-init.js"></script>')
  expect(scriptIndex).toBeGreaterThanOrEqual(0)
  expect(scriptIndex).toBeLessThan(indexHtml.indexOf('<script type="module"'))
  expect(scriptIndex).toBeLessThan(indexHtml.indexOf('</head>'))
  expect(indexHtml).not.toMatch(/<script>[\s\S]*?<\/script>/)

  const resolveTheme = (saved, fail = false) => {
    const context = {
      localStorage: {
        getItem(key: string) {
          expect(key).toBe('scx.theme')
          if (fail) throw Error('storage blocked')
          return saved
        }
      },
      document: { documentElement: { dataset: {} as Record<string, string> } }
    }
    runInNewContext(themeInit, context)
    return context.document.documentElement.dataset.theme
  }
  expect(resolveTheme('light')).toBe('light')
  expect(resolveTheme('dark')).toBe('dark')
  expect(resolveTheme(null)).toBe('dark')
  expect(resolveTheme('')).toBe('dark')
  expect(resolveTheme('LIGHT')).toBe('dark')
  expect(resolveTheme('light', true)).toBe('dark')
})

it('原生 option 全局跟随主题，App 不再把下拉框固定为深色 color-scheme', () => {
  expect(app).not.toContain('color-scheme: dark')
  expect(app).not.toContain('color-scheme: light')
  const optionStart = css.indexOf(':root body select option {')
  expect(optionStart).toBeGreaterThanOrEqual(0)
  const option = css.slice(optionStart, css.indexOf('}', optionStart))
  expect(option).toContain('background-color: var(--bg-secondary);')
  expect(option).not.toContain('background:')
  expect(option).toMatch(/(?:^|[\s;])color: var\(--text-primary\);/)
  expect(mainCss).not.toContain('color-scheme:')
})

it('长列表选择弹层的选中行复用主操作色和实心文字令牌', () => {
  const pointed = declarations('.scx-choice .pointed {')
  expect(value(pointed, 'color')).toBe('var(--action-solid-text)')
  expect(value(pointed, 'background')).toBe(
    'rgb(var(--action-primary) / var(--action-solid-alpha))'
  )
  expect(css).not.toContain('#176bd8')
  expect(value(declarations(':root {'), '--action-solid-text')).toBe('#ffffff')
})
