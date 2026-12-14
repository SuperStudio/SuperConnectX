//! 网络发送复用串口封包与判定。只在所有参数和离线预演通过后才解析 DNS。
use crate::{args::PortArgs, device::Target, invalid};
use anyhow::{Context, Result};
use scx_core::{session::Link, telnet::Telnet, WAIT};
use std::{
    io::{self, Read, Write},
    net::{TcpStream, ToSocketAddrs, UdpSocket},
    time::Duration,
};

pub fn ssh(destination: &str, port: u16, batch: bool) -> Result<u8> {
    if destination.starts_with('-')
        || destination.is_empty()
        || !destination
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"@.:-_[]".contains(&c))
    {
        return Err(invalid("SSH 目标应为主机名或 用户@主机"));
    }
    let mut cmd = std::process::Command::new("ssh");
    if batch {
        cmd.arg("-oBatchMode=yes");
    }
    let status = cmd
        .arg("-p")
        .arg(port.to_string())
        .arg(destination)
        .status()
        .context("无法启动系统 OpenSSH")?;
    Ok(status.code().and_then(|n| n.try_into().ok()).unwrap_or(1))
}
fn endpoint(text: &str) -> Result<(&str, &str, u16)> {
    let (scheme, addr) = text.split_once("://").context("缺少协议")?;
    let (host, number) = addr
        .rsplit_once(':')
        .ok_or_else(|| invalid("需要主机和端口"))?;
    let host = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if !matches!(scheme, "tcp" | "udp" | "telnet")
        || host.is_empty()
        || host.contains(['@', '/', '?', '#'])
        || host.chars().any(char::is_whitespace)
        || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
    {
        return Err(invalid("请使用 tcp://、udp:// 或 telnet://主机:端口"));
    }
    let port = number
        .parse::<u16>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("端口范围 1 至 65535"))?;
    Ok((scheme, host, port))
}
pub fn target(a: &PortArgs) -> Result<Target> {
    endpoint(&a.target)?;
    if a.baud.is_some()
        || a.data_bits.is_some()
        || a.stop_bits.is_some()
        || a.flow.is_some()
        || a.dtr.is_some()
        || a.rts.is_some()
        || a.parity.is_some()
    {
        return Err(invalid("网络目标不接受串口参数"));
    }
    let mut t = Target {
        dir: Default::default(),
        port: scx_core::ports::Port {
            path: a.target.clone(),
            ..Default::default()
        },
        prefs: Default::default(),
        source: "network",
    };
    if let Some(e) = &a.encoding {
        t.prefs.params.encoding = e.clone();
    }
    if let Some(e) = &a.eol {
        t.prefs.auto_newline = e != "none";
        if e != "none" {
            t.prefs.line_ending = e.to_ascii_uppercase();
        }
    }
    t.prefs.params.read_timeout = a.open_timeout.unwrap_or(0);
    t.prefs.params.write_timeout = a.write_timeout.unwrap_or(0);
    if !t.prefs.valid() {
        return Err(invalid("网络编码或超时无效"));
    }
    Ok(t)
}

pub enum Network {
    Stream(TcpStream, Option<Telnet>),
    Datagram(UdpSocket, Vec<u8>, usize),
}
impl Network {
    pub fn connect(t: &Target) -> Result<Self> {
        let (scheme, host, port) = endpoint(&t.port.path)?;
        let mut addresses = (host, port).to_socket_addrs()?;
        let ms = |v: u32| Duration::from_millis(if v == 0 { 5000 } else { v.into() });
        let write = Some(ms(t.prefs.params.write_timeout));
        if scheme == "udp" {
            let addr = addresses.next().context("地址无法解析")?;
            let s = UdpSocket::bind(if addr.is_ipv4() {
                "0.0.0.0:0"
            } else {
                "[::]:0"
            })?;
            s.connect(addr)?;
            s.set_read_timeout(Some(WAIT))?;
            s.set_write_timeout(write)?;
            Ok(Self::Datagram(s, Vec::new(), 0))
        } else {
            let mut last = io::Error::other("地址无法解析");
            for addr in addresses {
                match TcpStream::connect_timeout(&addr, ms(t.prefs.params.read_timeout)) {
                    Ok(s) => {
                        s.set_read_timeout(Some(WAIT))?;
                        s.set_write_timeout(write)?;
                        return Ok(Self::Stream(s, (scheme == "telnet").then(Telnet::default)));
                    }
                    Err(e) => last = e,
                }
            }
            Err(last.into())
        }
    }
}
impl Link for Network {
    fn pending(&self) -> io::Result<u32> {
        // 上一步可能在数据报中途命中。剩余部分不能作为下一步的新应答。
        match self {
            Self::Datagram(_, data, offset) => Ok((data.len() - offset) as u32),
            Self::Stream(..) => Ok(0),
        }
    }
    fn send_part(&mut self, bytes: &[u8]) -> io::Result<usize> {
        match self {
            Self::Stream(s, None) => s.write(bytes),
            Self::Stream(s, Some(_)) => {
                let mut data = Vec::new();
                for &b in bytes {
                    data.push(b);
                    if b == 255 {
                        data.push(b)
                    }
                }
                s.write_all(&data)?;
                Ok(bytes.len())
            }
            Self::Datagram(s, _, _) => {
                if s.send(bytes)? != bytes.len() {
                    return Err(io::ErrorKind::WriteZero.into());
                }
                Ok(bytes.len())
            }
        }
    }
}
impl Read for Network {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Stream(s, None) => s.read(buf),
            Self::Stream(s, Some(t)) => {
                let n = s.read(buf)?;
                if n == 0 {
                    return Ok(0);
                }
                match t.decode(&mut buf[..n], s)? {
                    0 => Err(io::ErrorKind::WouldBlock.into()),
                    n => Ok(n),
                }
            }
            Self::Datagram(s, data, offset) => {
                // 先读完整数据报，再分片交给应答匹配器，避免 4096 字节处被截断。
                if *offset == data.len() {
                    data.resize(65536, 0);
                    let result = s.recv(data);
                    data.truncate(result.as_ref().copied().unwrap_or(0));
                    *offset = 0;
                    if result? == 0 {
                        return Err(io::ErrorKind::WouldBlock.into());
                    }
                }
                let n = buf.len().min(data.len() - *offset);
                buf[..n].copy_from_slice(&data[*offset..*offset + n]);
                *offset += n;
                Ok(n)
            }
        }
    }
}
