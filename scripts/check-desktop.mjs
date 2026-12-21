import { createHash } from 'node:crypto'
// 只检查活动工作区。历史导出格式和兼容测试中仍可出现旧产品名称。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
const read = (file) => readFileSync(file, 'utf8')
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
console.log('桌面依赖、入口、版本及后台窗口策略检查通过')
