/** 通用 JSON 值判断与深拷贝工具，不依赖 Vue 或宿主运行时。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// 设置和表单状态传入 IPC/本地存储前需要去掉响应式代理并隔离后续修改。
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
