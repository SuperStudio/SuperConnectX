//! 选区高亮与软换行行号（供复制选区使用）。
use super::EmbeddedTerminal;
use alacritty_terminal::{
    grid::Dimensions,
    index::{Line, Point},
    term::cell::Flags,
};

impl EmbeddedTerminal {
    pub fn highlight(&self) -> Option<[i32; 2]> {
        let selection = self.term.selection.as_ref()?.to_range(&self.term)?;
        let grid = self.term.grid();
        let cell = |p: Point| {
            (p.line.0 + grid.display_offset() as i32) * grid.columns() as i32 + p.column.0 as i32
        };
        Some([cell(selection.start), cell(selection.end)])
    }

    // 仅传软换行标记。WebView 选区从当前显示帧复制，避免复制时读取到之后新来的内容。
    pub fn wrapped_rows(&self) -> Vec<u32> {
        let grid = self.term.grid();
        (0..grid.screen_lines())
            .filter(|row| {
                let line = Line(*row as i32 - grid.display_offset() as i32);
                grid[line][grid.last_column()]
                    .flags
                    .contains(Flags::WRAPLINE)
            })
            .map(|row| row as u32)
            .collect()
    }
}
