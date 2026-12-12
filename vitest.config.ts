import { defineConfig, type ViteUserConfig } from 'vitest/config'
import { resolve } from 'path'

const commonAlias = {
  // 旧宿主只作为兼容测试夹具，不提供可启动入口。
  '@/main': resolve('tests/reference/apps/superconnectx/src/main'),
  '@/preload': resolve('tests/reference/apps/superconnectx/src/preload'),
  '@/core/updater': resolve('apps/superconnectx/src/core/updater'),
  '@/core': resolve('tests/reference/apps/superconnectx/src/core'),
  '@superx/foundation/main': resolve('tests/reference/packages/foundation/src/main'),
  '@': resolve('apps/superconnectx/src'),
  // workspace 包直接指向源码
  '@superx/shared': resolve('packages/shared/src'),
  '@superx/foundation': resolve('packages/foundation/src'),
  // 用 mock 替代 electron 模块
  electron: resolve('tests/__mocks__/electron.ts'),
  // 用 mock 替代 electron-store 模块
  'electron-store': resolve('tests/__mocks__/electron-store.ts'),
  // 用 mock 替代 logger (避免 import 链导致 fs 等问题)
  '../ipc/IpcAppLogger': resolve('tests/__mocks__/IpcAppLogger.ts'),
  // 用 mock 替代 serialport (避免原生模块依赖)
  serialport: resolve('tests/__mocks__/serialport.ts')
}

const commonCoverage = {
  provider: 'v8' as const,
  reporter: ['text', 'html', 'json-summary'],
  // all: false 仅统计被测文件（import 到且命中 include），避免 v8 全局扫描稀释覆盖率
  all: false,
  include: [
    'tests/reference/apps/superconnectx/src/main/utils/DataCheckEngine.ts',
    'tests/reference/apps/superconnectx/src/main/utils/SafeStorageString.ts',
    'tests/reference/apps/superconnectx/src/main/utils/BackupManager.ts',
    'tests/reference/apps/superconnectx/src/main/utils/PrintAppInfo.ts',
    'tests/reference/apps/superconnectx/src/main/protocol/BufferLineSplitter.ts',
    'tests/reference/apps/superconnectx/src/main/storage/BaseStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/ConnectionStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/CommandHistoryStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/ShortcutsStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/CommandGroupStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/PreSetCommandStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/SettingsStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/AppSettingsStorage.ts',
    'tests/reference/apps/superconnectx/src/main/storage/ComSettingsStorage.ts',
    'apps/superconnectx/src/renderer/src/utils/EventBus.ts',
    'apps/superconnectx/src/renderer/src/utils/FileUtils.ts',
    'apps/superconnectx/src/renderer/src/utils/AnsiParser.ts',
    'apps/superconnectx/src/renderer/src/utils/FormUtils.ts',
    'apps/superconnectx/src/renderer/src/utils/FontDetector.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/telnet.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/ftp.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/com.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/http.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/ssh.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/tcp.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/udp.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/ping.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/tftp.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/base.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/index.ts',
    'apps/superconnectx/src/renderer/src/features/connections/protocol/TelnetInfo.ts',
    'apps/superconnectx/src/renderer/src/features/diagnostics/hex.ts',
    'apps/superconnectx/src/renderer/src/features/diagnostics/dataCheck.ts',
    'tests/reference/apps/superconnectx/src/main/utils/ProtocolLogger.ts'
  ],
  exclude: ['apps/superconnectx/out/**', 'node_modules/**', 'tests/unit/**', 'tests/integration/**', '**/*.test.ts', '**/__mocks__/**']
}

export const unitConfig = {
  test: {
    // 只跑单元测试（默认 vitest run）；workspace 包内测试一并纳入
    include: ['tests/unit/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      ...commonCoverage,
      reportsDirectory: 'tests/coverage/unit',
      thresholds: {
        lines: 85,
        statements: 85,
        functions: 90,
        branches: 75
      }
    },
    reporters: ['default', 'json', 'junit'],
    outputFile: {
      json: 'tests/report/unit-results.json',
      junit: 'tests/report/unit-junit.xml'
    }
  },
  resolve: {
    alias: commonAlias
  }
} satisfies ViteUserConfig

export default defineConfig(unitConfig)
