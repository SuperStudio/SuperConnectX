import type { InjectionKey } from 'vue'

// 桌面宿主统一提供系统菜单。共享组件保持平台无关，未注入时沿用网页菜单。
type MenuItem = [string, string, boolean?, boolean?] | null
export const popupKey: InjectionKey<
  (items: MenuItem[], select: (key: string) => void, anchor: DOMRect) => void
> = Symbol('popupMenu')
