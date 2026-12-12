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
      include: [
        'native/desktop/ui/{connectionState,serialPorts,serialPreferences,shortcuts,workspaceState,journalWindow,nativeMenu,settingsSupport,terminalActions,terminalSelection}.js',
        'apps/superconnectx/src/shared/SerialPortName.ts',
        'apps/superconnectx/src/renderer/src/features/connections/serialForm.ts',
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
