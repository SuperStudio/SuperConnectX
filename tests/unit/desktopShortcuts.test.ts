import { afterEach, beforeEach, expect, it } from 'vitest'
import { fontSizeItems } from '../../native/desktop/ui/nativeMenu.js'
import {
  lookupShortcut,
  setShortcutPlatform,
  shortcutStore,
  terminalFontSize,
  zoomStep
} from '../../native/desktop/ui/shortcuts.js'

beforeEach(async () => {
  setShortcutPlatform('win')
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
})

afterEach(async () => {
  setShortcutPlatform()
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
})

it('恢复标签与换栏不占用临时终端快捷键', () => {
  const key = {
    key: 'T',
    code: 'KeyT',
    ctrlKey: true,
    shiftKey: true,
    metaKey: false,
    altKey: false
  }
  expect(lookupShortcut(key)).toBe('Tab:loop')
  expect(lookupShortcut({ ...key, key: 'Y', code: 'KeyY' })).toBe('Tab:reopen')
  expect(lookupShortcut({ ...key, key: 'F6', code: 'F6', ctrlKey: false, shiftKey: false })).toBe(
    'Tab:focusOther'
  )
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

it('每个平台的默认绑定只由声明的修饰键触发', async () => {
  for (const platform of ['mac', 'linux', 'win']) {
    setShortcutPlatform(platform)
    const defaults = await shortcutStore.getDefaultShortcuts()
    await shortcutStore.saveShortcuts(defaults)
    for (const { keys, action } of defaults) {
      const last = keys.at(-1)
      const code = /^[A-Z]$/.test(last)
        ? 'Key' + last
        : /^[0-9]$/.test(last)
          ? 'Digit' + last
          : last
      const event = {
        key: last,
        code,
        ctrlKey: keys.includes('Ctrl'),
        metaKey: keys.includes('Meta'),
        shiftKey: keys.includes('Shift'),
        altKey: keys.includes('Alt')
      }
      expect(lookupShortcut(event), platform + ' ' + action).toBe(action)
    }
  }
})

it('macOS 默认应用键改用 Command，只给系统保留组合留 Control', async () => {
  setShortcutPlatform('mac')
  const defaults = await shortcutStore.getDefaultShortcuts()
  await shortcutStore.saveShortcuts(defaults)
  const keysOf = Object.fromEntries(defaults.map(({ action, keys }) => [action, keys.join(' ')]))
  expect(keysOf['Tab:newConnection']).toBe('Meta N')
  expect(keysOf['Tab:close']).toBe('Meta W')
  expect(keysOf['Terminal:find']).toBe('Meta F')
  expect(keysOf['Terminal:zoomIn']).toBe('Meta +')
  expect(keysOf['Terminal:zoomReset']).toBe('Meta 0')
  expect(keysOf['SerialPort:refresh']).toBe('Meta R')
  expect(keysOf['Tab:split']).toBe('Meta D')
  expect(keysOf['Tab:splitDown']).toBe('Meta Shift D')
  expect(keysOf['Window:toggleFullscreen']).toBe('Ctrl Meta F')
  expect(
    defaults
      .filter(({ keys }) => keys.includes('Ctrl'))
      .map(({ action }) => action)
      .sort()
  ).toEqual([
    'Tab:moveFirst',
    'Tab:moveLast',
    'Tab:next',
    'Tab:prev',
    'Tab:toggleAllConnections',
    'Tab:toggleConnection',
    'Window:toggleFullscreen'
  ])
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

it('主键盘、小键盘及缩放组合键服从自定义映射', async () => {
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
  expect(zoomStep(lookupShortcut({ ...event, key: '+', code: 'NumpadAdd' }))).toBe(1)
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

it('分屏默认键按 macOS、Linux 和 Windows 分开，Command 与 Ctrl 不再互相代用', async () => {
  const press = (extra: Record<string, unknown>) =>
    lookupShortcut({
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      key: '',
      code: '',
      ...extra
    })
  const titles = await shortcutStore.getShortcutActions()
  expect(titles['Tab:split']).toBe('左右分屏')
  expect(titles['Tab:splitDown']).toBe('上下分屏')

  setShortcutPlatform('mac')
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
  expect(press({ metaKey: true, key: 'd', code: 'KeyD' })).toBe('Tab:split')
  expect(press({ metaKey: true, shiftKey: true, key: 'D', code: 'KeyD' })).toBe('Tab:splitDown')
  expect(press({ ctrlKey: true, key: 'd', code: 'KeyD' })).toBe('Tab:toggleConnection')
  expect(press({ ctrlKey: true, shiftKey: true, key: 'D', code: 'KeyD' })).toBe(
    'Tab:toggleAllConnections'
  )
  expect(press({ altKey: true, key: '∂', code: 'KeyD' })).toBeUndefined()
  expect(press({ metaKey: true, key: 'Tab', code: 'Tab' })).toBeUndefined()
  expect(press({ ctrlKey: true, key: 'Tab', code: 'Tab' })).toBe('Tab:prev')
  expect(press({ metaKey: true, key: 'w', code: 'KeyW' })).toBe('Tab:close')
  expect(press({ ctrlKey: true, key: 'w', code: 'KeyW' })).toBeUndefined()
  expect(press({ metaKey: true, shiftKey: true, key: 'Q', code: 'KeyQ' })).toBeUndefined()
  expect(press({ ctrlKey: true, shiftKey: true, key: 'Q', code: 'KeyQ' })).toBe('Tab:moveFirst')
  expect(press({ ctrlKey: true, metaKey: true, key: 'f', code: 'KeyF' })).toBe(
    'Window:toggleFullscreen'
  )
  expect(press({ metaKey: true, key: 'r', code: 'KeyR' })).toBe('SerialPort:refresh')
  expect(press({ metaKey: true, key: '=', code: 'Equal' })).toBe('Terminal:zoomIn')
  expect(press({ metaKey: true, key: '0', code: 'Digit0' })).toBe('Terminal:zoomReset')
  expect(press({ metaKey: true, key: 'f', code: 'KeyF' })).toBe('Terminal:find')

  setShortcutPlatform('linux')
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
  expect(press({ ctrlKey: true, altKey: true, key: '®', code: 'KeyR' })).toBe('Tab:split')
  expect(press({ ctrlKey: true, altKey: true, key: '∂', code: 'KeyD' })).toBe('Tab:splitDown')
  expect(press({ ctrlKey: true, key: 'd', code: 'KeyD' })).toBe('Tab:toggleConnection')
  expect(press({ metaKey: true, key: 'd', code: 'KeyD' })).toBeUndefined()
  expect(press({ metaKey: true, key: 'n', code: 'KeyN' })).toBeUndefined()

  setShortcutPlatform('win')
  await shortcutStore.saveShortcuts(await shortcutStore.getDefaultShortcuts())
  expect(press({ altKey: true, shiftKey: true, key: '+', code: 'Equal' })).toBe('Tab:split')
  expect(press({ altKey: true, shiftKey: true, key: '_', code: 'Minus' })).toBe('Tab:splitDown')
  expect(press({ ctrlKey: true, key: '-', code: 'Minus' })).toBe('Terminal:zoomOut')
  expect(press({ ctrlKey: true, key: 'j', code: 'KeyJ' })).toBe('View:toggleBottom')
  expect(press({ ctrlKey: true, shiftKey: true, key: 'm', code: 'KeyM' })).toBe(
    'Terminal:toggleMode'
  )
  expect(press({ metaKey: true, key: 'd', code: 'KeyD' })).toBeUndefined()
  expect(press({ metaKey: true, key: 'n', code: 'KeyN' })).toBeUndefined()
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
