//! 仅在交互终端启用编辑。历史只保留受限的本地操作，不保存帧、组名或文件路径。
use std::{
    io::{self, BufRead, Read},
    sync::mpsc::SyncSender,
};
pub const WORDS: &[&str] = &[
    "/help",
    "/status",
    "/stats",
    "/history",
    "/clear",
    "/view hex",
    "/view text",
    "/set baud ",
    "/set eol ",
    "/save",
    "/reconnect",
    "/cmd",
    "/run ",
    "/hex ",
    "/rec start ",
    "/rec stop",
    "/exit",
];
pub fn remember(line: &str) -> bool {
    WORDS.contains(&line)
        || line
            .strip_prefix("/set baud ")
            .is_some_and(|v| v.parse::<u32>().is_ok())
        || matches!(
            line,
            "/set eol cr" | "/set eol lf" | "/set eol crlf" | "/set eol none"
        )
}
#[cfg(unix)]
use rustix::termios::{self, LocalModes, OptionalActions, Termios};
#[cfg(unix)]
pub struct Guard(Termios);
#[cfg(unix)]
impl Drop for Guard {
    fn drop(&mut self) {
        let _ = termios::tcsetattr(io::stdin(), OptionalActions::Now, &self.0);
    }
}
#[cfg(unix)]
pub fn enable() -> Option<Guard> {
    use io::IsTerminal;
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return None;
    }
    let old = termios::tcgetattr(io::stdin()).ok()?;
    let mut mode = old.clone();
    mode.local_modes
        .remove(LocalModes::ICANON | LocalModes::ECHO);
    termios::tcsetattr(io::stdin(), OptionalActions::Now, &mode).ok()?;
    Some(Guard(old))
}
pub fn input(tx: SyncSender<io::Result<String>>, edit: bool) {
    let mut stdin = io::stdin().lock();
    if !edit {
        for line in stdin.lines() {
            if tx.send(line).is_err() {
                break;
            }
        }
        return;
    }
    let mut history: Vec<String> = Vec::new();
    let mut index = 0;
    let mut line = String::new();
    let mut pos = 0;
    let mut buf = [0; 4];
    while stdin.read_exact(&mut buf[..1]).is_ok() {
        match buf[0] {
            4 => break,
            b'\n' | b'\r' => {
                eprintln!();
                if line == "/clear" {
                    history.clear();
                } else if remember(&line) {
                    if history.len() == 100 {
                        history.remove(0);
                    }
                    history.push(line.clone());
                }
                index = history.len();
                pos = 0;
                let exit = matches!(line.as_str(), "/exit" | "/quit");
                if tx.send(Ok(std::mem::take(&mut line))).is_err() || exit {
                    break;
                }
            }
            8 | 127 if pos > 0 => {
                pos = line[..pos].char_indices().next_back().unwrap().0;
                line.remove(pos);
            }
            27 => {
                if stdin.read_exact(&mut buf[..2]).is_err() {
                    break;
                }
                if buf[0] != b'[' {
                    continue;
                }
                match buf[1] {
                    b'A' | b'B' => {
                        index = if buf[1] == b'A' {
                            index.saturating_sub(1)
                        } else {
                            (index + 1).min(history.len())
                        };
                        line = history.get(index).cloned().unwrap_or_default();
                        pos = line.len();
                    }
                    b'C' if pos < line.len() => {
                        pos += line[pos..].chars().next().unwrap().len_utf8()
                    }
                    b'D' if pos > 0 => pos = line[..pos].char_indices().next_back().unwrap().0,
                    _ => {}
                }
            }
            b'\t' if line.starts_with('/') => {
                let hits: Vec<_> = WORDS
                    .iter()
                    .copied()
                    .filter(|v| v.starts_with(&line))
                    .collect();
                if let [word] = hits.as_slice() {
                    line = word.to_string();
                    pos = line.len();
                } else if !hits.is_empty() {
                    eprintln!("\n{}", hits.join("  "));
                }
            }
            byte if byte >= 32 && byte != 127 => {
                let len = match byte {
                    0..=127 => 1,
                    194..=223 => 2,
                    224..=239 => 3,
                    240..=244 => 4,
                    _ => continue,
                };
                if stdin.read_exact(&mut buf[1..len]).is_err() {
                    break;
                }
                if let Ok(s) = std::str::from_utf8(&buf[..len]) {
                    line.insert_str(pos, s);
                    pos += len;
                }
            }
            _ => continue,
        }
        eprint!("\r\x1b[2K{line}\r{}", &line[..pos]);
    }
}
