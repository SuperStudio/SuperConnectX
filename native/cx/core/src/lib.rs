//! GUI 与单文件命令行共用的串口及存储层。宿主负责选择设备来源、配置目录和交互。
pub mod ports;
pub mod serial;
pub mod storage;
pub const WAIT: std::time::Duration = std::time::Duration::from_millis(25);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub mod bench;
pub mod capture;
pub mod commands;
pub mod crc;
pub mod lab;
pub mod preferences;
pub mod releases;
pub mod session;
pub mod telnet;
pub mod wire;
