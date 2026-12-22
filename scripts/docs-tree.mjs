// 从真实源码目录生成导航。只列归属明确的模块，避免把机器上的 target、密钥或用户日志写进文档。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const project = {
  '.github': [
    'GitHub Actions',
    {
      workflows: [
        '持续集成与发布',
        { 'ci.yml': '四个构建目标', 'release.yml': '校验标签、验签、发布' }
      ]
    }
  ],
  native: [
    'Rust 工程',
    {
      cx: [
        '独立 Cargo 工作区',
        {
          core: [
            '共享库 scx-core',
            { src: ['设备、配置、串口、采集与发布规则', rustFiles('native/cx/core/src')] }
          ],
          cli: [
            '独立程序 cx',
            {
              src: ['命令、诊断和更新', rustFiles('native/cx/cli/src')],
              tests: '签名样本和离线回归'
            }
          ]
        }
      ],
      desktop: [
        'Tauri 2 应用',
        {
          src: [
            '主进程和系统接口',
            { ...rustFiles('native/desktop/src'), 'linux-serial.sh': 'deb 和桌面共用的串口授权脚本' }
          ],
          ui: [
            '桌面工作区与交互',
            {
              'App.vue': '桌面入口',
              'Workspace.vue': '标签和分屏',
              'TerminalPanel.vue': '连接、输入和画布',
              'SerialLog.vue': '日志视口',
              'UpdateDialog.vue': '更新确认'
            }
          ],
          'tauri.conf.json': '应用标识、窗口、权限与打包配置',
          'tauri.linux.conf.json': 'Debian 包名和串口授权钩子'
        }
      ],
      'terminal-core': 'VT 网格、回滚、查找和帧输出',
      'log-engine': '日志索引和检索',
      capture: '兼容工具 scx-capture',
      terminal: '独立终端实验程序，仅开发与测试',
      codec: 'Node-API 对照模块，仅基准与兼容回归'
    }
  ],
  apps: [
    '应用组件',
    {
      superconnectx: [
        '桌面共享资源',
        {
          build: '图标',
          src: [
            '共享源码',
            {
              renderer: 'Vue 表单、设置、命令和终端绘制',
              core: '校验算法及更新辅助函数',
              shared: '类型、设备名和帧契约'
            }
          ]
        }
      ]
    }
  ],
  packages: [
    '前端与 MCP 工作区',
    {
      foundation: '工作台组件和主题',
      shared: '公共类型和工具',
      'superconnectx-mcp': 'MCP 契约、模板和服务库',
      'superconnectx-mcp-cli': '可选的 Node MCP 启动器',
      'superconnectx-mcp-skill': 'MCP 使用说明'
    }
  ],
  scripts: [
    '构建和验证',
    {
      'desktop.mjs': '前端打包、Rust 编译和隐藏验收',
      'desktop-ui-smoke.mjs': '隐藏窗口 UI 回归编排与单独入口',
      'unit-coverage.mjs': '从全量采集结果生成核心报告',
      'unit-coverage.test.mjs': '覆盖率门槛和缺失文件回归',
      'linux-bundles.sh': '从实际 deb 生成并核对 AppImage 和 Snap',
      'snapcraft.yaml': '严格隔离的 Linux Snap 配置',
      'distribution.mjs': '桌面分发文件',
      'release-plan.mjs': '发布通道、签名策略与 CI 复用',
      'sign-updates.mjs': '签名和发布清单',
      'setup-updater.mjs': '仓库级升级密钥配置',
      'docs-tree.mjs': '生成本页',
      python: [
        '标准库工具',
        {
          'portable.py': 'Windows 和 Linux 免安装包验收',
          'cx_release.py': '单文件验收与打包',
          'test_cx.py': '隔离环境、回环和 PTY',
          'test_install.py': '安装、覆盖和移除验收',
          'serial_echo.py': '桌面打包回归的独占伪串口',
          'test_serial_echo.py': '空闲、回显和退出回收',
          'test_ci_cache.py': '构建缓存范围和旧产物隔离',
          'check_cli_assets.py': '压缩包和 CPU 架构检查',
          'test_cli_assets.py': '错包测试'
        }
      ]
    }
  ],
  tests: [
    '自动化测试',
    {
      unit: '组件和行为测试',
      integration: '协议和回放测试',
      parity: '桌面封包与本机 cx 逐字节对比',
      reference: '隔离的旧版回归参照，禁止打包'
    }
  ],
  benchmarks: '回放、帧编码、分片和检索性能测试',
  doc: '桌面、命令行、迁移与维护文档',
  'package.json': '统一版本和开发命令',
  'pnpm-workspace.yaml': '前端工作区边界'
}
function rustFiles(path) {
  const entries = readdirSync(path)
    .filter((f) => f.endsWith('.rs'))
    .sort()
    .map((f) => [f, ''])
  if (existsSync(join(path, 'serial/driver.rs')))
    entries.push(['serial', ['系统驱动', { 'driver.rs': '' }]])
  return Object.fromEntries(entries)
}
for (const name of ['apps', 'native', 'packages']) {
  const dirs = readdirSync(name, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() && !d.name.startsWith('.') && !['target', 'node_modules'].includes(d.name)
    )
    .map((d) => d.name)
  assert.deepEqual(dirs.sort(), Object.keys(project[name][1]).sort(), '目录归属需要更新 ' + name)
}
const lines = ['SuperConnectX/']
function walk(nodes, dir = '', prefix = '') {
  const entries = Object.entries(nodes)
  for (const [i, [file, value]] of entries.entries()) {
    const last = i === entries.length - 1
    const path = join(dir, file)
    const folder = statSync(path).isDirectory()
    const [description, children] = Array.isArray(value) ? value : [value]
    const base = prefix + (last ? '└── ' : '├── ') + file + (folder ? '/' : '')
    lines.push(description ? base.padEnd(38) + '  ' + description : base)
    if (children) walk(children, path, prefix + (last ? '    ' : '│   '))
  }
}
walk(project)
const file = 'doc/目录架构.md'
const page = [
  '# SuperConnectX 目录架构',
  '',
  '桌面应用从 `native/desktop` 启动，独立命令行从 `native/cx/cli` 启动。两端直接链接共享库。目录树展示维护入口，省略构建结果、依赖、临时数据和资源明细。',
  '',
  '```mermaid',
  'flowchart LR',
  '  Vue[Vue 工作区] -->|Tauri 命令| Desktop[桌面 Rust 会话]',
  '  Desktop --> Core[scx-core]',
  '  CLI[cx] --> Core',
  '  Capture[scx-capture] --> Core',
  '  Desktop --> VT[scx-terminal-core]',
  '  Desktop --> Logs[scx-log-engine]',
  '  CLI --> Logs',
  '  Capture --> Logs',
  '  Core --> Ports[系统串口驱动]',
  '```',
  '',
  '```text',
  ...lines,
  '```',
  '',
  '## 修改入口',
  '',
  '- 串口协议、参数、设备别名和独占锁先改共享核心。桌面使用异步会话，CLI 支持前台直连和按需启动的后台会话。见 [cx 开发与测试](cx开发与测试.md)。',
  '- 更新源、签名和产物规则见[升级配置](应用内升级.md)。开发与回归命令见[测试与发版](自动测试与发版.md)。',
  '- 新增工作区目录时更新 [生成脚本](../scripts/docs-tree.mjs) 的职责说明，执行 `npm run docs:tree`。CI 用 `npm run docs:check` 对照真实路径、源码清单和本地文档链接。',
  ''
].join('\n')
if (process.argv.includes('--check')) {
  assert.equal(
    readFileSync(file, 'utf8').replaceAll('\r\n', '\n'),
    page,
    '请运行 npm run docs:tree 同步目录树'
  )
  // 新增手册和 Skill 参考页自动参与检查。删除文档时，入口中的陈旧链接也必须报错。
  const pages = [
    'README.md',
    'README_EN.md',
    'README_JP.md',
    'AGENTS.md',
    'version.md',
    'latest.md'
  ]
  for (const dir of ['doc', 'skills/superconnectx-cli']) {
    for (const name of readdirSync(dir, { recursive: true })) {
      if (name.endsWith('.md')) pages.push(join(dir, name))
    }
  }
  for (const p of pages) {
    for (const [, link] of readFileSync(p, 'utf8').matchAll(/\]\(([^)#\s]+)/g)) {
      if (/^[a-z]+:|^(?:\.\.\/){2,3}releases$/.test(link)) continue
      assert(existsSync(join(p, '..', decodeURIComponent(link))), p + ' 链接失效 ' + link)
    }
  }
  console.log('目录树与 ' + pages.length + ' 份文档的本地链接通过')
} else writeFileSync(file, page)
