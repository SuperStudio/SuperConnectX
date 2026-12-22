//! PTY 输入解析、终端模式与设备应答。
use super::EmbeddedTerminal;
use alacritty_terminal::term::TermMode;

pub struct InputState {
    pub reply: String,
    pub app_cursor: bool,
    pub bracketed: bool,
    pub alternate: bool,
}

impl EmbeddedTerminal {
    pub fn write(&mut self, input: &[u8]) -> InputState {
        self.parser.advance(&mut self.term, input);
        let mode = self.term.mode();
        InputState {
            reply: self.replies.take_reply(),
            app_cursor: mode.contains(TermMode::APP_CURSOR),
            bracketed: mode.contains(TermMode::BRACKETED_PASTE),
            alternate: mode.contains(TermMode::ALT_SCREEN),
        }
    }

    // 直接设置 VT 自动折行，避免把本地控制序列写进设备或打断分片解析。
    pub fn set_wrap(&mut self, enabled: bool) {
        use alacritty_terminal::vte::ansi::{Handler, NamedPrivateMode, PrivateMode};
        let mode = PrivateMode::Named(NamedPrivateMode::LineWrap);
        if enabled {
            self.term.set_private_mode(mode)
        } else {
            self.term.unset_private_mode(mode)
        }
    }

    pub fn alternate(&self) -> bool {
        self.term.mode().contains(TermMode::ALT_SCREEN)
    }
}
