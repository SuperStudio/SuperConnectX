import { runJournalReplay } from './replayJournal'

// 桌面隐藏窗口 smoke 回放的稳定入口；调用方继续从 './replay' 导入原来的全部检查函数。
export { replayMenus, checkMenuHover, clickMenu, chooseNativeItem } from './replayMenu'
export { checkTerminalKeys, checkTerminalTheme } from './replayTerminal'
export { checkButtons, checkActionStyles } from './replayButtons'
export { checkSyntax, checkSettingsStyles } from './replaySettings'
export {
  checkBaud,
  checkChoiceStyles,
  checkSelectLists,
  checkLiveSerial,
  checkPopupStyles,
  checkSerialDialog,
  checkSerialLayout
} from './replaySerial'
export { checkLegacyImport } from './replayLegacyImport'

// 桌面命令静态检查直接读取 replay.js，保留 journal_replay 的 invoke 调用字面量在本入口中。
export async function replayJournal(view, log, invoke) {
  return runJournalReplay(view, log, (data) => invoke('journal_replay', data))
}
