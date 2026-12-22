//! 接收字节聚合：按换行/CR 分行、超长行截断与交互模式终端行规整。
use crate::terminal_log::TerminalLine;
use std::{
    io,
    time::{Duration, Instant},
};

// 只保存尚未提交的接收状态，不持有文件或行缓冲，避免与写盘和搜索互相影响。
pub(super) struct StreamState {
    pending: Vec<u8>,
    skip_lf: bool,
    terminal: TerminalLine,
    pub(super) since: Instant,
}

impl StreamState {
    pub(super) fn new() -> Self {
        Self {
            pending: Vec::new(),
            skip_lf: false,
            terminal: Default::default(),
            since: Instant::now(),
        }
    }

    // 每次读入按字节顺序提交完整行；回调失败立即中止，尚未处理的字节不会继续推进。
    pub(super) fn feed(
        &mut self,
        data: &[u8],
        interactive: bool,
        mut emit: impl FnMut(String) -> io::Result<()>,
    ) -> io::Result<()> {
        self.since = Instant::now();
        for &b in data {
            if interactive {
                if let Some(line) = self.terminal.byte(b) {
                    emit(line)?;
                }
                continue;
            }
            // CRLF 可能跨两次读取，单独的 CR 也必须保留原有进度行。
            if std::mem::take(&mut self.skip_lf) && b == b'\n' {
                continue;
            }
            if matches!(b, b'\r' | b'\n') {
                self.skip_lf = b == b'\r';
                emit(self.take_pending_lossy())?;
            } else {
                // 编码器输出 UTF-8，在下一个字符开始前截断超长行，不能拆开多字节字符。
                if self.pending.len() >= 65536 && (b & 0xc0 != 0x80 || self.pending.len() >= 65539)
                {
                    emit(self.take_pending_lossy())?;
                }
                self.pending.push(b);
            }
        }
        Ok(())
    }

    fn take_pending_lossy(&mut self) -> String {
        let text = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        text
    }

    pub(super) fn commit_interactive(&mut self) -> String {
        self.terminal.take()
    }

    pub(super) fn take_pending(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            None
        } else {
            Some(self.take_pending_lossy())
        }
    }

    pub(super) fn has_pending(&self) -> bool {
        !self.pending.is_empty() || self.terminal.pending()
    }

    pub(super) fn elapsed(&self) -> Duration {
        self.since.elapsed()
    }

    // 交互终端尾行优先于普通待提交字节；空尾行返回 None 以保持快照为空。
    pub(super) fn tail_text(&self) -> Option<String> {
        if self.terminal.pending() {
            Some(self.terminal.text())
        } else if self.pending.is_empty() {
            None
        } else {
            Some(String::from_utf8_lossy(&self.pending).into_owned())
        }
    }

    pub(super) fn reset_terminal_and_crlf(&mut self) {
        self.terminal = Default::default();
        self.skip_lf = false;
    }
}
