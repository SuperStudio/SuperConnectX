import {
  checkGlass,
  hasDangerTextContrast,
  isDangerRed,
  isDarkNeutralSurface,
  isLightNeutralSurface,
  isSelectedBlue,
  nativeSelectAppearanceValid,
  surfaceFacesConflict
} from './replayGlass'
import { deadlineAfter, waitUntil } from './wait'

// 从真实设置导航进入语法高亮页，验证规则输入保存和 Monaco 预览加载。
export async function checkSyntax(preferences, tick) {
  const deadline = deadlineAfter(5500)
  const waitFor = (test, label) =>
    waitUntil(test, deadline, { interval: 25, message: '语法高亮' + label })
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

// dynamic 控件按当前选中状态归类，静态语义控件直接使用分组声明的 kind。
export function settingKind(rule, element) {
  return rule.kind === 'dynamic' ? (rule.selected(element) ? 'selected' : 'neutral') : rule.kind
}

// 设置相关页面复用按钮与底栏的毛玻璃令牌：深色主题为深色半透明底、浅色主题为白色半透明底，
// 主操作和选中态使用蓝色玻璃。新增或调整控件时同步这里的计算样式断言和 desktopActionStyles.test.ts。
export function checkSettingsStyles(root, label) {
  const html = document.documentElement
  const original = html.getAttribute('data-theme')
  const groups = [
    ['.settings-page select', { height: '28px', radius: '6px', kind: 'neutral', native: true }],
    ['.settings-page .search-input', { height: '28px', radius: '6px', kind: 'neutral' }],
    ['.shortcuts-page .search-input', { height: '28px', radius: '6px', kind: 'neutral' }],
    ['.shortcut-dialog .key-input', { height: '28px', radius: '6px', kind: 'neutral' }],
    ['.settings-page .el-input__wrapper', { height: '28px', radius: '6px', kind: 'neutral' }],
    ['.settings-page .el-select__wrapper', { height: '28px', radius: '6px', kind: 'neutral' }],
    ['.settings-page .el-textarea__inner', { radius: '6px', kind: 'neutral' }],
    [
      ':is(.settings-page, .shortcuts-page) .el-button:not(.btn-primary, .btn-danger, .btn-cancel, .el-button--primary, .el-button--danger, .is-text, .is-link, .el-button--text, .is-circle)',
      { height: '28px', radius: '6px', kind: 'neutral' }
    ],
    [
      ':is(.settings-page, .shortcuts-page) :is(.btn-primary, .el-button--primary)',
      { height: '28px', radius: '6px', kind: 'selected' }
    ],
    [
      ':is(.settings-page, .shortcuts-page, .shortcut-dialog) :is(.btn-danger, .btn-cancel, .el-button--danger)',
      { height: '28px', radius: '6px', kind: 'danger' }
    ],
    [
      '.settings-page .el-switch__core',
      {
        height: '18px',
        radius: '9px',
        kind: 'dynamic',
        selected: (el) => !!el.closest('.el-switch.is-checked')
      }
    ],
    [
      '.settings-page .el-checkbox__inner',
      {
        height: '14px',
        radius: '4px',
        kind: 'dynamic',
        selected: (el) => !!el.closest('.el-checkbox__input.is-checked')
      }
    ],
    [
      '.settings-page .el-slider__runway',
      { height: '6px', radius: '999px', kind: 'neutral', border: false }
    ],
    [
      '.settings-page .el-radio-button__inner',
      {
        height: '28px',
        radius: '6px',
        kind: 'dynamic',
        selected: (el) => !!el.closest('.el-radio-button.is-active')
      }
    ],
    [
      '.settings-page .el-tag',
      {
        height: '24px',
        radius: '6px',
        kind: 'dynamic',
        selected: (el) => el.classList.contains('is-enabled')
      }
    ],
    [
      '.settings-page .syntax-page .style-toggle',
      {
        height: '22px',
        radius: '5px',
        kind: 'dynamic',
        selected: (el) =>
          el.classList.contains('active') || el.getAttribute('aria-pressed') === 'true'
      }
    ],
    [
      '.settings-page .el-color-picker__trigger',
      { height: '22px', radius: '5px', kind: 'neutral' }
    ],
    ['.settings-json-editor', { radius: '6px', kind: 'neutral' }]
  ]
  const surfaces = {}
  try {
    for (const theme of ['dark', 'light']) {
      html.setAttribute('data-theme', theme)
      const neutral = new Set()
      const selected = new Set()
      const danger = new Set()
      let glass = ''
      let text = ''
      for (const [selector, rule] of groups) {
        for (const el of root.querySelectorAll(selector)) {
          if (!el.getClientRects().length) continue
          const style = getComputedStyle(el)
          const name = label + ' ' + selector + ' ' + theme
          if (style.borderRadius !== rule.radius)
            throw Error('设置控件圆角不一致 ' + name + ' ' + style.borderRadius)
          if (rule.height && style.height !== rule.height)
            throw Error('设置控件高度不一致 ' + name + ' ' + style.height)
          if (rule.border !== false && style.borderTopWidth !== '1px')
            throw Error('设置控件描边不一致 ' + name + ' ' + style.borderTopWidth)
          const blur = checkGlass(style, name)
          if (!glass) glass = blur
          else if (blur !== glass) throw Error('设置控件背景模糊不一致 ' + name)
          if (rule.native && !nativeSelectAppearanceValid(style))
            throw Error('设置下拉框仍使用系统原生外观 ' + name)
          const kind = settingKind(rule, el)
          if (kind === 'selected') selected.add(style.backgroundColor)
          else if (kind === 'danger') {
            danger.add(style.backgroundColor)
            if (!hasDangerTextContrast(style.color))
              throw Error(label + ' 危险操作文字对比度不足 ' + name + ' ' + style.color)
          } else {
            neutral.add(style.backgroundColor)
            if (!text) text = style.color
          }
        }
      }
      if (!glass) throw Error(label + ' 缺少可检查的玻璃控件')
      if (
        !matchMedia('(prefers-reduced-transparency: reduce)').matches &&
        !glass.includes('blur(14px)')
      )
        throw Error(label + ' 控件未使用统一的背景模糊 ' + glass)
      if (neutral.size > 1) throw Error(label + ' 中性控件底色不一致 ' + [...neutral].join(' / '))
      if (selected.size > 1) throw Error(label + ' 选中控件底色不一致 ' + [...selected].join(' / '))
      if (danger.size > 1) throw Error(label + ' 危险控件底色不一致 ' + [...danger].join(' / '))
      const neutralFace = [...neutral][0] ?? ''
      const selectedFace = [...selected][0] ?? ''
      const dangerFace = [...danger][0] ?? ''
      if (surfaceFacesConflict(neutralFace, selectedFace))
        throw Error(label + ' 选中态没有区分于中性控件')
      if (surfaceFacesConflict(neutralFace, dangerFace))
        throw Error(label + ' 危险操作没有区分于中性控件')
      if (selectedFace && !isSelectedBlue(selectedFace))
        throw Error(label + ' 选中态未使用蓝色玻璃 ' + selectedFace)
      if (dangerFace && !isDangerRed(dangerFace))
        throw Error(label + ' 危险操作未使用红色玻璃 ' + dangerFace)
      surfaces[theme] = { neutral: neutralFace, text }
    }
    const { dark, light } = surfaces
    if (surfaceFacesConflict(dark.neutral, light.neutral))
      throw Error(label + ' 中性控件未跟随主题切换底色')
    if (dark.neutral && light.neutral) {
      if (!isDarkNeutralSurface(dark.neutral) || !isLightNeutralSurface(light.neutral))
        throw Error(label + ' 中性控件未按主题切换深浅 ' + dark.neutral + ' / ' + light.neutral)
    }
    if (dark.text && light.text && dark.text === light.text)
      throw Error(label + ' 控件文字未跟随主题切换颜色')
  } finally {
    if (original === null) html.removeAttribute('data-theme')
    else html.setAttribute('data-theme', original)
  }
}
