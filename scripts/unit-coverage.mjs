// 从同一份 V8 覆盖率中选出核心文件。新建映射，避免过滤掉全量报告中的未执行文件。
import { resolve } from 'node:path'
import coverage from 'istanbul-lib-coverage'
import report from 'istanbul-lib-report'
import reports from 'istanbul-reports'

export function unitCoverage(options) {
  return {
    onCoverage(all) {
      const wanted = new Set(options.include.map((file) => resolve(file)))
      const core = coverage.createCoverageMap({})
      for (const file of all.files()) {
        if (wanted.delete(resolve(file))) core.addFileCoverage(all.fileCoverageFor(file))
      }
      if (wanted.size || !core.files().length)
        throw Error('全量覆盖率缺少核心文件 ' + [...wanted].join(', '))

      // 沿用单测配置的报告格式和门槛。由 Istanbul 汇总计数，不能直接平均文件百分比。
      const context = report.createContext({ dir: options.reportsDirectory, coverageMap: core })
      for (const name of options.reporter) reports.create(name).execute(context)
      const summary = core.getCoverageSummary()
      for (const [metric, minimum] of Object.entries(options.thresholds)) {
        const actual = summary[metric]?.pct
        if (
          !Number.isFinite(minimum) ||
          minimum < 0 ||
          !Number.isFinite(actual) ||
          actual < minimum
        )
          throw Error(`核心覆盖率未达标 ${metric} ${actual}%，要求 ${minimum}%`)
      }
    }
  }
}
