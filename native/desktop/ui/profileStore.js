import { shallowRef } from 'vue'
const { invoke } = window.__TAURI__.core
// 配置只在 Rust 写入成功后发布给所有标签与侧栏，避免同一连接出现多个副本。
export const profiles = shallowRef([])
let requests = Promise.resolve()
export function changeProfiles(action, extra = {}) {
  const task = requests.then(async () => {
    const result = await invoke('profiles', { change: { action, ...extra } })
    profiles.value = result.items
    return result
  })
  requests = task.catch(() => {})
  return task
}
