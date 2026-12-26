import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { shallowRef } from 'vue'

const book = shallowRef({ groups: [], commands: [] })
let tail = Promise.resolve()
let desktop = false
// 拷贝表格行，防止尚未保存的编辑直接进入终端发送选项。
export function changeBook(change) {
  const task = tail.then(async () => {
    book.value = await window.__TAURI__.core.invoke('command_book', { change })
    return book.value
  })
  tail = task.catch((e) => notify.error(String(e)))
  return task
}
export function restoreCommands() {
  desktop = true
  return changeBook({ action: 'list' })
}
export function optionsFor(kind) {
  const groups = new Map(
    book.value.groups.filter((g) => g.connectionType === kind).map((g) => [g.groupId, g.name])
  )
  return book.value.commands
    .filter((c) => groups.has(c.groupId) && c.command)
    .sort((a, b) => a.groupId - b.groupId || a.seqNum - b.seqNum)
    .map((c) => ({
      ...c,
      groupName: groups.get(c.groupId),
      label: groups.get(c.groupId) + ' / ' + (c.name || c.command.slice(0, 32))
    }))
}
export const commandStorage = {
  async getCommandGroups() {
    await tail
    return book.value.groups.map((g) => ({ ...g }))
  },
  async getPresetCommands() {
    await tail
    return book.value.commands.map((c) => ({ ...c }))
  },
  async replaceGroupCommands(groupId, expected, rows) {
    try {
      const saved = await changeBook({ action: 'replaceRows', groupId, expected, rows })
      return saved.commands
        .filter((row) => row.groupId === groupId)
        .sort((a, b) => a.seqNum - b.seqNum)
        .map((row) => ({ ...row }))
    } catch (error) {
      // 其他窗口或 CLI 可能已修改同一组。刷新发送侧快照，读取也失败时仍保留上次确认值。
      await changeBook({ action: 'list' }).catch(() => {})
      throw error
    }
  },
  addCommandGroup: (group) => changeBook({ action: 'addGroup', group }),
  updateCommandGroup: (group) => changeBook({ action: 'editGroup', group }),
  deleteCommandGroup: (id) => changeBook({ action: 'deleteGroup', id }),
  // Rust 在一次持锁事务中分配编号并追加记录，使用该次返回的行定位，避免取到后续并发新增项。
  addPresetCommand: async (command) =>
    (await changeBook({ action: 'add', command })).commands.at(-1),
  updatePresetCommand: (command) => changeBook({ action: 'edit', command }),
  deletePresetCommand: (id) => changeBook({ action: 'delete', id }),
  async getAppSettings() {
    return desktop ? JSON.parse(localStorage.getItem('scx.commandSelection') || '{}') : {}
  },
  async saveAppSettings(settings) {
    if (desktop) localStorage.setItem('scx.commandSelection', JSON.stringify(settings))
  }
}
