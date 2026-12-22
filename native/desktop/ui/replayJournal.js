export const JOURNAL_REPLAY_ROWS = 12000
export const JOURNAL_REPLAY_BATCH_SIZE = 80
const JOURNAL_REPLAY_TIME = '2026-12-12 08:00:00.000'

export function createJournalRows(count = JOURNAL_REPLAY_ROWS) {
  return Array.from({ length: count }, (_, i) => ({
    seq: i + 1,
    time: JOURNAL_REPLAY_TIME,
    tx: i % 16 === 0,
    text: '\x1b[32m设备🚀\x1b[0m 连接正常 input=0A 0B 0C 0D seq=' + (i + 1)
  }))
}

// 全选复制必须包含 10000 行屏外历史，且首尾标记未被截断。
export function journalCopyComplete(text) {
  return (
    text.split('\n').length === 10000 && text.includes('seq=2001\n') && text.endsWith('seq=12000')
  )
}

export function journalLastRowTextValid(text) {
  return typeof text === 'string' && text.includes('seq=12000')
}

// 淘汰窗口上移后必须保留 seq=2001，并移除上一窗口末尾的 seq=2000。
export function journalHistoryRangeValid(hasFirstKept, hasPreviousEvicted) {
  return Boolean(hasFirstKept) && !hasPreviousEvicted
}

// 固定数据回放只操作隐藏窗口内的真实日志组件。每批读取布局，避免只测到 JS 入队。
// report 负责调用宿主命令保存回放统计；命令字面量保留在 replay.js 入口供静态扫描。
export async function runJournalReplay(view, log, report) {
  const batchSize = JOURNAL_REPLAY_BATCH_SIZE
  const rows = createJournalRows(JOURNAL_REPLAY_ROWS)
  const start = performance.now()
  for (let i = 0; i < rows.length; i += batchSize) {
    view.append(rows.slice(i, i + batchSize))
    if (!log.scrollHeight) throw Error('日志视图无有效布局')
  }
  const millis = Math.round(performance.now() - start)
  const mounted = log.querySelectorAll('[data-seq]').length
  if (!journalLastRowTextValid(log.querySelector('[data-seq="12000"]')?.textContent))
    throw Error('回放末行丢失')
  await report({ rows: rows.length, batchSize, mounted, millis })
  // 用内存接收复制结果，验证全选包含屏外历史，同时不触碰系统剪贴板。
  log.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
  )
  let text = ''
  const copy = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(copy, 'clipboardData', {
    value: {
      setData: (_, value) => {
        text = value
      }
    }
  })
  log.dispatchEvent(copy)
  window.getSelection()?.removeAllRanges()
  if (!copy.defaultPrevented || !journalCopyComplete(text)) throw Error('全选复制遗漏日志历史')
  const [, count] = view.find('seq=4000', true, 0)
  if (count !== 1 || log.querySelector('[data-seq="4000"] mark')?.textContent !== 'seq=4000')
    throw Error('未能搜索和挂载屏外的历史行')
  view.find('', false, 0)
  view.top()
  // 先查保留的首行；首行缺失时不再访问旧末行，保持与原短路断言顺序一致。
  const hasFirstKept = log.querySelector('[data-seq="2001"]')
  if (
    !journalHistoryRangeValid(
      hasFirstKept,
      hasFirstKept ? log.querySelector('[data-seq="2000"]') : null
    )
  )
    throw Error('回放历史淘汰错误')
  view.bottom()
  view.reset()
}
