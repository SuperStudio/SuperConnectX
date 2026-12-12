//! 按连接持有传输状态。串口分片、TCP 字节流和 UDP 数据报不能共用写入边界。
use crate::{err, is_smoke};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Read, Write},
    net::{TcpStream, ToSocketAddrs, UdpSocket},
    time::Duration,
};

pub use scx_core::WAIT;

#[derive(Deserialize, Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Endpoint {
    Loop,
    Ssh {
        host: String,
        port: u16,
        user: String,
        pin: String,
        #[serde(default, skip_serializing)]
        password: String,
        #[serde(default, rename = "useKey")]
        use_key: bool,
    },
    Serial {
        name: String,
        baud: u32,
        #[serde(flatten)]
        params: crate::serial::Params,
    },
    Tcp {
        host: String,
        port: u16,
    },
    Udp {
        host: String,
        port: u16,
    },
    Telnet {
        host: String,
        port: u16,
        #[serde(default = "default_encoding")]
        encoding: String,
    },
}

fn default_encoding() -> String {
    "utf8".into()
}

pub enum Transport {
    Serial(Box<crate::serial::driver::Device>),
    Ssh(Box<crate::ssh::Shell>),
    Tcp(TcpStream),
    Udp(UdpSocket),
    Telnet(TcpStream, Telnet),
}

impl Endpoint {
    pub fn open(
        self,
        select_key: impl FnOnce(&str) -> Result<crate::ssh::Auth, String>,
        size: (u32, u32),
    ) -> Result<Option<Transport>, String> {
        let mut ssh = None;
        let (host, port, kind) = match self {
            Self::Ssh {
                host,
                port,
                user,
                pin,
                password,
                use_key,
            } => {
                ssh = Some((user, pin, password, use_key));
                (host, port, "SSH")
            }
            Self::Loop => return Ok(None),
            Self::Serial { .. } => return Err("串口需要先解析设备身份".into()),
            Self::Tcp { host, port } => (host, port, "TCP"),
            Self::Udp { host, port } => (host, port, "UDP"),
            Self::Telnet { host, port, .. } => (host, port, "TELNET"),
        };
        let host = host.trim();
        if host.is_empty() || host.len() > 255 || port == 0 {
            return Err("地址或端口无效".into());
        }
        // 自动化模式只允许父进程为当前协议创建的本机端口。
        if is_smoke()
            && (host != "127.0.0.1"
                || std::env::var(format!("SCX_LAB_{kind}")).ok().as_deref()
                    != Some(&port.to_string()))
        {
            return Err("测试模式禁止外部连接".into());
        }
        if let Some((user, pin, password, use_key)) = ssh {
            let auth = if use_key {
                select_key(&password)?
            } else {
                crate::ssh::Auth::Password(password)
            };
            return crate::ssh::Shell::connect(host, port, user, auth, pin, size)
                .map(|s| Some(Transport::Ssh(Box::new(s))));
        }
        if kind == "UDP" {
            let target = (host, port)
                .to_socket_addrs()
                .map_err(err)?
                .next()
                .ok_or("无法解析目标")?;
            let sock = UdpSocket::bind(if target.is_ipv4() {
                "0.0.0.0:0"
            } else {
                "[::]:0"
            })
            .map_err(err)?;
            // macOS 默认 UDP 发送缓冲可能小于单次输入上限。仅调整当前套接字。
            #[cfg(target_os = "macos")]
            socket2::SockRef::from(&sock)
                .set_send_buffer_size(65536)
                .map_err(err)?;
            sock.connect(target).map_err(err)?;
            sock.set_read_timeout(Some(WAIT)).map_err(err)?;
            sock.set_write_timeout(Some(Duration::from_secs(2)))
                .map_err(err)?;
            return Ok(Some(Transport::Udp(sock)));
        }
        let mut last = String::from("无法解析目标");
        for addr in (host, port).to_socket_addrs().map_err(err)?.take(4) {
            match TcpStream::connect_timeout(&addr, Duration::from_secs(3)) {
                Ok(stream) => {
                    stream.set_nodelay(true).map_err(err)?;
                    stream.set_read_timeout(Some(WAIT)).map_err(err)?;
                    stream
                        .set_write_timeout(Some(Duration::from_secs(2)))
                        .map_err(err)?;
                    return Ok(Some(if kind == "TCP" {
                        Transport::Tcp(stream)
                    } else {
                        Transport::Telnet(stream, Telnet::default())
                    }));
                }
                Err(e) => last = e.to_string(),
            }
        }
        Err(last)
    }
}

impl Transport {
    pub fn send(&mut self, bytes: &[u8]) -> io::Result<usize> {
        match self {
            Self::Ssh(s) => s.send(bytes),
            Self::Serial(p) => p.send(bytes),
            Self::Tcp(s) => s.write(bytes),
            Self::Udp(s) => {
                // 每次点击对应一个数据报，禁止沿用串口的 512 字节切分。
                if s.send(bytes)? != bytes.len() {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "数据报发送不完整"));
                }
                Ok(bytes.len())
            }
            Self::Telnet(s, _) => {
                if bytes.contains(&255) {
                    let mut escaped = Vec::with_capacity(bytes.len());
                    for &b in bytes {
                        escaped.push(b);
                        if b == 255 {
                            escaped.push(b)
                        }
                    }
                    s.write_all(&escaped)?;
                } else {
                    s.write_all(bytes)?
                }
                Ok(bytes.len())
            }
        }
    }
    pub fn receive(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = match self {
            Self::Ssh(s) => return s.receive(buf),
            Self::Udp(s) => return s.recv(buf), // 零长度数据报不表示断开。
            Self::Serial(p) => p.receive(buf)?,
            Self::Tcp(s) | Self::Telnet(s, _) => s.read(buf)?,
        };
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "连接已断开"));
        }
        if let Self::Telnet(s, decoder) = self {
            return decoder.decode(&mut buf[..n], s);
        }
        Ok(n)
    }
}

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
    fn decode(&mut self, bytes: &mut [u8], out: &mut impl Write) -> io::Result<usize> {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragmented_negotiation() {
        let mut vt = Telnet::default();
        let mut out = vec![];
        let mut text = vec![];
        for mut b in
            *b"a\xff\xfb\x01\xff\xfb\x01\xff\xfd\x18\xff\xfa\x18\x01\xff\xf0\xff\xfb\x63\xff\xffb"
        {
            if vt.decode(std::slice::from_mut(&mut b), &mut out).unwrap() == 1 {
                text.push(b)
            }
        }
        assert_eq!(text, b"a\xffb");
        assert_eq!(
            out,
            b"\xff\xfd\x01\xff\xfb\x18\xff\xfa\x18\x00VT100\xff\xf0\xff\xfec"
        );
    }
    #[test]
    fn datagrams_preserve_boundaries() {
        let peer = UdpSocket::bind("127.0.0.1:0").unwrap();
        #[cfg(target_os = "macos")]
        socket2::SockRef::from(&peer)
            .set_send_buffer_size(65536)
            .unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut client = Endpoint::Udp {
            host: "127.0.0.1".into(),
            port: peer.local_addr().unwrap().port(),
        }
        .open(|_| panic!("UDP 不应请求私钥"), (80, 24))
        .unwrap()
        .unwrap();
        let mut buf = [0; 65536];
        client.send(&[42; 16000]).unwrap();
        let (size, addr) = peer.recv_from(&mut buf).unwrap();
        assert_eq!(size, 16000);
        peer.send_to(&[77; 32000], addr).unwrap();
        assert_eq!(client.receive(&mut buf).unwrap(), 32000);
    }
}
