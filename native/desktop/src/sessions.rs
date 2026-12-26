//! 多协议连接。原始字节只在 Rust 线程中流动，WebView 按版本拉取可见帧。
//
// sessions 模块按职责拆分，但以下跨模块不变量必须同时满足：
// - 锁顺序：需要嵌套持有会话表（Sessions/Registry，state.rs）、显示状态（Screen，
//   screen.rs）和日志文件表（SharedFiles）时，只按 Sessions → Screen → SharedFiles
//   的方向获取；持有 Screen 锁时不得再取会话表锁。Connection::order 仅串行化本连接
//   的参数切换和发送入队，在其下只短暂获取会话表与 Screen；持有会话表锁不得等待
//   order 或 worker。
// - 写队列顺序：session_serial 的 Configure 与 session_send 的 Send 在 order 下进入
//   同一有界队列（transport.rs 的 Work），由单个 worker（run/confirm）串行处理；
//   写入成功后才推进 TX 计数，整包完成后记录输入日志，失败关闭通道唤醒等待者，
//   半包期间不得切换参数。
// - 资源与导出生命周期：session_open（open.rs）登记 SharedFiles 的 catalog/raw/parts
//   并插入 Registry.files；save_terminal（files.rs）按发起时的分卷长度取快照，
//   publish_export 持有会话表锁核对全部 SharedFiles，拒绝覆盖录制或活动日志；
//   shutdown/finish（lifecycle.rs）先摘除会话再排空并刷盘 Journal，关闭后才由
//   forget_session 移除文件记录。
// - 帧 revision：可见状态变化、写入回执和日志 tick 都在同一 Screen 锁内递增
//   revision 后再唤醒 Display.changed；frame(seen, after) 以 revision 判断无变化，
//   用 after 只传新增日志，不能让锁外修改或通知顺序破坏这一对应关系。
//
// 模块职责：
// - state：会话表 Registry/Sessions、文件保护查询与 current 查找；
// - screen：Screen/Frame/Display 的可见状态、帧快照与 revision/唤醒；
// - transport：每连接写队列 Work、Packet、Connection 与唯一 worker run/confirm；
// - open：创建会话、登记资源并启动 worker；ports：串口枚举；
// - sharing：桌面串口自动发布、同一写队列的占用与应答边界；
// - commands：串口参数/发送、尾部读取与调试台应答、最近字节、帧、查找与视图命令；
// - files：日志打开、保存导出与覆盖保护；lifecycle：关闭、失败查询、遗忘与关窗确认。
// 现有 desktop 单测、sessions 会话测试与隐藏窗口回放/录制/查找回归必须持续通过。

mod commands;
mod files;
pub(crate) mod instruments;
mod lifecycle;
mod open;
mod ports;
mod screen;
pub(crate) mod sharing;
mod state;
#[cfg(test)]
mod tests;
mod transport;

const MAX_SESSIONS: usize = 32;
// 与设置页新安装默认档位一致；偏好正常路径由界面显式传入，缺失时保留可控内存回退。
const DEFAULT_HISTORY: i32 = 3_000;
const DEFAULT_MAX_DISPLAY_TEXT: u32 = 30;

type Result<T> = std::result::Result<T, String>;

// 缺失参数只用于旧前端或裁剪后的导入包等兼容路径；正常打开会话时界面会显式传入偏好。
// 默认值必须与设置页的新安装默认值一致：3,000 行、30 MiB 显示容量。
fn scrollback_preferences(history: Option<i32>, max_display_text: Option<u32>) -> (i32, u32) {
    (
        history.unwrap_or(DEFAULT_HISTORY),
        max_display_text.unwrap_or(DEFAULT_MAX_DISPLAY_TEXT),
    )
}

pub(crate) use scx_core::capture::create as new_log;
pub(crate) use scx_core::ports::resolve_port;

pub use commands::{
    lab_feed, lab_step, session_find, session_frame, session_recent, session_send, session_serial,
    session_tail, session_view,
};
pub(crate) use files::open_path;
pub use files::{open_journal, save_terminal};
pub use lifecycle::{forget_session, request_close, session_close, session_events, shutdown};
pub use open::session_open;
#[allow(unused_imports)]
pub(crate) use ports::list;
pub use ports::serial_ports;
#[allow(unused_imports)]
pub use screen::Frame;
#[allow(unused_imports)]
pub use state::{has_active, protected_files, Registry, Sessions};
#[allow(unused_imports)]
pub use transport::Connection;

// #[tauri::command] 会在定义模块生成包装宏；main.rs 的 generate_handler! 仍以 sessions::命令名
// 的路径解析 `__cmd__*` / `__tauri_command_name_*`，因此这里随公开命令一起重导出。
#[allow(unused_imports)]
pub use commands::{
    __cmd__lab_feed, __cmd__lab_step, __cmd__session_find, __cmd__session_frame,
    __cmd__session_recent, __cmd__session_send, __cmd__session_serial, __cmd__session_tail,
    __cmd__session_view, __tauri_command_name_lab_feed, __tauri_command_name_lab_step,
    __tauri_command_name_session_find, __tauri_command_name_session_frame,
    __tauri_command_name_session_recent, __tauri_command_name_session_send,
    __tauri_command_name_session_serial, __tauri_command_name_session_tail,
    __tauri_command_name_session_view,
};
#[allow(unused_imports)]
pub use files::{
    __cmd__open_journal, __cmd__save_terminal, __tauri_command_name_open_journal,
    __tauri_command_name_save_terminal,
};
#[allow(unused_imports)]
pub use lifecycle::{
    __cmd__forget_session, __cmd__session_close, __cmd__session_events,
    __tauri_command_name_forget_session, __tauri_command_name_session_close,
    __tauri_command_name_session_events,
};
#[allow(unused_imports)]
pub use open::{__cmd__session_open, __tauri_command_name_session_open};
#[allow(unused_imports)]
pub use ports::{__cmd__serial_ports, __tauri_command_name_serial_ports};
