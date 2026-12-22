import { ref } from 'vue'

// 窗口可见性只影响资源监视器等前台组件；监听在挂载时接入、卸载时移除。
export function createDocumentVisibility(documentRef = document) {
  const visible = ref(!documentRef.hidden)
  const update = () => {
    visible.value = !documentRef.hidden
  }
  return {
    visible,
    start() {
      documentRef.addEventListener('visibilitychange', update)
    },
    stop() {
      documentRef.removeEventListener('visibilitychange', update)
    }
  }
}
