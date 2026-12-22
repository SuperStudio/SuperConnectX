import { expect, it, vi } from 'vitest'
import {
  createPanelResizer,
  resizedFilterWidth
} from '../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterResize'

type MoveEvent = { clientX: number }

function createTarget() {
  const listeners = new Map<string, Set<(event: MoveEvent) => void>>()
  return {
    listeners,
    addEventListener(type: string, listener: (event: MoveEvent) => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: (event: MoveEvent) => void) {
      listeners.get(type)?.delete(listener)
    },
    emit(type: string, event: MoveEvent) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event)
    }
  }
}

it('左侧拖拽宽度换算并在面板最小和最大宽度夹紧', () => {
  expect(resizedFilterWidth(300, 500, 400)).toBe(400)
  expect(resizedFilterWidth(300, 500, 0)).toBe(800)
  expect(resizedFilterWidth(300, 500, 5000)).toBe(240)
  expect(resizedFilterWidth(799, 100, 99)).toBe(800)
  expect(resizedFilterWidth(241, 100, 101)).toBe(240)
})

it('拖拽期间设置全局光标并监听窗口，移动时更新宽度，结束后清空样式和监听', () => {
  let width = 300
  const setWidth = vi.fn((value: number) => {
    width = value
  })
  const target = createTarget()
  const bodyStyle = { cursor: 'text', userSelect: 'text' }
  const resizer = createPanelResizer({
    getWidth: () => width,
    setWidth,
    target: target as never,
    bodyStyle
  })
  target.emit('mousemove', { clientX: 200 })
  expect(setWidth).not.toHaveBeenCalled()

  resizer.start({ clientX: 500 } as never)
  expect(bodyStyle).toEqual({ cursor: 'col-resize', userSelect: 'none' })
  expect(target.listeners.get('mousemove')?.size).toBe(1)
  expect(target.listeners.get('mouseup')?.size).toBe(1)

  target.emit('mousemove', { clientX: 450 })
  expect(setWidth).toHaveBeenLastCalledWith(350)
  target.emit('mousemove', { clientX: 0 })
  expect(setWidth).toHaveBeenLastCalledWith(800)
  target.emit('mousemove', { clientX: 2000 })
  expect(setWidth).toHaveBeenLastCalledWith(240)
  expect(setWidth).toHaveBeenCalledTimes(3)

  target.emit('mouseup', { clientX: 2000 })
  expect(bodyStyle).toEqual({ cursor: '', userSelect: '' })
  expect(target.listeners.get('mousemove')?.size).toBe(0)
  expect(target.listeners.get('mouseup')?.size).toBe(0)

  setWidth.mockClear()
  target.emit('mousemove', { clientX: 100 })
  expect(setWidth).not.toHaveBeenCalled()
})

it('未开始拖拽时卸载清理同样恢复样式并移除可能残留的监听', () => {
  const target = createTarget()
  const bodyStyle = { cursor: 'col-resize', userSelect: 'none' }
  const manual = vi.fn()
  const setWidth = vi.fn()
  target.addEventListener('mousemove', manual)
  const resizer = createPanelResizer({
    getWidth: () => 320,
    setWidth,
    target: target as never,
    bodyStyle
  })
  resizer.end()
  expect(bodyStyle).toEqual({ cursor: '', userSelect: '' })
  expect(target.listeners.get('mousemove')?.size).toBe(1)
  target.emit('mousemove', { clientX: 100 })
  expect(manual).toHaveBeenCalledTimes(1)
  expect(setWidth).not.toHaveBeenCalled()
})
