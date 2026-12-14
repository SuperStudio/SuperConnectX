import { defineConfig } from 'vitest/config'

// 需要 verify:cx 产出的本机可执行文件，独立于纯 JS 单测。
export default defineConfig({
  test: {
    include: ['tests/parity/*.test.ts'],
    environment: 'node',
    reporters: ['default', 'junit'],
    outputFile: { junit: 'tests/report/parity-junit.xml' }
  }
})
