# 应用共享类型与工具

此目录保存 SuperConnectX 的应用级契约和纯 TypeScript 工具。

- `SerialPortName.ts`、`SerialPortType.ts` 处理串口名称和设备类型。
- `EmbeddedTerminal.ts`、`GpuTerminal.ts` 定义终端相关数据和接口。
- `ipc/` 保存存储与窗口契约，`mcp/` 保存会话和模板类型，`desktop.d.ts` 提供桌面类型声明。

共享代码避免引入 Vue 组件、Node.js 内置模块和运行时副作用。跨应用工作台类型见 [packages/shared](../../../../packages/shared/src/workbench/)，设置和布局组件见 [foundation](../../../../packages/foundation/README.md)。当前桌面入口见 [native/desktop](../../../../native/desktop/)。
