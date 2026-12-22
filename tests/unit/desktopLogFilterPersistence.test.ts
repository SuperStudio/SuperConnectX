import { expect, it, vi } from 'vitest'
import {
  DEFAULT_LOG_FILTER_WIDTH,
  LOG_FILTER_STORAGE_KEY,
  MAX_LOG_FILTER_WIDTH,
  MIN_LOG_FILTER_WIDTH,
  clampLogFilterWidth,
  normalizeLogFilterSettings,
  parseStoredLogFilter
} from '../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterSettings'
import {
  FILTER_WIDTH_SAVE_DELAY,
  createLogFilterPersistence
} from '../../apps/superconnectx/src/renderer/src/features/diagnostics/logFilterPersistence'

interface PendingTask {
  task: () => void
  delay: number
  canceled: boolean
}

function manualScheduler() {
  const tasks: PendingTask[] = []
  return {
    tasks,
    schedule(task: () => void, delay: number) {
      const entry = { task, delay, canceled: false }
      tasks.push(entry)
      return entry
    },
    cancel(handle: unknown) {
      ;(handle as PendingTask).canceled = true
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

it('存储键和宽度常量保持兼容，宽度按边界夹紧', () => {
  expect(LOG_FILTER_STORAGE_KEY).toBe('scx.logFilter')
  expect(DEFAULT_LOG_FILTER_WIDTH).toBe(300)
  expect(MIN_LOG_FILTER_WIDTH).toBe(240)
  expect(MAX_LOG_FILTER_WIDTH).toBe(800)
  expect(clampLogFilterWidth(100)).toBe(240)
  expect(clampLogFilterWidth(240)).toBe(240)
  expect(clampLogFilterWidth(500)).toBe(500)
  expect(clampLogFilterWidth(800)).toBe(800)
  expect(clampLogFilterWidth(1000)).toBe(800)
})

it('损坏或未知结构的已存设置回退为空对象，有效字段保留并规范化', () => {
  expect(parseStoredLogFilter(null)).toEqual({})
  expect(parseStoredLogFilter(undefined)).toEqual({})
  expect(parseStoredLogFilter('')).toEqual({})
  expect(parseStoredLogFilter('{broken')).toEqual({})
  expect(parseStoredLogFilter('null')).toEqual({})
  expect(parseStoredLogFilter('[]')).toEqual({})
  expect(parseStoredLogFilter('"text"')).toEqual({})
  expect(parseStoredLogFilter('123')).toEqual({})
  expect(parseStoredLogFilter('{"pattern":"a|b","panelWidth":500,"extra":1}')).toEqual({
    pattern: 'a|b',
    panelWidth: 500
  })
  expect(parseStoredLogFilter('{"pattern":"","panelWidth":1000}')).toEqual({
    pattern: '',
    panelWidth: 800
  })
  expect(parseStoredLogFilter('{"pattern":"x","panelWidth":100}')).toEqual({
    pattern: 'x',
    panelWidth: 240
  })
  expect(parseStoredLogFilter('{"pattern":5,"panelWidth":"480"}')).toEqual({})
  expect(parseStoredLogFilter('{"panelWidth":0}')).toEqual({})
  expect(parseStoredLogFilter('{"panelWidth":-50}')).toEqual({ panelWidth: 240 })

  expect(normalizeLogFilterSettings({ pattern: '  keep  ' })).toEqual({ pattern: '  keep  ' })
  expect(normalizeLogFilterSettings({ panelWidth: Number.NaN })).toEqual({})
  expect(normalizeLogFilterSettings({ panelWidth: Number.POSITIVE_INFINITY })).toEqual({})
  expect(normalizeLogFilterSettings({ panelWidth: null })).toEqual({})
  expect(normalizeLogFilterSettings(null)).toEqual({})
})

it('加载完成前禁止保存，完成后应用加载结果并保存最新快照', async () => {
  const pending = deferred<{ pattern?: string; panelWidth?: number }>()
  const store = {
    getLogFilter: vi.fn(() => pending.promise),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  const onLoad = vi.fn()
  const onError = vi.fn()
  let settings = { pattern: '', panelWidth: 300 }
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => settings,
    onLoad,
    onError
  })
  const loading = persistence.load()
  await persistence.persist()
  expect(store.saveLogFilter).not.toHaveBeenCalled()

  pending.resolve({ pattern: 'err', panelWidth: 420 })
  await loading
  expect(onLoad).toHaveBeenCalledWith({ pattern: 'err', panelWidth: 420 })
  expect(onError).not.toHaveBeenCalled()

  settings = { pattern: 'warn', panelWidth: 500 }
  await persistence.persist()
  expect(store.saveLogFilter).toHaveBeenCalledWith({ pattern: 'warn', panelWidth: 500 })
})

it('卸载后丢弃迟到的加载结果与错误，不再调度保存', async () => {
  const pending = deferred<{ pattern?: string }>()
  const store = {
    getLogFilter: vi.fn(() => pending.promise),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  const onLoad = vi.fn()
  const onError = vi.fn()
  const scheduler = manualScheduler()
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => ({ pattern: 'x', panelWidth: 300 }),
    onLoad,
    onError,
    schedule: scheduler.schedule,
    cancel: scheduler.cancel
  })
  const loading = persistence.load()
  persistence.dispose()
  pending.resolve({ pattern: 'late' })
  await loading
  expect(onLoad).not.toHaveBeenCalled()
  expect(onError).not.toHaveBeenCalled()
  persistence.scheduleWidthSave()
  expect(scheduler.tasks).toHaveLength(0)
  await persistence.persist()
  expect(store.saveLogFilter).not.toHaveBeenCalled()

  const failing = deferred<{ pattern?: string }>()
  const store2 = {
    getLogFilter: vi.fn(() => failing.promise),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  const onLoad2 = vi.fn()
  const onError2 = vi.fn()
  const second = createLogFilterPersistence({
    store: store2,
    getSettings: () => ({}),
    onLoad: onLoad2,
    onError: onError2
  })
  const loading2 = second.load()
  second.dispose()
  failing.reject(new Error('late failure'))
  await loading2
  expect(onLoad2).not.toHaveBeenCalled()
  expect(onError2).not.toHaveBeenCalled()
})

it('加载失败记录错误但解锁保存，应用加载异常也走加载失败路径', async () => {
  const loadError = new Error('read failed')
  const store = {
    getLogFilter: vi.fn().mockRejectedValueOnce(loadError).mockResolvedValueOnce({}),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  const onLoad = vi.fn()
  const onError = vi.fn()
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => ({ pattern: 'after', panelWidth: 320 }),
    onLoad,
    onError
  })
  await persistence.load()
  expect(onError).toHaveBeenCalledWith('load', loadError)
  expect(onLoad).not.toHaveBeenCalled()
  await persistence.persist()
  expect(store.saveLogFilter).toHaveBeenCalledWith({ pattern: 'after', panelWidth: 320 })

  const applyError = new Error('apply failed')
  const store2 = {
    getLogFilter: vi.fn().mockResolvedValue({}),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  const onError2 = vi.fn()
  const second = createLogFilterPersistence({
    store: store2,
    getSettings: () => ({ pattern: 'ok', panelWidth: 300 }),
    onLoad: () => {
      throw applyError
    },
    onError: onError2
  })
  await second.load()
  expect(onError2).toHaveBeenCalledWith('load', applyError)
  await second.persist()
  expect(store2.saveLogFilter).toHaveBeenCalledTimes(1)
})

it('保存失败通过错误回调报告且不抛出，卸载后不再报告迟到错误', async () => {
  const saveError = new Error('disk full')
  const store = {
    getLogFilter: vi.fn().mockResolvedValue({}),
    saveLogFilter: vi.fn().mockRejectedValueOnce(saveError).mockResolvedValue(true)
  }
  const onError = vi.fn()
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => ({ pattern: 'p', panelWidth: 300 }),
    onLoad: vi.fn(),
    onError
  })
  await persistence.load()
  await expect(persistence.persist()).resolves.toBeUndefined()
  expect(onError).toHaveBeenCalledWith('save', saveError)
  await persistence.persist()
  expect(store.saveLogFilter).toHaveBeenCalledTimes(2)

  const savePending = deferred<void>()
  const store2 = {
    getLogFilter: vi.fn().mockResolvedValue({}),
    saveLogFilter: vi.fn(() => savePending.promise)
  }
  const onError2 = vi.fn()
  const second = createLogFilterPersistence({
    store: store2,
    getSettings: () => ({ pattern: 'q', panelWidth: 300 }),
    onLoad: vi.fn(),
    onError: onError2
  })
  await second.load()
  const saving = second.persist()
  expect(store2.saveLogFilter).toHaveBeenCalledTimes(1)
  second.dispose()
  savePending.reject(new Error('late write failure'))
  await saving
  expect(onError2).not.toHaveBeenCalled()
})

it('宽度保存按 300ms 防抖合并，重复调度取消前一个任务', async () => {
  const scheduler = manualScheduler()
  const store = {
    getLogFilter: vi.fn().mockResolvedValue({}),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  let settings = { pattern: 'a', panelWidth: 300 }
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => settings,
    onLoad: vi.fn(),
    onError: vi.fn(),
    schedule: scheduler.schedule,
    cancel: scheduler.cancel
  })
  await persistence.load()
  persistence.scheduleWidthSave()
  expect(scheduler.tasks).toHaveLength(1)
  expect(scheduler.tasks[0].delay).toBe(FILTER_WIDTH_SAVE_DELAY)
  expect(FILTER_WIDTH_SAVE_DELAY).toBe(300)

  settings = { pattern: 'a', panelWidth: 460 }
  persistence.scheduleWidthSave()
  expect(scheduler.tasks).toHaveLength(2)
  expect(scheduler.tasks[0].canceled).toBe(true)
  expect(scheduler.tasks[1].canceled).toBe(false)
  expect(store.saveLogFilter).not.toHaveBeenCalled()

  scheduler.tasks[1].task()
  expect(store.saveLogFilter).toHaveBeenCalledTimes(1)
  expect(store.saveLogFilter).toHaveBeenCalledWith({ pattern: 'a', panelWidth: 460 })

  settings = { pattern: 'a', panelWidth: 600 }
  persistence.scheduleWidthSave()
  expect(scheduler.tasks).toHaveLength(3)
  expect(scheduler.tasks[2].delay).toBe(300)
  expect(store.saveLogFilter).toHaveBeenCalledTimes(1)
})

it('卸载时取消待执行防抖并提交最新宽度，此后不再接受保存', async () => {
  const scheduler = manualScheduler()
  const store = {
    getLogFilter: vi.fn().mockResolvedValue({}),
    saveLogFilter: vi.fn().mockResolvedValue(true)
  }
  let settings = { pattern: 'a', panelWidth: 300 }
  const persistence = createLogFilterPersistence({
    store,
    getSettings: () => settings,
    onLoad: vi.fn(),
    onError: vi.fn(),
    schedule: scheduler.schedule,
    cancel: scheduler.cancel
  })
  await persistence.load()
  settings = { pattern: 'pending', panelWidth: 520 }
  persistence.scheduleWidthSave()
  const task = scheduler.tasks[0]
  persistence.dispose()
  expect(task.canceled).toBe(true)
  expect(store.saveLogFilter).toHaveBeenCalledTimes(1)
  expect(store.saveLogFilter).toHaveBeenCalledWith({ pattern: 'pending', panelWidth: 520 })

  task.task()
  await persistence.persist()
  persistence.scheduleWidthSave()
  persistence.dispose()
  expect(scheduler.tasks).toHaveLength(1)
  expect(store.saveLogFilter).toHaveBeenCalledTimes(1)
})
