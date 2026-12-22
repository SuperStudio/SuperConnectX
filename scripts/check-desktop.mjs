import { createHash } from 'node:crypto'
// 只检查活动工作区。历史导出格式和兼容测试中仍可出现旧产品名称。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
const read = (file) => readFileSync(file, 'utf8')
const COMMAND_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// 仅去掉注释，保留字符串内容，避免注释里的 invoke('fake') 被当成真实调用。
function stripComments(source) {
  let output = ''
  let index = 0
  let lastToken = ''
  let lastSymbol = ''
  let inToken = false
  const regexWords = new Set([
    'return',
    'case',
    'throw',
    'typeof',
    'void',
    'delete',
    'in',
    'of',
    'new',
    'else',
    'do',
    'yield',
    'await'
  ])
  const regexSymbols = new Set('(,[{=:;!?&|+-*%^~<>/'.split(''))
  const identifier = /[A-Za-z0-9_$]/
  const regexCanStart = () =>
    (!lastSymbol && !lastToken) ||
    regexSymbols.has(lastSymbol) ||
    (lastToken !== '' && regexWords.has(lastToken))
  const noteSymbol = (symbol) => {
    lastToken = ''
    lastSymbol = symbol
    inToken = false
  }
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      output += '  '
      index += 2
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
        output += ' '
        index += 1
      }
      continue
    }
    if (char === '/' && next === '*') {
      output += '  '
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        output += source[index] === '\n' || source[index] === '\r' ? source[index] : ' '
        index += 1
      }
      if (index < source.length) {
        output += '  '
        index += 2
      }
      continue
    }
    if (char === '<' && source.startsWith('<!--', index)) {
      output += '    '
      index += 4
      while (index < source.length && !source.startsWith('-->', index)) {
        output += source[index] === '\n' || source[index] === '\r' ? source[index] : ' '
        index += 1
      }
      if (index < source.length) {
        output += '   '
        index += 3
      }
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      output += char
      index += 1
      while (index < source.length) {
        const current = source[index]
        output += current
        index += 1
        if (current === '\\' && index < source.length) {
          output += source[index]
          index += 1
          continue
        }
        if (current === quote) break
      }
      noteSymbol(')')
      continue
    }
    if (char === '/' && regexCanStart()) {
      output += char
      index += 1
      let inClass = false
      while (index < source.length) {
        const current = source[index]
        output += current
        index += 1
        if (current === '\\' && index < source.length) {
          output += source[index]
          index += 1
          continue
        }
        if (current === '[') inClass = true
        else if (current === ']') inClass = false
        else if (current === '/' && !inClass) break
      }
      while (index < source.length && /[a-z]/i.test(source[index])) {
        output += source[index]
        index += 1
      }
      noteSymbol(')')
      continue
    }
    output += char
    if (/\s/.test(char)) {
      inToken = false
    } else if (identifier.test(char)) {
      if (inToken) lastToken += char
      else {
        lastToken = char
        lastSymbol = ''
        inToken = true
      }
    } else {
      noteSymbol(char)
    }
    index += 1
  }
  return output
}

export function extractRustCommands(source) {
  const match = source.match(/generate_handler!\s*\[([\s\S]*?)\]/)
  if (!match) throw new Error('未找到 Rust generate_handler![...] 命令注册表')
  const commands = []
  for (const raw of stripComments(match[1]).split(',')) {
    const token = raw.trim()
    if (!token) continue
    const name = token.split('::').at(-1).trim()
    if (!COMMAND_NAME.test(name)) throw new Error('Rust 命令注册项无效：' + token)
    commands.push(name)
  }
  const duplicates = findDuplicateCommands(commands)
  if (duplicates.length)
    throw new Error('Rust generate_handler! 存在重复命令：' + duplicates.join('、'))
  return commands
}

export function extractContractCommands(source) {
  const code = stripComments(source)
  const match = code.match(/export\s+interface\s+DesktopCommandMap\s*\{/)
  if (!match) throw new Error('未找到 DesktopCommandMap 接口')
  const start = match.index + match[0].length
  let depth = 1
  let index = start
  while (index < code.length && depth > 0) {
    const char = code[index]
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
    index += 1
  }
  if (depth !== 0) throw new Error('DesktopCommandMap 接口花括号未闭合')
  const body = code.slice(start, index - 1)
  const commands = []
  for (const line of body.split(/\r?\n/)) {
    const key = line.match(/^ {2}(?![ \t])([A-Za-z_$][\w$]*)\s*:/)
    if (key) commands.push(key[1])
  }
  if (!commands.length) throw new Error('DesktopCommandMap 未声明任何命令')
  const duplicates = findDuplicateCommands(commands)
  if (duplicates.length) throw new Error('DesktopCommandMap 存在重复命令：' + duplicates.join('、'))
  return commands
}

const UI_CALL =
  /(?:\b(?:window|globalThis\s*\.\s*window)\s*(?:\?\.|\.)\s*__TAURI__\s*(?:\?\.|\.)\s*core\s*(?:\?\.|\.)\s*invoke|(?<![.$\w])(?:invokeDesktop|invoke))(?:\s*<[^()\n]*>)?\s*(?:\?\.)?\s*\(\s*(['"`])([A-Za-z_][A-Za-z0-9_]*)\1/g

function scanUiCode(source) {
  return [...stripComments(source).matchAll(UI_CALL)].map((match) => match[2])
}

export function extractUiCommands(source) {
  const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
  const scripts = [...source.matchAll(scriptPattern)].map((match) => match[1])
  if (!scripts.length) return scanUiCode(source)
  const commands = scripts.flatMap(scanUiCode)
  // 模板指令中也可能直接写表达式；移除脚本和样式后再扫描，防止脚本调用重复计数。
  const markup = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  commands.push(...scanUiCode(markup))
  return commands
}

export function scanDesktopUiCommands(dir = 'native/desktop/ui') {
  const commands = []
  const walk = (folder) => {
    const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      const path = folder + '/' + entry.name
      if (entry.isDirectory()) walk(path)
      else if (/\.(?:js|ts|vue)$/.test(entry.name))
        commands.push(...extractUiCommands(readFileSync(path, 'utf8')))
    }
  }
  walk(dir)
  return commands
}

export function findDuplicateCommands(commands) {
  const seen = new Set()
  const repeated = new Set()
  for (const command of commands) {
    if (seen.has(command)) repeated.add(command)
    else seen.add(command)
  }
  return [...repeated]
}

export function assertDesktopCommandsConsistent({ rust, contract, ui }) {
  const errors = []
  const duplicateRust = findDuplicateCommands(rust)
  if (duplicateRust.length)
    errors.push('Rust generate_handler! 存在重复命令：' + duplicateRust.join('、'))
  const duplicateContract = findDuplicateCommands(contract)
  if (duplicateContract.length)
    errors.push('DesktopCommandMap 存在重复命令：' + duplicateContract.join('、'))
  const rustSet = new Set(rust)
  const contractSet = new Set(contract)
  const uiSet = new Set(ui)
  const missingFromContract = [...rustSet].filter((name) => !contractSet.has(name))
  const extraInContract = [...contractSet].filter((name) => !rustSet.has(name))
  const missingFromUi = [...rustSet].filter((name) => !uiSet.has(name))
  const extraInUi = [...uiSet].filter((name) => !rustSet.has(name))
  const contractNotCalled = [...contractSet].filter((name) => !uiSet.has(name))
  const calledNotDeclared = [...uiSet].filter((name) => !contractSet.has(name))
  if (missingFromContract.length)
    errors.push('DesktopCommandMap 缺少 Rust 已注册命令：' + missingFromContract.join('、'))
  if (extraInContract.length)
    errors.push('DesktopCommandMap 多出 Rust 未注册命令：' + extraInContract.join('、'))
  if (missingFromUi.length)
    errors.push('桌面 UI 未调用 Rust 已注册命令：' + missingFromUi.join('、'))
  if (extraInUi.length) errors.push('桌面 UI 调用了 Rust 未注册命令：' + extraInUi.join('、'))
  if (contractNotCalled.length)
    errors.push('DesktopCommandMap 声明但桌面 UI 未调用：' + contractNotCalled.join('、'))
  if (calledNotDeclared.length)
    errors.push('桌面 UI 调用了 DesktopCommandMap 未声明命令：' + calledNotDeclared.join('、'))
  if (errors.length) {
    throw new Error('桌面命令契约、Rust 注册与 UI 调用不一致：\n- ' + errors.join('\n- '))
  }
  return { rust: rustSet, contract: contractSet, ui: uiSet }
}
const pkg = JSON.parse(read('package.json'))
// 旧宿主仅保留隔离的回归输入，不允许从应用、依赖或打包配置恢复第二套入口。
for (const obsolete of [
  'legacy/electron',
  'electron-builder.yml',
  'apps/superconnectx/electron.vite.config.ts',
  'apps/superconnectx/src/main/index.ts',
  'apps/superconnectx/src/preload/index.ts',
  'apps/superconnectx/src/renderer/index.html',
  'apps/superconnectx/src/renderer/src/main.ts',
  'apps/superconnectx/src/renderer/src/App.vue',
  'tests/reference/apps/superconnectx/src/main/index.ts',
  'tests/reference/apps/superconnectx/src/preload/index.ts'
])
  assert(!existsSync(obsolete), '旧入口或模板仍存在 ' + obsolete)
const config = JSON.parse(read('native/desktop/tauri.conf.json'))
// Tauri 将混合大小写的产品名转成 super-connect-x，无法覆盖 1.x 的 deb。
const linuxConfig = JSON.parse(read('native/desktop/tauri.linux.conf.json'))
assert.equal(linuxConfig.productName, 'superconnectx', 'Linux 必须沿用 1.x 的 Debian 包名')
for (const file of ['native/cx/cli/Cargo.toml', 'native/cx/Cargo.lock']) {
  const version = file.endsWith('toml')
    ? /^version = "([^"]+)"/m
    : /name = "scx-cli"\r?\nversion = "([^"]+)"/
  assert.equal(read(file).match(version)?.[1], pkg.version, '请同步 cx 版本 ' + file)
}
assert.equal(
  JSON.parse(read('apps/superconnectx/package.json')).version,
  pkg.version,
  '请同步应用版本'
)
assert.equal(read('latest.md').split(/\r?\n/)[0], '# v' + pkg.version, '请同步 latest.md')
assert(!pkg.main && !pkg.scripts.postinstall, '根项目不再提供旧主进程或重建钩子')
for (const file of [
  'package.json',
  ...['apps', 'packages'].flatMap((dir) =>
    readdirSync(dir)
      .map((name) => dir + '/' + name + '/package.json')
      .filter(existsSync)
  )
]) {
  const manifest = JSON.parse(read(file))
  for (const deps of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies'
  ]) {
    for (const name of Object.keys(manifest[deps] || {}))
      assert.doesNotMatch(name, /^(?:@electron(?:-toolkit)?\/|electron(?:-|$))/, file)
  }
  for (const command of Object.values(manifest.scripts || {}))
    assert.doesNotMatch(command, /\belectron(?:-builder|-vite)?\b/i, file)
}
assert.doesNotMatch(
  read('pnpm-lock.yaml'),
  /^\s*['"]?(?:electron(?:-vite|-builder|-store|-updater)?@|@electron(?:-toolkit)?\/)/m
)
// 保持普通 Windows 安装包，缺少 WebView2 时由安装程序在线补齐。
assert.equal(config.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper')
// Windows 安装器只修改当前用户的 PATH，卸载时必须同步清理本应用添加的项。
assert.equal(config.bundle.windows.nsis.installMode, 'currentUser')
const hooks = read('native/desktop/' + config.bundle.windows.nsis.installerHooks)
for (const hook of ['POSTINSTALL', 'PREUNINSTALL'])
  assert(hooks.includes('!macro NSIS_HOOK_' + hook), '缺少 cx 命令安装钩子 ' + hook)
assert.equal(config.build.frontendDist, 'dist')
assert.equal(config.version, '../../package.json')
assert.equal(config.app.windows[0].visible, false)
assert.equal(config.app.windows[0].focus, false)
// 只有 macOS 使用系统红绿灯叠进菜单行。平台配置文件会整段替换 windows 数组，
// 因此这些字段必须写在公共窗口对象，不能拆到 tauri.macos.conf.json。
const mainWindow = config.app.windows[0]
assert.equal(mainWindow.titleBarStyle, 'Overlay')
assert.equal(mainWindow.hiddenTitle, true)
assert.deepEqual(mainWindow.trafficLightPosition, { x: 12, y: 17 })
assert.equal(mainWindow.visible, false)
assert.equal(mainWindow.focus, false)
assert.equal(mainWindow.decorations ?? true, true)
assert.equal(mainWindow.width, 1040)
assert.equal(mainWindow.height, 680)
assert(!existsSync('native/desktop/tauri.macos.conf.json'), 'macOS 只覆盖窗口属性的配置应写在公共窗口对象')
assert.equal(linuxConfig.app?.windows, undefined, 'Linux 不覆盖窗口装饰')
// Overlay 隐藏原生标题栏后，拖动靠 Tauri 的 data-tauri-drag-region 和窗口授权；WKWebView 不认 -webkit-app-region。
assert.match(read('packages/foundation/src/shell/WindowTitleBar.vue'), /data-tauri-drag-region="deep"/)
const permissions = new Set(config.app.security.capabilities[0].permissions)
assert(permissions.has('core:window:allow-start-dragging'), '缺少窗口拖动授权')
assert(permissions.has('core:window:allow-internal-toggle-maximize'), '缺少标题栏双击缩放授权')
assert.equal(
  pkg.version,
  read('native/desktop/Cargo.toml').match(/^version = "([^"]+)"/m)?.[1],
  '请同步桌面 Cargo 版本'
)
assert.equal(
  read('native/desktop/Cargo.lock').match(/name = "superconnectx"\r?\nversion = "([^"]+)"/)?.[1],
  pkg.version,
  '请更新桌面 Cargo.lock'
)
for (const key of ['dev', 'start', 'build'])
  assert.match(pkg.scripts[key], /^node scripts\/desktop\.mjs /)

// 只允许与 master cbb23bf 同一份安装器，升级驱动时同步核对来源和摘要。
assert.equal(
  createHash('sha256')
    .update(readFileSync('apps/superconnectx/resources/exe/setup.exe'))
    .digest('hex'),
  '64cf92e5b56f94c1ca14bbbbdcf0cb38b866241c6400e67b5e41c58daec39c12',
  'com0com 驱动安装器发生变化'
)
// Rust 决定真实可调用命令，契约约束前端参数和返回值，UI 是实际调用入口；
// 三处集合必须一致，否则新增或改名会在运行时才暴露为调用失败或静默失效。
assertDesktopCommandsConsistent({
  rust: extractRustCommands(read('native/desktop/src/main.rs')),
  contract: extractContractCommands(read('native/desktop/ui/desktopCommands.ts')),
  ui: scanDesktopUiCommands()
})
console.log('桌面命令契约、Rust 注册与 UI 调用一致')
console.log('桌面依赖、入口、版本及后台窗口策略检查通过')
