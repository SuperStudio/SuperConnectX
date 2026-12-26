import { nativeMenu } from './nativeMenu'
import {
  buildTabMenuItems,
  buildTabMenuKeys,
  closeRangeTabs,
  groupFixedFirst,
  moveTabOrder,
  paneId
} from './workspaceTabs'

// 标签菜单操作归本控制器：右键菜单绑定命中的标签，等待选择期间焦点变化不能改变目标。
export function createTabMenuController({
  tabs,
  fixed,
  selected,
  pinned,
  terminals,
  panels,
  sidebar,
  message,
  translate,
  remove,
  splitToNewPanel,
  appearance,
  openMenu = nativeMenu
}) {
  function groupTabs() {
    groupFixedFirst(tabs.value, fixed.value)
  }
  function pin(tab) {
    if (!tab) return
    if (fixed.value.has(tab.id)) fixed.value.delete(tab.id)
    else fixed.value.add(tab.id)
    groupTabs()
  }
  function action(id) {
    const tab = tabs.value.find((t) => t.id === id)
    if (fixed.value.has(id)) pin(tab)
    else remove(tab)
  }
  function closeRange(tab, which) {
    // 先确定整批目标，避免关闭最后一页自动合并后误删另一栏。
    const peers = tabs.value.filter((t) => paneId(t) === paneId(tab))
    for (const t of closeRangeTabs(peers, fixed.value, tab, which)) remove(t)
  }
  function move(t, first) {
    if (!t) return
    tabs.value = moveTabOrder(tabs.value, t, first)
    groupTabs()
  }
  function menuAction(tab, key) {
    if (!tab) return
    if (key === 'close') remove(tab)
    else if (key === 'editRemark' && tab.comName)
      sidebar.value.editRemark({ port: { path: tab.comName } })
    else if (key === 'splitToNewPanel' && pinned.value === null && tabs.value.length > 1)
      splitToNewPanel(tab)
  }
  // 只处理明确处于目标状态的会话。串行执行，避免多个文件选择器同时弹出。
  async function toggleAll(connect, side) {
    // 全局快捷键不限定栏。右键只处理触发时在该栏、且轮到它时仍在该栏的终端。
    const targets = terminals.value.filter((tab) => !side || paneId(tab) === side)
    for (const tab of targets) {
      if (!tabs.value.includes(tab) || (side && paneId(tab) !== side)) continue
      if (!tab.busy && tab.locked !== connect) await panels.get(tab.key)?.toggle()
    }
  }
  function showMenu(event, clicked) {
    event.preventDefault()
    event.stopPropagation()
    const tab = tabs.value.find((t) => t.id === (clicked?.id || String(selected.value)))
    if (!tab) return
    const side = paneId(tab)
    const wasSplit = pinned.value !== null
    const hasLocked = terminals.value.some((t) => paneId(t) === side && t.locked)
    const all = hasLocked ? 'disconnectAll' : 'connectAll'
    const keys = buildTabMenuKeys(tab, {
      hasLocked,
      canSplit: !wasSplit && tabs.value.length > 1,
      isFixed: fixed.value.has(tab.id)
    })
    const items = buildTabMenuItems(keys, translate)
    if (appearance && !tab.tool) items.push(null, ['appearance', '重命名与颜色…', true])
    // 绑定右键命中的标签。等待菜单选择期间，焦点变化不能让关闭、移动作用到其他设备。
    openMenu(
      items,
      (key) => {
        if (
          !tabs.value.includes(tab) ||
          paneId(tab) !== side ||
          wasSplit !== (pinned.value !== null)
        )
          return
        if (key === 'appearance') return appearance(tab)
        if (key === all) return toggleAll(key === 'connectAll', side)
        if (key === 'pin' || key === 'unpin') return pin(tab)
        if (key === 'moveToFirst' || key === 'moveToLast') return move(tab, key === 'moveToFirst')
        if (key.startsWith('close') && key !== 'close')
          return closeRange(tab, key.slice(5).toLowerCase())
        menuAction(tab, key)
      },
      { left: event.clientX, bottom: event.clientY }
    ).catch((e) => (message.value = String(e)))
  }
  function reorder(from, to, position, toPinned) {
    if (from === to) return
    const i = tabs.value.findIndex((t) => t.id === from)
    if (i < 0 || !tabs.value.some((t) => t.id === to)) return
    const [moved] = tabs.value.splice(i, 1)
    const j = tabs.value.findIndex((t) => t.id === to)
    tabs.value.splice(j + (position === 'after' ? 1 : 0), 0, moved)
    if (toPinned) fixed.value.add(from)
    else fixed.value.delete(from)
    groupTabs()
  }
  return {
    showMenu,
    pin,
    action,
    closeRange,
    move,
    menuAction,
    toggleAll,
    groupTabs,
    reorder
  }
}
