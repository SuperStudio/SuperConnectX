//! 回滚档位、自动历史预算与构造/重置配置。
use super::{replies::Replies, EmbeddedTerminal};
use alacritty_terminal::{
    grid::Row,
    term::{cell::Cell, test::TermSize, Config, Term},
    vte::ansi::Processor,
};

const MIN_AUTO_HISTORY: u32 = 1_000;
const MAX_AUTO_HISTORY: u32 = 10_000;
// 旧调用方与底层直传保留 20 万行安全上限；桌面档位的白名单由
// with_scrollback/set_scrollback 校验，自动档上限 10,000 行。
const MAX_COMPAT_HISTORY: u32 = 200_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HistoryBudget {
    // 显式档位和旧调用方固定行数，resize 不改变上限。
    Fixed,
    // 按显示容量（MiB）和当前列宽计算，resize 时重新套用。
    Display(u32),
}

// 自动回滚的唯一换算规则。显示容量（MiB）按实际列宽和网格行开销折算行数，
// 限制在固定档位 1,000 至 10,000 之间；不要在前端另写一份估算公式。
pub fn auto_history_lines(max_display_text: u32, cols: u32) -> u32 {
    let cols = u64::from(cols.clamp(2, 512));
    let row_bytes =
        cols * std::mem::size_of::<Cell>() as u64 + std::mem::size_of::<Row<Cell>>() as u64;
    let bytes = u64::from(max_display_text) * 1024 * 1024;
    (bytes / row_bytes).clamp(MIN_AUTO_HISTORY as u64, MAX_AUTO_HISTORY as u64) as u32
}

impl EmbeddedTerminal {
    // 直接构造和 Node-API 对照模块沿用 10,000 行；桌面会话缺失参数时
    // 由 sessions.rs 回退到新安装默认的 3,000 行。
    pub fn new() -> Self {
        Self::with_history(10_000)
    }

    // 限制的是可回看的网格行，不截断录制的原始字节。
    // 兼容上限只兜底旧调用方，桌面可选档位由 with_scrollback/set_scrollback 白名单校验。
    pub fn with_history(lines: u32) -> Self {
        let limit = lines.min(MAX_COMPAT_HISTORY);
        let replies = Replies::default();
        let config = Config {
            scrolling_history: limit as usize,
            ..Default::default()
        };
        Self {
            term: Term::new(config, &TermSize::new(80, 24), replies.clone()),
            parser: Processor::new(),
            whole_word: false,
            search: Default::default(),
            replies,
            budget: HistoryBudget::Fixed,
            history_limit: limit,
        }
    }

    // 初始网格为 80 列，打开会话后的首次 resize 会按实际列宽重算预算。
    pub fn with_auto_history(max_display_text: u32) -> Self {
        let mut terminal = Self::with_history(auto_history_lines(max_display_text, 80));
        terminal.budget = HistoryBudget::Display(max_display_text);
        terminal
    }

    // 桌面会话只传原始偏好，行数校验与换算统一由内核完成。
    pub fn with_scrollback(history: i32, max_display_text: u32) -> Result<Self, String> {
        match history {
            -1 => Ok(Self::with_auto_history(max_display_text)),
            0 | 1_000 | 3_000 | 10_000 => Ok(Self::with_history(history as u32)),
            _ => Err("无效回滚行数".into()),
        }
    }

    // Electron 的设置异步到达，更新滚动区时保留首包、光标和已经解析的模式。
    pub fn set_history(&mut self, lines: u32) {
        self.budget = HistoryBudget::Fixed;
        self.apply_history(lines);
    }

    pub fn set_auto_history(&mut self, max_display_text: u32) {
        self.budget = HistoryBudget::Display(max_display_text);
        let (cols, _) = self.size();
        self.apply_history(auto_history_lines(max_display_text, cols));
    }

    pub fn set_scrollback(&mut self, history: i32, max_display_text: u32) -> Result<(), String> {
        match history {
            -1 => {
                self.set_auto_history(max_display_text);
                Ok(())
            }
            0 | 1_000 | 3_000 | 10_000 => {
                self.set_history(history as u32);
                Ok(())
            }
            _ => Err("无效回滚行数".into()),
        }
    }

    // 与 with_history 共用兼容上限；自动预算传入的行数已限制在 1,000–10,000。
    fn apply_history(&mut self, lines: u32) {
        let limit = lines.min(MAX_COMPAT_HISTORY);
        self.term.set_options(Config {
            scrolling_history: limit as usize,
            ..Default::default()
        });
        self.history_limit = limit;
    }

    // 固定档位忽略 resize；自动档位先按目标列宽收紧预算，再由调用方调整网格，
    // 避免变宽时 alacritty 逐行扩展历史短暂越过预算。
    pub(super) fn refresh_auto_history_for_columns(&mut self, cols: u32) {
        if let HistoryBudget::Display(max_display_text) = self.budget {
            let lines = auto_history_lines(max_display_text, cols);
            if lines != self.history_limit {
                self.apply_history(lines);
            }
        }
    }

    pub fn history_limit(&self) -> u32 {
        self.history_limit
    }
}
