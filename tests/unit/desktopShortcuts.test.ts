import { afterEach, expect, it } from 'vitest'
import { fontSizeItems } from '../../native/desktop/ui/nativeMenu.js'
import {
  lookupShortcut,
  shortcutStore,
  terminalFontSize,
  zoomStep
} from '../../native/desktop/ui/shortcuts.js'

afterEach(async () => {
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
})

it('原版关闭标签和移动到最后的快捷键不能混用', () => {
  const key = {
    key: 'w',
    code: 'KeyW',
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false
  }
  expect(lookupShortcut(key)).toBe('Tab:close')
  expect(lookupShortcut({ ...key, shiftKey: true })).toBe('Tab:moveLast')
  expect(lookupShortcut({ ...key, ctrlKey: false })).toBeFalsy()
})

it('每项默认绑定都能从 Ctrl 和 Command 触发', async () => {
  for (const { keys, action } of await shortcutStore.getDefaultShortcuts()) {
    const event = {
      key: keys.at(-1),
      code: keys.at(-1),
      ctrlKey: keys.includes('Ctrl'),
      metaKey: false,
      shiftKey: keys.includes('Shift'),
      altKey: keys.includes('Alt')
    }
    expect(lookupShortcut(event)).toBe(action)
    if (event.ctrlKey)
      expect(lookupShortcut({ ...event, ctrlKey: false, metaKey: true })).toBe(action)
  }
})

it('修改快捷键后立即生效，未提交的编辑不污染当前映射', async () => {
  const draft = await shortcutStore.getShortcuts()
  const row = draft.find((item: { action: string }) => item.action === 'Tab:close')
  row.keys = ['Alt', 'L']
  const event = {
    key: 'l',
    code: 'KeyL',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: true
  }
  expect(lookupShortcut(event)).toBeFalsy()
  await shortcutStore.saveShortcuts(draft)
  expect(lookupShortcut(event)).toBe('Tab:close')
})

it('主键盘、小键盘及 macOS 的缩放组合键服从自定义映射', async () => {
  const event = {
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    key: '=',
    code: 'Equal'
  }
  expect(zoomStep(lookupShortcut(event))).toBe(1)
  expect(zoomStep(lookupShortcut({ ...event, key: '+', shiftKey: true }))).toBe(1)
  expect(
    zoomStep(
      lookupShortcut({ ...event, ctrlKey: false, metaKey: true, key: '+', code: 'NumpadAdd' })
    )
  ).toBe(1)
  expect(zoomStep(lookupShortcut({ ...event, key: 'Subtract', code: 'NumpadSubtract' }))).toBe(-1)
  expect(zoomStep(lookupShortcut({ ...event, key: 'Insert', code: 'Numpad0' }))).toBe(0)
  expect(zoomStep(lookupShortcut({ ...event, ctrlKey: false }))).toBeUndefined()
  expect(zoomStep(lookupShortcut({ ...event, altKey: true }))).toBeUndefined()
  expect(lookupShortcut({ ...event, key: 'F', code: 'KeyF' })).toBe('Terminal:find')
  const draft = await shortcutStore.getDefaultShortcuts()
  draft.find(({ action }) => action === 'Terminal:zoomIn')!.keys = ['Ctrl', 'K']
  await shortcutStore.saveShortcuts(draft)
  expect(lookupShortcut(event)).toBeFalsy()
  expect(zoomStep(lookupShortcut({ ...event, key: 'k', code: 'KeyK' }))).toBe(1)
})

it('字号菜单勾选当前值，微调到边界时禁用对应操作', () => {
  for (let current = 8; current <= 30; current++) {
    const items = fontSizeItems(current).filter((item) => item !== null)
    const keys = items.map((item) => item[0])
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual(expect.arrayContaining(['8', '14', '30']))
    expect(items.filter((item) => item[3]).map((item) => item[0])).toEqual([String(current)])
    expect(items.find((item) => item[0] === 'bigger')?.[2]).toBe(current < 30)
    expect(items.find((item) => item[0] === 'smaller')?.[2]).toBe(current > 8)
  }
})

it('损坏的字号配置使用 14，超出上下限时截断', () => {
  expect(terminalFontSize(NaN)).toBe(14)
  expect(terminalFontSize(8, -1)).toBe(8)
  expect(terminalFontSize(30, 1)).toBe(30)
  expect(terminalFontSize(14, 1)).toBe(15)
})
