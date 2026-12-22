import type { LogFilterSettings, LogFilterStore } from './logFilterTypes'

export const FILTER_WIDTH_SAVE_DELAY = 300

export interface LogFilterPersistenceOptions {
  store: LogFilterStore
  getSettings: () => LogFilterSettings
  onLoad: (saved: LogFilterSettings) => void
  onError: (stage: 'load' | 'save', error: unknown) => void
  schedule?: (task: () => void, delay: number) => unknown
  cancel?: (handle: unknown) => void
}

export function createLogFilterPersistence(options: LogFilterPersistenceOptions) {
  const schedule =
    options.schedule ??
    ((task: () => void, delay: number) => setTimeout(task, delay) as unknown)
  const cancel =
    options.cancel ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let loaded = false
  let disposed = false
  let widthTimer: unknown = null

  async function load(): Promise<void> {
    try {
      const saved = await options.store.getLogFilter()
      // 面板已卸载时丢弃迟到的加载结果，避免改写已释放的组件状态。
      if (disposed) return
      options.onLoad(saved)
    } catch (error) {
      if (!disposed) options.onError('load', error)
    } finally {
      // 只有存活的组件才解锁保存；加载完成前用户拖动/输入不覆盖已存配置。
      if (!disposed) loaded = true
    }
  }

  async function persist(): Promise<void> {
    if (!loaded || disposed) return
    try {
      await options.store.saveLogFilter(options.getSettings())
    } catch (error) {
      if (!disposed) options.onError('save', error)
    }
  }

  function scheduleWidthSave(): void {
    if (disposed) return
    if (widthTimer !== null) cancel(widthTimer)
    widthTimer = schedule(() => {
      widthTimer = null
      void persist()
    }, FILTER_WIDTH_SAVE_DELAY)
  }

  function dispose(): void {
    if (disposed) return
    // 卸载时把尚未落盘的宽度防抖立即提交，避免拖完面板立即切页丢失设置。
    if (widthTimer !== null) {
      cancel(widthTimer)
      widthTimer = null
      void persist()
    }
    disposed = true
  }

  return { load, persist, scheduleWidthSave, dispose }
}
