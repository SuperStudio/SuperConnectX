// 桌面 UI 通过字符串命令名访问 Rust；只有静态对照 Rust 注册表、TS 契约和 UI 调用字面量，
// 才能在打包前发现漏注册、漏声明或 UI 误调用，而不必等到 WebView 运行时才报命令不存在。
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertDesktopCommandsConsistent,
  extractContractCommands,
  extractRustCommands,
  extractUiCommands,
  scanDesktopUiCommands
} from '../../scripts/check-desktop.mjs'
import { invokeDesktop } from '../../native/desktop/ui/desktopCommands'

afterEach(() => vi.unstubAllGlobals())

describe('桌面命令静态契约', () => {
  it('契约、Rust 注册表和 UI 调用字面量覆盖同一组 47 个命令', () => {
    const rust = extractRustCommands(readFileSync('native/desktop/src/main.rs', 'utf8'))
    const contract = extractContractCommands(
      readFileSync('native/desktop/ui/desktopCommands.ts', 'utf8')
    )
    const ui = scanDesktopUiCommands()

    expect(rust).toHaveLength(47)
    expect(contract).toHaveLength(47)
    expect(new Set(contract)).toEqual(new Set(rust))
    expect(new Set(ui)).toEqual(new Set(rust))
    expect(new Set(ui).size).toBe(47)
    expect(contract).toContain('encoded_length')
    expect(contract).toEqual(expect.arrayContaining(['lab_feed', 'lab_step', 'lab_tool']))
    expect(contract).toContain('serial_preferences')
    expect(contract).toContain('journal_replay')

    // 这两个调用点分别经过局部包装函数和注入参数，仍必须提取到真实命令字面量。
    expect(
      extractUiCommands(readFileSync('native/desktop/ui/serialPreferences.js', 'utf8'))
    ).toEqual(['serial_preferences'])
    expect(extractUiCommands(readFileSync('native/desktop/ui/replay.js', 'utf8'))).toEqual([
      'journal_replay'
    ])
  })

  it('注释中的假调用被忽略，包装函数调用不会当成命令名', () => {
    const source = `
      // invoke('comment_line')
      /* window.__TAURI__.core.invoke('comment_block') */
      const invoke = (rows, initial) =>
        globalThis.window?.__TAURI__?.core.invoke('serial_preferences', { rows, initial })
      async function run(rows) {
        await invoke(rows, true)
        await invoke('journal_replay', { rows: 1, batchSize: 1, mounted: 1, millis: 1 })
        await window?.__TAURI__?.core?.invoke?.('resources')
        await invokeDesktop<'boot'>('boot')
        await invokeDesktop("session_send", { id: 1, text: 'x' })
      }
    `
    expect(extractUiCommands(source)).toEqual([
      'serial_preferences',
      'journal_replay',
      'resources',
      'boot',
      'session_send'
    ])
  })

  it('不匹配检测能发现 Rust 多命令、契约多/少命令和 UI 多/少字面量', () => {
    const base = ['boot', 'resources']

    expect(() =>
      assertDesktopCommandsConsistent({
        rust: [...base, 'extra_rust'],
        contract: base,
        ui: base
      })
    ).toThrow(/Rust 注册但契约缺失|DesktopCommandMap 缺少.*extra_rust/)
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: base,
        contract: [...base, 'extra_contract'],
        ui: base
      })
    ).toThrow(/DesktopCommandMap 多出.*extra_contract/)
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: base,
        contract: ['boot'],
        ui: base
      })
    ).toThrow(/DesktopCommandMap 缺少.*resources/)
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: base,
        contract: base,
        ui: [...base, 'extra_ui']
      })
    ).toThrow(/桌面 UI 调用了 Rust 未注册命令：extra_ui/)
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: base,
        contract: base,
        ui: ['boot']
      })
    ).toThrow(/桌面 UI 未调用 Rust 已注册命令：resources/)
  })

  it('重复命令会在提取和集合比较时被发现', () => {
    const base = ['boot', 'resources']
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: ['boot', ...base],
        contract: base,
        ui: base
      })
    ).toThrow(/Rust generate_handler! 存在重复命令：boot/)
    expect(() =>
      assertDesktopCommandsConsistent({
        rust: base,
        contract: ['boot', ...base],
        ui: base
      })
    ).toThrow(/DesktopCommandMap 存在重复命令：boot/)
    expect(() =>
      extractRustCommands('tauri::generate_handler![sessions::boot, sessions::boot]')
    ).toThrow(/重复命令：boot/)
    expect(() =>
      extractContractCommands(
        'export interface DesktopCommandMap {\n' +
          '  boot: { args: undefined; result: string }\n' +
          '  boot: { args: undefined; result: string }\n' +
          '}'
      )
    ).toThrow(/DesktopCommandMap 存在重复命令：boot/)
  })
})

describe('invokeDesktop 桥接转发', () => {
  it('正常转发参数、原样返回结果，无参命令不传第二个参数', async () => {
    const usage = {
      cpu: 1,
      memRate: 2,
      appCpu: 3,
      appBytes: 4,
      usedBytes: 5,
      totalBytes: 6,
      processes: 7
    }
    const invoke = vi.fn(async () => usage)
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })

    await expect(invokeDesktop('resources')).resolves.toBe(usage)
    expect(invoke.mock.calls[0]).toEqual(['resources'])

    const fingerprint = vi.fn(async () => 'SHA247:abc')
    vi.stubGlobal('window', { __TAURI__: { core: { invoke: fingerprint } } })
    await expect(invokeDesktop('ssh_fingerprint', { host: '127.0.0.1', port: 22 })).resolves.toBe(
      'SHA247:abc'
    )
    expect(fingerprint).toHaveBeenCalledWith('ssh_fingerprint', { host: '127.0.0.1', port: 22 })
  })

  it('Rust 返回的 rejection 原样传播', async () => {
    const failure = new Error('设备已断开')
    const invoke = vi.fn(() => Promise.reject(failure))
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    await expect(invokeDesktop('serial_ports')).rejects.toBe(failure)
  })

  it('桥接缺失时返回带中文原因的 rejected Promise', async () => {
    vi.stubGlobal('window', undefined)
    const pending = invokeDesktop('resources')
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).rejects.toThrow(/桌面命令桥接不可用/)
  })

  it('每次调用动态读取 window，替换桥接后立即生效', async () => {
    // 不在模块加载时缓存 window.__TAURI__，否则测试替换全局桩或桌面重新注入桥接后仍会调用旧函数。
    const first = vi.fn(async () => 'first')
    const second = vi.fn(async () => 'second')
    vi.stubGlobal('window', { __TAURI__: { core: { invoke: first } } })
    await expect(invokeDesktop('smoke_pin')).resolves.toBe('first')

    vi.stubGlobal('window', { __TAURI__: { core: { invoke: second } } })
    await expect(invokeDesktop('smoke_pin')).resolves.toBe('second')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })
})
