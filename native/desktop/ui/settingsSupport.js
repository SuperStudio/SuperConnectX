// 设置导航、搜索和迁移审查共用一份开放清单。未接入的开关不显示。
const basic = new Set([
  'basic',
  'basic.minimizeToTray',
  'basic.preventSleep',
  'log.logPath',
  'log.maxLogAgeDays',
  'log.maxLogCount',
  'log.exportTimeRange',
  'log.cleanupNow',
  'backup',
  'backup.create',
  'backup.restore',
  'backup.manualBackup',
  'backup.autoBackup',
  'backup.backupInterval',
  'basic.maxDisplayText',
  'basic.autoScrollToast',
  'basic.notificationDuration',
  'log.logFileName',
  'syntax.rules',
  'syntax',
  'basic.config',
  'basic.display',
  'basic.language',
  'basic.autoCheckUpdate',
  'basic.terminalHistoryLines',
  'basic.autoScrollOnFocus',
  'basic.autoScrollAfterSend',
  'basic.clearInputAfterSend',
  'basic.autoScrollOnWheel',
  'basic.confirmCloseWithActiveConnections',
  'basic.sendDisplayText',
  'basic.recvDisplayText',
  'history',
  'history.general',
  'history.showCommandHistory',
  'history.commandHistoryMaxCount',
  'log',
  'log.general',
  'log.enableLogStorage',
  'log.logSplit',
  'log.logSplitSize',
  'log.logWriteInterval'
])
export const enabled = (id) =>
  basic.has(id) ||
  id === 'serial' ||
  id.startsWith('serial.') ||
  id === 'mcp' ||
  id.startsWith('mcp.')
