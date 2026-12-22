//! VT 网格查找、整词边界与可见命中范围。
use super::EmbeddedTerminal;
use alacritty_terminal::{
    grid::{Dimensions, Scroll},
    index::{Column, Direction, Line, Point, Side},
    selection::{Selection, SelectionType},
    term::{
        cell::Flags,
        search::{RegexIter, RegexSearch},
    },
};

impl EmbeddedTerminal {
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
            // 整词边界不满足的命中只跳过，不计入总数。
            if !self.boundary(*hit.start(), false) || !self.boundary(*hit.end(), true) {
                continue;
            }
            // index < 0 取最后一处命中；否则记录首次命中并由循环统计总数，
            // 避免为全部命中保存坐标。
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
            // 相邻命中合并为一个区间，减少传给前端的绘制范围。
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
}
