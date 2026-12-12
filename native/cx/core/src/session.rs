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
    if !(1..=MAX_PACKET).contains(&bytes.len())
        || until.is_some_and(|s| s.is_empty() || s.len() > 1024)
        || (no_wait && until.is_some())
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "发送参数无效"));
    }
    let mut buffer = [0; 4096];
    let mut pending = port.pending()? as usize;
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
            let n = port.send_part(&bytes[sent..])?;
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::WriteZero, "串口写入中断"));
            }
            sent += n;
            if sent < bytes.len() && port.pending()? == 0 {
                continue;
            }
        }
        if sent == bytes.len() {
            if no_wait {
                break (0, "written");
            }
            if matched {
                break (0, "matched");
            }
            if until.is_none() && !data.is_empty() && last.elapsed() >= Duration::from_millis(200) {
                break (0, "idle");
            }
            if start.elapsed() >= timeout {
                break if until.is_none() && !data.is_empty() {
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
                if let Some(marker) = until {
                    matched |= data[old.saturating_sub(marker.len() - 1)..]
                        .windows(marker.len())
                        .any(|v| v == marker);
                }
                if old + n > MAX_REPLY {
                    break (6, "overflow");
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                ) => {}
            Err(e) => return Err(e),
        }
    };
    Ok(Reply {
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
}
