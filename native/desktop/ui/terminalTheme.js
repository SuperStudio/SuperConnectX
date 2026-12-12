import { computed, ref, shallowRef } from 'vue'
import { palette } from '@renderer/features/terminal/TerminalCanvas'
import { ANSI_FG_COLORS, ANSI_FG_BRIGHT } from '@renderer/utils/AnsiParser'

// 一套调色板同时供日志的 ANSI 文本和 VT 画布使用。设备显式指定的 RGB 色值不改写。
const dark = [
  '#000000',
  '#ff7979',
  '#74da9b',
  '#eac67b',
  '#78abff',
  '#ce96ef',
  '#69cbd1',
  '#d3d9e2',
  '#959eaa',
  '#ff9494',
  '#97edb9',
  '#ffde92',
  '#a8caff',
  '#e0afff',
  '#88eef2',
  '#ffffff'
]
const light = [
  '#15171a',
  '#ad2929',
  '#147239',
  '#885500',
  '#1959a5',
  '#82349d',
  '#006773',
  '#525a64',
  '#626972',
  '#c32d32',
  '#087942',
  '#965900',
  '#0a62c2',
  '#99299c',
  '#007477',
  '#383e46'
]
const ansi = new Map(
  [...Object.values(ANSI_FG_COLORS), ...Object.values(ANSI_FG_BRIGHT)].map((color, i) => [
    color,
    'var(--ansi-' + i + ')'
  ])
)
export const ansiColor = (color) => ansi.get(color) ?? color ?? ''
const theme = shallowRef()
export const blackTerminal = ref(false)
const key = 'scx.blackTerminal'
export function observeTheme() {
  const root = document.documentElement
  const refresh = () => {
    const css = getComputedStyle(root)
    theme.value = {
      background: css.getPropertyValue('--terminal-output-bg').trim(),
      foreground: css.getPropertyValue('--text-primary').trim(),
      light: root.dataset.theme === 'light'
    }
  }
  refresh()
  const observer = new MutationObserver(refresh)
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}
export function restoreTerminalTheme() {
  blackTerminal.value = localStorage.getItem(key) === 'true'
}
export function toggleBlack(persist) {
  blackTerminal.value = !blackTerminal.value
  if (persist) localStorage.setItem(key, String(blackTerminal.value))
}
export const terminalTheme = computed(() => {
  const {
    background,
    foreground,
    light: pale
  } = blackTerminal.value
    ? { background: '#000000', foreground: '#e0ebf8', light: false }
    : theme.value
  const base = pale ? light : dark
  return {
    colors: palette({ background, foreground, palette: base }),
    style: {
      '--screen-bg': background,
      '--screen-fg': foreground,
      '--screen-meta': pale ? '#576473' : '#a0adbb',
      '--screen-hit': pale ? '#cde6ff' : '#174673',
      '--screen-tx': pale ? '#005fa4' : '#73d6ff',
      ...Object.fromEntries(base.map((color, i) => ['--ansi-' + i, color]))
    }
  }
})
