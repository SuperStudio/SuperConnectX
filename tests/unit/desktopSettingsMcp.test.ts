import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const elMessage = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}))
const elMessageBox = vi.hoisted(() => ({
  confirm: vi.fn(),
  prompt: vi.fn()
}))

vi.mock('element-plus', () => ({ ElMessage: elMessage, ElMessageBox: elMessageBox }))

import { useMcpSettings, type McpSettingsHost } from '../../apps/superconnectx/src/renderer/src/features/settings/useMcpSettings'
import type { SettingsTranslator } from '../../apps/superconnectx/src/renderer/src/features/settings/useSettingsPersistence'

const t: SettingsTranslator = (key) => key

const skillInfo = {
  targets: [{ id: 'claude', path: '/home/.claude/skills' }],
  commands: { gitClone: 'git clone x', cliInstall: 'npm i -g x', symlink: 'ln -s x' }
}

function createHost() {
  const host: McpSettingsHost = {
    status: vi.fn().mockResolvedValue({
      settings: {
        enabled: true,
        port: 32180,
        accessMode: 'read-write',
        allowExport: true
      },
      enabled: true,
      endpoint: 'http://127.0.0.1:32180/mcp',
      token: 'token-1'
    }),
    getSkillInstallInfo: vi.fn().mockResolvedValue(skillInfo),
    rotateToken: vi.fn().mockResolvedValue('token-2'),
    saveSettings: vi.fn().mockResolvedValue(true),
    importTemplate: vi.fn().mockResolvedValue({ name: 'demo', version: 2 }),
    installSkill: vi.fn().mockResolvedValue({ installed: [{ path: '/a' }, { path: '/b' }] })
  }
  return host
}

let clipboardWriteText: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  elMessageBox.confirm.mockReset()
  clipboardWriteText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboardWriteText } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useMcpSettings', () => {
  it('loads status/config/skill info from an injected desktop host', async () => {
    const host = createHost()
    const mcp = useMcpSettings({ mcp: host, t })

    await mcp.loadMcpConfig()

    expect(host.status).toHaveBeenCalledTimes(1)
    expect(mcp.mcpSettings.value).toEqual({
      refreshTokenOnRestart: true,
      enabled: true,
      port: 32180,
      accessMode: 'read-write',
      allowExport: true
    })
    expect(mcp.mcpStatus.value).toEqual({
      enabled: true,
      port: 32180,
      endpoint: 'http://127.0.0.1:32180/mcp'
    })
    expect(mcp.mcpConfig.value).toEqual({
      endpoint: 'http://127.0.0.1:32180/mcp',
      token: 'token-1'
    })
    expect(mcp.mcpSkillInfo.value).toEqual(skillInfo)
  })

  it('hides the port when the host reports the MCP server disabled', async () => {
    const host = createHost()
    host.status = vi.fn().mockResolvedValue({
      settings: { enabled: false, port: 40000, accessMode: 'read-only', allowExport: false },
      enabled: false,
      endpoint: null,
      token: null
    })
    const mcp = useMcpSettings({ mcp: host, t })
    await mcp.loadMcpConfig()
    expect(mcp.mcpStatus.value).toEqual({ enabled: false, port: null, endpoint: null })
  })

  it('shows host load errors, while legacy window.mcpApi failures stay silent', async () => {
    const host = createHost()
    host.status = vi.fn().mockRejectedValue(new Error('host offline'))
    const withHost = useMcpSettings({ mcp: host, t })
    await withHost.loadMcpConfig()
    expect(elMessage.error).toHaveBeenCalledWith('Error: host offline')

    elMessage.error.mockClear()
    const getSettings = vi.fn().mockRejectedValue(new Error('ipc offline'))
    vi.stubGlobal('window', {
      mcpApi: {
        getSettings,
        getStatus: vi.fn(),
        getClientConfig: vi.fn(),
        getSkillInstallInfo: vi.fn()
      }
    })
    const legacy = useMcpSettings({ t })
    await legacy.loadMcpConfig()
    expect(getSettings).toHaveBeenCalledTimes(1)
    expect(elMessage.error).not.toHaveBeenCalled()
  })

  it('loads settings/config/status/skill info from window.mcpApi when no host is injected', async () => {
    vi.stubGlobal('window', {
      mcpApi: {
        getSettings: vi.fn().mockResolvedValue({
          enabled: false,
          port: 32180,
          accessMode: 'full',
          allowExport: true
        }),
        getStatus: vi.fn().mockResolvedValue({ enabled: false, port: null, endpoint: null }),
        getClientConfig: vi.fn().mockResolvedValue({ endpoint: 'e', token: 't' }),
        getSkillInstallInfo: vi.fn().mockResolvedValue(skillInfo)
      }
    })
    const mcp = useMcpSettings({ t })
    await mcp.loadMcpConfig()
    expect(mcp.mcpSettings.value).toEqual({
      refreshTokenOnRestart: true,
      enabled: false,
      port: 32180,
      accessMode: 'full',
      allowExport: true
    })
    expect(mcp.mcpConfig.value).toEqual({ endpoint: 'e', token: 't' })
    expect(mcp.mcpSkillInfo.value).toEqual(skillInfo)
  })

  it('coerces the save payload to plain IPC values, reloads config and shows success', async () => {
    const host = createHost()
    const mcp = useMcpSettings({ mcp: host, t })
    mcp.mcpSettings.value = {
      enabled: 1 as unknown as boolean,
      port: '12345' as unknown as number,
      accessMode: 'full',
      refreshTokenOnRestart: false,
      allowExport: 0 as unknown as boolean
    }

    await mcp.saveMcpSettings()

    expect(host.saveSettings).toHaveBeenCalledWith({
      enabled: true,
      port: 12345,
      accessMode: 'full',
      refreshTokenOnRestart: false,
      allowExport: false
    })
    expect(host.status).toHaveBeenCalledTimes(1)
    expect(mcp.mcpSettings.value.accessMode).toBe('read-write')
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.saved')
  })

  it('reloads config and shows the error when saving fails', async () => {
    const host = createHost()
    host.saveSettings = vi.fn().mockRejectedValue(new Error('save failed'))
    const mcp = useMcpSettings({ mcp: host, t })

    await mcp.saveMcpSettings()

    expect(host.status).toHaveBeenCalledTimes(1)
    expect(elMessage.error).toHaveBeenCalledWith('Error: save failed')
    expect(elMessage.success).not.toHaveBeenCalled()
  })

  it('imports templates through the host and handles missing/failed templates', async () => {
    const host = createHost()
    const mcp = useMcpSettings({ mcp: host, t })

    await mcp.importMcpTemplate()
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.templateImported')

    elMessage.success.mockClear()
    host.importTemplate = vi.fn().mockResolvedValue(undefined)
    await mcp.importMcpTemplate()
    expect(elMessage.success).not.toHaveBeenCalled()

    host.importTemplate = vi.fn().mockRejectedValue(new Error('bad template'))
    await mcp.importMcpTemplate()
    expect(elMessage.error).toHaveBeenCalledWith('bad template')
  })

  it('imports templates via dialog + window.mcpApi and falls back on non-Error rejections', async () => {
    const imports = vi.fn().mockResolvedValue({ name: 'file-template', version: 1 })
    const openFileDialog = vi.fn().mockResolvedValue({ filePaths: ['/tmp/tpl.json'] })
    vi.stubGlobal('window', {
      dialogApi: { openFileDialog },
      mcpApi: { importTemplate: imports }
    })
    const mcp = useMcpSettings({ t })

    await mcp.importMcpTemplate()
    expect(openFileDialog).toHaveBeenCalledWith({
      properties: ['openFile'],
      filters: [{ name: 'MCP Template', extensions: ['json'] }]
    })
    expect(imports).toHaveBeenCalledWith('/tmp/tpl.json')
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.templateImported')

    elMessage.success.mockClear()
    openFileDialog.mockResolvedValueOnce({ filePaths: [] })
    await mcp.importMcpTemplate()
    expect(imports).toHaveBeenCalledTimes(1)
    expect(elMessage.success).not.toHaveBeenCalled()

    openFileDialog.mockResolvedValueOnce({ filePaths: ['/tmp/bad.json'] })
    imports.mockRejectedValueOnce('string failure')
    await mcp.importMcpTemplate()
    expect(elMessage.error).toHaveBeenCalledWith('mcpSettings.templateImportFailed')
  })

  it('copies the client config only when both endpoint and token exist', async () => {
    const mcp = useMcpSettings({ t })
    await mcp.copyMcpConfig()
    expect(clipboardWriteText).not.toHaveBeenCalled()

    mcp.mcpConfig.value = { endpoint: 'http://endpoint', token: 'secret' }
    await mcp.copyMcpConfig()
    expect(clipboardWriteText).toHaveBeenCalledWith(
      JSON.stringify({ endpoint: 'http://endpoint', token: 'secret' }, null, 2)
    )
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.configCopied')
  })

  it('rotates the token on confirmation and stays silent on cancellation/failure', async () => {
    const host = createHost()
    const mcp = useMcpSettings({ mcp: host, t })
    mcp.mcpConfig.value = { endpoint: 'e', token: 'old' }
    elMessageBox.confirm.mockResolvedValue('confirm')

    await mcp.rotateMcpToken()
    expect(host.rotateToken).toHaveBeenCalledTimes(1)
    expect(mcp.mcpConfig.value.token).toBe('token-2')
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.rotateSuccess')

    elMessage.success.mockClear()
    const nextRotate = vi.fn().mockResolvedValue(null)
    host.rotateToken = nextRotate
    await mcp.rotateMcpToken()
    expect(nextRotate).toHaveBeenCalledTimes(1)
    expect(mcp.mcpConfig.value.token).toBe('token-2')
    expect(elMessage.success).not.toHaveBeenCalled()

    elMessageBox.confirm.mockRejectedValueOnce('cancel')
    await mcp.rotateMcpToken()
    expect(nextRotate).toHaveBeenCalledTimes(1)

    elMessageBox.confirm.mockResolvedValue('confirm')
    host.rotateToken = vi.fn().mockRejectedValue(new Error('rotate failed'))
    await expect(mcp.rotateMcpToken()).resolves.toBeUndefined()
    expect(elMessage.error).not.toHaveBeenCalled()
  })

  it('installs skills, reports paths and refreshes install info', async () => {
    const host = createHost()
    const nextInfo = {
      targets: [],
      commands: { gitClone: '', cliInstall: '', symlink: '' }
    }
    host.getSkillInstallInfo = vi.fn().mockResolvedValueOnce(nextInfo)
    const mcp = useMcpSettings({ mcp: host, t })

    await mcp.installMcpSkill()
    expect(host.installSkill).toHaveBeenCalledTimes(1)
    expect(elMessage.success).toHaveBeenCalledWith('mcpSettings.skillInstalled')
    expect(mcp.mcpSkillInfo.value).toEqual(nextInfo)

    host.installSkill = vi.fn().mockRejectedValueOnce(new Error('not writable'))
    await mcp.installMcpSkill()
    expect(elMessage.error).toHaveBeenCalledWith('not writable')

    host.installSkill = vi.fn().mockRejectedValueOnce('unknown failure')
    await mcp.installMcpSkill()
    expect(elMessage.error).toHaveBeenLastCalledWith('mcpSettings.skillInstallFailed')
  })

  it('lazily loads and copies skill install commands', async () => {
    const host = createHost()
    const mcp = useMcpSettings({ mcp: host, t })

    await mcp.copySkillGitCommand()
    expect(host.getSkillInstallInfo).toHaveBeenCalledTimes(1)
    expect(clipboardWriteText).toHaveBeenLastCalledWith('git clone x')
    expect(elMessage.success).toHaveBeenLastCalledWith('mcpSettings.gitCopied')

    await mcp.copySkillGitCommand()
    expect(host.getSkillInstallInfo).toHaveBeenCalledTimes(1)

    mcp.mcpSkillInfo.value = {
      targets: [],
      commands: { gitClone: '', cliInstall: '', symlink: '' }
    }
    host.getSkillInstallInfo = vi.fn().mockResolvedValue(skillInfo)
    await mcp.copyCliInstallCommand()
    expect(host.getSkillInstallInfo).toHaveBeenCalledTimes(1)
    expect(clipboardWriteText).toHaveBeenLastCalledWith('npm i -g x')
    expect(elMessage.success).toHaveBeenLastCalledWith('mcpSettings.cliCopied')
  })
})
