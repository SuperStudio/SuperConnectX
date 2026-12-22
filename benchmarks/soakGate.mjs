// 终端 soak 基准的 RSS 预算门禁：纯函数，导入本文件不会运行基准或加载原生模块。
//
// 预算公式（单位 MiB，与基准 stdout 的 baseMiB / peakDeltaMiB 一致）：
//   budget = SOAK_RSS_BASE_MIB + 每 tab 预算 × tabs
// - 为什么按 tabs 扩展：worker 进程的 Node/V8 与原生模块基线不随标签数增长，由固定基线预算覆盖；
//   每个 tab 各自保留一套 VT 网格和 10,000 行回滚历史，是内存增量的主要来源。实测 1/4/8 tabs
//   增量约为 29 / 110 / 217 MiB，近似线性（8 tabs 约为 1 tab 的 7.5 倍）。固定绝对值会在
//   1 tab 时过松、8 tabs 时误杀，所以必须随 tabs 线性扩展。
// - 为什么能发现回滚增长回归：默认值在实测最坏情况（10,000 行回滚 + 额外 29 行保留）上留约
//   1.5 倍余量，既能容纳跨平台分配器差异和 --seconds 下输入预生成数据的少量波动，又能在单个
//   tab 回滚/缓存翻倍等明显回归时超限（8 tabs 翻倍约 435 MiB，超过 336 MiB）。
// - 为什么按最坏情况而非 retained 收紧：--seconds 较短只会减少 retained，不会比默认 100,000 行
//   写入更占内存；门禁要覆盖默认运行的最坏情况，不能因 --seconds 放大或缩小阈值造成误报。
export const SOAK_RSS_BASE_MIB = 16
export const SOAK_RSS_PER_TAB_MIB = 40
// 仅用于本地校准或排查时临时调整每 tab 预算（MiB/tab）。CI 不设置该变量，默认始终启用门禁；
// 不得借助 override 把阈值调高来跳过门禁，也不应在共享配置或提交脚本里设置它。
export const SOAK_RSS_PER_TAB_ENV = 'SCX_SOAK_RSS_PER_TAB_MIB'

/**
 * 读取并校验每 tab 预算覆盖值；未设置或为空字符串时返回默认值。
 * @param {Record<string, string | undefined>} [env]
 * @returns {number}
 */
export function readSoakRssPerTabMiB(env = process.env) {
  const raw = env?.[SOAK_RSS_PER_TAB_ENV]
  if (raw == null) return SOAK_RSS_PER_TAB_MIB
  const text = String(raw).trim()
  // 空值按未设置处理，兼容 CI 展开未定义变量的写法；非空时必须严格校验。
  if (text === '') return SOAK_RSS_PER_TAB_MIB
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `环境变量 ${SOAK_RSS_PER_TAB_ENV} 无效（${JSON.stringify(raw)}）：必须是大于 0 的有限数值，单位 MiB/tab`
    )
  }
  return value
}

/**
 * 计算指定标签数下的 peakDeltaMiB 预算上限。
 * @param {number} tabs
 * @param {Record<string, string | undefined>} [env]
 * @returns {number} 预算上限（MiB）
 */
export function soakRssBudgetMiB(tabs, env = process.env) {
  if (!Number.isSafeInteger(tabs) || tabs <= 0) {
    throw new Error(`soak RSS 预算无效：tabs 必须是正安全整数，实际为 ${String(tabs)}`)
  }
  return SOAK_RSS_BASE_MIB + readSoakRssPerTabMiB(env) * tabs
}

function assertFiniteNonNegative(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`soak RSS 指标无效：${name} 必须是有限非负数，实际为 ${String(value)}`)
  }
}

/**
 * 校验单次 soak worker 的指标并断言 RSS 增量未超出预算。
 * 允许刚好等于阈值；超出时抛出带实际值、阈值、tabs/lines/retained 与排查提示的中文错误。
 * @param {{ tabs: number, lines: number, retained: number, peakDeltaMiB: number }} metrics
 * @param {Record<string, string | undefined>} [env]
 * @returns {number} 本次使用的预算上限（MiB）
 */
export function assertSoakRss(metrics, env = process.env) {
  if (!metrics || typeof metrics !== 'object') {
    throw new Error('soak RSS 指标无效：缺少 metrics 对象')
  }
  const { tabs, lines, retained, peakDeltaMiB } = metrics
  if (!Number.isSafeInteger(tabs) || tabs <= 0) {
    throw new Error(`soak RSS 指标无效：tabs 必须是正安全整数，实际为 ${String(tabs)}`)
  }
  if (!Number.isSafeInteger(lines) || lines < 0) {
    throw new Error(`soak RSS 指标无效：lines 必须是非负安全整数，实际为 ${String(lines)}`)
  }
  if (!Number.isSafeInteger(retained) || retained < 0) {
    throw new Error(`soak RSS 指标无效：retained 必须是非负安全整数，实际为 ${String(retained)}`)
  }
  if (retained > lines) {
    throw new Error(`soak RSS 指标无效：retained（${retained}）不能大于 lines（${lines}）`)
  }
  assertFiniteNonNegative(peakDeltaMiB, 'peakDeltaMiB')
  const budgetMiB = soakRssBudgetMiB(tabs, env)
  if (peakDeltaMiB > budgetMiB) {
    throw new Error(
      `终端 soak 内存超出预算：tabs=${tabs} lines=${lines} retained=${retained}，` +
        `peakDeltaMiB=${peakDeltaMiB} 超过阈值 ${budgetMiB} MiB` +
        `（公式 ${SOAK_RSS_BASE_MIB} + ${readSoakRssPerTabMiB(env)}×${tabs} MiB）。` +
        `请检查终端回滚历史容量、缓存或分配器是否发生增长回归；` +
        `仅本地校准时可临时设置 ${SOAK_RSS_PER_TAB_ENV}（不得用于跳过门禁）`
    )
  }
  return budgetMiB
}
