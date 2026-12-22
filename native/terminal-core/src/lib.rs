//! 每个标签独占一个 VT 状态机。滚动历史留在 Rust，前端按绘制节奏只取可见行。
use alacritty_terminal::{
    event::{Event, EventListener},
    grid::{Dimensions, Row, Scroll},
    index::{Column, Direction, Line, Point, Side},
    selection::{Selection, SelectionType},
    term::search::{RegexIter, RegexSearch},
    term::{
        cell::{Cell, Flags},
        test::TermSize,
        Config, Term, TermMode,
    },
    vte::ansi::{Color, CursorShape, NamedColor, Processor},
};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Replies(Arc<Mutex<String>>);

impl EventListener for Replies {
    fn send_event(&self, event: Event) {
        // 仅转发 VT 设备应答。忽略远端剪贴板、窗口标题和其他系统操作。
        if let Event::PtyWrite(text) = event {
            self.0.lock().unwrap().push_str(&text);
        }
    }
}

pub struct InputState {
    pub reply: String,
    pub app_cursor: bool,
    pub bracketed: bool,
    pub alternate: bool,
}

const MIN_AUTO_HISTORY: u32 = 1_000;
const MAX_AUTO_HISTORY: u32 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HistoryBudget {
    // 显式档位和旧调用方固定行数，resize 不改变上限。
    Fixed,
    // 按显示容量（MiB）和当前列宽计算，resize 时重新套用。
    Display(u32),
}

pub struct EmbeddedTerminal {
    term: Term<Replies>,
    parser: Processor,
    whole_word: bool,
    search: std::cell::RefCell<Option<RegexSearch>>,
    replies: Replies,
    budget: HistoryBudget,
    history_limit: u32,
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

// 0..255 表示调色板，256/257 跟随主题，真彩色使用第 25 位标记。
fn color(c: Color) -> u32 {
    match c {
        Color::Spec(rgb) => 0x1000000 | (rgb.r as u32) << 16 | (rgb.g as u32) << 8 | rgb.b as u32,
        Color::Indexed(n) => n as u32,
        Color::Named(NamedColor::Background) => 257,
        Color::Named(n) => (n as u32).min(256),
    }
}

// 每帧共用一个文本缓冲区，每段只记录 7 个数值，避免逐段分配字符串和 JSON 编解码。
// 文字结束位置用 UTF-16 码元计数，对应 JS 的 slice；屏幕列宽由 VT 网格决定。
pub struct TerminalFrame {
    pub x: i32,
    pub y: i32,
    pub offset: u32,
    pub spans: Vec<u32>,
    pub text: String,
}

impl EmbeddedTerminal {
    pub fn new() -> Self {
        Self::with_history(10_000)
    }

    // 限制的是可回看的网格行，不截断录制的原始字节。
    pub fn with_history(lines: u32) -> Self {
        let limit = lines.min(200_000);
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

    fn apply_history(&mut self, lines: u32) {
        let limit = lines.min(200_000);
        self.term.set_options(Config {
            scrolling_history: limit as usize,
            ..Default::default()
        });
        self.history_limit = limit;
    }

    pub fn history_limit(&self) -> u32 {
        self.history_limit
    }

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
        if let HistoryBudget::Display(max_display_text) = self.budget {
            let lines = auto_history_lines(max_display_text, cols);
            if lines != self.history_limit {
                self.apply_history(lines);
            }
        }
        self.term
            .resize(TermSize::new(cols as usize, rows as usize));
    }

    pub fn write(&mut self, input: &[u8]) -> InputState {
        self.parser.advance(&mut self.term, input);
        let mode = self.term.mode();
        InputState {
            reply: std::mem::take(&mut *self.replies.0.lock().unwrap()),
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

    // MCP 只读最后指定的行，不移动用户当前滚动位置，也不复制整个回滚区。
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

    // 在 VT 的真实网格中查找，软换行与宽字符交给内核处理。仅保留目标和首尾，
    // 避免高频关键字产生巨大的命中列表，也不把整段回滚传到 WebView。
    pub fn find(
        &mut self,
        query: &str,
        sensitive: bool,
        index: i32,
    ) -> Result<(usize, usize), String> {
        self.find_with(query, sensitive, index, false, false)
    }

    pub fn alternate(&self) -> bool {
        self.term.mode().contains(TermMode::ALT_SCREEN)
    }

    // 在 VT 网格判断左右边界，软换行仍属于同一行。跳过宽字占位格。
    fn boundary(&self, point: Point, right: bool) -> bool {
        if !self.whole_word {
            return true;
        }
        let grid = self.term.grid();
        let mut pos = point;
        loop {
            if right {
                if pos.column == grid.last_column() {
                    if pos.line == grid.bottommost_line()
                        || !grid[pos].flags.contains(Flags::WRAPLINE)
                    {
                        return true;
                    }
                    pos.line.0 += 1;
                    pos.column = Column(0);
                } else {
                    pos.column.0 += 1;
                }
            } else if pos.column.0 == 0 {
                if pos.line == grid.topmost_line() {
                    return true;
                }
                pos.line.0 -= 1;
                pos.column = grid.last_column();
                if !grid[pos].flags.contains(Flags::WRAPLINE) {
                    return true;
                }
            } else {
                pos.column.0 -= 1;
            }
            let cell = &grid[pos];
            if !cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
                return !(cell.c.is_alphanumeric() || cell.c == '_');
            }
        }
    }

    pub fn find_with(
        &mut self,
        query: &str,
        sensitive: bool,
        index: i32,
        whole_word: bool,
        pattern: bool,
    ) -> Result<(usize, usize), String> {
        self.whole_word = whole_word;
        self.term.selection = None;
        self.search.get_mut().take();
        if query.is_empty() {
            return Ok((0, 0));
        }
        if query.len() > 1024 || query.chars().any(char::is_control) {
            return Err("请输入单行搜索内容（最多 1024 字节）".into());
        }
        let mode = if sensitive { "(?-i)" } else { "(?i)" };
        let expr = if pattern {
            query.to_owned()
        } else {
            regex_syntax::escape(query)
        };
        let mut regex = RegexSearch::new(&format!("{mode}{expr}"))
            .map_err(|_| "搜索内容过长或无法匹配".to_string())?;
        let grid = self.term.grid();
        let matches = RegexIter::new(
            Point::new(grid.topmost_line(), Column(0)),
            Point::new(grid.bottommost_line(), grid.last_column()),
            Direction::Right,
            &self.term,
            &mut regex,
        );
        let mut count = 0;
        let mut selected = None;
        for hit in matches {
            if !self.boundary(*hit.start(), false) || !self.boundary(*hit.end(), true) {
                continue;
            }
            if count == 0 || index < 0 || index as usize == count {
                selected = Some((count, hit));
            }
            count += 1;
        }
        *self.search.get_mut() = Some(regex);
        let Some((current, hit)) = selected else {
            return Ok((0, 0));
        };
        let mut selection = Selection::new(SelectionType::Simple, *hit.start(), Side::Left);
        selection.update(*hit.end(), Side::Right);
        self.term.selection = Some(selection);
        // 让命中行尽量位于视口中间，避免被顶部查找框遮挡。
        let offset = self.term.grid().display_offset() as i32;
        let center = self.term.grid().screen_lines() as i32 / 2;
        self.term
            .scroll_display(Scroll::Delta(center - hit.start().line.0 - offset));
        Ok((current, count))
    }

    // 查找框展开时只绘制视口及跨屏边缘命中，不把完整历史匹配表发给 WebView。
    pub fn visible_hits(&self) -> Vec<[i32; 2]> {
        let mut pattern = self.search.borrow_mut();
        let Some(regex) = pattern.as_mut() else {
            return Vec::new();
        };
        let grid = self.term.grid();
        let offset = grid.display_offset() as i32;
        let cols = grid.columns() as i32;
        let rows = grid.screen_lines() as i32;
        let edge = 1024 / cols + 1;
        let start = Point::new(Line((-offset - edge).max(grid.topmost_line().0)), Column(0));
        let end = Point::new(
            Line((rows - offset + edge).min(grid.bottommost_line().0)),
            grid.last_column(),
        );
        let index = |p: &Point| (p.line.0 + offset) * cols + p.column.0 as i32;
        let mut ranges = Vec::<[i32; 2]>::new();
        for hit in RegexIter::new(start, end, Direction::Right, &self.term, regex) {
            if !self.boundary(*hit.start(), false) || !self.boundary(*hit.end(), true) {
                continue;
            }
            let a = index(hit.start()).max(0);
            let b = index(hit.end()).min(rows * cols - 1);
            if a > b {
                continue;
            }
            if let Some(last) = ranges.last_mut() {
                if last[1] + 1 == a {
                    last[1] = b;
                    continue;
                }
            }
            ranges.push([a, b])
        }
        ranges
    }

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

    pub fn render_frame(&self) -> TerminalFrame {
        let screen = self.term.renderable_content();
        let mut spans = Vec::<u32>::new();
        let mut text = String::new();
        let mut end = 0u32;
        let mut last_ascii = false;
        for cell in screen.display_iter {
            let y = (cell.point.line.0 + screen.display_offset as i32) as u32;
            let x = cell.point.column.0 as u32;
            let c = cell.cell;
            let flags = c.flags;
            if flags.contains(Flags::WIDE_CHAR_SPACER) {
                continue;
            }
            let width = if flags.contains(Flags::WIDE_CHAR) {
                2
            } else {
                1
            };
            let mut fg = color(c.fg);
            let mut bg = color(c.bg);
            if flags.contains(Flags::INVERSE) {
                std::mem::swap(&mut fg, &mut bg)
            }
            let style = u8::from(flags.contains(Flags::BOLD))
                | (u8::from(flags.contains(Flags::ITALIC)) << 1)
                | (u8::from(flags.intersects(Flags::ALL_UNDERLINES)) << 2)
                | (u8::from(flags.contains(Flags::DIM)) << 3)
                | (u8::from(flags.contains(Flags::STRIKEOUT)) << 4);
            let ch = if flags.contains(Flags::HIDDEN) {
                ' '
            } else {
                c.c
            };
            let extra = if flags.contains(Flags::HIDDEN) {
                None
            } else {
                c.zerowidth()
            };
            if ch == ' ' && bg == 257 && style & 20 == 0 && extra.is_none() {
                continue;
            }
            let ascii = ch.is_ascii() && width == 1 && extra.is_none();
            if ascii && last_ascii {
                let n = spans.len();
                let prev = &mut spans[n - 7..];
                // 同一行、相同样式的 ASCII 片段可跨默认空格一起绘制。跳过的空格没有背景与装饰。
                if prev[1] == y && prev[3] == fg && prev[4] == bg && prev[5] == style as u32 {
                    let gap = x - (prev[0] + prev[2]);
                    if gap == 0 || (bg == 257 && style & 20 == 0 && gap <= 8) {
                        text.extend(std::iter::repeat_n(' ', gap as usize));
                        text.push(ch);
                        end += gap + 1;
                        prev[2] += gap + 1;
                        prev[6] = end;
                        continue;
                    }
                }
            }
            text.push(ch);
            end += ch.len_utf16() as u32;
            if let Some(extra) = extra {
                for &c in extra {
                    text.push(c);
                    end += c.len_utf16() as u32;
                }
            }
            spans.extend_from_slice(&[x, y, width, fg, bg, style as u32, end]);
            last_ascii = ascii;
        }
        let cursor = screen.cursor;
        let row = cursor.point.line.0 + screen.display_offset as i32;
        let col = if cursor.shape == CursorShape::Hidden {
            -1
        } else {
            cursor.point.column.0 as i32
        };
        TerminalFrame {
            x: col,
            y: row,
            offset: screen.display_offset as u32,
            spans,
            text,
        }
    }
}

impl Default for EmbeddedTerminal {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn size_reports_the_grid_after_clamping() {
        let mut vt = EmbeddedTerminal::new();
        assert_eq!(vt.size(), (80, 24));
        vt.resize(0, 0);
        assert_eq!(vt.size(), (2, 1));
        vt.resize(4096, 2048);
        assert_eq!(vt.size(), (512, 256));
    }

    #[test]
    fn search_scrolls_history_and_preserves_wide_and_wrapped_text() {
        let mut vt = EmbeddedTerminal::new();
        vt.resize(8, 3);
        vt.write("中Ab.[0]xyz\r\n第二行\r\n第三行\r\n第四行\r\nAB".as_bytes());
        assert_eq!(vt.find("ab", false, 0).unwrap(), (0, 2));
        assert!(vt.render_frame().offset > 0);
        assert_eq!(vt.highlight(), Some([2, 3]));
        assert_eq!(vt.visible_hits(), vec![[2, 3]]);
        assert_eq!(vt.find("ab", false, -1).unwrap(), (1, 2));
        assert_eq!(vt.find("Ab", true, 1).unwrap(), (0, 1));
        assert_eq!(vt.find("[0]xy", true, 0).unwrap(), (0, 1));
        assert_eq!(vt.find("中", true, 0).unwrap(), (0, 1));
        assert_eq!(vt.find("ab", true, 0).unwrap(), (0, 0));
        assert_eq!(vt.highlight(), None);
        assert!(vt.visible_hits().is_empty());
        assert!(vt.find("a\nb", true, 0).is_err());
    }
    #[test]
    fn word_and_regex_use_the_same_boundaries_for_selection_and_paint() {
        let mut vt = EmbeddedTerminal::new();
        vt.write(b"ALERT ALERTS alert x_ALERT\r\nline-159 line-160");
        assert_eq!(
            vt.find_with("ALERT", false, 0, true, false).unwrap(),
            (0, 2)
        );
        assert_eq!(vt.visible_hits(), vec![[0, 4], [13, 17]]);
        assert_eq!(
            vt.find_with("line-15[0-9]", true, 0, false, true).unwrap(),
            (0, 1)
        );
        assert!(vt.find_with("[", true, 0, false, true).is_err());
        assert!(vt.visible_hits().is_empty());
    }
    #[test]
    fn all_visible_hits_are_marked_and_cleared() {
        let mut vt = EmbeddedTerminal::new();
        vt.write(b"Ab ab\r\nAB");
        assert_eq!(vt.find("ab", false, 1).unwrap(), (1, 3));
        assert_eq!(vt.visible_hits(), vec![[0, 1], [3, 4], [80, 81]]);
        assert_eq!(vt.highlight(), Some([3, 4]));
        vt.find("", false, 0).unwrap();
        assert!(vt.visible_hits().is_empty());
    }
    #[test]
    fn only_soft_wraps_join_on_copy() {
        let mut vt = EmbeddedTerminal::new();
        vt.resize(5, 4);
        vt.write(b"123456\r\n789");
        assert_eq!(vt.wrapped_rows(), vec![0]);
    }

    #[test]
    fn disabling_wrap_overwrites_last_column() {
        let mut vt = EmbeddedTerminal::new();
        vt.resize(4, 2);
        vt.set_wrap(false);
        vt.write(b"ABCDE");
        assert!(vt.text(-1, -1).contains("ABCE"));
    }
    #[test]
    fn fragmented_unicode_and_modes() {
        let mut vt = EmbeddedTerminal::new();
        for byte in "\x1b[31m中🚀".bytes() {
            vt.write(&[byte]);
        }
        let frame = vt.render_frame();
        assert!(frame.text.contains("中🚀"));
        assert_eq!(frame.spans[3], 1);
        assert_eq!(
            frame.spans.last().copied(),
            Some(frame.text.encode_utf16().count() as u32)
        );
        let flags = vt.write(b"\x1b[?1h\x1b[?2004h\x1b[?1049h");
        assert!(flags.app_cursor && flags.bracketed && flags.alternate);
        vt.write(b"\x1b[?1049l");
        assert!(vt.text(-1, -1).contains("中🚀"));
    }

    #[test]
    fn automatic_history_formula_uses_grid_width_and_clamps() {
        assert_eq!(auto_history_lines(30, 100), 10_000);
        assert_eq!(auto_history_lines(30, 20), 10_000);
        let wide = auto_history_lines(30, 512);
        assert!((1_000..10_000).contains(&wide));
        assert!(auto_history_lines(30, 100) > wide);
        assert_eq!(auto_history_lines(0, 100), 1_000);
        assert_eq!(auto_history_lines(1, 100), 1_000);
        assert!(auto_history_lines(100, 512) > wide);
        assert!(auto_history_lines(100, 512) <= 10_000);
        assert_eq!(auto_history_lines(u32::MAX, 512), 10_000);
        // 与 resize 相同的列数约束，避免异常列宽放大或除零。
        assert_eq!(auto_history_lines(30, 0), auto_history_lines(30, 2));
        assert_eq!(auto_history_lines(30, 4096), auto_history_lines(30, 512));
    }

    #[test]
    fn automatic_history_budget_resizes_and_trims_history() {
        let mut vt = EmbeddedTerminal::with_scrollback(-1, 30).unwrap();
        assert_eq!(vt.history_limit(), 10_000);
        vt.resize(40, 4);
        vt.write(&b"x\r\n".repeat(12_000));
        vt.scroll(200_000);
        assert_eq!(vt.render_frame().offset, 10_000);
        let wide = auto_history_lines(30, 512);
        vt.resize(512, 4);
        assert_eq!(vt.history_limit(), wide);
        vt.scroll(200_000);
        assert_eq!(vt.render_frame().offset, wide);
        // 变宽后继续写入不能重新突破预算。
        vt.write(&b"y\r\n".repeat(5_000));
        vt.scroll(200_000);
        assert_eq!(vt.render_frame().offset, wide);
        vt.resize(40, 4);
        assert_eq!(vt.history_limit(), 10_000);
    }

    #[test]
    fn explicit_history_tiers_ignore_resize_and_auto_mode_can_be_restored() {
        for limit in [0i32, 1_000, 3_000, 10_000] {
            let mut vt = EmbeddedTerminal::with_scrollback(limit, 30).unwrap();
            assert_eq!(vt.history_limit(), limit as u32);
            vt.resize(512, 24);
            assert_eq!(vt.history_limit(), limit as u32);
        }
        for history in [-2, -100, 1, 500, 50_000] {
            assert!(EmbeddedTerminal::with_scrollback(history, 30).is_err());
        }
        let mut vt = EmbeddedTerminal::with_history(3_000);
        vt.set_scrollback(-1, 30).unwrap();
        assert_eq!(vt.history_limit(), 10_000);
        vt.resize(512, 24);
        assert_eq!(vt.history_limit(), auto_history_lines(30, 512));
        vt.set_scrollback(1_000, 30).unwrap();
        assert_eq!(vt.history_limit(), 1_000);
        vt.resize(40, 24);
        assert_eq!(vt.history_limit(), 1_000);
        assert!(vt.set_scrollback(500, 30).is_err());
        assert_eq!(vt.history_limit(), 1_000);
    }

    #[test]
    fn bounded_history() {
        for limit in [0, 1000, 3000, 10000, 50000] {
            let mut vt = EmbeddedTerminal::with_history(limit);
            vt.resize(8, 2);
            vt.write(&b"x\r\n".repeat(11000));
            vt.scroll(200_000);
            assert_eq!(vt.render_frame().offset, limit.min(10999));
            vt.clear();
            assert_eq!(vt.render_frame().offset, 0);
        }
    }
    #[test]
    fn settings_after_first_packet() {
        let mut vt = EmbeddedTerminal::new();
        vt.resize(20, 3);
        vt.write(b"first\r\nsecond\r\nthird\r\nlast\x1b[?1h");
        vt.set_history(0);
        vt.scroll(10);
        assert_eq!(vt.render_frame().offset, 0);
        assert!(vt.render_frame().text.contains("last"));
        assert!(vt.write(b"!").app_cursor);
    }
    #[test]
    fn history_and_reset() {
        let mut vt = EmbeddedTerminal::new();
        vt.resize(12, 2);
        vt.write(b"first\r\nsecond\r\nthird");
        vt.scroll(1);
        assert_eq!(vt.render_frame().offset, 1);
        vt.scroll(0);
        assert!(vt.render_frame().text.contains("third"));
        vt.clear();
        assert!(vt.text(-1, -1).trim().is_empty());
    }
}
