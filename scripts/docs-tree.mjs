// 从真实源码目录生成导航。只列归属明确的模块，避免把机器上的 target、密钥或用户日志写进文档。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
// 每个列出的 Rust 源文件都写明职责，新增文件时不一致会让 docs:check 失败。
const rustFileDescriptions = {
  'native/cx/cli/src/instruments.rs': '直连仪器、离线协议、诊断与历史报告命令',
  'native/cx/core/src/local.rs': '用户隔离、本机会话发现、协议与增量读取',
  'native/cx/core/src/local/share.rs': '桌面串口的本机协议、接收窗口与写入回执',
  'native/desktop/src/sessions/sharing.rs': '自动发布桌面串口，复用发送队列并隔离写入者',
  'native/cx/core/src/automation.rs': '测试套件、条件重试、报告和自动应答',
  'native/cx/core/src/log_dashboard.rs': '指标提取、数值换算、状态告警与异常聚合',
  'native/cx/core/src/log_template.rs': '只读日志模板、事件分类与分段耗时统计',
  'native/cx/core/src/diagnostics.rs': '日志锚点、脱敏异常上下文与诊断包',
  'native/cx/core/src/instrument.rs': '流式协议拆帧、示波解码与寄存器事务',
  'native/cx/core/src/scope.rs': '收发统计、FFT、信号测量与演示源',
  'native/cx/core/src/transfer.rs': '原始桥接、文本采样和 XModem / YModem',
  'native/desktop/src/sessions/instruments.rs': '旁路示波订阅、写入独占和任务生命周期',
  'native/cx/core/src/capture.rs': '原始字节分片、同步落盘与延迟建文件',
  'native/cx/core/src/commands.rs': '命令组模型、校验与串口命令排序',
  'native/cx/core/src/crc.rs': '桌面与 CLI 共用的 CRC 目录和查表规则',
  'native/cx/core/src/bench.rs': '本机设备模拟器和双向录制格式',
  'native/cx/cli/src/bench.rs': '模拟、压测统计、抓包与离线回放',
  'native/cx/core/src/lab.rs': '脚本预检、协议帧、Modbus 与离线日志运算',
  'native/cx/core/src/lib.rs': '共享库入口，导出串口、配置、存储与更新规则',
  'native/cx/core/src/port_aliases.rs': '旧版 COM 编号兼容与设备路径映射',
  'native/cx/core/src/ports.rs': '设备列表去重、编号与枚举结果整理',
  'native/cx/core/src/preferences.rs': '串口偏好锁内合并与目录隔离',
  'native/cx/core/src/releases.rs': '升级通道与产物名匹配规则',
  'native/cx/core/src/serial.rs': '串口参数、流式解码与 HEX 显示',
  'native/cx/core/src/session.rs': '同步直连单所有者请求与短写处理',
  'native/cx/core/src/storage.rs': '多进程受限读取、原子替换与目录锁',
  'native/cx/core/src/telnet.rs': 'Telnet 选项协商与有限状态处理',
  'native/cx/core/src/wire.rs': '编码、行尾与校验的发送封装',
  'native/cx/core/src/serial/driver.rs': '系统串口句柄复用与参数校验',
  'native/cx/cli/src/args.rs': '命令行参数与输出协议解析',
  'native/cx/cli/src/background.rs': '后台会话模块根与公开入口',
  'native/cx/cli/src/config.rs': '配置整条替换的确认、读取与原子提交',
  'native/cx/cli/src/device.rs': '命令行设备宿主与设备子模块入口',
  'native/cx/cli/src/discover.rs': '只读查询设备与环境，不初始化系统串口',
  'native/cx/cli/src/editor.rs': '交互终端下的受限行编辑与历史',
  'native/cx/cli/src/events.rs': '单命令事件流与输出协议切换',
  'native/cx/cli/src/main.rs': '单文件 CLI 入口与离线优先分发',
  'native/cx/cli/src/network.rs': '网络发送封装与 DNS 解析时机',
  'native/cx/cli/src/request.rs': '请求帧预校验、校验和与应答条件',
  'native/cx/cli/src/script.rs': '声明式步骤校验与变量替换',
  'native/cx/cli/src/update.rs': '可信仓库更新验证与受签名文件读取',
  'native/cx/cli/src/background/buffer.rs': '有界接收缓冲、偏移快照与录制写入',
  'native/cx/cli/src/background/control.rs': '客户端会话列表、控制与日志跟随',
  'native/cx/cli/src/background/ipc.rs': '本机会话长度前缀 JSON 协议',
  'native/cx/cli/src/background/launch.rs': '启动后台所有者进程并等待会话信息',
  'native/cx/cli/src/background/remote.rs': '远端会话 Link/Read 适配与等待命令',
  'native/cx/cli/src/background/runtime.rs': '私有会话目录权限校验与套接字定位',
  'native/cx/cli/src/background/server.rs': '后台所有者循环、独占串口与关闭释放',
  'native/cx/cli/src/device/commands.rs': '读取命令组并在打开设备前校验整组帧',
  'native/cx/cli/src/device/interactive.rs': '交互式串口会话、本地命令、录制与重连',
  'native/cx/cli/src/device/paths.rs': '配置目录与用户数据目录解析',
  'native/cx/cli/src/device/scan.rs': '在线串口与离线样本枚举',
  'native/cx/cli/src/device/send.rs': '单次发送目标解析与执行',
  'native/cx/cli/src/device/target.rs': '命令目标解析、偏好合并与设备打开',
  'native/cx/cli/src/device/timing.rs': '可被中断信号提前结束的帧间延时',
  'native/desktop/src/cli_path.rs': '将捆绑 cx 接入终端链接与 PATH',
  'native/desktop/src/commands.rs': '命令组与命令共用的原子文件存储',
  'native/desktop/src/config_zip.rs': '旧版配置 ZIP 固定条目读取与转换',
  'native/desktop/src/credentials.rs': '按目标、账号和认证方式隔离的系统凭据',
  'native/desktop/src/desktop_ui.rs': '旧版状态栏指标读取与显示参数复用',
  'native/desktop/src/ftp.rs': 'Rust 侧 FTP 客户端、连接与文件句柄',
  'native/desktop/src/ftp_access.rs': '存储层权限与被动/主动数据连接检查',
  'native/desktop/src/ftp_server.rs': '独立 FTP 服务运行时与数据连接回收',
  'native/desktop/src/journal.rs': '日志模块根与公开 API，导出拆分边界',
  'native/desktop/src/legacy_import.rs': '外部配置转换为 ZIP 导入层数据',
  'native/desktop/src/linux_serial.rs': '用户主动连接时的 Linux 串口授权',
  'native/desktop/src/lab.rs': '调试台采样、应答条件、离线处理与导出',
  'native/desktop/src/main.rs': 'Tauri 桌面入口、命令注册与状态初始化',
  'native/desktop/src/maintenance.rs': '备份/恢复/清理模块根与命令导出',
  'native/desktop/src/migration.rs': '首次启动只读旧库迁移',
  'native/desktop/src/profiles.rs': '连接配置持久化与导入字段重建',
  'native/desktop/src/redaction.rs': '密码提示识别与发送日志脱敏',
  'native/desktop/src/releases.rs': '帮助与更新远端说明文本读取',
  'native/desktop/src/sessions.rs': '多协议会话模块根与跨模块不变量',
  'native/desktop/src/settings.rs': '设置字段兼容与损坏文件保护',
  'native/desktop/src/ssh.rs': 'SSH 握手、通道读写与连接线程',
  'native/desktop/src/startup.rs': '启动参数兼容与测试模式隔离',
  'native/desktop/src/syntax.rs': 'Rust 正则匹配当前视口批次',
  'native/desktop/src/system.rs': '托盘等系统功能按需启动',
  'native/desktop/src/terminal_log.rs': '交互模式日志副本行规整',
  'native/desktop/src/transport.rs': '按连接持有串口/TCP/UDP 传输状态',
  'native/desktop/src/upgrade.rs': '固定下载地址构造与更新验证',
  'native/desktop/src/virtual_ports.rs': 'com0com 驱动管理（setupc.exe）',
  'native/desktop/src/window_state.rs': '主窗口位置、尺寸与最大化状态持久化',
  'native/desktop/src/journal/files.rs': '已登记日志分卷集合、导出与清理保护',
  'native/desktop/src/journal/history.rs': '内存日志行缓冲、容量淘汰与增量搜索',
  'native/desktop/src/journal/log.rs': '日志行缓冲、接收聚合与分卷写入组合',
  'native/desktop/src/journal/naming.rs': '日志文件名模板与时间戳格式化',
  'native/desktop/src/journal/options.rs': '日志参数默认值、serde 兼容与校验',
  'native/desktop/src/journal/stream.rs': '接收字节分行、截断与终端行规整',
  'native/desktop/src/journal/tests.rs': '日志模块回归测试',
  'native/desktop/src/journal/writer.rs': '分卷创建、切卷、清理偏移与延迟刷盘',
  'native/desktop/src/maintenance/backup.rs': '快照列表、周期计算、生成与白名单校验',
  'native/desktop/src/maintenance/catalog.rs': 'journal-files.json 分卷目录读写与锁',
  'native/desktop/src/maintenance/cleanup.rs': '登记日志按保留策略清理',
  'native/desktop/src/maintenance/command.rs': 'maintenance Tauri 命令与导入/恢复互斥',
  'native/desktop/src/maintenance/config.rs': '四份配置读取与日志目录解析',
  'native/desktop/src/maintenance/restore.rs': '恢复暂存校验、写入与失败回滚',
  'native/desktop/src/maintenance/tests.rs': '备份/恢复/清理回归测试',
  'native/desktop/src/sessions/commands.rs': '参数切换、发送、尾部读取、帧、查找与视图命令',
  'native/desktop/src/sessions/files.rs': '日志打开、终端保存导出与覆盖保护',
  'native/desktop/src/sessions/lifecycle.rs': '会话关闭、失败查询、文件移除与关窗确认',
  'native/desktop/src/sessions/open.rs': '会话建立、容量检查与 SharedFiles 登记',
  'native/desktop/src/sessions/ports.rs': '串口枚举与隐藏回归伪串口限制',
  'native/desktop/src/sessions/screen.rs': '屏幕、帧快照与显示唤醒',
  'native/desktop/src/sessions/state.rs': '会话注册表、查找与锁顺序入口',
  'native/desktop/src/sessions/tests.rs': '会话层回归测试',
  'native/desktop/src/sessions/transport.rs': '单连接 worker、写队列与参数/发送串行'
}
// 子模块目录按存在的 .rs 递归展示；职责标签只用于需要说明边界的关键目录。
const rustDirs = {
  'native/cx/core/src/local': '本机会话共享',
  'native/cx/core/src/serial': '系统驱动',
  'native/cx/cli/src/background': '后台会话、IPC 与录制',
  'native/cx/cli/src/device': '设备目标、命令与交互会话',
  'native/desktop/src/journal': '日志缓冲、文件与导出',
  'native/desktop/src/maintenance': '备份、恢复与清理',
  'native/desktop/src/sessions': '会话注册、传输、帧和文件生命周期'
}
function rustFiles(path, label = path) {
  const entries = readdirSync(path, { withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.rs'))
    .map((entry) => {
      const file = join(path, entry.name)
      const description = rustFileDescriptions[label + '/' + entry.name]
      assert.ok(description, '缺少 Rust 文件职责说明：' + file)
      return [entry.name, description]
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .flatMap((name) => {
      const children = rustFiles(join(path, name), label + '/' + name)
      if (!Object.keys(children).length) return []
      const description = rustDirs[label + '/' + name]
      return [[name, description ? [description, children] : children]]
    })
  return Object.fromEntries([...files, ...dirs])
}
for (const path of Object.keys(rustFileDescriptions))
  assert.ok(existsSync(path), 'Rust 文件职责说明对应文件不存在：' + path)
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
            {
              src: [
                '设备、配置、串口、采集与发布规则',
                {
                  ...rustFiles('native/cx/core/src'),
                  'log-template.json': '桌面与独立命令行共用的通用日志示例'
                }
              ]
            }
          ],
          cli: [
            '独立程序 cx',
            {
              src: ['命令、诊断和更新', rustFiles('native/cx/cli/src')],
              tests: '签名样本、离线指南和桌面会话互通'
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
              'DetachedTerminal.vue': '独立窗口的会话快照与文本发送',
              'LabDashboard.vue': '日志指标、曲线、状态告警和实时会话仪表盘',
              'LabAnalysis.vue': '协议模板、报文差异与脱敏诊断',
              'LabCli.vue': 'CLI 后台只读查看和桌面串口共享',
              'labCli.js': '接收游标、遗漏处理、原始字节与文本显示',
              'LabScope.vue': '示波图、游标、缩放和通道选择',
              'labScope.js': '示波订阅与分图坐标映射',
              'LabTasks.vue': '多规则应答、桥接、套件、寄存器和握手传输',
              'LabBench.vue': '本机模拟设备、抓包与离线回放',
              'LabPanel.vue': '调试台、目标选择和脚本编辑',
              'LabOffline.vue': '协议、Modbus、日志对比与回放',
              'LabLibrary.vue': '工作区和命令历史管理',
              'lab.js': '会话任务、分包与数值转换',
              'labMonitor.js': '监视生命周期、关键词触发和现场保存',
              'lab.css': '调试台布局与主题',
              'Workspace.vue': '标签和分屏',
              'TerminalPanel.vue': '连接、输入和画布',
              'SerialLog.vue': '日志视口与逐行编辑',
              'logEditor.js': 'Monaco 日志模型、查找和视口高亮',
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
    '前端工作区',
    {
      foundation: '工作台组件和主题',
      shared: '公共类型和工具',
    }
  ],
  scripts: [
    '构建和验证',
    {
      'desktop.mjs': '前端打包、Rust 编译和隐藏验收',
      'desktop-sessions.mjs': '桌面串口与独立 cx 的进程间收发验收',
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
    assert.ok(description, (folder ? '目录' : '文件') + '缺少职责说明：' + path)
    const base = prefix + (last ? '└── ' : '├── ') + file + (folder ? '/' : '')
    lines.push(base.padEnd(38) + '  ' + description)
    if (children) walk(children, path, prefix + (last ? '    ' : '│   '))
  }
}
walk(project)
const file = 'doc/目录架构.md'
const page = [
  '# SuperConnectX 目录架构',
  '',
  '桌面应用从 `native/desktop` 启动，独立命令行从 `native/cx/cli` 启动。两端直接链接共享库。目录树展示维护入口，每个列出的文件都标明职责；省略构建结果、依赖、临时数据和资源明细。',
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
  '- 新增工作区目录或文件时同步更新 [生成脚本](../scripts/docs-tree.mjs) 的职责说明，执行 `npm run docs:tree`；缺少文件说明会直接报错。CI 用 `npm run docs:check` 对照真实路径、源码清单和本地文档链接。',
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
