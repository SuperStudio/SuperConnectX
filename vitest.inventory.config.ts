// 全量盘点与已有核心模块的覆盖率阈值分开，未被导入的文件也进入分母。
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import unit from './vitest.config'
export default defineConfig({
  plugins: [vue()],
  resolve: unit.resolve,
  test: {
    environment: 'node',
    include: unit.test?.include,
    coverage: {
      provider: 'v8',
      enabled: true,
      all: true,
      include: ['native/desktop/ui/**/*.{js,vue}', 'tests/reference/apps/superconnectx/src/main/**/*.ts', 'apps/superconnectx/src/**/*.{ts,vue}', 'packages/*/src/**/*.ts'],
      exclude: ['**/*.d.ts', '**/*.test.ts', '**/__mocks__/**'],
      extension: ['.ts', '.js', '.vue'],
      reportsDirectory: 'tests/coverage/inventory',
      reporter: ['text-summary', 'json-summary', 'html'],
      // 新迁移的线程路由和帧解析按文件守住底线。保留原有核心单测的总阈值。
      thresholds: {
        '**/main/workers/ConnectionWorker.ts': { lines: 95, branches: 80 },
        '**/shared/EmbeddedTerminal.ts': { lines: 100, branches: 100 }
      }
    }
  }
})
