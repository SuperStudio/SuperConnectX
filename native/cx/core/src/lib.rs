//! GUI 与单文件命令行共用的串口及存储层。宿主负责选择设备来源、配置目录和交互。
pub mod ports;
pub mod serial;
pub mod storage;
pub const WAIT: std::time::Duration = std::time::Duration::from_millis(25);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[cfg(feature = "instruments")]
pub mod automation;
pub mod bench;
pub mod capture;
pub mod commands;
pub mod crc;
#[cfg(feature = "instruments")]
pub mod diagnostics;
#[cfg(feature = "instruments")]
pub mod instrument;
pub mod lab;
#[cfg(feature = "local-sessions")]
pub mod local;
#[cfg(feature = "instruments")]
mod log_dashboard;
#[cfg(feature = "instruments")]
pub mod log_template;
pub mod preferences;
pub mod releases;
#[cfg(feature = "instruments")]
pub mod scope;
pub mod session;
pub mod telnet;
#[cfg(feature = "instruments")]
pub mod transfer;
pub mod wire;
