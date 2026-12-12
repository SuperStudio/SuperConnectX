import { expect, it, vi } from 'vitest'
import { createEditorClipboard } from '../../apps/superconnectx/src/renderer/src/utils/EditorClipboard'

it('设置编辑器的初始化、搜索与内部类型不会读取或改写系统剪贴板', async () => {
  const readText = vi.fn(async () => '纯文本')
  const writeText = vi.fn(async () => {})
  const system = vi.fn(() => ({ readText, writeText }))
  const clipboard = createEditorClipboard(system)
  expect(await clipboard.readFindText()).toBe('')
  expect(await clipboard.readText('internal')).toBe('')
  await clipboard.writeText('临时值', 'internal')
  await clipboard.writeFindText('搜索词')
  expect(await clipboard.readText('internal')).toBe('临时值')
  expect(await clipboard.readFindText()).toBe('搜索词')
  expect(await clipboard.readResources()).toEqual([])
  expect(clipboard.triggerPaste()).toBeUndefined()
  expect(system).not.toHaveBeenCalled()
  await clipboard.writeText('复制')
  expect(writeText).toHaveBeenCalledExactlyOnceWith('复制')
  expect(await clipboard.readText()).toBe('纯文本')
  readText.mockRejectedValueOnce(new Error('读取被拒绝'))
  expect(await clipboard.readText()).toBe('')
})
