import { workspaceState } from './workspaceState'

export const workspaceStorageKey = 'scx.workspace.v1'

// 工作区只保存离线布局和公开连接参数。只依赖标签、配置和布局，
// 不订阅帧、接收字节和用户输入；隐藏测试不读写真实存储。
export function buildWorkspaceSnapshot({
  tabs,
  panels,
  fixed,
  selected,
  previousTerminal,
  pinned,
  direction,
  ratio,
  tools
}) {
  const index = (key) => tabs.value.findIndex((t) => t.key === key)
  return workspaceState(
    {
      tabs: tabs.value.map((t) => ({
        fixed: fixed.value.has(t.id),
        ...(t.tool ? { tool: t.id } : { label: t.label, ...panels.get(t.key)?.snapshot() })
      })),
      selected: index(selected.value),
      previous: index(previousTerminal.value),
      pinned: index(pinned.value),
      direction: direction.value,
      ratio: ratio.value
    },
    tools
  )
}

export function saveWorkspaceLayout(storage, layout) {
  if (!layout) return true
  try {
    storage.setItem(workspaceStorageKey, JSON.stringify(layout))
    return true
  } catch {
    return false
  }
}

// 只从已经保存的同一主机配置取回 SSH 指纹，工作区永不存放认证信息。
export function resolveSshPin(endpoint, label, profiles) {
  const profile = profiles.find((p) => p.label === label)
  const known = profile?.endpoint
  return endpoint.kind === 'ssh' &&
    known?.kind === 'ssh' &&
    endpoint.host === known.host &&
    endpoint.port === known.port
    ? known.pin
    : ''
}

export async function applyWorkspaceLayout(
  layout,
  {
    tabs,
    add,
    fixed,
    previousTerminal,
    pinned,
    selected,
    direction,
    ratio,
    toolTab,
    profiles,
    panels,
    nextTick
  }
) {
  // 恢复期间如果用户抢先打开了标签，保留当前工作区。
  if (!layout || tabs.value.length) return
  for (const item of layout.tabs) {
    if (item.tool) {
      // 非活动工具页延迟挂载，避免在首屏初始化编辑器。
      tabs.value.push(toolTab(item.tool))
    } else {
      add()
      tabs.value.at(-1).label = item.label
    }
    if (item.fixed) fixed.value.add(tabs.value.at(-1).id)
  }
  const key = (index) => tabs.value[index]?.key ?? null
  previousTerminal.value = key(layout.previous)
  pinned.value = key(layout.pinned)
  selected.value = key(layout.selected) ?? 0
  direction.value = layout.direction
  ratio.value = layout.ratio
  await nextTick()
  for (const [index, item] of layout.tabs.entries()) {
    if (!item.endpoint) continue
    const pin = resolveSshPin(item.endpoint, item.label, profiles.value)
    panels.get(key(index))?.restoreOffline({ ...item, endpoint: { ...item.endpoint, pin } })
  }
}

export async function restoreWorkspace({
  invoke,
  restoreShortcuts,
  sidebar,
  tools,
  restoreLayout,
  storage,
  storageReady,
  message,
  mcp
}) {
  const legacy = await invoke('legacy_preferences').catch(() => ({}))
  restoreShortcuts(legacy.shortcuts)
  await sidebar.value.restore(legacy)
  try {
    const saved = JSON.parse(storage.getItem(workspaceStorageKey) || 'null')
    await restoreLayout(workspaceState(saved, tools))
  } catch {
    message.value = '无法读取工作区布局'
  }
  storageReady.value = true
  mcp.restore().catch((e) => {
    message.value = 'MCP 启动失败，' + String(e)
  })
}
