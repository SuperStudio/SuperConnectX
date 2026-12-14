use std::io::{self, Write};
// 仅协商远端回显、抑制继续信号和 VT100 类型。子协商跨包时只保留有限状态。
#[derive(Default)]
pub struct Telnet {
    state: u8,
    option: Option<u8>,
    send_type: bool,
    remote_echo: bool,
    remote_sga: bool,
    local_sga: bool,
    local_type: bool,
}
impl Telnet {
    pub fn decode(&mut self, bytes: &mut [u8], out: &mut impl Write) -> io::Result<usize> {
        const IAC: u8 = 255;
        let mut n = 0;
        let mut replies = Vec::new();
        for i in 0..bytes.len() {
            let b = bytes[i];
            match self.state {
                0 if b != IAC => {
                    bytes[n] = b;
                    n += 1
                }
                0 => self.state = IAC,
                IAC => match b {
                    IAC => {
                        bytes[n] = IAC;
                        n += 1;
                        self.state = 0
                    }
                    250 => {
                        self.state = 250;
                        self.option = None;
                        self.send_type = false
                    }
                    251..=254 => self.state = b,
                    _ => self.state = 0,
                },
                250 => {
                    if b == IAC {
                        self.state = 240
                    } else if self.option.is_none() {
                        self.option = Some(b)
                    } else {
                        self.send_type = b == 1
                    }
                }
                240 => {
                    if b == 240 {
                        if self.local_type && self.option == Some(24) && self.send_type {
                            replies.extend_from_slice(b"\xff\xfa\x18\x00VT100\xff\xf0")
                        }
                        self.state = 0;
                    } else {
                        self.state = 250
                    }
                }
                cmd => {
                    let remote = cmd == 251 || cmd == 252;
                    let enable = cmd == 251 || cmd == 253;
                    let supported = match (remote, b) {
                        (true, 1) => Some(&mut self.remote_echo),
                        (true, 3) => Some(&mut self.remote_sga),
                        (false, 3) => Some(&mut self.local_sga),
                        (false, 24) => Some(&mut self.local_type),
                        _ => None,
                    };
                    let yes = if remote { 253 } else { 251 };
                    if let Some(flag) = supported {
                        if *flag != enable {
                            *flag = enable;
                            replies.extend([IAC, if enable { yes } else { yes + 1 }, b]);
                        }
                    } else if enable {
                        replies.extend([IAC, yes + 1, b])
                    }
                    self.state = 0;
                }
            }
        }
        if !replies.is_empty() {
            out.write_all(&replies)?
        }
        Ok(n)
    }
}
