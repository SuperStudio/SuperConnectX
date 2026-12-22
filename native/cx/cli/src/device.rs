//! 命令行宿主。真实端口由系统枚举，回放和预演不调用枚举，显式 PTY 测试也不扫描设备。
mod commands;
mod interactive;
mod paths;
mod scan;
mod send;
mod target;
mod timing;

pub use commands::{commands, group};
pub use interactive::interactive;
pub use paths::paths;
pub use scan::list;
pub use send::send;
pub use target::Target;
pub use timing::delay;

// 设备解析与命令组共用：无法从本地配置找到目标时统一按退出码 3 报告。
fn missing(s: impl ToString) -> anyhow::Error {
    crate::problem(3, s)
}
