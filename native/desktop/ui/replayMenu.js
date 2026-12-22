import { observeMenus } from './nativeMenu'
import { deadlineAfter, sleep, waitUntil } from './wait'

// 原生菜单回调由 replayMenus 注册，clickMenu / chooseNativeItem 共用同一待处理菜单。
// 新的菜单操作先清空旧回调，避免菜单切换或取消后触发上一条命令。
export function createMenuStore() {
  let menu
  return {
    set(next) {
      menu = next
    },
    clear() {
      menu = null
    },
    current() {
      return menu
    }
  }
}

const menuStore = createMenuStore()

export function menuLabel(key, expected = []) {
  return key || expected.join('/')
}

// 原生菜单项允许携带 null 占位；只读取带 id 的项，缺失项不能误判为已存在。
export function isMenuItemPresent(items, id) {
  return items.some((item) => item?.[0] === id)
}

// 原生菜单默认可用，只有显式传 enabled=false 才是禁用；缺失项单独区分，调用方统一报“不可用”。
export function menuItemState(items, key) {
  const action = items.find((item) => item?.[0] === key)
  if (!action) return 'missing'
  return action[2] === false ? 'disabled' : 'enabled'
}

export function replayMenus() {
  observeMenus((items, select) => {
    menuStore.set({ items, select })
  })
}

// 验证真实标题与浮层之间的过渡、换菜单、离开和中途折返，不替换计时器。
export async function checkMenuHover() {
  const file = document.querySelector('[data-menu="文件"]')
  const edit = document.querySelector('[data-menu="编辑"]')
  const panel = () => document.querySelector('.title-actions')
  const mouse = (target, type) => target.dispatchEvent(new MouseEvent(type))
  const wait = (ms) => sleep(ms)
  mouse(file, 'mouseenter')
  mouse(file, 'mouseleave')
  await wait(230)
  if (panel()) throw Error('掠过菜单后仍然弹出')
  mouse(file, 'mouseenter')
  await wait(230)
  if (!panel()?.querySelector('[data-action="create"]')) throw Error('悬停文件未展开')
  mouse(file, 'mouseleave')
  mouse(panel(), 'mouseenter')
  await wait(170)
  if (!panel()) throw Error('移入菜单时误关闭')
  mouse(panel(), 'mouseleave')
  mouse(edit, 'mouseenter')
  await Promise.resolve()
  if (!panel()?.querySelector('[data-action="showFind"]')) throw Error('切换菜单仍显示旧项')
  mouse(edit, 'mouseleave')
  await wait(170)
  if (panel()) throw Error('离开标题后未自动关闭')
}

export async function clickMenu(target, key, expected = [], type = 'click') {
  menuStore.clear()
  const label = menuLabel(key, expected)
  if (!target?.getClientRects().length) throw Error('菜单按钮不可见 ' + label)
  // 等待前一个对话框的遮罩退场，再按真实鼠标命中区域检查。
  const ready = deadlineAfter(1200)
  for (;;) {
    const rect = target.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    const hit = document.elementFromPoint(x, y)
    if (target.contains(hit)) break
    if (performance.now() > ready) {
      const reason = hit ? `被 ${hit.tagName}.${hit.className} 遮挡` : '未命中页面元素'
      throw Error(`菜单 ${label} ${reason}，坐标 (${x},${y})，视口 ${innerWidth}×${innerHeight}`)
    }
    await sleep(20)
  }
  if (type === 'click') target.click()
  else
    target.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true }))
  const deadline = deadlineAfter(3000)
  if (target.dataset.menu) {
    await waitUntil(() => document.querySelector('.title-actions'), deadline, {
      interval: 10,
      message: () => '顶部菜单未展开 ' + label + ' ' + target.getAttribute('aria-expanded')
    })
    const panel = document.querySelector('.title-actions')
    for (const name of expected)
      if (!panel.querySelector('[data-action="' + name + '"]')) throw Error('顶部菜单缺少 ' + name)
    if (key) {
      const option = panel.querySelector('[data-action="' + key + '"]')
      if (!option || option.disabled) throw Error('标题栏操作不可用 ' + key)
      option.click()
    } else {
      panel.dispatchEvent(new MouseEvent('mouseleave'))
      await waitUntil(() => !panel.isConnected, deadline, {
        interval: 15,
        message: '移出后菜单未关闭'
      })
    }
    await Promise.resolve()
    return
  }
  return chooseNativeItem(key, expected)
}

// 标题菜单还可以打开系统子菜单，等 Tauri 创建完成后再触发同一个回调。
export async function chooseNativeItem(key, expected = []) {
  const deadline = deadlineAfter(3000)
  const label = menuLabel(key, expected)
  await waitUntil(() => menuStore.current(), deadline, {
    interval: 10,
    message: '未创建系统菜单 ' + label
  })
  const menu = menuStore.current()
  for (const id of expected) {
    if (!isMenuItemPresent(menu.items, id)) throw Error('缺少菜单项 ' + id)
  }
  if (key) {
    if (menuItemState(menu.items, key) !== 'enabled') throw Error('菜单项不可用 ' + key)
    await menu.select(key)
  }
  menuStore.clear()
}
