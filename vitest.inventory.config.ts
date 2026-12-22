// 全量盘点与已有核心模块的覆盖率阈值分开，未被导入的文件也进入分母。
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { unitConfig as unit } from './vitest.config'
import { unitCoverage } from './scripts/unit-coverage.mjs'
export default defineConfig({
  plugins: [vue()],
  resolve: unit.resolve,
  test: {
    // 测试集合、JUnit 和执行结果与普通单测一致，只扩大覆盖率采集范围。
    ...unit.test,
    reporters: [...unit.test.reporters, unitCoverage(unit.test.coverage)],
    coverage: {
      provider: 'v8',
      enabled: true,
      all: true,
      include: [
        'native/desktop/ui/**/*.{js,ts,vue}',
        'tests/reference/apps/superconnectx/src/main/**/*.ts',
        'apps/superconnectx/src/**/*.{ts,vue}',
        'packages/*/src/**/*.ts'
      ],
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
