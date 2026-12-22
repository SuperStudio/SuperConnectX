//! 颜色编码与可见帧序列化。
use super::EmbeddedTerminal;
use alacritty_terminal::{
    term::cell::Flags,
    vte::ansi::{Color, CursorShape, NamedColor},
};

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
