//! 串口日志独立于 VT 网格。回滚、清屏和改变窗口大小均不改写会话文件。
//!
//! 拆分后的内部职责与边界：
//! - options：Options 的 serde 兼容字段、默认值、长度/控制字符校验与行格式；
//! - naming：日志文件名模板展开与行时间戳格式化，不触碰文件系统；
//! - files：SharedFiles 分卷/原始录制路径登记、跳读保护和只读导出；
//! - history：内存行缓冲、容量淘汰、尾部读取与增量序号查询；
//! - stream：接收字节分行、CRLF 跨读处理与交互终端行规整；
//! - writer：首卷创建、按 split_mb 切卷、按秒登记清理偏移和延迟刷盘；
//! - log：Journal 组合以上子状态，保证写入失败不推进内存行，公开路径由本根导出。
//!
//! 跨模块约束：Journal::new 的参数校验必须先于创建目录；分卷切换与偏移登记在
//! SharedFiles 锁内完成；导出只复制调用方给定的分卷长度，不跟随后续追加内容。

mod files;
mod history;
mod log;
mod naming;
mod options;
mod stream;
mod writer;

#[cfg(test)]
mod tests;

pub use files::{export, SharedFiles};
// 保持原有 `crate::journal::Files` 公开路径；仅测试与外部引用时需要，主程序不直接命名。
#[allow(unused_imports)]
pub use files::Files;
pub use history::Line;
pub use log::Journal;
pub use options::{default_display, default_template, Options};
