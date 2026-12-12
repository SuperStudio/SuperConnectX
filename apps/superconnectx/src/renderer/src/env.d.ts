// src/renderer/src/env.d.ts
/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

interface SerialPortInfo {
  displayName?: string
  path: string
  manufacturer?: string
  serialNumber?: string
  pnpId?: string
  locationId?: string
  friendlyName?: string
  vendorId?: string
  productId?: string
  type?: 'virtual' | 'usb' | 'bluetooth' | 'none'
}

/** 编译期内联的贡献者数据（来自根 package.json 的 contributors 字段） */
declare const __APP_CONTRIBUTORS__: Array<{ name: string; url: string; role?: string }>
/** 编译期内联的交流群链接（来自根 package.json 的 app_config.JoinGroupUrl） */
declare const __APP_JOIN_GROUP_URL__: string
/** 编译期内联的仓库地址（来自根 package.json 的 app_config.RepositoryUrl） */
declare const __APP_REPOSITORY_URL__: string
/** 编译期内联的 Issues 链接（来自根 package.json 的 app_config.IssuesUrl） */
declare const __APP_ISSUES_URL__: string
/** 编译期内联的 Wiki 链接（来自根 package.json 的 app_config.WikiUrl） */
declare const __APP_WIKI_URL__: string
/** 编译期内联的构建时间（ISO 字符串，构建时写入，关于页展示为发布时间） */
declare const __APP_BUILD_DATE__: string

interface ToolApi {
  openDevtools: () => Promise<void>
  getAppResource: () => Promise<{ cpu: string; memory: string; memRate: string }>
  openExternalUrl: (url: string) => Promise<void>
  openAppDir: () => Promise<void>
  openUserDataDir: () => Promise<void>
  showItemInFolder: (filePath: string) => Promise<void>
}

interface StorageApi {
  getConnections: () => Promise<any[]>
  addConnection: (conn: any) => Promise<any>
  updateConnection: (conn: any) => Promise<any>
  deleteConnection: (id: number) => Promise<any[]>
  addPresetCommand: (cmd: any) => Promise<any>
  updatePresetCommand: (cmd: any) => Promise<any>
  deletePresetCommand: (id: number) => Promise<any[]>
  getPresetCommands: () => Promise<any[]>
  getCommandGroups: () => Promise<any[]>
  addCommandGroup: (group: any) => Promise<any>
  updateCommandGroup: (group: any) => Promise<any>
  deleteCommandGroup: (groupId: number) => Promise<void>
  exportCommands: (filePath: string) => Promise<{ success: boolean; count?: number; message?: string }>
  importCommands: (filePath: string) => Promise<{ success: boolean; imported?: number; skipped?: number; message?: string }>
  getComSettings: (comName: string) => Promise<any>
  saveComSettings: (comName: string, settings: any) => Promise<boolean>
  getBaudRates: () => Promise<number[]>
  saveBaudRates: (baudRates: number[]) => Promise<boolean>
  getAppSettings: () => Promise<any>
  saveAppSettings: (settings: any) => Promise<boolean>
  getSettings: () => Promise<any>
  getDefaultSettings: () => Promise<any>
  saveSettings: (settings: any) => Promise<boolean>
  getShortcuts: () => Promise<any[]>
  getDefaultShortcuts: () => Promise<any[]>
  saveShortcuts: (shortcuts: any[]) => Promise<boolean>
  getShortcutActions: () => Promise<any[]>
}

interface ConnectApi {
  startConnect: (conn: any) => Promise<any>
  startConnectById: (id: number, sessionId: string, extraFields?: any) => Promise<any>
  sendData: (data: { conn: any; command: string; options?: { raw?: boolean; source?: 'hex' | 'text' } }) => Promise<any>
  resizeTerminal: (data: { conn: any; rows: number; cols: number }) => Promise<any>
  uploadFile: (data: { conn: any; localFilePath: string; remoteFileName: string }) => Promise<any>
  stopConnect: (conn: any) => Promise<any>
  updateConnect: (conn: any, config: any) => Promise<any>
  onRecvData: (callback: (data: { connId: number; data: string; timestamp?: string; isHex?: boolean }) => void) => () => void
  onConnectClose: (callback: (connId: number) => void) => () => void
  onLogSplit: (callback: (data: { connId: string; oldFileName: string; newFileName: string }) => void) => () => void
  openConnectLog: (sessionId: string, mode?: 'folder' | 'file') => Promise<any>
  onCopyLogProgress: (callback: (data: { sessionId: string; percent: number }) => void) => () => void
  getLogFilePath: (sessionId: string) => Promise<string>
  copyLogFile: (sessionId: string, destPath: string, hours?: number) => Promise<any>
  cleanupLogs: () => Promise<{ success: boolean; deletedCount: number; deletedSize: number; failedCount: number; failedFiles: string[] }>
  rotateLogFile: (sessionId: string) => Promise<any>
  listSerialPorts: () => Promise<any[]>
  fixSerialPermissions: () => Promise<{ success: boolean; message?: string }>
  onSerialPortsChanged: (callback: (ports: any[]) => void) => () => void
  writeToLog: (sessionId: string, content: string) => Promise<any>
}

interface DialogApi {
  openFileDialog: (options: any) => Promise<any>
  saveFileDialog: (options: any) => Promise<any>
  openDirectoryDialog: (options: any) => Promise<any>
}

interface WindowApi {
  minimizeWindow: () => Promise<void>
  maximizeWindow: () => Promise<void>
  closeWindow: () => Promise<void>
  getWindowState: () => Promise<any>
  getAppVersion: () => Promise<string>
  toggleFullscreenWindow: () => Promise<void>
  onMaximizedChanged: (callback: (maximized: boolean) => void) => () => void
}


interface McpApi {
  getStatus: () => Promise<{ enabled: boolean; port: number | null; endpoint: string | null }>
  getClientConfig: () => Promise<{ endpoint: string | null; token: string | null }>
  rotateToken: () => Promise<string | null>
  importTemplate: (filePath: string) => Promise<{ id: string; version: number; name: string }>
  getSettings: () => Promise<{ enabled: boolean; port: number; accessMode: 'read-only' | 'read-write' | 'full'; allowExport: boolean }>
  saveSettings: (settings: { enabled: boolean; port: number; accessMode: 'read-only' | 'read-write' | 'full'; allowExport: boolean }) => Promise<boolean>
  start: () => Promise<boolean>
  stop: () => Promise<boolean>
  installSkill: () => Promise<{ source: string; installed: Array<{ id: string; path: string }> }>
  getSkillInstallInfo: () => Promise<{
    targets: Array<{ id: string; path: string }>
    commands: { gitClone: string; cliInstall: string; symlink: string }
  }>
}

declare global {
  interface Window {
    mcpApi: McpApi
    toolApi: ToolApi
    storageApi: StorageApi
    connectApi: ConnectApi
    dialogApi: DialogApi
    windowApi: WindowApi
  }
}
