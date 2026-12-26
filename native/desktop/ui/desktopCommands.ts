// 桌面 UI 与 Rust Tauri 命令的静态契约。
// 命令集合由 scripts/check-desktop.mjs 与 main.rs 的 generate_handler! 及 UI 调用字面量三方核对。
// 桥接只能在每次调用时读取：测试会替换 window.__TAURI__，模块加载时缓存会遮蔽新的桩。
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export type JsonObject = { [key: string]: JsonValue }

export type DesktopChannel = unknown

export type DesktopCredentialPolicy = 'once' | 'save' | 'use' | 'forget'

export interface Port {
  path: string
  displayName?: string
  type?: string
  friendlyName?: string | null
  manufacturer?: string | null
  serialNumber?: string | null
  vendorId?: string | null
  productId?: string | null
}

export interface Scan {
  devices: Port[]
  aliases: Record<string, string>
}

export interface SerialParams {
  dataBits: number
  stopBits: number
  dtr: boolean | null
  rts: boolean | null
  readTimeout: number
  writeTimeout: number
  packetTimeout: number
  parity: string
  flowControl: string
  encoding: string
  hexDisplayMode: boolean
}

export interface SerialPreferences extends SerialParams {
  baud: number
  lineEnding: string
  autoNewline: boolean
  crcMethod?: string | null
}

export type SerialRows = Record<string, SerialPreferences>

export type SerialUpdate =
  | { field: 'baud'; value: number }
  | { field: 'dataBits'; value: number }
  | { field: 'stopBits'; value: number }
  | { field: 'dtr'; value: boolean }
  | { field: 'rts'; value: boolean }
  | { field: 'writeTimeout'; value: number }
  | { field: 'parity'; value: string }
  | { field: 'flowControl'; value: string }
  | { field: 'encoding'; value: string }
  | { field: 'packetTimeout'; value: number }
  | { field: 'hexDisplayMode'; value: boolean }

export interface LoopEndpoint {
  kind: 'loop'
}

export interface SshEndpoint {
  kind: 'ssh'
  host: string
  port: number
  user: string
  pin: string
  password?: string
  credential?: DesktopCredentialPolicy
  useKey?: boolean
}

export interface FtpEndpoint {
  kind: 'ftp'
  host: string
  port: number
  user: string
  ftpMode: string
  permissions?: string[]
}

export interface SerialEndpoint extends SerialParams {
  kind: 'serial'
  name: string
  baud: number
}

export interface TcpEndpoint {
  kind: 'tcp'
  host: string
  port: number
}

export interface UdpEndpoint {
  kind: 'udp'
  host: string
  port: number
}

export interface TelnetEndpoint {
  kind: 'telnet'
  host: string
  port: number
  encoding?: string
}

export type Endpoint =
  | LoopEndpoint
  | SshEndpoint
  | FtpEndpoint
  | SerialEndpoint
  | TcpEndpoint
  | UdpEndpoint
  | TelnetEndpoint

export interface JournalOptions {
  interactive?: boolean
  enabled: boolean
  maxDisplayText?: number
  logFileName?: string
  remark?: string
  splitMb: number
  flushMs?: number
  packetMs?: number
  timestamp?: boolean
  txPrefix?: string
  rxPrefix?: string
}

export interface JournalLine {
  seq: number
  time: string
  tx: boolean
  text: string
}

export interface Frame {
  alternate: boolean
  size?: [number, number]
  lines?: JournalLine[]
  highlight?: [number, number]
  hits?: [number, number][]
  wrapped?: number[]
  oldest?: number
  app_cursor: boolean
  bracketed: boolean
  revision: number
  rx: number
  tx: number
  log_failed?: boolean
  error: string | null
  x: number
  y: number
  offset: number
  spans: number[]
  text: string
}

export interface McpAnalyzeRule {
  id: string
  summary: string
  pattern: string
  level: string
}

export interface McpAnalyzeEvent {
  eventId: string
  level: string
  summary: string
  lineNumber: number
  text: string
  [key: string]: unknown
}

export interface McpSettings {
  enabled: boolean
  port: number
  accessMode: 'read-only' | 'read-write' | 'full'
  refreshTokenOnRestart?: boolean
  allowExport?: boolean
}

export interface McpConfigResult {
  settings: McpSettings
  enabled: boolean
  endpoint: string | null
  token: string | null
  [key: string]: unknown
}

export interface McpSkillTarget {
  id: string
  path: string
  [key: string]: unknown
}

export interface FtpEntry {
  name: string
  dir: boolean
  size: number
}

export interface FtpReply {
  path: string
  entries: FtpEntry[]
  message: string
}

export type FtpRequest =
  | {
      action: 'connect'
      host: string
      port: number
      user: string
      password: string
      credential?: DesktopCredentialPolicy
    }
  | { action: 'list' }
  | { action: 'cd'; name: string }
  | { action: 'download'; name: string }
  | { action: 'upload' }
  | { action: 'disconnect' }

export interface FtpServerOptions {
  credential?: DesktopCredentialPolicy
  permissions?: string[]
  bind: string
  port: number
  user: string
  password: string
  passiveHost: string
  anonymous: boolean
}

export interface FtpServerStatus {
  address?: string
  root?: string
  logins?: number
  online?: string[]
  events?: string[]
  [key: string]: unknown
}

export interface FtpExportResult {
  success: boolean
  message: string
  [key: string]: unknown
}

export interface Profile {
  id?: number
  label: string
  history?: number
  endpoint: Endpoint
}

export interface Report {
  items: Profile[]
  skipped: number
  added: number
}

export type ProfileChange =
  | { action: 'list' }
  | { action: 'add'; profile: Profile }
  | { action: 'edit'; original: string; profile: Profile }
  | { action: 'delete'; label: string }
  | { action: 'import' }
  | { action: 'local' }

export interface CommandGroup {
  groupId: number
  name: string
  connectionType: string
}

export interface PresetCommand {
  id: number
  groupId: number
  name: string
  command: string
  delay: number
  seqNum: number
  hexMode?: boolean | null
  appendNewline?: boolean | null
  appendCrc?: boolean | null
}

export interface Book {
  groups: CommandGroup[]
  commands: PresetCommand[]
}

export type CommandBook = Book

export type CommandChange =
  | { action: 'list' | 'import' | 'local' }
  | { action: 'addGroup' | 'editGroup'; group: CommandGroup }
  | { action: 'deleteGroup'; id: number }
  | { action: 'add' | 'edit'; command: PresetCommand }
  | { action: 'delete'; id: number }
  | { action: 'replaceRows'; groupId: number; expected: PresetCommand[]; rows: PresetCommand[] }

export interface SyntaxRule {
  id?: number
  matchType: string
  pattern: string
  caseSensitive?: boolean
  foreground?: string | null
  background?: string | null
  bold?: boolean
  italic?: boolean
  underline?: boolean
}

export interface SyntaxGroup {
  id: number
  name: string
  subRules: SyntaxRule[]
  previewText?: string
}

export type SyntaxMatches = [number, number, number, number][]

export interface Settings {
  language: string
  minimizeToTray: boolean
  preventSleep: boolean
  logPath: string
  maxLogAgeDays: number
  maxLogCount: number
  exportTimeRange: number
  autoBackup: boolean
  backupInterval: number
  autoCheckUpdate: boolean
  terminalHistoryLines: number
  maxDisplayText: number
  autoScrollToast: boolean
  notificationDuration: number
  notificationPosition: 'corner' | 'island' | 'off'
  systemNotifications: 'off' | 'background' | 'always'
  noticeChannels: Record<string, { app: boolean; system: boolean }>
  notifyClear: boolean
  notifyDisconnect: boolean
  notifyReconnect: boolean
  syntaxRuleGroups: SyntaxGroup[]
  logFileName: string
  autoScrollOnFocus: boolean
  autoScrollAfterSend: boolean
  clearInputAfterSend: boolean
  confirmCloseWithActiveConnections: boolean
  showCommandHistory: boolean
  commandHistoryMaxCount: number
  autoScrollOnWheel: boolean
  enableLogStorage: boolean
  logSplit: boolean
  logSplitSize: number
  logWriteInterval: number
  sendDisplayText: string
  recvDisplayText: string
  supportedBaudRates: number[]
  visiblePortTypes: string[]
  showPortType: boolean
  showSerialPortFriendlyName: boolean
  showSerialPortDetails: boolean
}

export interface DesktopSettingsArgs {
  value?: Settings | null
  defaults?: Settings | null
}

export interface MaintenanceArgs {
  action: string
  date?: string | null
  interval?: number | null
  ui?: Record<string, unknown> | null
  defaults?: Settings | null
  selection?: string[] | null
}

export interface MaintenanceResult {
  success?: boolean
  deletedCount?: number
  failedCount?: number
  ui?: Record<string, unknown>
  items?: unknown[]
  [key: string]: unknown
}

export interface OpenLogSummary {
  name: string
  bytes: number
  lines: number
  millis: number
}

export interface LogHit {
  line: number
  offset: number
  before: string
  after: string
}

export interface Results {
  hits: LogHit[]
  next: number | null
  micros: number
}

export interface ResourceUsage {
  cpu: number
  memRate: number
  appCpu: number
  appBytes: number
  usedBytes: number
  totalBytes: number
  processes: number
  [key: string]: unknown
}

export interface LegacyPreferences {
  shortcuts?: unknown
  sidebar?: unknown
  ports?: Record<string, unknown>
  display?: { wrap?: boolean; numbered?: boolean }
  [key: string]: unknown
}

export interface ReleaseInfo {
  version: string
  releaseTag?: string | null
  releaseNotes?: string | null
  releaseDate?: string | null
  notice?: string | null
  inApp?: boolean
  repository?: string
  [key: string]: unknown
}

export interface SessionOpenArgs {
  endpoint: Endpoint
  manual?: boolean
  history?: number
  maxDisplayText?: number
  record: boolean
  journal?: JournalOptions | null
  size: [number, number]
}

export interface SessionSendArgs {
  id: number
  data?: number[]
  text?: string
  direct?: boolean
}

export interface SessionSerialArgs {
  id: number
  update: SerialUpdate
}

export interface SessionFrameArgs {
  id: number
  seen: number
  wait: boolean
  after?: number
}

export interface SessionFindArgs {
  id: number
  query: string
  sensitive: boolean
  index: number
  whole?: boolean
  pattern?: boolean
}

export interface SessionViewArgs {
  id: number
  action: string
  cols: number
  rows: number
  delta: number
}

export interface SaveTerminalArgs {
  id: number
  snapshot?: boolean
  hours?: number
}

export interface McpReadArgs {
  id: number
  maxLines: number
  maxBytes: number
}

export interface McpWaitArgs {
  id: number
  text?: string
  data?: number[]
  pattern: string
  regex: boolean
  timeoutMs: number
}

export interface McpConfigArgs {
  settings?: McpSettings | null
  channel: DesktopChannel
  rotate?: boolean
}

export interface McpReplyArgs {
  request: string
  result?: unknown
}

export interface McpAnalyzeArgs {
  lines: string[]
  rules: McpAnalyzeRule[]
}

export interface McpSkillArgs {
  install: boolean
}

export interface FtpServerArgs {
  action: string
  options?: FtpServerOptions | null
  target?: string | null
  message?: string | null
}

export interface FtpAuthorizeArgs {
  sessionId: string
  localFilePath: string
  remoteFileName: string
}

export interface FtpExportArgs {
  ticket: string
}

export interface ProfilesArgs {
  change: ProfileChange
}

export interface CommandBookArgs {
  change: CommandChange
}

export interface SerialPreferencesArgs {
  rows: SerialRows
  initial: boolean
}

export interface SyntaxMatchesArgs {
  rules: SyntaxRule[]
  lines: string[]
}

export interface DownloadUpgradeArgs {
  version: string
  releaseTag?: string | null
  progress: DesktopChannel
}

export interface InstallUpgradeArgs {
  version: string
}

export interface OpenProjectLinkArgs {
  link: string
  version?: string | null
  releaseTag?: string | null
}

export interface SearchLogArgs {
  query: string
  from: number
}

export interface JournalReplayArgs {
  rows: number
  batchSize: number
  mounted: number
  millis: number
}

export interface FinishSmokeArgs {
  ok: boolean
  detail: string
}

export interface DesktopCommandMap {
  serial_ports: { args: undefined; result: Scan }
  mcp_read: { args: McpReadArgs; result: [string[], boolean] }
  mcp_wait: { args: McpWaitArgs; result: [number | null, string] }
  mcp_lab: { args: { phase: string }; result: void }
  mcp_analyze: { args: McpAnalyzeArgs; result: [McpAnalyzeEvent[], boolean] }
  mcp_skill: { args: McpSkillArgs; result: McpSkillTarget[] }
  import_template: { args: undefined; result: JsonValue | null }
  mcp_config: { args: McpConfigArgs; result: McpConfigResult }
  mcp_reply: { args: McpReplyArgs; result: boolean }
  save_terminal: { args: SaveTerminalArgs; result: boolean }
  session_events: {
    args: undefined
    result: ({ type: 'rotated'; id: number } | { type: 'failed'; id: number; reason: string; log_failed: boolean })[]
  }
  forget_session: { args: { id: number }; result: void }
  open_journal: { args: { id: number; folder: boolean }; result: void }
  legacy_preferences: { args: undefined; result: LegacyPreferences }
  legacy_serial_tabs: { args: undefined; result: Record<string, unknown>[] }
  resources: { args: undefined; result: ResourceUsage }
  fullscreen: { args: undefined; result: void }
  desktop_action: { args: { action: string }; result: void }
  session_open: { args: SessionOpenArgs; result: number }
  lab_feed: { args: { id: number; action: 'start' | 'stop' | 'poll' | 'cancel' | 'capture' | 'drain' | 'finish'; capacity?: number }; result: JsonValue }
  lab_step: { args: { id: number; packet: JsonObject }; result: { status: string; reply?: string | null } }
  lab_tool: { args: { request: JsonObject }; result: JsonValue }
  encoded_length: { args: { encoding: string; text: string }; result: number }
  session_send: { args: SessionSendArgs; result: boolean }
  session_serial: { args: SessionSerialArgs; result: void }
  session_recent: { args: { id: number }; result: number[] }
  session_frame: { args: SessionFrameArgs; result: Frame | null }
  session_find: { args: SessionFindArgs; result: [number, number] }
  session_view: { args: SessionViewArgs; result: void }
  session_close: { args: { id: number }; result: void }
  ftp_request: { args: { request: FtpRequest }; result: FtpReply }
  ftp_server: { args: FtpServerArgs; result: FtpServerStatus }
  virtual_ports: { args: { action: string; params: JsonObject }; result: JsonObject[] }
  ftp_session: { args: undefined; result: string | null }
  ftp_authorize: { args: FtpAuthorizeArgs; result: string }
  ftp_export: { args: FtpExportArgs; result: FtpExportResult }
  profiles: { args: ProfilesArgs; result: Report }
  desktop_settings: { args: DesktopSettingsArgs; result: Settings | null }
  maintenance: { args: MaintenanceArgs; result: MaintenanceResult }
  serial_preferences: { args: SerialPreferencesArgs; result: SerialRows }
  syntax_matches: { args: SyntaxMatchesArgs; result: SyntaxMatches }
  check_release: { args: undefined; result: ReleaseInfo }
  download_upgrade: { args: DownloadUpgradeArgs; result: void }
  install_upgrade: { args: InstallUpgradeArgs; result: void }
  cancel_upgrade: { args: undefined; result: void }
  open_project_link: { args: OpenProjectLinkArgs; result: void }
  command_book: { args: CommandBookArgs; result: CommandBook }
  restoring: { args: undefined; result: boolean }
  smoke_pin: { args: undefined; result: string }
  ssh_fingerprint: { args: { host: string; port: number }; result: string }
  smoke_ports: { args: undefined; result: Record<string, number> }
  boot: { args: undefined; result: 'smoke' | 'desktop' | 'idle' }
  open_log: { args: { demo: boolean }; result: OpenLogSummary | null }
  search_log: { args: SearchLogArgs; result: Results }
  journal_replay: { args: JournalReplayArgs; result: void }
  finish_smoke: { args: FinishSmokeArgs; result: void }
}

type DesktopInvoke = (command: string, args?: unknown) => Promise<unknown>

interface DesktopCoreBridge {
  invoke?: DesktopInvoke
}

interface DesktopWindowBridge {
  __TAURI__?: {
    core?: DesktopCoreBridge
  }
}

export function invokeDesktop<K extends keyof DesktopCommandMap>(
  command: K,
  args?: DesktopCommandMap[K]['args']
): Promise<DesktopCommandMap[K]['result']> {
  // 每次调用都重新读取 globalThis.window，不在模块加载时缓存桥接。
  // 这样测试替换 window 桩或桌面刷新注入新的 __TAURI__ 后，下一次调用立即生效；
  // 同时把桥接访问限制在局部类型断言里，不污染全局 Window 声明。
  const host = globalThis as unknown as { window?: DesktopWindowBridge }
  const core = host.window?.__TAURI__?.core
  const invoke = core?.invoke
  if (typeof invoke !== 'function') {
    // 统一返回 rejected Promise，调用方无需区分同步异常和异步失败。
    return Promise.reject(new Error('桌面命令桥接不可用，请通过 Tauri 桌面窗口调用'))
  }
  try {
    // 无参命令不传第二个 undefined，保持与直接调用 invoke(command) 一致的线缆格式。
    const pending =
      args === undefined ? invoke.call(core, command) : invoke.call(core, command, args)
    return pending as Promise<DesktopCommandMap[K]['result']>
  } catch (error) {
    // invoke 若同步抛错也转成 rejected Promise，保持函数总返回 Promise 的契约。
    return Promise.reject(error)
  }
}
