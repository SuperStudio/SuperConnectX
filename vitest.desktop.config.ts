// 独立加载新版桌面逻辑，不加载旧宿主别名、Electron mock 或已编译的 Node 原生模块。
import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['tests/unit/desktop*.test.ts', 'tests/unit/TerminalInput.test.ts'],
    environment: 'node',
    reporters: ['default', 'junit'],
    outputFile: { junit: 'tests/report/desktop-junit.xml' },
    coverage: {
      provider: 'v8',
      enabled: true,
      // 仅统计 Node 环境可独立验证的新抽离模块与通用工具。appSmoke/workspaceSmoke/terminalSmoke、
      // replay*.js（除 wait.js）和 serialLogHighlight 的完整 DOM/Tauri 流程由隐藏窗口 smoke 验证，
      // 单测只覆盖 guard 和纯函数，因此不列入覆盖率分母。
      include: [
        'native/desktop/ui/{connectionState,serialPorts,serialPreferences,shortcuts,workspaceState,journalWindow,nativeMenu,settingsSupport,terminalActions,terminalSelection,inputHistory}.js',
        'native/desktop/ui/desktopCommands.ts',
        'packages/foundation/src/shell/useNotificationCenter.ts',
        'apps/superconnectx/src/renderer/src/notifications.ts',
        'native/desktop/ui/{wait,lab,labMonitor}.js',
        'native/desktop/ui/{appBootstrap,appEnvironment,appLogViewer,appMenu,appUpdater}.js',
        'native/desktop/ui/{workspaceLayout,workspaceMcp,workspaceMenu,workspaceMonitor,workspaceSessions,workspaceShortcuts,workspaceSplit,workspaceTabs,workspaceTools}.js',
        'native/desktop/ui/{terminalBottom,terminalConnection,terminalFind,terminalFont,terminalJournal,terminalSelection,terminalSend,terminalSerial,terminalSession,terminalSyntax,terminalTheme,terminalViewport}.js',
        'native/desktop/ui/{serialLogEdit,serialLogResources,serialLogRows,serialLogSelection,serialLogStore,serialLogViewport}.js',
        'apps/superconnectx/src/shared/{SerialPortName,json,async}.ts',
        'apps/superconnectx/src/renderer/src/features/connections/serialForm.ts',
        'apps/superconnectx/src/renderer/src/features/connections/connectionSidebar*.ts',
        'apps/superconnectx/src/renderer/src/features/connections/connectionDialogModel.ts',
        'apps/superconnectx/src/renderer/src/features/connections/useConnectionDialog.ts',
        'apps/superconnectx/src/renderer/src/features/connections/useSidebarSortMenu.ts',
        'apps/superconnectx/src/renderer/src/features/commands/commandEditorSettings.ts',
        'apps/superconnectx/src/renderer/src/features/commands/useCommand*.ts',
        'apps/superconnectx/src/renderer/src/features/diagnostics/logFilter{Persistence,Regex,Resize,Selection,Settings}.ts',
        'apps/superconnectx/src/renderer/src/features/settings/{shortcutKeys,syntaxHighlightModel,useMcpSettings,useSerialBaudRates,useSettingsBackup,useSettingsLog,useSettingsNavigation,useSettingsPersistence,useShortcutsPage,useSyntaxHighlight}.ts',
        'apps/superconnectx/src/renderer/src/utils/EditorClipboard.ts',
        'apps/superconnectx/src/renderer/src/features/terminal/TerminalInput.ts'
      ],
      reportsDirectory: 'tests/coverage/desktop',
      reporter: ['text', 'json-summary'],
      thresholds: {
        lines: 90,
        branches: 85,
        functions: 90,
        statements: 90,
        '**/terminalActions.js': { lines: 100, functions: 100, branches: 95 }
      }
    }
  }
})
