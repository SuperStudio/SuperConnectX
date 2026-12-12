//! 独立 GPU 视图。标准输入只接收终端字节流，标准输出只发送用户输入和窗口尺寸。
//! 保留嵌入端对设备查询的应答，避免重复回复，也不允许远端通过 OSC 访问本机剪贴板。
use alacritty_terminal::{
    Term,
    event::VoidListener,
    grid::Scroll,
    term::{TermMode, cell::Flags, test::TermSize},
    vte::ansi::{Color, CursorShape, NamedColor, Processor},
};
use eframe::egui::{self, Align2, Color32, Event, FontId, Key, Rect, vec2};
use serde_json::json;
use std::{
    io::{self, Read},
    sync::mpsc::{self, Receiver, TryRecvError},
};

const BG: Color32 = Color32::from_rgb(20, 23, 30);
const FG: Color32 = Color32::from_rgb(220, 226, 236);
fn color(c: Color) -> Color32 {
    let n = match c {
        Color::Spec(rgb) => return Color32::from_rgb(rgb.r, rgb.g, rgb.b),
        Color::Named(NamedColor::Background) => return BG,
        Color::Named(name) => name as usize,
        Color::Indexed(n) => n as usize,
    };
    match n {
        0..=15 => {
            let rgb = [
                0x252832, 0xef737c, 0x94d39a, 0xe8c575, 0x72aafa, 0xc699ed, 0x6ed2db, 0xdadce5,
                0x757987, 0xff8991, 0xb0f8b6, 0xffdd91, 0x91c7ff, 0xe1adff, 0x9beafe, 0xffffff,
            ][n];
            Color32::from_rgb((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
        }
        16..=231 => {
            let i = n - 16;
            let v = [0, 95, 135, 175, 215, 255];
            Color32::from_rgb(v[i / 36], v[i / 6 % 6], v[i % 6])
        }
        232..=255 => Color32::from_gray(8 + 10 * (n - 232) as u8),
        _ => FG,
    }
}

fn key_bytes(key: Key, mods: egui::Modifiers, app: bool) -> Option<String> {
    if mods.ctrl && !mods.alt {
        let name = key.name().as_bytes();
        if name.len() == 1 && name[0].is_ascii_alphabetic() {
            return Some(char::from(name[0] & 31).to_string());
        }
    }
    let s = match key {
        Key::Enter => "\r",
        Key::Escape => "\x1b",
        Key::Backspace => "\x7f",
        Key::Tab if mods.shift => "\x1b[Z",
        Key::Tab => "\t",
        Key::Delete => "\x1b[3~",
        Key::Insert => "\x1b[2~",
        Key::Home => "\x1b[H",
        Key::End => "\x1b[F",
        Key::PageUp => "\x1b[5~",
        Key::PageDown => "\x1b[6~",
        Key::ArrowUp => "A",
        Key::ArrowDown => "B",
        Key::ArrowRight => "C",
        Key::ArrowLeft => "D",
        _ => return None,
    };
    if matches!(s, "A" | "B" | "C" | "D") {
        return Some(format!("\x1b{}{s}", if app { "O" } else { "[" }));
    }
    Some(s.into())
}

struct View {
    term: Term<VoidListener>,
    parser: Processor,
    bytes: Receiver<Vec<u8>>,
    dims: (usize, usize),
    size: f32,
    selection: Option<(usize, usize)>,
}

impl View {
    fn new(ctx: egui::Context, size: f32) -> Self {
        // 有界队列让管道自然背压。未收到数据时不轮询，也不持续刷新窗口。
        let (tx, bytes) = mpsc::sync_channel(32);
        std::thread::spawn(move || {
            let mut input = io::stdin().lock();
            let mut buf = [0; 16384];
            while let Ok(n) = input.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
                ctx.request_repaint();
            }
            // 父进程已释放管道，无独立会话或待保存数据。
            std::process::exit(0);
        });
        // 主窗口仍保留 10000 行回滚，独立视图只缓存近期内容，避免重复存储整份历史。
        let config = alacritty_terminal::term::Config {
            scrolling_history: 2048,
            ..Default::default()
        };
        Self {
            term: Term::new(config, &TermSize::new(80, 24), VoidListener),
            parser: Processor::new(),
            bytes,
            dims: (0, 0),
            size,
            selection: None,
        }
    }

    fn send(&mut self, text: String) {
        self.term.scroll_display(Scroll::Bottom);
        self.selection = None;
        println!("{}", json!({"data":text}));
    }
}

impl eframe::App for View {
    // 窗口被遮挡时仍消费管道，避免无法退出或阻塞主应用。
    fn logic(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        // 限制每帧解析量，使持续输入时窗口仍能响应按键、滚动和关闭。
        for i in 0..32 {
            match self.bytes.try_recv() {
                Ok(data) => self.parser.advance(&mut self.term, &data),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                    return;
                }
            }
            if i == 31 {
                ctx.request_repaint()
            }
        }
    }
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        let ctx = ui.ctx();
        let full = ui.available_rect_before_wrap();
        let area = full.shrink(10.);
        let cell = vec2(self.size * 0.62, self.size * 1.35);
        let cols = ((area.width() / cell.x) as usize).clamp(2, 512);
        let rows = ((area.height() / cell.y) as usize).clamp(1, 256);
        if (cols, rows) != self.dims {
            self.dims = (cols, rows);
            self.selection = None;
            self.term.resize(TermSize::new(cols, rows));
            println!("{}", json!({"rows":rows,"cols":cols}));
        }
        let mut copy = false;
        let events = ctx.input(|i| i.events.clone());
        for event in events {
            match event {
                Event::Text(s) | Event::Ime(egui::ImeEvent::Commit(s)) => self.send(s),
                Event::Paste(s) => {
                    if self.term.mode().contains(TermMode::BRACKETED_PASTE) {
                        self.send(format!(
                            "\x1b[200~{}\x1b[201~",
                            s.replace(['\x1b', '\u{9b}'], "")
                        ))
                    } else {
                        self.send(s.replace("\r\n", "\r").replace('\n', "\r"))
                    }
                }
                Event::Copy => copy = true,
                Event::Key {
                    key,
                    pressed: true,
                    modifiers,
                    ..
                } => {
                    if let Some(s) = key_bytes(
                        key,
                        modifiers,
                        self.term.mode().contains(TermMode::APP_CURSOR),
                    ) {
                        self.send(s)
                    }
                }
                Event::MouseWheel { delta, .. } if delta.y != 0. => {
                    self.selection = None;
                    self.term
                        .scroll_display(Scroll::Delta(if delta.y > 0. { 3 } else { -3 }));
                }
                _ => {}
            }
        }
        ctx.input(|i| {
            if i.pointer.primary_down()
                && let Some(p) = i.pointer.interact_pos()
            {
                let d = p - area.min;
                let index = ((d.y / cell.y) as usize).min(rows - 1) * cols
                    + ((d.x / cell.x) as usize).min(cols - 1);
                if i.pointer.primary_pressed() {
                    self.selection = Some((index, index))
                }
                if let Some(sel) = &mut self.selection {
                    sel.1 = index
                }
            }
        });
        let painter = ui.painter();
        painter.rect_filled(full, 0., BG);
        let screen = self.term.renderable_content();
        let mut selected = String::new();
        let mut prev_row = None;
        let mut cursor = area.min;
        for item in screen.display_iter {
            let row = (item.point.line.0 + screen.display_offset as i32) as usize;
            let col = item.point.column.0;
            let index = row * cols + col;
            let c = item.cell;
            let pos = area.min + vec2(col as f32 * cell.x, row as f32 * cell.y);
            let rect = Rect::from_min_size(pos, cell);
            let (mut fg, mut bg) = (color(c.fg), color(c.bg));
            if c.flags.contains(Flags::INVERSE) {
                std::mem::swap(&mut fg, &mut bg)
            }
            if c.flags.contains(Flags::DIM) {
                fg = fg.gamma_multiply(0.65)
            }
            if self
                .selection
                .is_some_and(|(a, b)| (a.min(b)..=a.max(b)).contains(&index))
            {
                bg = Color32::from_rgb(51, 77, 116);
                if copy && !c.flags.contains(Flags::WIDE_CHAR_SPACER) {
                    if prev_row.is_some_and(|r| r != row) {
                        selected.push('\n')
                    }
                    prev_row = Some(row);
                    selected.push(c.c);
                    if let Some(extra) = c.zerowidth() {
                        selected.extend(extra)
                    }
                }
            }
            if bg != BG {
                painter.rect_filled(rect, 0., bg);
            }
            if item.point == screen.cursor.point {
                cursor = pos;
                if screen.cursor.shape != CursorShape::Hidden {
                    painter.rect_filled(Rect::from_min_size(pos, vec2(2., cell.y)), 0., FG);
                }
            }
            if c.flags.intersects(Flags::ALL_UNDERLINES) {
                painter.hline(rect.x_range(), rect.bottom() - 1., (1., fg));
            }
            if c.c != ' ' && !c.flags.intersects(Flags::HIDDEN | Flags::WIDE_CHAR_SPACER) {
                let mut text = c.c.to_string();
                if let Some(extra) = c.zerowidth() {
                    text.extend(extra)
                }
                painter.text(
                    rect.left_center(),
                    Align2::LEFT_CENTER,
                    text,
                    FontId::monospace(self.size),
                    fg,
                );
            }
        }
        if !selected.is_empty() {
            ctx.copy_text(selected)
        }
        ctx.output_mut(|o| {
            o.ime = Some(egui::output::IMEOutput {
                rect: area,
                cursor_rect: Rect::from_min_size(cursor, cell),
                purpose: Default::default(),
                should_interrupt_composition: false,
            })
        });
    }
}

fn main() -> eframe::Result {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("scx-terminal {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let size = std::env::args()
        .nth(1)
        .and_then(|s| s.parse::<u8>().ok())
        .unwrap_or(15)
        .clamp(9, 36);
    let options = eframe::NativeOptions {
        renderer: eframe::Renderer::Wgpu,
        viewport: egui::ViewportBuilder::default().with_inner_size([960., 600.]),
        ..Default::default()
    };
    eframe::run_native(
        "SuperConnectX · Rust GPU",
        options,
        Box::new(move |cc| {
            let view = View::new(cc.egui_ctx.clone(), size.into());
            println!("{}", json!({"ready":true}));
            Ok(Box::new(view))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use alacritty_terminal::index::{Column, Line, Point};

    #[test]
    fn split_utf8_and_sgr() {
        let mut term = Term::new(Default::default(), &TermSize::new(20, 4), VoidListener);
        let mut parser: Processor = Processor::new();
        for byte in "\x1b[31m中A\x1b[0m".as_bytes() {
            parser.advance(&mut term, &[*byte]);
        }
        let first = &term.grid()[Point::new(Line(0), Column(0))];
        assert_eq!(first.c, '中');
        assert_eq!(first.fg, Color::Named(NamedColor::Red));
        assert_eq!(term.grid()[Point::new(Line(0), Column(2))].c, 'A');
    }

    #[test]
    fn alternate_screen_and_erase() {
        let mut term = Term::new(Default::default(), &TermSize::new(20, 4), VoidListener);
        let mut parser: Processor = Processor::new();
        parser.advance(&mut term, b"main\x1b[?1049h\x1b[Halt");
        let pos = Point::new(Line(0), Column(0));
        assert_eq!(term.grid()[pos].c, 'a');
        parser.advance(&mut term, b"\x1b[?1049l");
        assert_eq!(term.grid()[pos].c, 'm');
        parser.advance(&mut term, b"\x1b[2J");
        assert_eq!(term.grid()[pos].c, ' ');
    }

    #[test]
    fn input_sequences() {
        assert_eq!(
            key_bytes(Key::C, egui::Modifiers::CTRL, false).as_deref(),
            Some("\x03")
        );
        assert_eq!(
            key_bytes(Key::ArrowUp, egui::Modifiers::NONE, true).as_deref(),
            Some("\x1bOA")
        );
        assert_eq!(
            key_bytes(Key::Enter, egui::Modifiers::NONE, false).as_deref(),
            Some("\r")
        );
    }
}
