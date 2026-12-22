import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync('native/desktop/ui/buttons.css', 'utf8')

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
  expect(css).toContain('background: rgb(var(--action-hover) / var(--action-hover-alpha)) !important')
  expect(css).toContain('background: rgb(var(--action-down) / var(--action-down-alpha)) !important')
  expect(css).toContain('-webkit-backdrop-filter: var(--action-glass) !important')
  expect(css).toContain('backdrop-filter: var(--action-glass) !important')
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
