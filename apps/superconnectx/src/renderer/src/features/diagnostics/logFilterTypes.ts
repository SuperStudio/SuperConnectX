export interface LogFilterLine {
  lineNumber: number
  text: string
}

export interface LogFilterSettings {
  pattern?: string
  panelWidth?: number
}

export interface LogFilterStore {
  getLogFilter: () => Promise<LogFilterSettings>
  saveLogFilter: (settings: LogFilterSettings) => Promise<unknown>
}
