import { cloneJson } from '../../../../shared/json'

/**
 * 语法高亮页的数据模型与预览计算。
 *
 * 这里只保留可脱离 DOM 验证的纯逻辑：规则组加载/复制时的 id 分配、
 * 右键菜单位置边界、按命中区间生成装饰与样式表文本。
 */

export interface SyntaxSubRule {
  id: number
  matchType: 'regex' | 'keyword'
  pattern: string
  caseSensitive: boolean
  foreground: string
  background: string
  bold: boolean
  italic: boolean
  underline: boolean
}

export interface SyntaxRuleGroup {
  id: number
  name: string
  subRules: SyntaxSubRule[]
  previewText?: string
}

export interface SyntaxIdState {
  nextGroupId: number
  nextRuleId: number
}

export interface SyntaxPreviewDecoration {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  className: string
}

export interface SyntaxPreviewResult {
  decorations: SyntaxPreviewDecoration[]
  cssText: string
}

export const SYNTAX_INITIAL_ID = 100

/** 新建/复制规则组与规则共用的初始 id 计数器。 */
export function createSyntaxIdState(): SyntaxIdState {
  return { nextGroupId: SYNTAX_INITIAL_ID, nextRuleId: SYNTAX_INITIAL_ID }
}

/**
 * 加载设置里的规则组：深拷贝输入，按现有最大 id 推高计数器，
 * 再为缺失 id 的子规则补号。输入对象不会被修改。
 */
export function normalizeLoadedSyntaxGroups(
  initial: SyntaxRuleGroup[],
  state: SyntaxIdState
): SyntaxRuleGroup[] {
  const data = cloneJson(initial)
  for (const group of data) {
    state.nextGroupId = Math.max(state.nextGroupId, group.id + 1)
    for (const rule of group.subRules) {
      state.nextRuleId = Math.max(state.nextRuleId, (rule.id || 0) + 1)
    }
  }
  for (const group of data) {
    for (const rule of group.subRules) {
      if (rule.id == null) rule.id = state.nextRuleId++
    }
  }
  return data
}

export function createSyntaxRuleGroup(
  baseName: string,
  state: SyntaxIdState
): SyntaxRuleGroup {
  return {
    id: state.nextGroupId++,
    name: baseName,
    subRules: [],
    previewText: ''
  }
}

export function createSyntaxSubRule(state: SyntaxIdState): SyntaxSubRule {
  return {
    id: state.nextRuleId++,
    matchType: 'regex',
    pattern: '',
    caseSensitive: false,
    foreground: '#FF4444',
    background: '',
    bold: false,
    italic: false,
    underline: false
  }
}

/** 深拷贝整组并分配新 id，确保副本与原件互不影响。 */
export function duplicateSyntaxRuleGroup(
  group: SyntaxRuleGroup,
  state: SyntaxIdState,
  copyLabel: string
): SyntaxRuleGroup {
  const copied = cloneJson(group)
  copied.id = state.nextGroupId++
  copied.name = `${copied.name} - ${copyLabel}`
  if (copied.subRules) {
    copied.subRules.forEach((rule) => {
      rule.id = state.nextRuleId++
    })
  }
  return copied
}

export const CONTEXT_MENU_WIDTH = 120
export const CONTEXT_MENU_HEIGHT = 108
export const CONTEXT_MENU_VIEWPORT_MARGIN = 10

/** 右键菜单贴近视口边缘时向内收，保留 10px 边距。 */
export function positionSyntaxContextMenu(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number
): { left: number; top: number } {
  let left = clientX
  let top = clientY

  if (top + CONTEXT_MENU_HEIGHT > viewportHeight) {
    top = viewportHeight - CONTEXT_MENU_HEIGHT - CONTEXT_MENU_VIEWPORT_MARGIN
  }

  if (left + CONTEXT_MENU_WIDTH > viewportWidth) {
    left = viewportWidth - CONTEXT_MENU_WIDTH - CONTEXT_MENU_VIEWPORT_MARGIN
  }

  return { left, top }
}

/**
 * 把 props.match 返回的 [行, 规则下标, 起点列, 终点列] 命中转换为
 * Monaco 装饰坐标与一组等宽样式类；同一样式复用同一个类名。
 *
 * 返回值中的行列均为 1-based（Monaco Range 约定）。
 */
export function buildSyntaxPreviewModel(
  rules: SyntaxSubRule[],
  hits: number[][]
): SyntaxPreviewResult {
  const classMap = new Map<string, string>()
  const decorations: SyntaxPreviewDecoration[] = []
  let classIndex = 0

  for (const [line, ruleIndex, from, to] of hits) {
    const rule = rules[ruleIndex]
    if (!rule) continue
    const styleKey = [
      rule.foreground,
      rule.background,
      rule.bold,
      rule.italic,
      rule.underline
    ].join('|')
    let className = classMap.get(styleKey)
    if (!className) {
      className = `syntax-preview-hl-${classIndex++}`
      classMap.set(styleKey, className)
    }
    decorations.push({
      startLine: line + 1,
      startColumn: from + 1,
      endLine: line + 1,
      endColumn: to + 1,
      className
    })
  }

  let cssText = ''
  if (classIndex > 0) {
    for (const [styleKey, className] of classMap) {
      const [foreground, background, bold, italic, underline] = styleKey.split('|')
      const cssRules: string[] = []
      if (foreground) cssRules.push(`color: ${foreground} !important`)
      if (background) cssRules.push(`background-color: ${background} !important`)
      if (bold === 'true') cssRules.push('font-weight: bold !important')
      if (italic === 'true') cssRules.push('font-style: italic !important')
      if (underline === 'true') cssRules.push('text-decoration: underline !important')
      if (cssRules.length > 0) {
        cssText += `.${className} { ${cssRules.join('; ')} }\n`
      }
    }
  }

  return { decorations, cssText }
}

/** 颜色选择器预定义常用颜色。 */
export const SYNTAX_PREDEFINE_COLORS = [
  // 黑白灰
  '#ffffff',
  '#f0f0f0',
  '#dcdcdc',
  '#c0c0c0',
  '#a9a9a9',
  '#808080',
  '#696969',
  '#404040',
  '#2d2d2d',
  '#1a1a1a',
  '#000000',
  // 红色系
  '#ff0000',
  '#ff4500',
  '#dc143c',
  '#cd5c5c',
  '#b22222',
  '#8b0000',
  '#800000',
  // 橙色系
  '#ffa500',
  '#ff8c00',
  '#ff7f50',
  '#f4a460',
  // 黄色系
  '#ffff00',
  '#ffd700',
  '#f0e68c',
  '#daa520',
  // 绿色系
  '#00ff00',
  '#32cd32',
  '#00fa9a',
  '#90ee90',
  '#3cb371',
  '#2e8b57',
  '#228b22',
  '#006400',
  // 青色系
  '#00ffff',
  '#00ced1',
  '#20b2aa',
  '#008b8b',
  // 蓝色系
  '#0000ff',
  '#1e90ff',
  '#4169e1',
  '#6495ed',
  '#4682b4',
  '#00008b',
  // 紫色系
  '#800080',
  '#8b008b',
  '#9400d3',
  '#c71585',
  '#ff1493',
  '#db7093',
  '#ba55d3',
  // 棕色系
  '#8b4513',
  '#a0522d',
  '#d2691e',
  '#cd853f',
  // 补充
  '#ff6347',
  '#7fffd4',
  '#ff69b4',
  '#adff2f',
  '#00bfff'
]
