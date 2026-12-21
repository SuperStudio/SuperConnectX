export interface ResourceSample {
  cpu: number | string
  memRate: number | string
  appCpu?: number
  appBytes?: number
  usedBytes?: number
  totalBytes?: number
  processes?: number
}

export interface ResourceMetrics {
  cpu: number
  memory: number
  mem: number
}

export const RESOURCE_SCOPES = ['应用', '其他', '全机'] as const

export function toPercent(value: number | string): number {
  const num = Number(value)
  if (Number.isNaN(num) || num < 0) return 0
  return Math.min(num, 100)
}

export function share(bytes: number, total: number): number {
  if (!(total > 0)) return 0
  return Math.max(0, Math.min(100, (100 * bytes) / total))
}

// 应用、其他和全机分别给出 CPU、内存字节数与内存占整机比例。
// 其他进程由全机减去应用估算，某些平台统计口径不同，结果不低于 0。
export function resourceMetrics(
  sample: ResourceSample | undefined,
  memPercent: number
): ResourceMetrics[] {
  const cpu = Number(sample?.appCpu ?? 0)
  const memory = Number(sample?.appBytes ?? 0)
  const used = Number(sample?.usedBytes ?? 0)
  const total = Number(sample?.totalBytes ?? 0)
  return [
    { cpu, memory, mem: share(memory, total) },
    {
      cpu: Math.max(0, toPercent(sample?.cpu ?? 0) - cpu),
      memory: Math.max(0, used - memory),
      mem: share(Math.max(0, used - memory), total)
    },
    { cpu: toPercent(sample?.cpu ?? 0), memory: used, mem: memPercent }
  ]
}

// 进度是当前值占分母的比例。CPU 分母为全机占用，切到全机时分母是 100%；内存分母始终是整机容量。
export function cpuShare(cpu: number, cpuPercent: number, allScope: boolean): number {
  const denominator = allScope ? 100 : cpuPercent
  if (!(denominator > 0)) return 0
  return Math.max(0, Math.min(100, (cpu / denominator) * 100))
}

// 开方拉开小占用：1% 约显示 10% 宽，25% 显示一半，100% 仍铺满。文字保持实际数值。
export function meterWidth(percent: number): number {
  return percent > 0 ? Math.sqrt(percent) * 10 : 0
}

// 占用变色：低于 60% 绿，低于 80% 黄，其余红。颜色看实际比例，宽度仍按开方显示。
export function progressColor(value: number): string {
  if (value < 60) return 'var(--monitor-low, #4caf50)'
  if (value < 80) return 'var(--monitor-mid, #ffc107)'
  return 'var(--monitor-high, #f44336)'
}

export function formatBytes(value: number | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value >= 1073741824
    ? (value / 1073741824).toFixed(2) + ' GB'
    : (value / 1048576).toFixed(1) + ' MB'
}

export function cpuCaption(
  label: string,
  cpu: number,
  cpuPercent: number,
  allScope: boolean,
  sampled: boolean
): string {
  if (!sampled) return `${label} —`
  return `${label} ${cpu.toFixed(1)}% / ${allScope ? '100' : cpuPercent.toFixed(1)}%`
}

export function memCaption(
  label: string,
  memory: number,
  totalBytes: number | undefined,
  sampled: boolean
): string {
  const bytes = (value: number | undefined) => (sampled ? formatBytes(value) : '—')
  return `${label} ${bytes(memory)} / ${bytes(totalBytes)}`
}

export function nextScope(scope: number): number {
  return (scope + 1) % RESOURCE_SCOPES.length
}
