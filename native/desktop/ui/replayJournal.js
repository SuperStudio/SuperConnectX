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
  const editor = view.getEditor()
  const model = editor.getModel()
  const start = performance.now()
  for (let i = 0; i < rows.length; i += batchSize) {
    view.append(rows.slice(i, i + batchSize))
    editor.render(true)
    if (!log.scrollHeight) throw Error('日志视图无有效布局')
  }
  const millis = Math.round(performance.now() - start)
  const mounted = log.querySelectorAll('.view-line').length
  if (
    !journalLastRowTextValid(model.getLineContent(model.getLineCount())) ||
    !editor.getVisibleRanges().some((r) => r.endLineNumber === 10000)
  )
    throw Error('回放末行丢失')
  await report({ rows: rows.length, batchSize, mounted, millis })
  // 使用真实模型的全选范围，避免写入系统剪贴板。
  editor.focus()
  editor.trigger('keyboard', 'editor.action.selectAll', null)
  if (!journalCopyComplete(model.getValueInRange(editor.getSelection())))
    throw Error('全选遗漏日志历史')
  const matches = model.findMatches('seq=4000', false, false, true, null, false)
  if (matches.length !== 1) throw Error('未能搜索屏外历史')
  editor.revealRangeInCenter(matches[0].range)
  editor.render(true)
  if (!editor.getVisibleRanges().some((r) => r.containsRange(matches[0].range)))
    throw Error('未能挂载屏外历史')
  const screen = log.closest('.screen')
  const scroll = screen.querySelector('.scroll-wrapper')
  const bounds = log.getBoundingClientRect()
  const arrows = scroll.getBoundingClientRect()
  if (arrows.right > bounds.right || arrows.bottom > bounds.bottom || !arrows.width)
    throw Error('浮动滚动按钮超出日志输出区')
  scroll.querySelector('.up-btn').click()
  editor.render(true)
  if (
    editor.getScrollTop() !== 0 ||
    !journalHistoryRangeValid(
      model.getLineContent(1).includes('seq=2001'),
      model.getValue().includes('seq=2000\n')
    )
  )
    throw Error('回放历史淘汰或浮动置顶错误')
  scroll.querySelector('.down-btn').click()
  editor.render(true)
  if (!editor.getVisibleRanges().some((r) => r.endLineNumber === 10000))
    throw Error('浮动按钮未返回日志末行')
  view.reset()
}
