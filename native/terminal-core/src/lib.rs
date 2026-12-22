//! 每个标签独占一个 VT 状态机。滚动历史留在 Rust，前端按绘制节奏只取可见行。
//!
//! 模块划分：
//! - `history`：回滚档位、自动历史预算与网格尺寸变化时的预算收紧
//! - `screen`：网格尺寸、滚动、清屏、尾部文本与选区文本读取
//! - `search`：VT 网格查找、整词边界与可见命中范围
//! - `selection`：当前选区高亮与软换行行号
//! - `frame`：颜色编码与可见帧文本/样式序列化
//! - `input`：PTY 输入解析、按键模式与设备应答
//! - `replies`：VT 设备应答事件监听（只保留 PtyWrite）

mod frame;
mod history;
mod input;
mod replies;
mod screen;
mod search;
mod selection;
#[cfg(test)]
mod tests;

use alacritty_terminal::{
    term::{search::RegexSearch, Term},
    vte::ansi::Processor,
};
use history::HistoryBudget;
use replies::Replies;
use std::cell::RefCell;

pub use frame::TerminalFrame;
pub use history::auto_history_lines;
pub use input::InputState;

// 字段对子模块可见以便按职责拆分 impl，但保持对 crate 外部不透明；
// 所有网格状态只保留这一份，避免各模块复制模式、历史或搜索状态。
pub struct EmbeddedTerminal {
    term: Term<Replies>,
    parser: Processor,
    whole_word: bool,
    search: RefCell<Option<RegexSearch>>,
    replies: Replies,
    budget: HistoryBudget,
    history_limit: u32,
}

impl Default for EmbeddedTerminal {
    fn default() -> Self {
        Self::new()
    }
}
