import { computed, ref, shallowRef, type Ref } from 'vue'
import { createSerialQueue } from '../../../../shared/async'
import type { PresetCommand } from './commandEditorTypes'
import type { UseCommandRowsOptions } from './useCommandRows'

type Row = PresetCommand
type Change = { rows: Row[]; undo?: boolean; locate?: number; refresh?: boolean }
const snapshot = (rows: Row[]) => rows.map((row) => ({ ...row }))
const same = (left: Row[], right: Row[]) => JSON.stringify(left) === JSON.stringify(right)
const numbered = (rows: Row[]) => rows.map((row, i) => ({ ...row, seqNum: i + 1 }))

// 剪贴板与撤销栈只在当前协议编辑器内存中存在，避免命令内容被写进系统剪贴板或偏好文件。
export function useCommandChanges(
  options: UseCommandRowsOptions,
  commands: Ref<Row[]>,
  currentRow: Ref<Row | null>,
  scrollToCommand: (id: number) => Promise<void>
) {
  const { storage, selectedGroupId, emit, connectionType, getTableContainer } = options
  const saveStatus = ref<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const selectedIds = shallowRef(new Set<number>())
  const clipboard = shallowRef<Row[]>([])
  const history = shallowRef<Row[][]>([])
  const canUndo = computed(() => history.value.length > 0)
  let confirmed: Row[] = []
  let planned: Row[] = []
  let failed: Change | undefined
  const tableLocked = ref(false)
  let group: number | null = null
  // 切组只隔离回执，不取消已接受的操作。同组读取须等最后一次提交结束。
  const queue = createSerialQueue()
  const pending = new Map<number, Promise<void>>()
  let batch = { invalid: false }

  // 切组、重新导入或卸载 → 使旧回执失效，禁止旧撤销记录覆盖其他来源的改动。
  function reset(id: number | null, rows: Row[]) {
    if (group === id && same(confirmed, rows) && saveStatus.value !== 'saving') return
    group = id
    batch = { invalid: false }
    tableLocked.value = false
    confirmed = planned = snapshot(rows)
    history.value = []
    selectedIds.value = new Set()
    saveStatus.value = 'idle'
    failed = undefined
  }
  function display(rows: Row[]) {
    commands.value = snapshot(rows)
    currentRow.value = commands.value.find((row) => row.id === currentRow.value?.id) ?? null
    options.getTableRef()?.setCurrentRow(currentRow.value ?? undefined)
  }

  // 连续拖动在上一次预期结果上计算，每次整组写入都带上前置快照。
  // 成功 → 记录撤销点 → 最后一次才回显。失败 → 废弃后续依赖 → 恢复已确认值。
  function commit(change: Change) {
    const id = group
    if (!id || selectedGroupId.value !== id || !storage.replaceGroupCommands)
      return Promise.resolve()
    const rows = snapshot(change.rows)
    const expected = planned
    if (same(expected, rows)) return pending.get(id) ?? Promise.resolve()
    const ticket = batch
    const active = () => ticket === batch && selectedGroupId.value === id
    const replace = storage.replaceGroupCommands
    // 新编号、撤销及重试必须等返回值才能编辑，普通文本输入和连续拖动仍可排队。
    tableLocked.value = change.locate !== undefined || !!change.undo || !!change.refresh
    planned = rows
    saveStatus.value = 'saving'
    const persist = async () => {
      if (ticket.invalid) return
      let saved: Row[]
      try {
        saved = await replace(id, expected, rows)
      } catch {
        ticket.invalid = true
        if (!active()) return
        tableLocked.value = true
        const latest = await storage.getPresetCommands().catch(() => confirmed)
        if (!active()) return
        batch = { invalid: false }
        tableLocked.value = false
        const current = latest
          .filter((row) => row.groupId === id)
          .sort((a, b) => a.seqNum - b.seqNum)
        const conflict = !same(confirmed, current)
        // 快照冲突后不能把旧内容重试到新版本上。
        failed = conflict ? undefined : { ...change, rows: planned }
        if (conflict) history.value = []
        confirmed = planned = snapshot(current)
        display(current)
        saveStatus.value = conflict ? 'idle' : 'failed'
        return
      }
      if (!active()) return
      history.value = change.undo
        ? history.value.slice(1)
        : [confirmed, ...history.value.slice(0, 9)]
      confirmed = snapshot(saved)
      emit('presetCommandsChanged', connectionType(), getTableContainer())
      if (planned !== rows) return
      planned = confirmed
      tableLocked.value = false
      failed = undefined
      // 普通文本回执不重建表格，保留下一个输入框的光标和未提交的内容。
      if (!same(saved, rows) || change.undo || change.refresh) display(saved)
      saveStatus.value = 'saved'
      if (change.locate !== undefined && saved[change.locate])
        await scrollToCommand(saved[change.locate].id)
    }
    const task = queue.run(persist).finally(() => {
      if (pending.get(id) === task) pending.delete(id)
    })
    pending.set(id, task)
    return task
  }

  function replaceDisplayed(change: Change) {
    if (!group || group !== selectedGroupId.value) return Promise.resolve()
    display(change.rows)
    return commit(change)
  }
  function saveOrder(rows: Row[]) {
    return replaceDisplayed({ rows: numbered(rows) })
  }
  function selectRows(rows: Row[]) {
    selectedIds.value = new Set(rows.map((row) => row.id))
  }
  function copyRows() {
    clipboard.value = snapshot(commands.value.filter((row) => selectedIds.value.has(row.id)))
  }
  function insert(rows: Row[], at: number) {
    const groupId = group
    if (!groupId || at < 0 || !rows.length || saveStatus.value === 'saving')
      return Promise.resolve()
    const next = commands.value.slice()
    next.splice(at, 0, ...rows.map((row) => ({ ...row, id: 0, groupId })))
    // 多个新行在拿到独立编号之前不能作为相同的 row-key 渲染。
    return commit({ rows: numbered(next), locate: at })
  }
  function removeRows(ids: Set<number>) {
    return replaceDisplayed({ rows: commands.value.filter((row) => !ids.has(row.id)) })
  }
  function undoRows() {
    const previous = history.value[0]
    if (!previous || saveStatus.value === 'saving') return
    // 删除后编号可能已由其他组复用，恢复缺失行必须让存储层重新分配编号。
    const ids = new Set(confirmed.map((row) => row.id))
    const rows = previous.map((row) => (ids.has(row.id) ? row : { ...row, id: 0 }))
    return commit({ rows, undo: true })
  }
  function retrySave() {
    if (!failed || saveStatus.value !== 'failed') return
    return commit({ ...failed, refresh: true })
  }
  return {
    reset,
    saveStatus,
    selectedIds,
    canUndo,
    clipboard,
    selectRows,
    copyRows,
    tableLocked,
    pendingFor: (id: number) => pending.get(id),
    pasteRows: () => insert(clipboard.value, commands.value.length),
    insert,
    removeRows,
    undoRows,
    retrySave,
    saveOrder,
    saveChanges: () => commit({ rows: commands.value })
  }
}
