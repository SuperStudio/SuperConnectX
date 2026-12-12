export type GpuEvent = { ready: true } | { data: string } | { rows: number; cols: number } | { closed: true; failed: boolean }

export interface GpuTerminalApi {
  open(size: number, onEvent: (event: GpuEvent) => void): number
  write(id: number, data: string | Uint8Array): void
  close(id: number): void
}
