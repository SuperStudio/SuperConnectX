import { expect, it, vi } from 'vitest'
import { createLogFilterStore } from '../../native/desktop/ui/serialLogStore.js'

function fakeStorage(initial?: string) {
  const map = new Map<string, string>()
  if (initial !== undefined) map.set('scx.logFilter', initial)
  return {
    map,
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value)
    })
  }
}

it('读取沿用旧键并容忍损坏 JSON，保存时写回同一键', async () => {
  const storage = fakeStorage('{"pattern":"error","panelWidth":420,"extra":1}')
  const store = createLogFilterStore(storage)
  expect(await store.getLogFilter()).toEqual({ pattern: 'error', panelWidth: 420 })
  expect(storage.getItem).toHaveBeenCalledWith('scx.logFilter')

  await store.saveLogFilter({ pattern: 'warn|error', panelWidth: 500 })
  expect(storage.setItem).toHaveBeenCalledWith(
    'scx.logFilter',
    '{"pattern":"warn|error","panelWidth":500}'
  )
  expect(await store.getLogFilter()).toEqual({ pattern: 'warn|error', panelWidth: 500 })
})

it('损坏、空值与未知结构的本地设置回退为空对象', async () => {
  const cases: Array<[string | undefined, object]> = [
    [undefined, {}],
    ['', {}],
    ['{broken', {}],
    ['null', {}],
    ['[]', {}],
    ['"text"', {}],
    ['{"pattern":7,"panelWidth":0}', {}],
    ['{"pattern":"ok","panelWidth":1000}', { pattern: 'ok', panelWidth: 800 }]
  ]
  for (const [initial, expected] of cases) {
    const store = createLogFilterStore(fakeStorage(initial))
    await expect(store.getLogFilter()).resolves.toEqual(expected)
  }
})

it('测试模式动态读取开关，不读写本地存储', async () => {
  const storage = fakeStorage('{"pattern":"saved","panelWidth":500}')
  let testing = true
  const store = createLogFilterStore(storage, () => testing)
  await expect(store.getLogFilter()).resolves.toEqual({})
  await store.saveLogFilter({ pattern: 'skip', panelWidth: 600 })
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()

  testing = false
  await expect(store.getLogFilter()).resolves.toEqual({ pattern: 'saved', panelWidth: 500 })
  await store.saveLogFilter({ pattern: 'write', panelWidth: 320 })
  expect(storage.setItem).toHaveBeenCalledWith(
    'scx.logFilter',
    '{"pattern":"write","panelWidth":320}'
  )

  testing = true
  await expect(store.getLogFilter()).resolves.toEqual({})
  const storageForgotten = fakeStorage()
  await createLogFilterStore(storageForgotten, true).saveLogFilter({ pattern: 'x' })
  expect(storageForgotten.setItem).not.toHaveBeenCalled()
})

it('存储抛错时以 Promise 拒绝返回，由持久化控制器记录错误', async () => {
  const failing = {
    getItem: vi.fn(() => {
      throw new Error('read error')
    }),
    setItem: vi.fn(() => {
      throw new Error('write error')
    })
  }
  const store = createLogFilterStore(failing)
  await expect(store.getLogFilter()).rejects.toThrow('read error')
  await expect(store.saveLogFilter({ pattern: 'x', panelWidth: 300 })).rejects.toThrow(
    'write error'
  )
})

it('存储延迟到调用时解析，测试模式下不访问宿主存储', async () => {
  const storage = fakeStorage('{"pattern":"lazy"}')
  const resolveStorage = vi.fn(() => storage)
  const store = createLogFilterStore(resolveStorage, () => true)
  expect(resolveStorage).not.toHaveBeenCalled()
  await expect(store.getLogFilter()).resolves.toEqual({})
  await store.saveLogFilter({ pattern: 'x' })
  expect(resolveStorage).not.toHaveBeenCalled()

  const live = createLogFilterStore(resolveStorage)
  await expect(live.getLogFilter()).resolves.toEqual({ pattern: 'lazy' })
  expect(resolveStorage).toHaveBeenCalledTimes(1)
})
