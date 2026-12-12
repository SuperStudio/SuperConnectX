# Rust 终端

[终端内核](../native/terminal-core/src/lib.rs) 负责每个连接的 VT 解析、回滚和可见帧。[会话层](../native/desktop/src/sessions.rs) 处理收发、录制与状态同步。Vue 只为可见面板读取帧并绘制 Canvas。切换标签或分屏不会重复建立连接，隐藏的标签保留历史并释放画布缓冲。

详见[协议、快捷键和资源占用](Tauri桌面端.md)。使用 `npm run test:terminal` 验证内核和真实后台窗口。旧版 Node-API 和独立终端工具仅参与基准及兼容测试，不进入桌面包。
