//! 只规整交互模式的日志副本。按字符覆盖当前行，原始接收数据与 VT 画布保持不变。
const MAX: usize = 65_536;

#[derive(Default)]
enum State {
    #[default]
    Text,
    Escape,
    Csi(String),
    StringBody(usize, bool),
}
#[derive(Default)]
pub struct TerminalLine {
    state: State,
    cells: Vec<char>,
    cursor: usize,
    fragment: Vec<u8>,
    cr: bool,
}
impl TerminalLine {
    pub fn pending(&self) -> bool {
        !self.cells.is_empty()
    }
    pub fn text(&self) -> String {
        let mut n = self.cells.len();
        while n > self.cursor && self.cells[n - 1] == ' ' {
            n -= 1;
        }
        self.cells[..n].iter().collect()
    }
    pub fn take(&mut self) -> String {
        let line = self.text();
        self.cells.clear();
        self.cursor = 0;
        self.cr = false;
        line
    }
    fn put(&mut self, c: char) {
        if self.cursor >= MAX {
            return;
        }
        if self.cursor >= self.cells.len() {
            self.cells.resize(self.cursor + 1, ' ');
        }
        self.cells[self.cursor] = c;
        self.cursor += 1;
    }
    fn rewind(&mut self) {
        if std::mem::take(&mut self.cr) {
            self.cursor = 0;
        }
    }
    fn csi(&mut self, end: u8, params: &str) {
        self.rewind();
        let count = params
            .split(';')
            .next()
            .and_then(|n| n.parse::<usize>().ok())
            .unwrap_or_default()
            .min(MAX);
        match end {
            b'K' => match count {
                0 => self.cells.truncate(self.cursor),
                1 => {
                    let n = (self.cursor + 1).min(self.cells.len());
                    self.cells[..n].fill(' ');
                }
                2 => {
                    self.cells.clear();
                    self.cursor = 0;
                }
                _ => {}
            },
            b'G' => self.cursor = count.saturating_sub(1),
            b'C' => self.cursor = (self.cursor + count.max(1)).min(MAX),
            b'D' => self.cursor = self.cursor.saturating_sub(count.max(1)),
            _ => {}
        }
    }
    // 分片只保存不完整的 UTF-8 尾部。限制控制串长度，防止缺少终止符吞掉后续全部日志。
    pub fn byte(&mut self, b: u8) -> Option<String> {
        match &mut self.state {
            State::Escape => {
                self.state = match b {
                    b'[' => State::Csi(String::new()),
                    b']' | b'P' | b'X' | b'^' | b'_' => State::StringBody(0, false),
                    32..=47 => State::Escape,
                    _ => State::Text,
                }
            }
            State::Csi(params) => {
                if (64..=126).contains(&b) {
                    let args = std::mem::take(params);
                    self.state = State::Text;
                    self.csi(b, &args)
                } else if params.len() >= 64 {
                    self.state = State::Text
                } else {
                    params.push(b as char)
                }
            }
            State::StringBody(len, esc) => {
                if b == 7 || (*esc && b == b'\\') || *len >= 2048 {
                    self.state = State::Text
                } else {
                    *len += 1;
                    *esc = b == 27;
                }
            }
            State::Text => {
                if !self.fragment.is_empty() && b & 0xc0 != 0x80 {
                    self.fragment.clear();
                    self.put(char::REPLACEMENT_CHARACTER);
                }
                match b {
                    27 => self.state = State::Escape,
                    b'\r' => self.cr = true,
                    b'\n' => return Some(self.take()),
                    _ => {
                        self.rewind();
                        match b {
                            8 => self.cursor = self.cursor.saturating_sub(1),
                            9 | 32..=126 => self.put(b as char),
                            128..=255 => {
                                self.fragment.push(b);
                                let c = match std::str::from_utf8(&self.fragment) {
                                    Ok(s) => s.chars().next()?,
                                    Err(e) if e.error_len().is_none() => return None,
                                    _ => char::REPLACEMENT_CHARACTER,
                                };
                                self.fragment.clear();
                                self.put(c);
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        None
    }
}
#[test]
fn split_controls_and_editing() {
    let mut line = TerminalLine::default();
    let rows:Vec<_>="中文abc\rX\nabc\x1b[2DZ\x1b[K\nab\x08 \x08\nabc\x1b[2K\x1b[3C!\nabc\x1b[2G\x1b[1K\n\x1bPignore\x1b\\prompt".bytes().filter_map(|b|line.byte(b)).collect();
    assert_eq!(rows, ["X文abc", "aZ", "a", "   !", "  c"]);
    assert_eq!(line.take(), "prompt");
    assert!(!line.pending());
}
