import { afterEach, describe, expect, it, vi } from 'vitest'
import * as replay from '../../native/desktop/ui/replay.js'
import {
  createMenuStore,
  isMenuItemPresent,
  menuItemState,
  menuLabel
} from '../../native/desktop/ui/replayMenu.js'
import {
  createJournalRows,
  JOURNAL_REPLAY_BATCH_SIZE,
  JOURNAL_REPLAY_ROWS,
  journalCopyComplete,
  journalHistoryRangeValid,
  journalLastRowTextValid
} from '../../native/desktop/ui/replayJournal.js'
import { deadlineAfter, sleep, waitUntil } from '../../native/desktop/ui/wait.js'
import {
  pixelMatchesColor,
  terminalBackgroundMatches,
  terminalForegroundVisible,
  zoomModifier
} from '../../native/desktop/ui/replayTerminal.js'
import { legacyImportStatusMatches } from '../../native/desktop/ui/replayLegacyImport.js'

afterEach(() => vi.useRealTimers())

describe('replay 等待与截止时间', () => {
  it('deadlineAfter 在注入时钟上累加超时毫秒数', () => {
    expect(deadlineAfter(3000, () => 12.5)).toBe(3012.5)
    expect(deadlineAfter(0, () => -1)).toBe(-1)
  })

  it('waitUntil 条件立即成立时不读取时钟也不等待', async () => {
    let clockReads = 0
    const delays: number[] = []
    await waitUntil(() => true, 100, {
      interval: 25,
      message: '不应超时',
      now: () => {
        clockReads += 1
        return 0
      },
      delay: async (ms) => {
        delays.push(ms)
      }
    })
    expect(clockReads).toBe(0)
    expect(delays).toEqual([])
  })

  it('waitUntil 按间隔轮询直到条件成立', async () => {
    let now = 0
    let checks = 0
    const delays: number[] = []
    await waitUntil(
      () => {
        checks += 1
        return checks === 3
      },
      100,
      {
        interval: 25,
        message: '超时',
        now: () => now,
        delay: async (ms) => {
          delays.push(ms)
          now += ms
        }
      }
    )
    expect(checks).toBe(3)
    expect(delays).toEqual([25, 25])
  })

  it('waitUntil 在时钟严格超过截止时间后抛出消息并停止轮询', async () => {
    let now = 0
    let messageCalls = 0
    let checks = 0
    const delays: number[] = []
    await expect(
      waitUntil(
        () => {
          checks += 1
          return false
        },
        100,
        {
          interval: 50,
          message: () => {
            messageCalls += 1
            return '等待超时 ' + checks
          },
          now: () => now,
          delay: async (ms) => {
            delays.push(ms)
            now += ms
          }
        }
      )
    ).rejects.toThrow('等待超时 4')
    // 恰好等于截止时间还不算超时，再多等一个间隔才失败。
    expect(delays).toEqual([50, 50, 50])
    expect(messageCalls).toBe(1)
  })

  it('waitUntil 支持静态错误文案', async () => {
    let now = 0
    await expect(
      waitUntil(() => false, 10, {
        interval: 15,
        message: '固定失败',
        now: () => now,
        delay: async (ms) => {
          now += ms
        }
      })
    ).rejects.toThrow('固定失败')
  })

  it('sleep 延后指定毫秒后完成', async () => {
    vi.useFakeTimers()
    let settled = false
    const pending = sleep(15).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(14)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(settled).toBe(true)
  })

  it('waitUntil 默认间隔 15ms，未提供文案时使用等待超时', async () => {
    let checks = 0
    const delays: number[] = []
    await waitUntil(
      () => {
        checks += 1
        return checks === 2
      },
      100,
      {
        now: () => 0,
        delay: async (ms) => {
          delays.push(ms)
        }
      }
    )
    expect(delays).toEqual([15])

    await expect(
      waitUntil(() => false, 0, {
        now: () => 1,
        delay: async () => {}
      })
    ).rejects.toThrow('等待超时')
  })
})

describe('replay 菜单状态与校验', () => {
  it('菜单状态存储可独立设置、读取和清空', () => {
    const first = createMenuStore()
    const second = createMenuStore()
    const menu = { items: [['settings', '设置']], select: () => {} }
    first.set(menu)
    expect(first.current()).toBe(menu)
    expect(second.current()).toBeUndefined()
    first.clear()
    expect(first.current()).toBeNull()
  })

  it('menuLabel 优先使用按键，否则用期望项拼出用途', () => {
    expect(menuLabel('settings', ['settings', 'other'])).toBe('settings')
    expect(menuLabel('', ['settings', 'other'])).toBe('settings/other')
    expect(menuLabel(null, ['appDir', 'dataDir'])).toBe('appDir/dataDir')
    expect(menuLabel(undefined, [])).toBe('')
  })

  it('isMenuItemPresent 跳过占位项，只按菜单 id 匹配', () => {
    const items = [null, ['settings', '设置'], ['about', '关于', false]]
    expect(isMenuItemPresent(items, 'settings')).toBe(true)
    expect(isMenuItemPresent(items, 'about')).toBe(true)
    expect(isMenuItemPresent(items, 'missing')).toBe(false)
    expect(isMenuItemPresent([null, []], '')).toBe(false)
    expect(isMenuItemPresent([['']], '')).toBe(true)
  })

  it('menuItemState 区分缺失、显式禁用和默认可用', () => {
    const items = [
      ['enabled', '可用', true],
      ['implicit', '默认可用'],
      ['disabled', '禁用', false],
      null
    ]
    expect(menuItemState(items, 'enabled')).toBe('enabled')
    expect(menuItemState(items, 'implicit')).toBe('enabled')
    expect(menuItemState(items, 'disabled')).toBe('disabled')
    expect(menuItemState(items, 'missing')).toBe('missing')
    expect(menuItemState(items, 'toString')).toBe('missing')
  })

  it('clickMenu 对不可见菜单按钮报出原中文错误且不触发点击', async () => {
    const click = vi.fn()
    await expect(
      replay.clickMenu({ getClientRects: () => [], click }, 'settings', ['settings'])
    ).rejects.toThrow('菜单按钮不可见 settings')
    expect(click).not.toHaveBeenCalled()
  })

  it('chooseNativeItem 等待菜单创建超时后报错', async () => {
    vi.useFakeTimers()
    const pending = replay.chooseNativeItem('settings', ['settings'])
    const assertion = expect(pending).rejects.toThrow('未创建系统菜单 settings')
    await vi.advanceTimersByTimeAsync(3010)
    await assertion
  })
})

describe('日志回放数据与校验', () => {
  it('固定回放生成 12000 行、80 行一批且保留交互与文本标记', () => {
    expect(JOURNAL_REPLAY_ROWS).toBe(12000)
    expect(JOURNAL_REPLAY_BATCH_SIZE).toBe(80)
    const rows = createJournalRows()
    expect(rows).toHaveLength(12000)
    expect(rows[0]).toEqual({
      seq: 1,
      time: '2026-12-12 08:00:00.000',
      tx: true,
      text: '\x1b[32m设备🚀\x1b[0m 连接正常 input=0A 0B 0C 0D seq=1'
    })
    expect(rows[15]).toMatchObject({ seq: 16, tx: false })
    expect(rows[16]).toMatchObject({ seq: 17, tx: true })
    expect(rows[11999]).toMatchObject({ seq: 12000, tx: false })
    expect(rows[11999].text.endsWith('seq=12000')).toBe(true)
    expect(createJournalRows(0)).toEqual([])
  })

  it('journalLastRowTextValid 要求字符串包含末行序号', () => {
    expect(journalLastRowTextValid('前缀 seq=12000')).toBe(true)
    expect(journalLastRowTextValid('seq=12000 后缀')).toBe(true)
    expect(journalLastRowTextValid('seq=1200')).toBe(false)
    expect(journalLastRowTextValid('')).toBe(false)
    expect(journalLastRowTextValid(undefined)).toBe(false)
    expect(journalLastRowTextValid(null)).toBe(false)
  })

  it('journalCopyComplete 核对 10000 行、屏外历史与末行标记', () => {
    const copyWith = ({
      count = 10000,
      middle = true,
      ending = 'seq=12000'
    }: { count?: number; middle?: boolean; ending?: string } = {}) =>
      Array.from({ length: count }, (_, i) => {
        if (i === 0) return 'first'
        if (middle && i === 4000) return 'row seq=2001'
        if (i === count - 1) return 'tail ' + ending
        return 'line'
      }).join('\n')
    expect(journalCopyComplete(copyWith())).toBe(true)
    expect(journalCopyComplete(copyWith({ ending: '前缀 seq=12000' }))).toBe(true)
    expect(journalCopyComplete(copyWith({ count: 9999 }))).toBe(false)
    expect(journalCopyComplete(copyWith({ count: 10001 }))).toBe(false)
    expect(journalCopyComplete(copyWith({ middle: false }))).toBe(false)
    expect(journalCopyComplete(copyWith({ ending: 'seq=12000-extra' }))).toBe(false)
    expect(journalCopyComplete('')).toBe(false)
  })

  it('journalHistoryRangeValid 只接受保留新窗口首行且已淘汰旧末行的状态', () => {
    expect(journalHistoryRangeValid(true, false)).toBe(true)
    expect(journalHistoryRangeValid(true, false)).toBe(true)
    expect(journalHistoryRangeValid(true, true)).toBe(false)
    expect(journalHistoryRangeValid(false, false)).toBe(false)
    expect(journalHistoryRangeValid(null, undefined)).toBe(false)
    expect(journalHistoryRangeValid('kept', '')).toBe(true)
  })
})

describe('终端回放辅助判断', () => {
  it('zoomModifier 仅 macOS 使用 Command，其余平台使用 Ctrl', () => {
    expect(zoomModifier('mac')).toEqual({ metaKey: true })
    expect(zoomModifier('win')).toEqual({ ctrlKey: true })
    expect(zoomModifier('linux')).toEqual({ ctrlKey: true })
    expect(zoomModifier('darwin')).toEqual({ ctrlKey: true })
  })

  it('terminalBackgroundMatches 严格比较 CSS rgb 文本', () => {
    expect(terminalBackgroundMatches('rgb(255, 255, 255)', [255, 255, 255])).toBe(true)
    expect(terminalBackgroundMatches('rgb(30, 30, 30)', [30, 30, 30])).toBe(true)
    expect(terminalBackgroundMatches('rgb(30,30,30)', [30, 30, 30])).toBe(false)
    expect(terminalBackgroundMatches('rgba(0, 0, 0, 1)', [0, 0, 0])).toBe(false)
    expect(terminalBackgroundMatches('rgb(0, 0, 0)', [0, 0, 1])).toBe(false)
  })

  it('terminalForegroundVisible 要求日志前景不同于背景', () => {
    expect(terminalForegroundVisible('rgb(255, 255, 255)', 'rgb(0, 0, 0)')).toBe(true)
    expect(terminalForegroundVisible('rgb(0, 0, 0)', 'rgb(0, 0, 0)')).toBe(false)
  })

  it('pixelMatchesColor 要求不透明且 RGB 三通道一致', () => {
    expect(pixelMatchesColor(new Uint8ClampedArray([30, 30, 30, 255]), [30, 30, 30])).toBe(true)
    expect(pixelMatchesColor(new Uint8ClampedArray([30, 30, 29, 255]), [30, 30, 30])).toBe(false)
    expect(pixelMatchesColor(new Uint8ClampedArray([30, 30, 30, 254]), [30, 30, 30])).toBe(false)
    expect(pixelMatchesColor(new Uint8ClampedArray([30, 30, 30, 0]), [30, 30, 30])).toBe(false)
  })
})

describe('旧数据迁移状态文案', () => {
  it('命令迁移按包含条数，其他类型按新增前缀匹配', () => {
    expect(legacyImportStatusMatches('commands', 1, '新增 1 条命令')).toBe(true)
    expect(legacyImportStatusMatches('commands', 0, '新增 0 条命令')).toBe(true)
    expect(legacyImportStatusMatches('commands', 1, '新增 10 条命令')).toBe(false)
    expect(legacyImportStatusMatches('commands', 1, '新增 条命令')).toBe(false)
    expect(legacyImportStatusMatches('connections', 1, '新增 1 个连接')).toBe(true)
    expect(legacyImportStatusMatches('tabs', 0, '新增 0 个标签')).toBe(true)
    expect(legacyImportStatusMatches('connections', 1, '已存在 新增 1 个连接')).toBe(false)
    expect(legacyImportStatusMatches('tabs', 1, '新增 10 个标签')).toBe(true)
    expect(legacyImportStatusMatches('tabs', 1, '')).toBe(false)
  })
})

describe('replay.js 稳定导出入口', () => {
  it('保留原有全部导出函数且名称不变', () => {
    const names = Object.keys(replay).sort()
    expect(names).toEqual(
      [
        'checkActionStyles',
        'checkBaud',
        'checkButtons',
        'checkChoiceStyles',
        'checkSelectLists',
        'checkLegacyImport',
        'checkLiveSerial',
        'checkMenuHover',
        'checkPopupStyles',
        'checkSerialDialog',
        'checkSerialLayout',
        'checkSettingsStyles',
        'checkSyntax',
        'checkTerminalKeys',
        'checkTerminalTheme',
        'chooseNativeItem',
        'clickMenu',
        'replayJournal',
        'replayMenus'
      ].sort()
    )
    for (const name of names)
      expect(typeof replay[name as keyof typeof replay], name).toBe('function')
  })
})
