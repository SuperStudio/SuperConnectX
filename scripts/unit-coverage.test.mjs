import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import coverage from 'istanbul-lib-coverage'
import { unitCoverage } from './unit-coverage.mjs'

test('按语句数计算核心覆盖率，不改全量结果，不允许漏文件或低于阈值', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scx-coverage-'))
  try {
    const all = coverage.createCoverageMap({})
    const file = (name, counts) => {
      const path = join(dir, name)
      const data = coverage.createFileCoverage(path)
      counts.forEach((hits, i) => {
        const line = i + 1
        data.statementMap[i] = { start: { line, column: 0 }, end: { line, column: 1 } }
        data.s[i] = hits
      })
      all.addFileCoverage(data)
      return path
    }
    const include = [file('a.ts', [1, 1, 1]), file('b.ts', [0])]
    const other = file('other.ts', [0, 0])
    const run = (lines) =>
      unitCoverage({
        include,
        thresholds: { lines },
        reportsDirectory: dir,
        reporter: ['json-summary']
      }).onCoverage(all)
    run(75)
    const result = JSON.parse(readFileSync(join(dir, 'coverage-summary.json'), 'utf8'))
    assert.equal(result.total.lines.pct, 75)
    assert.equal(result[other], undefined)
    assert.equal(all.getCoverageSummary().lines.pct, 50)
    assert.throws(() => run(76), /未达标/)
    include.push(join(dir, 'missing.ts'))
    assert.throws(() => run(75), /缺少核心文件/)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
