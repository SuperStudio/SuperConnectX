### 新增功能
1. **MCP 能力大幅增强** - session_send / send_and_wait 新增 utf8/hex/base64 编码参数，按原始字节发送二进制数据；send_and_wait 改用单调序号游标仅匹配发送后的增量输出、按会话 FIFO 串行、断开即中止，修复从历史缓存头部误匹配旧输出；新增「重启时刷新 Token」开关（默认开启，关闭后经 SafeStorageString 加密持久化、环境变量优先），外部 AI 客户端无需反复改配置；新增 on-mcp-session-started / on-mcp-tx 事件桥接，AI 打开的串口自动在 GUI 生成可见标签且不抢占焦点，AI 发送实时回显并累加 TX，实现 AI 与 GUI 会话双向同步，完整权限下可停止用户已建连会话；MCP 串口会话默认继承该端口已保存配置（波特率、硬件流控、DTR/RTS、HEX 接收、终端模式、时间戳与备注），串口名大小写不敏感匹配，日志文件名去除「MCP 」前缀并带端口备注，新增 INVALID_INPUT 错误码
2. **终端模式体验补齐** - xterm 终端模式支持 Ctrl+F 实时搜索（大小写/全字/正则、上下跳转、命中计数，按需加载、Esc 关闭即销毁，鼠标选区保护不打断拖选），置顶/置底滚动按钮与 RX/TX 浮层提升至公共视口层复用；终端模式可复用既有语法高亮规则组（对无远端 ANSI 颜色的纯文本注入 TrueColor，Alternate Screen 下仅观察不注入，只作用于展示层不污染磁盘日志）；统一终端与日志双视口同步：写入 xterm 的同时规整同步到日志视图并累加 RX 计数，切换视口自动补齐提示符或回放日志尾部、清屏同步清理双视口；回滚上限复用「可显示最大文本（MB）」配置（默认 30MB 约 12 万行），落盘日志改用 TerminalLogNormalizer 剥离 ANSI 转义与按键碎片、按完整整洁行写入
3. **预置命令独立发送配置** - 每条预置命令可独立配置 hexMode / appendNewline / appendCrc，新增/编辑弹窗与命令表格独立勾选，拖拽排序同步保留；存量旧命令 HEX 预置默认裸发、文本预置沿用底部 autoNewline，存储兼容旧 commands.json；底部 CRLF/CRC 开关与预置命令解耦，修复发送 HEX 裸帧时被硬编码 \r\n 污染导致严格帧长外设校验失败的问题；手动切至 HEX 模式自动关闭 autoNewline 并对仍开启的情况显示橙色告警

### 优化修复
1. **敏感信息脱敏统一** - 抽离 SensitiveInputTracker 统一 COM/SSH/Telnet 三端脱敏状态管理，SSH 补齐 128 字节跨块接收尾部拼接检测（修复密码提示被拆成「Pass + word:」分包时漏检导致明文落日志），SSH/Telnet 同步获得逐字输入行缓冲脱敏，连接关闭与主动断开统一收口清理；同步修复 sshClient 脱敏用例在 CI 慢时序下的偶发竞态
2. **串口 DTR/RTS 与持久化修复** - 修复组件初始化未完成即把默认 dtr/rts(false) 写回 com-settings.json 的配置覆写问题（补齐加载守卫）；建连载荷补传 flowControl/dtr/rts，协议层打开端口后通过 SerialPort.set 显式置位控制线，修复依赖 DTR/RTS 的 USB CDC 设备静默不通；仅调整 dtr/rts 时热更新不再关闭重开串口、避免复位设备
3. **日志文件名与落盘修复** - 修复日志文件名模板 %R 不生效：按 comName 从串口设置兜底读取备注、备注变化强制新建日志文件避免缓存复用、改为单次遍历替换杜绝 $ 注入与占位符二次解析、对用户数据清洗非法字符与 .. 路径穿越；终端模式落盘跳过交互原始按键的逐字 SEND 记录，改由远端回显形成所见即所得日志
4. **会话恢复与命令回显修复** - 统一预置命令在底部右键编辑与命令编辑器两处入口的回显口径（resolvePresetEditOptions 与底部开关解耦）；会话快照落盘与历史恢复双端清洗 externalSession、createdByMcp 与 mcp- 临时 sessionId，修复 MCP 复用用户标签后重启误走外部会话附着而非真实重连
5. **测试与工程质量** - IpcConnector 单测补齐 ComSettingsStorage mock，避免 Linux/macOS 下触发真实 fs.mkdirSync 权限报错；全量 91 文件 1471 项单测、38 项集成测试、typecheck 与构建均通过
