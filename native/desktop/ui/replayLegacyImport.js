import { deadlineAfter, waitUntil } from './wait'

export function legacyImportStatusMatches(name, expected, text) {
  return name === 'commands'
    ? text.includes(expected + ' 条命令')
    : text.startsWith('新增 ' + expected)
}

// 使用正式入口导入临时目录，再次点击应跳过重复记录且活动标签不变。
export async function checkLegacyImport(tick) {
  const until = (test, message) => waitUntil(test, deadlineAfter(5000), { interval: 20, message })
  const active = document.querySelector('.tab-item.active')?.dataset.tabId
  await until(() => document.querySelector('.legacy-import [data-import]'), '迁移弹窗未加载')
  for (const name of ['connections', 'commands', 'tabs']) {
    const row = document.querySelector('.legacy-import [data-import="' + name + '"]')
    for (const expected of [1, 0]) {
      row.querySelector('button').click()
      await tick()
      await until(() => !row.querySelector('button').disabled, '迁移超时 ' + name)
      const text = row.querySelector('[role=status]').textContent
      if (!legacyImportStatusMatches(name, expected, text))
        throw Error('本机迁移数量不一致 ' + name + ' ' + text)
    }
  }
  const tabs = [...document.querySelectorAll('.tab-item')].filter((t) =>
    t.textContent.includes('usbserial-SCX12345')
  )
  if (
    tabs.length !== 1 ||
    !tabs[0].classList.contains('pinned') ||
    !tabs[0].querySelector('.connection-dot.offline') ||
    document.querySelector('.tab-item.active')?.dataset.tabId !== active ||
    document.querySelector('.session-info[data-state=connected]') ||
    document.body.textContent.includes('discard-me')
  )
    throw Error('旧串口标签未离线恢复、泄露私密字段或抢占当前页面')
  document.querySelector('.legacy-import .el-dialog__footer button').click()
  await tick()
}
