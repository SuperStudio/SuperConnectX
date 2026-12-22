import { ref } from 'vue'

// 日志视图状态归本模块所有。file/page/pages/active 只在查询成功后一起更新，
// busy 同时挡住打开与翻页并发，失败时清空当前页但保留错误提示。
export function createLogViewer({ invoke, nextTick }) {
  const file = ref(null)
  const input = ref('')
  const active = ref('')
  const page = ref(null)
  const pages = ref([])
  const busy = ref('')
  const error = ref('')
  const body = ref(null)
  const count = (value) => value.toLocaleString('zh-CN')

  async function open(demo) {
    if (busy.value) return
    busy.value = '正在建立索引…'
    error.value = ''
    try {
      const selected = await invoke('open_log', { demo })
      if (!selected) return
      file.value = selected
      page.value = null
      pages.value = []
      input.value = demo ? 'ERROR' : ''
    } catch (e) {
      error.value = String(e)
      return
    } finally {
      busy.value = ''
    }
    if (demo) await search()
  }

  async function search(direction = 0) {
    const query = direction ? active.value : input.value
    if (busy.value || !query || !file.value) return
    // 保存每一页第一条命中的行号，返回上一页时无需从头扫描。
    const history =
      direction === 0
        ? [1]
        : direction > 0
          ? [...pages.value, page.value.next]
          : pages.value.slice(0, -1)
    busy.value = '检索中…'
    error.value = ''
    try {
      const result = await invoke('search_log', { query, from: history.at(-1) })
      active.value = input.value = query
      pages.value = history
      page.value = result
      await nextTick()
      if (body.value) body.value.scrollTop = 0
    } catch (e) {
      error.value = String(e)
      page.value = null
    } finally {
      busy.value = ''
    }
  }

  return { file, input, active, page, pages, busy, error, body, count, open, search }
}
