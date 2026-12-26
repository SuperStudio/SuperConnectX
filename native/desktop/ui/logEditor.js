import { getMonacoTheme } from '@renderer/utils/MonacoTheme'
import { notify } from '@renderer/notifications'
import { preferences, syntaxMatches } from './settings'
import { ansiColor } from './terminalTheme'
import { ansiRowParts, editorLine } from './serialLogRows'
import { wheelFollowTarget } from './serialLogViewport'

let nextId = 0

export function createLogEditor(monaco, host, props, lines, display, emit, mark) {
  const { Range } = monaco
  const line = (row) => editorLine(display(row))
  const settings = () => ({
    fontSize: props.fontSize,
    fontFamily: props.fontFamily,
    lineNumbers: props.numbered ? (n) => String((lines.value[0]?.seq ?? 1) + n - 1) : 'off',
    wordWrap: props.wrap ? 'on' : 'off'
  })
  const instance = monaco.createTextEditor(host, {
    ...settings(),
    value: '',
    language: 'plaintext',
    theme: getMonacoTheme(),
    readOnly: true,
    domReadOnly: true,
    ariaLabel: '串口日志',
    scrollBeyondLastLine: false,
    minimap: { enabled: false },
    folding: false,
    renderLineHighlight: 'none',
    // 纯文本没有语言服务。避免光标语义查询在快速关闭页签时留下被取消的延迟任务。
    occurrencesHighlight: 'off',
    selectionHighlight: true,
    links: false,
    stickyScroll: { enabled: false },
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
    find: { seedSearchStringFromSelection: 'selection', addExtraSpaceOnTop: false },
    padding: { top: 8, bottom: 8 },
    smoothScrolling: false,
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 }
  })
  const model = instance.getModel()
  const theme = new MutationObserver(() => monaco.editor.setTheme(getMonacoTheme()))
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const id = ++nextId
  const styles = document.createElement('style')
  document.head.append(styles)
  const decorations = instance.createDecorationsCollection()
  const located = instance.createDecorationsCollection()
  let frame = 0,
    revision = 0,
    disposed = false,
    running = false,
    dirty = false
  // 用户规则和设备颜色一律通过 CSSOM 单独赋值，不能把原始文本拼入样式表。
  function styleClass(classes, style) {
    const key = JSON.stringify(style)
    if (classes.has(key)) return classes.get(key)
    const name = 'scx-log-' + id + '-' + classes.size
    const sheet = styles.sheet
    const index = sheet.insertRule(
      '.monaco-editor .view-lines .' + name + '{}',
      sheet.cssRules.length
    )
    const css = sheet.cssRules[index].style
    for (const [prop, value] of Object.entries(style))
      if (value) css.setProperty(prop, value, 'important')
    classes.set(key, name)
    return name
  }
  function schedule() {
    dirty = true
    if (running || frame || disposed) return
    // 后台 WebView 会暂停动画帧，定时合并后仍可处理挂载、规则切换和回放。
    frame = setTimeout(paint, 16)
  }
  async function paint() {
    frame = 0
    if (disposed || !host.clientHeight) return
    dirty = false
    running = true
    const version = revision
    const visible = instance.getVisibleRanges()
    const start = Math.max(1, (visible[0]?.startLineNumber ?? 1) - 12)
    const rows = lines.value.slice(start - 1, (visible.at(-1)?.endLineNumber ?? start) + 12)
    const text = rows.map(line)
    const rules = props.rules
    try {
      const hits = rules?.length && rows.length ? await syntaxMatches(rules, text) : []
      // 异步匹配期间若切换规则、淘汰行或滚动，丢弃旧批次并合并调度最新视口。
      if (
        disposed ||
        version !== revision ||
        rows[0] !== lines.value[start - 1] ||
        rules !== props.rules
      )
        return
      styles.replaceChildren(document.createTextNode(' '))
      const classes = new Map(),
        marks = []
      function mark(i, a, b, name) {
        if (b > a)
          marks.push({
            range: new Range(start + i, a + 1, start + i, b + 1),
            options: { inlineClassName: name }
          })
      }
      rows.forEach((row, i) => {
        if (row.edited != null) return
        if (row.tx) mark(i, 0, text[i].length, 'journal-sent')
        if (props.timestamp) mark(i, 0, row.time.length + 3, 'journal-time')
        if (!row.text.includes('\x1b')) return
        const parts = ansiRowParts(row.text)
        let pos = text[i].length - parts.reduce((len, p) => len + p.text.length, 0)
        for (const { style: s, text: part } of parts) {
          if (s)
            mark(
              i,
              pos,
              pos + part.length,
              styleClass(classes, {
                color: ansiColor(s.fg),
                'background-color': ansiColor(s.bg),
                'font-weight': s.bold && 'bold',
                'font-style': s.italic && 'italic',
                'text-decoration': s.underline && 'underline'
              })
            )
          pos += part.length
        }
      })
      const ends = new Map()
      for (const [i, idx, a, b] of hits.sort((a, b) => a[2] - b[2] || a[1] - b[1])) {
        const r = rules[idx]
        const from = Math.max(ends.get(i) ?? 0, a)
        if (b <= from) continue
        ends.set(i, b)
        mark(
          i,
          from,
          b,
          'log-rule ' +
            styleClass(classes, {
              color: r.foreground,
              'background-color': r.background,
              'font-weight': r.bold && 'bold',
              'font-style': r.italic && 'italic',
              'text-decoration': r.underline && 'underline'
            })
        )
      }
      decorations.set(marks)
    } catch (error) {
      if (!disposed && revision === version) notify.error(String(error))
    } finally {
      running = false
      if (dirty) schedule()
    }
  }
  const bottom = () => instance.setScrollTop(instance.getScrollHeight())
  const top = () => instance.setScrollTop(0)
  function refresh() {
    revision++
    instance.layout()
    model.setValue(lines.value.map(line).join('\n'))
    if (props.follow) bottom()
    schedule()
  }
  function reset() {
    revision++
    located.clear()
    decorations.clear()
    model.setValue('')
  }
  function append(batch, remove) {
    // 仅淘汰旧前缀并追加新尾部。普通收包不重建模型，保留编辑器查找、选区和滚动锚点。
    const total = model.getLineCount()
    if (!model.getValueLength() || remove >= total) return refresh()
    const edits = []
    if (remove) edits.push({ range: new Range(1, 1, remove + 1, 1), text: '' })
    const last = model.getLineMaxColumn(total)
    edits.push({
      range: new Range(total, last, total, last),
      text: '\n' + batch.map(line).join('\n')
    })
    model.applyEdits(edits)
    if (props.follow) bottom()
    schedule()
  }
  function locate(seq) {
    const n = seq - lines.value[0]?.seq + 1
    if (!Number.isInteger(n) || n < 1 || n > lines.value.length) return
    emit('follow', false)
    instance.setPosition({ lineNumber: n, column: 1 })
    instance.revealLineInCenter(n)
    located.set([
      { range: new Range(n, 1, n, 1), options: { isWholeLine: true, className: 'journal-hit' } }
    ])
  }
  instance.onDidScrollChange((e) => {
    if (e.scrollTopChanged) schedule()
  })
  instance.onDidLayoutChange(schedule)
  // 只有点击输出正文才按偏好恢复跟随。查找框、滚动条和过滤定位不能把视口带回末行。
  instance.addAction({
    id: 'scx.convert', label: '转换所选数据…', contextMenuGroupId: '9_cutcopypaste',
    run() {
      const value = instance.getModel().getValueInRange(instance.getSelection())
      if (value) emit('convert', value.slice(0, 49152))
    }
  })
  instance.onMouseDown(({ target, event }) => {
    const type = monaco.editor.MouseTargetType
    if (target.type === type.GUTTER_LINE_NUMBERS && event.browserEvent.detail === 2) {
      mark(lines.value[target.position.lineNumber - 1]?.seq)
      return
    }
    if (
      preferences.value.autoScrollOnFocus &&
      (target.type === type.CONTENT_TEXT || target.type === type.CONTENT_EMPTY)
    )
      emit('follow', true)
  })
  instance.onMouseWheel((e) => {
    const target = wheelFollowTarget({
      deltaY: e.browserEvent?.deltaY ?? e.deltaY,
      autoScrollOnWheel: preferences.value.autoScrollOnWheel,
      scrollHeight: instance.getScrollHeight(),
      scrollTop: instance.getScrollTop(),
      clientHeight: host.clientHeight
    })
    if (target !== null) emit('follow', target)
  })
  instance.onDidChangeCursorSelection((e) => {
    if (e.source === 'find' || (e.source === 'mouse' && !e.selection.isEmpty()))
      emit('follow', false)
  })
  return {
    instance,
    repaint: schedule,
    append,
    refresh,
    reset,
    bottom,
    top,
    locate,
    options() {
      instance.updateOptions(settings())
      if (props.follow) bottom()
      schedule()
    },
    showFind() {
      emit('follow', false)
      instance.focus()
      instance.trigger('keyboard', 'actions.find', null)
      return true
    },
    dispose() {
      disposed = true
      theme.disconnect()
      clearTimeout(frame)
      styles.remove()
      instance.dispose()
    }
  }
}
