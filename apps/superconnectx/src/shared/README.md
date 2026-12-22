# 应用共享类型与工具

此目录保存 SuperConnectX 的应用级契约和纯 TypeScript 工具。

- `SerialPortName.ts`、`SerialPortType.ts` 处理串口名称和设备类型。
- `json.ts` 提供 `isRecord`（只接受非 null 且非数组的对象，用于收窄外部设置/JSON 数据）和 `cloneJson`（JSON 往返深拷贝，去掉 Vue 响应式代理并隔离嵌套对象；仅用于可 JSON 序列化的值）。回归用例见 [desktopSharedJson.test.ts](../../../../tests/unit/desktopSharedJson.test.ts)，由 `npm run test:desktop:ui` 执行并纳入桌面覆盖率。
- `async.ts` 提供通用串行任务队列 `createSerialQueue`：`run` 按调用顺序串行执行，单个任务失败会返回给调用方且不阻塞后续任务，`wait` 等待包括失败任务在内的全部任务结束。回归用例见 [desktopSharedAsync.test.ts](../../../../tests/unit/desktopSharedAsync.test.ts)，由 `npm run test:desktop:ui` 执行并纳入桌面覆盖率。
- `EmbeddedTerminal.ts`、`GpuTerminal.ts` 定义终端相关数据和接口。
- `ipc/` 保存存储与窗口契约，`mcp/` 保存会话和模板类型，`desktop.d.ts` 提供桌面类型声明。

共享代码避免引入 Vue 组件、Node.js 内置模块和运行时副作用。跨应用工作台类型见 [packages/shared](../../../../packages/shared/src/workbench/)，设置和布局组件见 [foundation](../../../../packages/foundation/README.md)。当前桌面入口见 [native/desktop](../../../../native/desktop/)。
