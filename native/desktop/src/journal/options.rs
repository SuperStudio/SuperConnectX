//! 串口日志参数、serde 兼容默认值与写入前校验。
use serde::Deserialize;
use std::io;

pub fn default_display() -> u32 {
    4
}
pub fn default_template() -> String {
    "%C-%Y%MM%DD-%hh%mm%ss".into()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(default)]
    pub interactive: bool,
    pub enabled: bool,
    #[serde(default = "default_display")]
    pub max_display_text: u32,
    #[serde(default = "default_template")]
    pub log_file_name: String,
    #[serde(default)]
    pub remark: String,
    pub split_mb: u32,
    pub flush_ms: u32,
    pub packet_ms: u32,
    pub timestamp: bool,
    pub tx_prefix: String,
    pub rx_prefix: String,
}

impl Options {
    // 参数在打开分卷前一次性校验；长度上限和非法控制字符都按原始字节判断。
    pub(super) fn validate(&self) -> io::Result<()> {
        if !(1..=100).contains(&self.max_display_text)
            || self.log_file_name.len() > 256
            || self.split_mb > 100
            || self.flush_ms > 10000
            || self.packet_ms > 60000
            || [&self.tx_prefix, &self.rx_prefix]
                .iter()
                .any(|s| s.len() > 256 || s.chars().any(char::is_control))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "串口日志参数无效",
            ));
        }
        Ok(())
    }

    pub(super) fn format_row(&self, text: &str, tx: bool, time: &str) -> String {
        let prefix = if tx { &self.tx_prefix } else { &self.rx_prefix };
        let mut row = String::new();
        if self.timestamp {
            row.push_str(&format!("[{time}] "));
        }
        if !prefix.is_empty() {
            row.push_str(prefix);
            row.push(' ')
        }
        row.push_str(text);
        row.push('\n');
        row
    }
}
