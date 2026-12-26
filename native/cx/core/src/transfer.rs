//! 二进制链路。只转发对端 RX，所有写入都按确认字节数推进。
use crate::{err, session::Link, wire};
use serde_json::{json, Value};
use std::{
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;

fn transient(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    )
}
pub fn read(link: &mut impl Link, buf: &mut [u8]) -> Result<usize> {
    match link.read(buf) {
        Ok(0) => Err("连接已断开".into()),
        Ok(n) => Ok(n),
        Err(e) if transient(&e) => Ok(0),
        Err(e) => Err(err(e)),
    }
}
pub fn send(link: &mut impl Link, mut buf: &[u8], stop: &AtomicBool) -> Result<()> {
    while !buf.is_empty() {
        if stop.load(Ordering::Relaxed) {
            return Err("已停止".into());
        }
        let n = link.send_part(buf).map_err(err)?;
        if n == 0 {
            return Err("写入失败".into());
        }
        buf = &buf[n..];
    }
    Ok(())
}
pub fn bridge(
    a: &mut impl Link,
    b: &mut impl Link,
    stop: &AtomicBool,
    duration: Option<Duration>,
) -> Result<Value> {
    let mut buf = [0; 65536];
    let mut counts = [0u64; 2];
    let start = Instant::now();
    let active = || !stop.load(Ordering::Relaxed) && duration.is_none_or(|d| start.elapsed() < d);
    'pump: while active() {
        // 两端的读超时均为短轮询，逐次切换方向。保留每个 UDP 数据报，TCP/串口以本次读取为界。
        for (direction, count) in counts.iter_mut().enumerate() {
            let result = if direction == 0 {
                a.read(&mut buf)
            } else {
                b.read(&mut buf)
            };
            let n = match result {
                Ok(0) => break 'pump,
                Ok(n) => n,
                Err(e) if transient(&e) => continue,
                Err(e) => return Err(err(e)),
            };
            if !active() {
                break 'pump;
            }
            if direction == 0 {
                send(b, &buf[..n], stop)?
            } else {
                send(a, &buf[..n], stop)?
            }
            *count += n as u64;
        }
    }
    Ok(json!({"forward":counts[0],"reverse":counts[1]}))
}

fn control(link: &mut impl Link, stop: &AtomicBool) -> Result<u8> {
    let start = Instant::now();
    let mut byte = [0];
    while start.elapsed() < Duration::from_secs(10) {
        if stop.load(Ordering::Relaxed) {
            return Err("已停止".into());
        }
        if read(link, &mut byte)? == 0 {
            continue;
        }
        match byte[0] {
            24 => return Err("接收端取消传输".into()),
            6 | 21 | 67 => return Ok(byte[0]),
            _ => {}
        }
    }
    Err("等待接收端超时".into())
}
fn block(number: u8, bytes: &[u8], pad: u8) -> Result<Vec<u8>> {
    let mut data = vec![1, number, !number];
    data.extend_from_slice(bytes);
    data.resize(131, pad);
    data.extend(wire::checksum("CRC-16/XMODEM", &data[3..])?);
    Ok(data)
}
fn acknowledged(link: &mut impl Link, bytes: &[u8], stop: &AtomicBool) -> Result<()> {
    for _ in 0..=5 {
        send(link, bytes, stop)?;
        match control(link, stop)? {
            6 => return Ok(()),
            21 => continue,
            _ => return Err("接收端未确认当前块".into()),
        }
    }
    Err("连续 NAK，停止传输".into())
}
pub fn validate_modem_file(name: &str, size: usize) -> Result<()> {
    if !(1..=16 * 1024 * 1024).contains(&size)
        || name.is_empty()
        || name.len() > 100
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || matches!(name, "." | "..")
    {
        return Err("文件名无效，文件大小范围 1 B–16 MiB".into());
    }
    Ok(())
}

pub fn modem(
    link: &mut impl Link,
    name: &str,
    file: &[u8],
    y: bool,
    stop: &AtomicBool,
) -> Result<Value> {
    validate_modem_file(name, file.len())?;
    let ready = |link: &mut _| {
        if control(link, stop)? == 67 {
            Ok(())
        } else {
            Err("接收端需支持 CRC 模式".to_string())
        }
    };
    // C → Y 文件头 / ACK / C → 数据块 / ACK → EOT / 可选 NAK 重发 → Y 空头结束。
    // 确认丢失时禁止推进块号；只在收到明确的 NAK 后重发，CAN 立即退出。
    ready(link)?;
    if y {
        let header = format!("{name}\0{}\0", file.len());
        acknowledged(link, &block(0, header.as_bytes(), 0)?, stop)?;
        ready(link)?;
    }
    for (i, part) in file.chunks(128).enumerate() {
        acknowledged(link, &block((i + 1) as u8, part, 0x1a)?, stop)?;
    }
    acknowledged(link, &[4], stop)?;
    if y {
        ready(link)?;
        acknowledged(link, &block(0, &[], 0)?, stop)?;
    }
    Ok(json!({"bytes":file.len(),"blocks":file.len().div_ceil(128)}))
}

pub struct Scope {
    fields: Vec<String>,
    pattern: regex::Regex,
}
impl Scope {
    pub fn new(fields: &[String]) -> Result<Self> {
        if !(1..=8).contains(&fields.len())
            || fields
                .iter()
                .enumerate()
                .any(|(i, f)| f.trim().is_empty() || f.len() > 64 || fields[..i].contains(f))
        {
            return Err("请选择 1–8 个不同的字段，每个最多 64 字节".into());
        }
        Ok(Self {
            fields: fields.to_vec(),
            pattern: regex::Regex::new(
                r"([\w.-]+)\s*[:=：]\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)",
            )
            .map_err(err)?,
        })
    }
    pub fn sample(&self, line: &str) -> Value {
        let object = line
            .trim_start()
            .starts_with('{')
            .then(|| serde_json::from_str::<Value>(line).ok())
            .flatten();
        let mut pt = json!({});
        for f in &self.fields {
            let v = object.as_ref().and_then(|o| o[f].as_f64()).or_else(|| {
                let i = f.parse::<usize>().ok()?.checked_sub(1)?;
                line.split(',').nth(i)?.trim().parse::<f64>().ok()
            });
            if let Some(x) = v.filter(|x| x.is_finite()) {
                pt[f] = json!(x)
            }
        }
        for m in self.pattern.captures_iter(line) {
            if self.fields.iter().any(|f| f == &m[1]) {
                if let Some(n) = m[2].parse::<f64>().ok().filter(|n| n.is_finite()) {
                    pt[&m[1]] = json!(n)
                }
            }
        }
        pt
    }
    pub fn points(&mut self, body: &str) -> Result<Value> {
        if body.len() > 8 * 1024 * 1024 || body.lines().count() > 100000 {
            return Err("波形数据超过 8 MiB 或 10 万行".into());
        }
        Ok(Value::Array(
            body.lines()
                .map(|l| self.sample(l))
                .filter(|r| r.as_object().is_some_and(|m| !m.is_empty()))
                .collect(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Fake {
        input: std::collections::VecDeque<u8>,
        out: Vec<u8>,
    }
    impl io::Read for Fake {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if let Some(b) = self.input.pop_front() {
                buf[0] = b;
                Ok(1)
            } else {
                Ok(0)
            }
        }
    }
    impl Link for Fake {
        fn send_part(&mut self, data: &[u8]) -> io::Result<usize> {
            let n = data.len().min(5);
            self.out.extend(&data[..n]);
            Ok(n)
        }
        fn pending(&self) -> io::Result<u32> {
            Ok(0)
        }
    }
    #[test]
    fn ymodem_handshake_retries_nak_and_closes_batch() {
        let mut f = Fake {
            input: [67, 6, 67, 21, 6, 21, 6, 67, 6].into(),
            ..Default::default()
        };
        modem(&mut f, "fw.bin", b"abc", true, &AtomicBool::new(false)).unwrap();
        assert_eq!(&f.out[3..11], b"fw.bin\x003");
        assert_eq!(&f.out[133..266], &f.out[266..399]);
        assert_eq!(&f.out[399..404], &[4, 4, 1, 0, 255]);
        assert_eq!(f.out.len(), 534);
        let mut x = Fake {
            input: [67, 6, 6].into(),
            ..Default::default()
        };
        modem(&mut x, "x", b"abc", false, &AtomicBool::new(false)).unwrap();
        assert_eq!(&x.out[0..6], &[1, 1, 254, 97, 98, 99]);
        assert_eq!(x.out.last(), Some(&4));
        let mut abort = Fake {
            input: [24].into(),
            ..Default::default()
        };
        assert!(modem(&mut abort, "x", b"abc", true, &AtomicBool::new(false)).is_err());
        assert!(abort.out.is_empty());
    }
    #[test]
    fn bridge_duplex_no_echo_and_no_writes_after_stop() {
        let mut a = Fake {
            input: [0, 255].into(),
            ..Default::default()
        };
        let mut b = Fake {
            input: [3, 4].into(),
            ..Default::default()
        };
        let stats = bridge(&mut a, &mut b, &AtomicBool::new(false), None).unwrap();
        assert_eq!(stats["forward"], 2);
        assert_eq!(a.out, vec![3, 4]);
        assert_eq!(b.out, vec![0, 255]);
        assert!(send(&mut b, &[1], &AtomicBool::new(true)).is_err());
        assert_eq!(b.out.len(), 2);
    }
    #[test]
    fn waveform_named_csv_json_with_missing_values() {
        let mut w = Scope::new(&["temp".into(), "v".into(), "3".into()]).unwrap();
        let pts = w
            .points("attempt=8 temp=-1.5 v=1e-2\n{\"temp\":8}\n1,2,3\n")
            .unwrap();
        assert_eq!(pts, json!([{"temp":-1.5,"v":0.01},{"temp":8.0},{"3":3.0}]));
        assert!(Scope::new(&["foo".into(), "foo".into()]).is_err());
    }
}
