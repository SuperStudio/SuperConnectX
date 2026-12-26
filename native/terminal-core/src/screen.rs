//! 网格尺寸、视口滚动、清屏与文本读取。
use super::EmbeddedTerminal;
use alacritty_terminal::{
    grid::{Dimensions, Scroll},
    index::{Column, Line, Point},
    term::test::TermSize,
    vte::ansi::Processor,
};

impl EmbeddedTerminal {
    // 绘制、选区和远端 PTY 共用实际网格尺寸，避免单独保存的列数与搜索坐标不一致。
    pub fn size(&self) -> (u32, u32) {
        let grid = self.term.grid();
        (grid.columns() as u32, grid.screen_lines() as u32)
    }

    pub fn resize(&mut self, cols: u32, rows: u32) {
        let cols = cols.clamp(2, 512);
        let rows = rows.clamp(1, 256);
        // 变宽时 alacritty 会先把历史行逐行扩到新列数，再裁剪会短时间超预算。
        // 自动预算须先按目标列宽收紧行数，再调整网格尺寸。
        self.refresh_auto_history_for_columns(cols);
        self.term
            .resize(TermSize::new(cols as usize, rows as usize));
    }

    pub fn scroll(&mut self, delta: i32) {
        self.term.scroll_display(if delta == 0 {
            Scroll::Bottom
        } else {
            Scroll::Delta(delta.clamp(-200_000, 200_000))
        });
    }

    pub fn clear(&mut self) {
        // 清除可见区域及历史，保持应用光标和粘贴模式。
        self.parser = Processor::new();
        self.parser.advance(&mut self.term, b"\x1b[2J\x1b[3J\x1b[H");
        self.term.scroll_display(Scroll::Bottom);
    }

    // 独立终端窗口 只读最后指定的行，不移动用户当前滚动位置，也不复制整个回滚区。
    pub fn tail(&self, limit: usize, max_bytes: usize) -> (Vec<String>, bool) {
        let grid = self.term.grid();
        let mut lines = Vec::new();
        let mut remaining = max_bytes;
        let mut truncated = false;
        for row in (grid.topmost_line().0..=grid.bottommost_line().0).rev() {
            let line = self.term.bounds_to_string(
                Point::new(Line(row), Column(0)),
                Point::new(Line(row), grid.last_column()),
            );
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            if lines.len() >= limit || line.len() > remaining {
                truncated = true;
                break;
            }
            remaining -= line.len();
            lines.push(line.to_owned());
        }
        lines.reverse();
        (lines, truncated)
    }

    pub fn text(&self, start: i32, end: i32) -> String {
        let grid = self.term.grid();
        let point = |idx: i32| {
            let cols = grid.columns() as i32;
            let row = idx
                .div_euclid(cols)
                .saturating_sub(grid.display_offset() as i32);
            Point::new(
                Line(row.clamp(grid.topmost_line().0, grid.bottommost_line().0)),
                Column(idx.rem_euclid(cols) as usize),
            )
        };
        if start == -1 && end == -1 {
            return self.term.bounds_to_string(
                Point::new(grid.topmost_line(), Column(0)),
                Point::new(grid.bottommost_line(), grid.last_column()),
            );
        }
        self.term
            .bounds_to_string(point(start.min(end).max(0)), point(start.max(end).max(0)))
    }
}
