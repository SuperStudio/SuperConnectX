// 启动编排：先读取运行模式，再按模式加载设置与恢复工作区；
// smoke 模式挂载后进入隐藏窗口回归，最后统一交给 finish_smoke 汇报。
export function createAppBootstrap({
  invoke,
  windowRef = window,
  nextTick,
  loadSettings,
  restoreTerminalTheme,
  restoreCommands,
  panel,
  desktop,
  smokeMode,
  help,
  error,
  reportError,
  scheduleUpdate,
  runSmoke
}) {
  let listening = false
  const onSaveFailed = (e) => reportError(String(e.detail))
  async function boot() {
    const mode = await invoke('boot')
    if (mode === 'desktop') {
      windowRef.addEventListener('settings-save-failed', onSaveFailed)
      listening = true
    }
    smokeMode.value = mode === 'smoke'
    if (mode === 'desktop' || mode === 'smoke') {
      try {
        await loadSettings(mode === 'desktop')
      } catch (e) {
        help.value = 'error'
        error.value = String(e)
      }
    }
    if (mode !== 'smoke') {
      // 挂载后恢复列表，串口枚举延后执行，禁止自动连接。
      desktop.value = mode === 'desktop'
      if (desktop.value) {
        restoreTerminalTheme()
        await Promise.allSettled([panel.value.restore(), restoreCommands()])
        if (!help.value) scheduleUpdate()
      }
      return
    }
    panel.value.showTool('logs')
    await nextTick()
    await runSmoke()
  }
  function dispose() {
    if (!listening) return
    windowRef.removeEventListener('settings-save-failed', onSaveFailed)
    listening = false
  }
  return { boot, dispose }
}
