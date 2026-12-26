// 选择弹层按实际可见空间展开，避免 macOS 的超长菜单跨出应用窗口。
export function choiceBounds(rect, width, height, count, search, preferred = 260) {
  const margin = 8
  const gap = 4
  const up = Math.max(0, rect.top - gap - margin)
  const down = Math.max(0, height - rect.bottom - gap - margin)
  const needed = Math.min(8, count) * 28 + (search ? 42 : 0) + 10
  const above = down < needed && up > down
  const maxHeight = Math.min(needed, above ? up : down)
  const popupWidth = Math.min(Math.max(preferred, rect.width), width - margin * 2)
  const left = Math.max(margin, Math.min(rect.left, width - popupWidth - margin))
  return {
    above,
    maxHeight,
    width: popupWidth,
    left,
    top: above ? rect.top - gap : rect.bottom + gap
  }
}

export function installChoicePopup(doc = document) {
  function trigger(event) {
    const field = event.target
    if (
      !(field instanceof HTMLSelectElement) ||
      field.multiple ||
      field.size > 1 ||
      field.matches(':disabled')
    )
      return
    if (
      event.type === 'mousedown'
        ? event.button !== 0
        : !['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(event.key)
    )
      return
    const choices = Array.from(field.options)
    const rect = field.getBoundingClientRect()
    // 系统菜单可能跟随系统深浅色，底栏长短列表必须共用应用主题弹层。
    // 高级设置会挂到 body，需显式覆盖它和共用串口参数的连接对话框。
    if (
      !field.closest(
        '.bottom-controls, .serial-advanced, .connection-dialog, .baud-picker, .notification-settings, .commands'
      ) &&
      choices.length <= 8 &&
      Math.max(rect.top, innerHeight - rect.bottom) > choices.length * 28 + 22 &&
      choices.every((o) => o.text.length <= 25)
    )
      return
    event.preventDefault()
    event.stopPropagation()
    openPopup(field, choices, doc)
  }
  doc.addEventListener('mousedown', trigger, true)
  doc.addEventListener('keydown', trigger, true)
}

// 底栏操作菜单与下拉框共用定位、焦点和关闭逻辑，页面上同时只允许一层。
// 分隔符附在下一项上，不占用键盘导航索引。
export function showChoiceMenu(anchor, items, select) {
  const choices = []
  let divider = false
  for (const item of items) {
    if (!item) {
      divider = true
      continue
    }
    const [key, text, enabled = true, selected] = item
    choices.push({ key, text, disabled: !enabled, selected, divider })
    divider = false
  }
  openPopup(anchor, choices, anchor.ownerDocument, select)
}

let close
function openPopup(field, choices, doc, select) {
  close?.(false)
  const trigger = field.querySelector('[role="switch"]') || field
  const controller = new AbortController()
  const listen = (el, type, fn, capture = false) =>
    el.addEventListener(type, fn, { capture, signal: controller.signal })
  const popup = doc.createElement('div')
  popup.className = 'scx-choice'
  popup.setAttribute('popover', 'manual')
  const search = !select && choices.length > 8
  const filter = doc.createElement('input')
  filter.type = 'search'
  filter.placeholder = '搜索' + (field.getAttribute('aria-label') || '选项')
  filter.setAttribute('aria-label', filter.placeholder)
  const list = doc.createElement('div')
  list.setAttribute('role', select ? 'menu' : 'listbox')
  if (select) list.setAttribute('aria-label', field.getAttribute('aria-label') || field.title)
  list.tabIndex = -1
  if (search) popup.append(filter)
  popup.append(list)
  // 保留对话框的焦点边界，popover 顶层绘制不会被底栏 overflow 截断。
  const parent = field.closest('.el-dialog') || doc.body
  parent.append(popup)
  if (popup.showPopover) popup.showPopover()
  else popup.removeAttribute('popover')
  field.setAttribute('aria-expanded', 'true')
  let cursor,
    rows = []
  function dismiss(restore = true) {
    if (controller.signal.aborted) return
    controller.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    popup.remove()
    field.removeAttribute('aria-expanded')
    close = null
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true })
  }
  close = dismiss
  function layout() {
    const r = field.getBoundingClientRect()
    if (
      !field.isConnected ||
      !r.width ||
      field.matches(':disabled') ||
      r.bottom < 0 ||
      r.top > innerHeight
    )
      return dismiss(false)
    const b = choiceBounds(
      r,
      innerWidth,
      innerHeight,
      Math.max(rows.length, 1),
      search,
      search ? 245 : 190
    )
    popup.dataset.side = b.above ? 'top' : 'bottom'
    Object.assign(popup.style, {
      left: b.left + 'px',
      top: b.top + 'px',
      maxHeight: b.maxHeight + 'px',
      width: b.width + 'px',
      transform: b.above ? 'translateY(-100%)' : 'none'
    })
  }
  function focusRow(index) {
    rows[cursor]?.classList.remove('pointed')
    cursor = index
    const row = rows[cursor]
    if (!row) return
    row.classList.add('pointed')
    if (select) row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  }
  function choose(i) {
    const option = rows[i]?.option
    if (!option || option.disabled || controller.signal.aborted) return
    if (!field.isConnected || !field.getClientRects().length || field.matches(':disabled'))
      return dismiss(false)
    if (select) {
      dismiss()
      return select(option.key)
    }
    if (!field.contains(option)) return
    dismiss()
    if (field.selectedIndex === option.index) return
    field.selectedIndex = option.index
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  function render() {
    const needle = filter.value.trim().toLowerCase()
    list.replaceChildren()
    rows = []
    for (const option of choices) {
      if (option.hidden || !option.text.toLowerCase().includes(needle)) continue
      const row = doc.createElement('div')
      row.option = option
      if (select) {
        const radio = option.selected !== undefined
        row.setAttribute('role', radio ? 'menuitemradio' : 'menuitem')
        if (radio) row.setAttribute('aria-checked', String(option.selected))
        if (option.divider) row.classList.add('menu-divider')
        row.tabIndex = -1
      } else {
        row.setAttribute('role', 'option')
        row.setAttribute('aria-selected', String(option.selected))
      }
      row.setAttribute('aria-disabled', String(option.disabled))
      row.textContent = option.text
      row.title = option.text
      const index = rows.push(row) - 1
      row.onmousedown = (e) => e.preventDefault()
      row.onclick = () => choose(index)
      row.onmousemove = () => {
        if (!option.disabled && cursor !== index) focusRow(index)
      }
      list.append(row)
    }
    if (!rows.length) list.textContent = '没有匹配项'
    layout()
    const selected = rows.findIndex((row) => row.option.selected && !row.option.disabled)
    focusRow(selected < 0 ? rows.findIndex((row) => !row.option.disabled) : selected)
  }
  let frame = 0
  const observer = new ResizeObserver(() => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        layout()
      })
  })
  observer.observe(field)
  listen(filter, 'input', render)
  listen(
    doc,
    'mousedown',
    (e) => {
      if (!popup.contains(e.target)) dismiss(false)
    },
    true
  )
  listen(
    doc,
    'focusin',
    (e) => {
      if (!popup.contains(e.target) && e.target !== field) dismiss(false)
    },
    true
  )
  listen(
    doc,
    'keydown',
    (e) => {
      if (e.isComposing) return
      if (e.key === 'Tab') {
        dismiss()
        return
      }
      const activate = e.key === 'Enter' || (select && e.key === ' ')
      if (!activate && !['ArrowDown', 'ArrowUp', 'Escape'].includes(e.key)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') return dismiss()
      if (activate) return choose(cursor)
      const step = e.key === 'ArrowDown' ? 1 : -1
      for (let i = cursor + step; i >= 0 && i < rows.length; i += step) {
        if (!rows[i].option.disabled) {
          focusRow(i)
          break
        }
      }
    },
    true
  )
  listen(
    doc,
    'scroll',
    (e) => {
      if (!popup.contains(e.target)) layout()
    },
    true
  )
  listen(window, 'resize', layout)
  listen(window, 'blur', () => dismiss(false))
  render()
  if (!select || !rows[cursor]) (search ? filter : list).focus({ preventScroll: true })
}
