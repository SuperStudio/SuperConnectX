// 升级检查与后台提醒：并发手动/后台检查复用同一请求；启动后的空闲提醒只在前台
// 且没有对话框遮罩时打开，后台断网错误静默忽略。定时器在组件卸载时统一清理。
export function createAppUpdater({
  invoke,
  version,
  preferences,
  getUpdater,
  documentRef = document,
  scheduleDelay = 3000
}) {
  let pendingCheck
  let backgroundTimer
  let manualCheck = false
  function checkRelease() {
    pendingCheck ??= invoke('check_release').finally(() => {
      pendingCheck = null
    })
    return pendingCheck
  }
  function scheduleUpdate() {
    backgroundTimer = setTimeout(async () => {
      if (manualCheck || !preferences.value.autoCheckUpdate) return
      try {
        const info = await checkRelease()
        if (
          info.version !== version &&
          preferences.value.autoCheckUpdate &&
          !manualCheck &&
          documentRef.hasFocus() &&
          !documentRef.querySelector('.el-overlay:not([style*="display: none"])')
        ) {
          await getUpdater().open(info)
        }
      } catch {
        /* 后台断网静默处理，手动检查时显示错误和重试。 */
      }
    }, scheduleDelay)
  }
  function startManualCheck() {
    manualCheck = true
    return getUpdater().open()
  }
  const updates = {
    version,
    check: checkRelease,
    open: (link, version, releaseTag) => invoke('open_project_link', { link, version, releaseTag })
  }
  function dispose() {
    clearTimeout(backgroundTimer)
  }
  return { checkRelease, scheduleUpdate, startManualCheck, updates, dispose }
}
