import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch
} from 'vue'
import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { paintFrame } from '../../../apps/superconnectx/src/renderer/src/features/terminal/TerminalCanvas'
import { decorateTerminal } from './terminalSyntax'
import { screenSelection } from './terminalSelection'
import { terminalTheme } from './terminalTheme'
import { nextFrameDelay, createResizeQueue } from './terminalActions'
import { sleep } from './wait'

// 终端画布、选区、视口网格和逐帧拉取。
// 状态所有权：canvas/keyboard ref、rx/tx/offset 与帧游标属于本模块；
// 日志模式切换、主题变化和语法高亮只触发重排/重绘，不改写会话或串口配置。
export function createTerminalViewport({
  props,
  invoke,
  report,
  runtime,
  session,
  font,
  serial,
  journal,
  mode,
  focusState,
  closeFind,
  handleFailure
}) {
  const canvas = ref(null)
  const keyboard = ref(null)
  const rx = ref(0)
  const tx = ref(0)
  const offset = ref(0)
  const metrics = { cols: 80, rows: 24, cell: 9, height: 20, padding: 12 }
  let seen = 0,
    timer,
    observer,
    pending = false,
    lastPainted,
    drag,
    lastSeq = 0,
    epoch = 0,
    fitFrame = 0

  const fontCss = (style) =>
    (style & 2 ? 'italic ' : '') +
    (style & 1 ? 'bold ' : '') +
    font.fontSize.value +
    'px ' +
    font.fontFamily.value

  // 每个面板只允许一个尺寸请求在途。等待期间只提交最后的尺寸，避免旧字号晚到覆盖新网格。
  const resizes = createResizeQueue(async (request) => {
    // 回归中延迟首个放大请求，模拟连续按键时旧尺寸晚于重置到达的情况。
    if (
      runtime.testing &&
      session.kind.value === 'loop' &&
      font.fontSize.value === 15
    )
      await sleep(20)
    if (request.id === session.id.value) await invoke('session_view', request)
  })
  async function view(action, delta = 0) {
    clearSelection()
    if (!session.id.value) return
    const request = { id: session.id.value, action, delta, cols: metrics.cols, rows: metrics.rows }
    if (action === 'resize') return resizes.schedule(request)
    await resizes.ready
    if (request.id === session.id.value) await invoke('session_view', request)
  }

  function fit(connecting = false) {
    const el = canvas.value
    if (!el?.clientWidth || !el.clientHeight || (!props.active && !connecting)) return
    // 日志用 DOM 显示，仅测字宽；不为隐藏画布分配整块高分屏显存。
    const scale = window.devicePixelRatio || 1
    const tiny = serial.logMode.value || (!connecting && !session.id.value && !rx.value)
    const width = tiny ? 1 : Math.round(el.clientWidth * scale)
    const pixels = tiny ? 1 : Math.round(el.clientHeight * scale)
    if (el.width !== width) el.width = width
    if (el.height !== pixels) el.height = pixels
    metrics.height = Math.ceil(font.fontSize.value * 1.4)
    const ctx = el.getContext('2d')
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.font = fontCss(0)
    metrics.cell = ctx.measureText('M').width
    // 与 Rust 网格的上限一致，超宽屏和小字号组合也不能使用两种列宽。
    metrics.cols = Math.min(
      512,
      Math.max(2, Math.floor((el.clientWidth - metrics.padding * 2) / metrics.cell))
    )
    metrics.rows = Math.min(
      256,
      Math.max(1, Math.floor((el.clientHeight - metrics.padding * 2) / metrics.height))
    )
    seen = 0
    // 断开后的画面没有后续帧。切回后台标签或调整分屏时，重绘保留内容和当前主题。
    if (!session.id.value && !connecting && lastPainted && !serial.logMode.value)
      renderFrame(lastPainted)
    return view('resize')
  }

  async function draw(wait = true) {
    const sessionId = session.id.value
    const token = epoch
    const layout = resizes.ready
    await layout
    if (sessionId !== session.id.value || token !== epoch || layout !== resizes.ready) return
    const frame = await invoke('session_frame', {
      id: sessionId,
      seen,
      wait,
      ...(serial.logMode.value ? { after: lastSeq } : {})
    })
    // 等待 Rust 帧时可能再次缩放，旧布局的帧不能覆盖刚刚调整的画布。
    if (
      sessionId !== session.id.value ||
      token !== epoch ||
      layout !== resizes.ready ||
      !frame ||
      !props.active
    )
      return
    seen = frame.revision
    mode.appCursor = frame.app_cursor
    mode.bracketed = frame.bracketed
    rx.value = frame.rx
    tx.value = frame.tx
    offset.value = frame.offset
    if (frame.error) {
      await handleFailure(sessionId, frame.error, !!frame.log_failed)
      return frame
    }
    if (frame.lines) {
      journal.journalView.value?.append(frame.lines, frame.oldest)
      lastSeq = frame.lines.at(-1)?.seq ?? lastSeq
      return frame
    }
    const rules = journal.syntaxRules.value
    if (rules?.length && !frame.alternate) {
      try {
        frame.decorated = await decorateTerminal(frame, rules, (lines) =>
          invoke('syntax_matches', { rules, lines })
        )
      } catch (e) {
        report(e)
      }
      if (
        sessionId !== session.id.value ||
        token !== epoch ||
        layout !== resizes.ready ||
        seen !== frame.revision ||
        rules !== journal.syntaxRules.value
      )
        return
    }
    lastPainted = frame
    // 只冻结正在拖动的画面。采集和计数继续，点击空白或滚动恢复最新帧。
    if (!drag) renderFrame(frame)
    return frame
  }

  function clearSelection() {
    if (!drag) return
    drag = null
    if (canvas.value && lastPainted && !serial.logMode.value) renderFrame(lastPainted)
  }
  // 复制、命中与着色使用这一帧自己的网格，断开后的保留画面也能正确拖选。
  function indexAt(e, [cols, rows]) {
    const rect = canvas.value.getBoundingClientRect()
    const { cell, height, padding } = metrics
    const x = Math.max(0, Math.min(cols - 1, Math.floor((e.clientX - rect.left - padding) / cell)))
    const y = Math.max(
      0,
      Math.min(rows - 1, Math.floor((e.clientY - rect.top - padding) / height))
    )
    return y * cols + x
  }
  function startSelection(e) {
    if (e.button !== 0) return
    clearSelection()
    focusState.restoringFromFind = true
    ;(keyboard.value ?? canvas.value)?.focus({ preventScroll: true })
    focusState.restoringFromFind = false
    if (!lastPainted) return
    if (e.isTrusted) canvas.value.setPointerCapture(e.pointerId)
    const start = indexAt(e, lastPainted.size)
    drag = { start, end: start, pointer: e.pointerId, frame: lastPainted }
  }
  function selectCells(e, done = false) {
    if (!drag || drag.pointer !== e.pointerId) return
    const pos = indexAt(e, drag.frame.size)
    if (pos === drag.end && !done) return
    drag.end = pos
    if (done) {
      if (pos === drag.start) return clearSelection()
      drag.pointer = null
      Object.assign(drag, screenSelection(drag.frame, ...drag.frame.size, drag.start, pos))
    }
    renderFrame(drag.frame)
  }
  function copyCells(e) {
    if (!drag?.value || !e.clipboardData) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', drag.value)
  }
  const stopTheme = watch(terminalTheme, () => {
    if (lastPainted && props.active && !serial.logMode.value)
      renderFrame(drag?.frame ?? lastPainted)
  })
  const stopSyntax = watch(
    journal.syntaxRules,
    () => {
      seen = 0
    },
    { deep: true }
  )
  function renderFrame(frame) {
    const [cols, rows] = frame.size
    const { colors } = terminalTheme.value
    const ctx = canvas.value.getContext('2d')
    const { cell, height, padding } = metrics
    paintFrame(ctx, frame.decorated ?? frame, colors, padding, cell, height, fontCss)
    // Rust 返回的是终端单元格的闭区间，按行裁剪，宽字符和软换行不按 JS 字符数估算。
    const shade = (first, last, color) => {
      ctx.fillStyle = color
      for (let y = 0; y < rows; y++) {
        const a = Math.max(0, first - y * cols)
        const b = Math.min(cols - 1, last - y * cols)
        if (b >= a)
          ctx.fillRect(padding + a * cell, padding + y * height, (b - a + 1) * cell, height)
      }
    }
    for (const hit of frame.hits || []) shade(...hit, 'rgba(211,149,47,.34)')
    if (frame.highlight) shade(...frame.highlight, 'rgba(255,202,54,.57)')
    if (drag) {
      for (const hit of drag.hits || []) shade(...hit, 'rgba(66,151,231,.27)')
      shade(Math.min(drag.start, drag.end), Math.max(drag.start, drag.end), 'rgba(66,151,231,.50)')
    }
    if (frame.x >= 0 && frame.y >= 0) {
      if (keyboard.value) {
        keyboard.value.style.left = padding + frame.x * cell + 'px'
        keyboard.value.style.top = padding + frame.y * height + 'px'
      }
      ctx.fillStyle = colors[256]
      ctx.fillRect(padding + frame.x * cell, padding + frame.y * height, 2, height)
    }
  }

  // 上一次请求返回后才安排下一帧。切到日志页后只保留 Rust 采集，不在后台绘制。
  async function poll() {
    clearTimeout(timer)
    if (
      pending ||
      runtime.testing ||
      session.busy.value ||
      !props.active ||
      !session.id.value ||
      session.failed.value
    )
      return
    pending = true
    const sessionId = session.id.value
    let changed
    try {
      changed = await draw()
    } catch (e) {
      if (!session.busy.value && session.id.value === sessionId) {
        await handleFailure(sessionId, String(e))
      }
    } finally {
      pending = false
      if (sessionId === session.id.value && props.active)
        timer = setTimeout(poll, nextFrameDelay(changed, serial.logMode.value))
      else if (session.id.value && props.active) poll()
    }
  }

  function resetView() {
    closeFind(false)
    lastSeq = 0
    epoch++
    drag = null
    lastPainted = null
    seen = 0
    journal.journalView.value?.reset()
  }
  async function clear() {
    try {
      const token = ++epoch
      const id = session.id.value
      if (id) await view('clear')
      // 清屏等待原生回执期间可能重连或重复清空，旧回执不能擦掉新画面或误报成功。
      if (id !== session.id.value || token !== epoch) return
      resetView()
      if (!id && canvas.value) canvas.value.width = canvas.value.height = 1
      void notify.cleared(session.address?.value ?? session.kind.value)
    } catch (e) {
      report(e)
    }
  }
  function resetCounters() {
    seen = 0
    rx.value = tx.value = offset.value = 0
  }
  function resetProtocolState() {
    rx.value = tx.value = offset.value = 0
    if (canvas.value) canvas.value.width = canvas.value.height = 1
  }
  function stopPolling() {
    clearTimeout(timer)
  }
  function invalidate() {
    epoch++
  }
  const selection = {
    all() {
      if (!lastPainted) return
      const [cols, rows] = lastPainted.size
      const end = cols * rows - 1
      drag = { start: 0, end, pointer: null, frame: lastPainted, ...screenSelection(lastPainted, cols, rows, 0, end) }
      renderFrame(lastPainted)
    },
    get drag() {
      return drag
    },
    get active() {
      return !!drag
    },
    get value() {
      return drag?.value ?? ''
    },
    clear: clearSelection
  }

  const stopLogMode = watch(serial.logMode, async () => {
    resetView()
    await nextTick()
    if (session.id.value) {
      await fit()?.catch(report)
      poll()
    }
  })
  const stopActive = watch(
    () => props.active,
    async (active) => {
      if (active) {
        await nextTick()
        if (!runtime.testing) {
          await fit()?.catch(report)
          poll()
        }
      } else {
        clearTimeout(timer)
        // 历史仍保留在 Rust，后台标签释放高分屏画布的像素缓冲。
        if (session.id.value && canvas.value) canvas.value.width = 1
      }
    }
  )
  const mount = () => {
    observer = new ResizeObserver(() => {
      if (!runtime.testing && !fitFrame)
        fitFrame = requestAnimationFrame(() => {
          fitFrame = 0
          fit()?.catch(report)
        })
    })
    observer.observe(canvas.value)
  }
  function dispose() {
    stopTheme()
    stopSyntax()
    stopLogMode()
    stopActive()
    observer?.disconnect()
    cancelAnimationFrame(fitFrame)
    clearTimeout(timer)
  }
  if (getCurrentInstance()) {
    onMounted(mount)
    onBeforeUnmount(dispose)
  }

  return {
    canvas,
    keyboard,
    rx,
    tx,
    offset,
    mode,
    metrics,
    selection,
    view,
    fit,
    draw,
    poll,
    resetView,
    clear,
    resetCounters,
    resetProtocolState,
    stopPolling,
    invalidate,
    clearSelection,
    startSelection,
    selectCells,
    copyCells,
    hasPainted: () => !!lastPainted,
    mount,
    dispose,
    get ready() {
      return resizes.ready
    }
  }
}
