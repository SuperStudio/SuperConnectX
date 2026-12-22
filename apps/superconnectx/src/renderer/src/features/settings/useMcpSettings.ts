import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { SettingsTranslator } from './useSettingsPersistence'

export type McpAccessMode = 'read-only' | 'read-write' | 'full'

export interface McpSettingsHost {
  status: () => Promise<{
    settings: Awaited<ReturnType<Window['mcpApi']['getSettings']>>
    enabled: boolean
    endpoint: string | null
    token: string | null
  }>
  getSkillInstallInfo: Window['mcpApi']['getSkillInstallInfo']
  rotateToken: Window['mcpApi']['rotateToken']
  saveSettings: Window['mcpApi']['saveSettings']
  importTemplate: () => Promise<{ name: string; version: number } | undefined>
  installSkill: () => Promise<{ installed: Array<{ path: string }> }>
}

export interface UseMcpSettingsOptions {
  mcp?: McpSettingsHost
  t: SettingsTranslator
}

/**
 * MCP 服务设置、客户端配置与 Skill 安装。
 *
 * 桌面宿主注入 props.mcp 时所有调用都走宿主，错误也由宿主模式弹出；
 * 旧宿主回退到 window.mcpApi / window.dialogApi，保持原有静默差异。
 * 保存后（成功或失败）都重新读取配置，避免界面与服务端状态分叉。
 */
export function useMcpSettings(options: UseMcpSettingsOptions) {
  const { mcp, t } = options

  const mcpStatus = ref({ enabled: false, port: null as number | null, endpoint: null as string | null })
  const mcpConfig = ref({ endpoint: null as string | null, token: null as string | null })
  const mcpSettings = ref({
    enabled: false,
    port: 32180,
    accessMode: 'read-only' as McpAccessMode,
    refreshTokenOnRestart: true,
    allowExport: false
  })
  const mcpSkillInfo = ref({
    targets: [] as Array<{ id: string; path: string }>,
    commands: { gitClone: '', cliInstall: '', symlink: '' }
  })

  const loadMcpConfig = async () => {
    try {
      if (mcp) {
        const { settings, enabled, endpoint, token } = await mcp.status()
        mcpSettings.value = { refreshTokenOnRestart: true, ...settings, enabled }
        mcpStatus.value = { enabled, endpoint, port: enabled ? settings.port : null }
        mcpConfig.value = { endpoint, token }
        mcpSkillInfo.value = await mcp.getSkillInstallInfo()
        return
      }
      mcpSettings.value = { refreshTokenOnRestart: true, ...(await window.mcpApi.getSettings()) }
      mcpStatus.value = await window.mcpApi.getStatus()
      mcpConfig.value = await window.mcpApi.getClientConfig()
      mcpSkillInfo.value = await (mcp ?? window.mcpApi).getSkillInstallInfo()
    } catch (e) {
      if (mcp) ElMessage.error(String(e))
    }
  }

  const saveMcpSettings = async () => {
    try {
      // Vue ref values are reactive proxies and cannot cross Electron's structured-clone IPC boundary.
      const payload = {
        enabled: Boolean(mcpSettings.value.enabled),
        port: Number(mcpSettings.value.port),
        accessMode: mcpSettings.value.accessMode,
        refreshTokenOnRestart: mcpSettings.value.refreshTokenOnRestart,
        allowExport: Boolean(mcpSettings.value.allowExport)
      }
      await (mcp ?? window.mcpApi).saveSettings(payload)
      await loadMcpConfig()
      ElMessage.success(t('mcpSettings.saved'))
    } catch (error) {
      await loadMcpConfig()
      ElMessage.error(String(error))
    }
  }

  const importMcpTemplate = async () => {
    try {
      if (mcp) {
        const template = await mcp.importTemplate()
        if (template) {
          ElMessage.success(
            t('mcpSettings.templateImported', { name: template.name, version: template.version })
          )
        }
        return
      }
      const result = await window.dialogApi.openFileDialog({
        properties: ['openFile'],
        filters: [{ name: 'MCP Template', extensions: ['json'] }]
      })
      const filePath = result?.filePaths?.[0]
      if (!filePath) return
      const template = await window.mcpApi.importTemplate(filePath)
      ElMessage.success(
        t('mcpSettings.templateImported', { name: template.name, version: template.version })
      )
    } catch (error) {
      ElMessage.error(
        error instanceof Error ? error.message : t('mcpSettings.templateImportFailed')
      )
    }
  }

  const copyMcpConfig = async () => {
    if (!mcpConfig.value.endpoint || !mcpConfig.value.token) return
    await navigator.clipboard.writeText(
      JSON.stringify({ endpoint: mcpConfig.value.endpoint, token: mcpConfig.value.token }, null, 2)
    )
    ElMessage.success(t('mcpSettings.configCopied'))
  }

  const rotateMcpToken = async () => {
    try {
      await ElMessageBox.confirm(t('mcpSettings.rotateConfirm'), t('mcpSettings.rotateTitle'), {
        type: 'warning'
      })
      const token = await (mcp ?? window.mcpApi).rotateToken()
      if (token) {
        mcpConfig.value.token = token
        ElMessage.success(t('mcpSettings.rotateSuccess'))
      }
    } catch {
      // 用户取消或轮换失败均保持原令牌
    }
  }

  const installMcpSkill = async () => {
    try {
      const result = await (mcp ?? window.mcpApi).installSkill()
      mcpSkillInfo.value = await (mcp ?? window.mcpApi).getSkillInstallInfo()
      ElMessage.success(
        t('mcpSettings.skillInstalled', { paths: result.installed.map((item) => item.path).join(' , ') })
      )
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : t('mcpSettings.skillInstallFailed'))
    }
  }

  const copySkillGitCommand = async () => {
    if (!mcpSkillInfo.value.commands.gitClone) {
      mcpSkillInfo.value = await (mcp ?? window.mcpApi).getSkillInstallInfo()
    }
    await navigator.clipboard.writeText(mcpSkillInfo.value.commands.gitClone)
    ElMessage.success(t('mcpSettings.gitCopied'))
  }

  const copyCliInstallCommand = async () => {
    if (!mcpSkillInfo.value.commands.cliInstall) {
      mcpSkillInfo.value = await (mcp ?? window.mcpApi).getSkillInstallInfo()
    }
    await navigator.clipboard.writeText(mcpSkillInfo.value.commands.cliInstall)
    ElMessage.success(t('mcpSettings.cliCopied'))
  }

  return {
    mcpStatus,
    mcpConfig,
    mcpSettings,
    mcpSkillInfo,
    loadMcpConfig,
    saveMcpSettings,
    importMcpTemplate,
    copyMcpConfig,
    rotateMcpToken,
    installMcpSkill,
    copySkillGitCommand,
    copyCliInstallCommand
  }
}
