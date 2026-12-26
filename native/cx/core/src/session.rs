//! 同步直连的一次请求只允许一个所有者。按实际写入量推进，在每次短写后接收已就绪的数据。
//! 等待从本次请求开始计时，失败不重发。返回原始字节，不受 GUI 是否选择 HEX 显示影响。
use crate::{
    serial::driver::Device,
    wire::{MAX_PACKET, MAX_REPLY},
};
use std::{
    io::{self, Read},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub trait Link: Read {
    fn send_part(&mut self, data: &[u8]) -> io::Result<usize>;
    fn pending(&self) -> io::Result<u32>;
    // 请求前仅调用一次。桌面端在此更换 RX 队列，短写后的检查不能再次清空队列。
    fn begin_request(&mut self) -> io::Result<u32> {
        self.pending()
    }
    // 远端所有者可能已经写入，但在返回字节计数前结束。
    fn uncertain(&self) -> bool {
        false
    }
}
impl<T: Link + ?Sized> Link for Box<T> {
    fn send_part(&mut self, data: &[u8]) -> io::Result<usize> {
        (**self).send_part(data)
    }
    fn pending(&self) -> io::Result<u32> {
        (**self).pending()
    }
    fn begin_request(&mut self) -> io::Result<u32> {
        (**self).begin_request()
    }
    fn uncertain(&self) -> bool {
        (**self).uncertain()
    }
}
impl Link for Device {
    fn send_part(&mut self, data: &[u8]) -> io::Result<usize> {
        self.send(data)
    }
    fn pending(&self) -> io::Result<u32> {
        self.available()
    }
}
pub struct Reply {
    pub sent: usize,
    pub data: Vec<u8>,
    pub reason: &'static str,
    pub status: u8,
}
pub fn exchange(
    port: &mut impl Link,
    bytes: &[u8],
    until: Option<&[u8]>,
    timeout: Duration,
    no_wait: bool,
    stop: &AtomicBool,
) -> io::Result<Reply> {
    if no_wait && until.is_some() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "等待条件冲突"));
    }
    transact(
        port,
        bytes,
        timeout,
        stop,
        if no_wait {
            Wait::Written
        } else if let Some(marker) = until {
            Wait::Bytes(marker)
        } else {
            Wait::Idle
        },
    )
}
pub enum Wait<'a> {
    Idle,
    Written,
    Bytes(&'a [u8]),
    Lines(&'a mut dyn FnMut(&[u8]) -> Option<bool>),
}
pub fn transact(
    port: &mut impl Link,
    bytes: &[u8],
    timeout: Duration,
    stop: &AtomicBool,
    wait: Wait<'_>,
) -> io::Result<Reply> {
    if !(1..=MAX_PACKET).contains(&bytes.len())
        || matches!(&wait,Wait::Bytes(s) if s.is_empty() || s.len()>1024)
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "发送参数无效"));
    }
    transfer(port, bytes, timeout, stop, wait)
}
pub fn listen(
    port: &mut impl Link,
    timeout: Duration,
    stop: &AtomicBool,
    wait: Wait<'_>,
) -> io::Result<Reply> {
    transfer(port, &[], timeout, stop, wait)
}
fn transfer(
    port: &mut impl Link,
    bytes: &[u8],
    timeout: Duration,
    stop: &AtomicBool,
    mut wait: Wait<'_>,
) -> io::Result<Reply> {
    let mut buffer = [0; 4096];
    let mut pending = port.begin_request()? as usize;
    // 只排除本次发送之前已经排队的字节，不能在写后 flush 丢掉立即回包。
    while pending != 0 {
        let cap = pending.min(buffer.len());
        let n = port.read(&mut buffer[..cap])?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "设备已断开"));
        }
        pending -= n;
    }
    let start = Instant::now();
    let mut sent = 0;
    let mut data = Vec::new();
    let mut last = start;
    let mut matched = false;
    let (status, reason) = loop {
        if stop.load(Ordering::Relaxed) {
            break (130, "cancelled");
        }
        if sent < bytes.len() {
            let Ok(n) = port.send_part(&bytes[sent..]) else {
                break (1, "write_error");
            };
            if n == 0 {
                break (1, "write_error");
            }
            sent += n;
            if sent < bytes.len() {
                match port.pending() {
                    Ok(0) => continue,
                    Err(_) => break (1, "disconnected"),
                    _ => {}
                }
            }
        }
        if sent == bytes.len() {
            if matches!(wait, Wait::Written) {
                break (0, "written");
            }
            if matched {
                break (0, "matched");
            }
            if matches!(wait, Wait::Idle)
                && !data.is_empty()
                && last.elapsed() >= Duration::from_millis(200)
            {
                break (0, "idle");
            }
            if start.elapsed() >= timeout {
                break if matches!(wait, Wait::Idle) && !data.is_empty() {
                    (0, "deadline")
                } else {
                    (5, "timeout")
                };
            }
        }
        match port.read(&mut buffer) {
            Ok(0) => break (1, "disconnected"),
            Ok(n) => {
                let old = data.len();
                data.extend_from_slice(&buffer[..n.min(MAX_REPLY - old)]);
                last = Instant::now();
                if old + n > MAX_REPLY {
                    break (6, "overflow");
                }
                if !matched {
                    match &mut wait {
                        Wait::Bytes(marker) => {
                            matched = data[old.saturating_sub(marker.len() - 1)..]
                                .windows(marker.len())
                                .any(|v| v == *marker)
                        }
                        Wait::Lines(check) => match check(&data[old..]) {
                            Some(false) => break (7, "failure_matched"),
                            Some(true) => matched = true,
                            None => {}
                        },
                        _ => {}
                    }
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                ) => {}
            Err(_) => break (1, "disconnected"),
        }
    };
    Ok(Reply {
        sent,
        data,
        reason,
        status,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Fake {
        rx: std::collections::VecDeque<Vec<u8>>,
        tx: Vec<u8>,
    }
    impl Read for Fake {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            let data = self.rx.pop_front().unwrap_or_default();
            b[..data.len()].copy_from_slice(&data);
            Ok(data.len())
        }
    }
    impl Link for Fake {
        fn send_part(&mut self, b: &[u8]) -> io::Result<usize> {
            self.tx.push(b[0]);
            self.rx.push_back(vec![b[0]]);
            Ok(1)
        }
        fn pending(&self) -> io::Result<u32> {
            Ok(self.rx.front().map_or(0, |s| s.len() as u32))
        }
    }
    #[test]
    fn ignores_old_and_matches_across_immediate_reads() {
        let mut f = Fake::default();
        f.rx.push_back(b"old OK".to_vec());
        let r = exchange(
            &mut f,
            b"OK!",
            Some(b"OK"),
            Duration::from_secs(1),
            false,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(r.status, 0);
        assert_eq!(r.data, b"OK");
        assert_eq!(f.tx, b"OK!");
    }
    #[test]
    fn cancellation_and_write_bound() {
        let mut f = Fake::default();
        let stop = AtomicBool::new(true);
        assert_eq!(
            exchange(&mut f, b"x", None, Duration::ZERO, true, &stop)
                .unwrap()
                .status,
            130
        );
        assert!(exchange(
            &mut f,
            &vec![0; MAX_PACKET + 1],
            None,
            Duration::ZERO,
            true,
            &stop
        )
        .is_err());
        assert!(f.tx.is_empty());
    }

    #[test]
    fn partial_write_and_reply_limits() {
        struct Script {
            sent: usize,
            remaining: usize,
        }
        impl Read for Script {
            fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
                let n = self.remaining.min(out.len());
                out[..n].fill(65);
                self.remaining -= n;
                Ok(n)
            }
        }
        impl Link for Script {
            fn pending(&self) -> io::Result<u32> {
                Ok(0)
            }
            fn send_part(&mut self, _: &[u8]) -> io::Result<usize> {
                if self.sent != 0 {
                    return Err(io::ErrorKind::BrokenPipe.into());
                }
                self.sent += 1;
                Ok(1)
            }
        }
        let stop = AtomicBool::new(false);
        let mut port = Script {
            sent: 0,
            remaining: 0,
        };
        let result = exchange(&mut port, b"AB", None, Duration::from_secs(1), true, &stop).unwrap();
        assert_eq!((port.sent, result.sent, result.status), (1, 1, 1));
        for extra in [0, 1] {
            let mut port = Script {
                sent: 0,
                remaining: MAX_REPLY + extra,
            };
            let r = exchange(
                &mut port,
                b"A",
                Some(b"X"),
                Duration::from_secs(1),
                false,
                &stop,
            )
            .unwrap();
            assert_eq!(r.data.len(), MAX_REPLY);
            assert_eq!(r.status, if extra == 0 { 1 } else { 6 });
        }
    }
}
