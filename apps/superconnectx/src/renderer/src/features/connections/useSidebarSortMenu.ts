/**
 * 连接列表排序菜单：popup 注入优先、网页兜底定位、切换排序字段和方向，以及点击外部收起。
 * 响应式菜单状态与 document 监听都属于本模块；宿主组件只负责转发排序 props/emits。
 */
import { computed, getCurrentInstance, onMounted, onUnmounted, ref, type Ref } from 'vue'
import type { ConnectionSortBy, ConnectionSortDir } from './connectionSidebarModel'

export type SortMenuPopupLauncher = (
  items: Array<[string, string, boolean?, boolean?] | null>,
  select: (key: string) => void,
  anchor: DOMRect
) => void

export interface SortSelectionUpdate {
  fieldChanged: boolean
  dirChanged: boolean
  sortBy: ConnectionSortBy
  sortDir: ConnectionSortDir
}

export interface SortMenuDocument {
  addEventListener(type: 'click', listener: (event: MouseEvent) => void): void
  removeEventListener(type: 'click', listener: (event: MouseEvent) => void): void
}

export interface SortMenuDismissBinding {
  menuVisible: Ref<boolean>
  controlRef: Ref<HTMLElement | null>
}

/** 菜单在视口内定位：右侧溢出时左移，但不越过左边距。 */
export function resolveSortMenuPosition(
  rect: Pick<DOMRect, 'left' | 'bottom'>,
  viewportWidth: number,
  menuWidth = 180,
  margin = 4
): { x: number; y: number } {
  let x = rect.left
  const y = rect.bottom + margin
  if (x + menuWidth > viewportWidth - margin) x = viewportWidth - menuWidth - margin
  return { x: Math.max(margin, x), y }
}

/** 选同一排序字段只翻转方向；选新字段只更新字段，方向保持不变。 */
export function resolveSortSelection(
  currentBy: ConnectionSortBy,
  currentDir: ConnectionSortDir,
  selectedBy: ConnectionSortBy
): SortSelectionUpdate {
  if (currentBy === selectedBy) {
    return {
      fieldChanged: false,
      dirChanged: true,
      sortBy: currentBy,
      sortDir: currentDir === 'asc' ? 'desc' : 'asc'
    }
  }
  return {
    fieldChanged: true,
    dirChanged: false,
    sortBy: selectedBy,
    sortDir: currentDir
  }
}

/** Teleport 到 body 的菜单内部点击不触发收起；控制按钮子树内点击也保持打开。 */
export function shouldCloseSortMenuForClick(input: {
  menuVisible: boolean
  target: unknown
  control: { contains(node: Node): boolean } | null | undefined
  menuSelector?: string
}): boolean {
  if (!input.menuVisible) return false
  const target = input.target
  const closest =
    target && typeof (target as { closest?: unknown }).closest === 'function'
      ? (target as { closest(selector: string): unknown }).closest
      : undefined
  if (closest?.call(target, input.menuSelector ?? '.sort-dropdown')) return false
  if (!input.control) return false
  return !input.control.contains(target as Node)
}

/** 注册点击外部收起监听，返回可重复安全调用的清理函数。 */
export function bindSortMenuDismiss(
  documentLike: SortMenuDocument,
  binding: SortMenuDismissBinding
): () => void {
  const listener = (event: MouseEvent): void => {
    // 隐藏 WebView 不调度动画帧时也不影响这里；收起只依赖同步 click 事件。
    if (
      shouldCloseSortMenuForClick({
        menuVisible: binding.menuVisible.value,
        target: event.target,
        control: binding.controlRef.value
      })
    ) {
      binding.menuVisible.value = false
    }
  }
  documentLike.addEventListener('click', listener)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    documentLike.removeEventListener('click', listener)
  }
}

export interface UseSidebarSortMenuOptions {
  sortBy: () => ConnectionSortBy
  sortDir: () => ConnectionSortDir
  t: (key: string) => string
  popup: SortMenuPopupLauncher | null
  controlRef: Ref<HTMLElement | null>
  updateSortBy: (value: ConnectionSortBy) => void
  updateSortDir: (value: ConnectionSortDir) => void
}

export function useSidebarSortMenu(options: UseSidebarSortMenuOptions) {
  const sortMenuVisible = ref(false)
  const sortControlRef = options.controlRef
  const sortMenuPos = ref({ x: 0, y: 0 })
  const sortOptions = computed<{ value: ConnectionSortBy; label: string }[]>(() => [
    { value: 'name', label: options.t('sidebar.sortByName') },
    { value: 'addOrder', label: options.t('sidebar.sortByAddOrder') }
  ])

  const setSortField = (by: ConnectionSortBy): void => {
    const next = resolveSortSelection(options.sortBy(), options.sortDir(), by)
    if (next.fieldChanged) options.updateSortBy(next.sortBy)
    if (next.dirChanged) options.updateSortDir(next.sortDir)
    sortMenuVisible.value = false
  }

  const toggleSortMenu = (): void => {
    const control = sortControlRef.value
    if (options.popup && control) {
      const arrow = options.sortDir() === 'asc' ? ' ↑' : ' ↓'
      const items: Array<[string, string, boolean?, boolean?] | null> = sortOptions.value.map(
        opt => [opt.value, opt.label + (opt.value === options.sortBy() ? arrow : '')]
      )
      options.popup(
        items,
        key => {
          if (key === 'name' || key === 'addOrder') setSortField(key)
        },
        control.getBoundingClientRect()
      )
      return
    }
    if (!sortMenuVisible.value && control) {
      sortMenuPos.value = resolveSortMenuPosition(
        control.getBoundingClientRect(),
        window.innerWidth
      )
    }
    sortMenuVisible.value = !sortMenuVisible.value
  }

  let disposeDismiss: (() => void) | undefined
  // 仅在组件 setup 内注册生命周期；单测在组件外调用时不会污染 document。
  if (getCurrentInstance()) {
    onMounted(() => {
      disposeDismiss = bindSortMenuDismiss(document, { menuVisible: sortMenuVisible, controlRef: sortControlRef })
    })
    onUnmounted(() => {
      disposeDismiss?.()
      disposeDismiss = undefined
    })
  }

  return {
    sortMenuVisible,
    sortMenuPos,
    sortOptions,
    toggleSortMenu,
    setSortField
  }
}
