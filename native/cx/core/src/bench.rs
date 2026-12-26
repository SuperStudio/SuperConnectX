//! 本机文本模拟设备与双向抓包格式。桌面和 cx 使用相同的规则、校验和录制时钟。
use crate::{lab::Step, wire};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub request: String,
    pub reply: Option<String>,
    pub reply_hex: Option<String>,
    #[serde(default)]
    pub delay_ms: u64,
    #[serde(default)]
    pub disconnect: bool,
    #[serde(default)]
    pub silent: bool,
    pub every: Option<u32>,
}
struct Response {
    request: String,
    bytes: Vec<u8>,
    delay: Duration,
    disconnect: bool,
    every: u32,
}
fn compile(rules: Vec<Rule>) -> Result<Vec<Response>, String> {
    if !(1..=128).contains(&rules.len()) {
        return Err("模拟设备需要 1–128 条规则".into());
    }
    rules
        .into_iter()
        .map(|r| {
            if r.request.is_empty()
                || r.request.len() > 16384
                || r.request.contains(['\r', '\n'])
                || r.delay_ms > 60000
                || r.every == Some(0)
            {
                return Err("模拟请求、延迟或触发次数无效".into());
            }
            let bytes = match (r.reply, r.reply_hex, r.silent, r.disconnect) {
                (Some(s), None, false, false) if s.len() <= 16384 => {
                    format!("{s}\r\n").into_bytes()
                }
                (None, Some(hex), false, false) => wire::parse_hex(&hex)?,
                (None, None, true, false) | (None, None, false, true) => vec![],
                _ => return Err("每条规则须指定 reply、replyHex、silent 或 disconnect 之一".into()),
            };
            Ok(Response {
                request: r.request,
                bytes,
                delay: Duration::from_millis(r.delay_ms),
                disconnect: r.disconnect,
                every: r.every.unwrap_or(1),
            })
        })
        .collect()
}
pub struct Simulator {
    pub port: u16,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}
impl Simulator {
    pub fn start(rules: Vec<Rule>, port: u16) -> Result<Self, String> {
        let rules = Arc::new(compile(rules)?);
        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let worker = thread::Builder::new()
            .name("scx-mock".into())
            .spawn(move || {
                let mut clients: Vec<JoinHandle<()>> = vec![];
                while !flag.load(Ordering::Relaxed) {
                    clients.retain(|handle| !handle.is_finished());
                    match listener.accept() {
                        Ok((socket, _)) if clients.len() < 16 => {
                            let rules = rules.clone();
                            let flag = flag.clone();
                            clients.push(thread::spawn(move || {
                                let _ = serve(socket, &rules, &flag);
                            }));
                        }
                        Ok(_) => {}
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10))
                        }
                        Err(_) => break,
                    }
                }
                flag.store(true, Ordering::Relaxed);
                for client in clients {
                    let _ = client.join();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            port,
            stop,
            worker: Some(worker),
        })
    }
}
impl Drop for Simulator {
    fn drop(&mut self) {
        // 先通知所有连接退出，再等待监听线程回收。规则中的长延迟也要能随时中断。
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
fn serve(mut socket: TcpStream, rules: &[Response], stop: &AtomicBool) -> io::Result<()> {
    socket.set_read_timeout(Some(Duration::from_millis(80)))?;
    socket.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut hits = vec![0u64; rules.len()];
    let mut line = vec![];
    let mut buf = [0; 4096];
    while !stop.load(Ordering::Relaxed) {
        let n = match socket.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        };
        for &b in &buf[..n] {
            if stop.load(Ordering::Relaxed) {
                return Ok(());
            }
            if !matches!(b, 10 | 13) {
                if line.len() == 16384 {
                    return Ok(());
                }
                line.push(b);
                continue;
            }
            if line.is_empty() {
                continue;
            }
            // 分包拼行 → 为所有匹配规则计次 → 按顺序取第一条满足周期的规则。
            let mut response = None;
            for (i, r) in rules.iter().enumerate() {
                if r.request.as_bytes() == line {
                    hits[i] += 1;
                    if hits[i].is_multiple_of(u64::from(r.every)) && response.is_none() {
                        response = Some(r);
                    }
                }
            }
            line.clear();
            if let Some(r) = response {
                let start = Instant::now();
                while start.elapsed() < r.delay {
                    if stop.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    thread::sleep(
                        r.delay
                            .saturating_sub(start.elapsed())
                            .min(Duration::from_millis(20)),
                    );
                }
                if r.disconnect {
                    return Ok(());
                }
                socket.write_all(&r.bytes)?;
            } else {
                socket.write_all(b"ERROR\r\n")?;
            }
        }
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Block {
    pub at_us: u64,
    pub tx: bool,
    pub bytes: usize,
    pub hex: String,
    pub masked: bool,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recording {
    pub version: u8,
    pub dropped: u64,
    pub frames: VecDeque<Block>,
}
pub struct Recorder {
    start: Instant,
    trace: Recording,
    bytes: usize,
}
impl Default for Recorder {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            trace: Recording {
                version: 1,
                dropped: 0,
                frames: VecDeque::new(),
            },
            bytes: 0,
        }
    }
}
impl Recorder {
    pub fn push(&mut self, tx: bool, data: &[u8], masked: bool) {
        if data.is_empty() {
            return;
        }
        if data.len() > 65536 {
            self.trace.dropped += 1;
            return;
        }
        while self.trace.frames.len() >= 8192 || self.bytes + data.len() > 4 * 1024 * 1024 {
            let old = self.trace.frames.pop_front().unwrap();
            self.bytes -= old.bytes;
            self.trace.dropped += 1;
        }
        self.bytes += data.len();
        self.trace.frames.push_back(Block {
            at_us: self.start.elapsed().as_micros() as u64,
            tx,
            bytes: data.len(),
            hex: if masked {
                String::new()
            } else {
                wire::hex(data)
            },
            masked,
        });
    }
    pub fn drain(&mut self) -> Recording {
        self.bytes = 0;
        std::mem::replace(
            &mut self.trace,
            Recording {
                version: 1,
                dropped: 0,
                frames: VecDeque::new(),
            },
        )
    }
}
impl Recording {
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 || self.frames.len() > 8192 {
            return Err("不支持的抓包版本或记录过多".into());
        }
        let mut last = 0;
        let mut size = 0;
        for frame in &self.frames {
            if frame.at_us < last
                || frame.bytes == 0
                || frame.bytes > 65536
                || (frame.masked && !frame.hex.is_empty())
            {
                return Err("抓包时间或字节数无效".into());
            }
            if !frame.masked {
                let raw = frame.hex.as_bytes();
                if raw.len() != frame.bytes * 3 - 1
                    || !raw.iter().enumerate().all(|(i, b)| {
                        if i % 3 == 2 {
                            *b == b' '
                        } else {
                            b.is_ascii_hexdigit()
                        }
                    })
                {
                    return Err("抓包 HEX 与字节数不符".into());
                }
            }
            last = frame.at_us;
            size += frame.bytes;
        }
        if size > 4 * 1024 * 1024 {
            return Err("抓包数据超过 4 MiB".into());
        }
        Ok(())
    }
    pub fn script(&self) -> Result<Vec<Step>, String> {
        self.validate()?;
        if self.dropped > 0 {
            return Err("抓包有缺失，不能生成脚本".into());
        }
        let mut steps: Vec<Step> = vec![];
        let mut last = 0;
        for frame in self.frames.iter().filter(|f| f.tx) {
            if frame.masked || frame.bytes > wire::MAX_PACKET {
                return Err("包含已遮蔽或超长的发送，不能生成脚本".into());
            }
            if let Some(previous) = steps.last_mut() {
                // 发送时刻差写入前一步 delayMs，保留原始行尾、校验和二进制数据。
                // 先以微秒检查上限，避免超出的部分被取整吞掉。
                let gap_us = frame.at_us - last;
                if gap_us > 600_000_000 {
                    return Err("相邻发送间隔超过 10 分钟".into());
                }
                previous.delay_ms = gap_us / 1000;
            }
            steps.push(Step {
                send: frame.hex.clone(),
                hex: true,
                eol: Some("none".into()),
                ..Default::default()
            });
            last = frame.at_us;
        }
        if !(1..=256).contains(&steps.len()) {
            return Err("录制需含 1–256 次发送".into());
        }
        Ok(steps)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn simulator_reassembles_lines_and_releases_listener() {
        let rules=serde_json::from_str(r#"[{"request":"AT","reply":"ERR","every":2},{"request":"AT","reply":"OK"},{"request":"RAW","replyHex":"00 FF"},{"request":"OFF","disconnect":true}]"#).unwrap();
        let server = Simulator::start(rules, 0).unwrap();
        let addr = ("127.0.0.1", server.port);
        let mut socket = TcpStream::connect(addr).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        socket.write_all(b"A").unwrap();
        socket.write_all(b"T\r\nAT\nRAW\nOFF\n").unwrap();
        let mut reply = vec![];
        socket.read_to_end(&mut reply).unwrap();
        assert_eq!(reply, b"OK\r\nERR\r\n\x00\xff");
        drop(server);
        assert!(TcpStream::connect(addr).is_err());
        assert!(Simulator::start(vec![], 0).is_err());
    }
    #[test]
    fn recording_rejects_invalid_blocks_and_checks_gap_before_rounding() {
        let mut recorder = Recorder::default();
        recorder.push(false, &[1], false);
        let mut trace = recorder.drain();
        assert!(trace.script().is_err());
        let base = &mut trace.frames[0];
        base.tx = true;
        base.at_us = 1;
        trace.frames.push_back(Block {
            at_us: 600_000_001,
            tx: true,
            bytes: 2,
            hex: "00 FF".into(),
            masked: false,
        });
        assert_eq!(trace.script().unwrap()[0].delay_ms, 600_000);
        trace.frames[1].at_us += 1;
        assert!(trace.script().is_err(), "超限一微秒也要拒绝");
        trace.frames[1].at_us = 0;
        assert!(trace.validate().is_err());
        trace.frames[1].at_us = 1;
        trace.frames[1].hex = "AB Z3".into();
        assert!(trace.validate().is_err());
        trace.frames[1].hex = "AB".into();
        assert!(trace.validate().is_err());
        trace.frames[1].hex = "AB FF".into();
        trace.frames[1].masked = true;
        assert!(trace.validate().is_err());
        trace.frames[1].masked = false;
        trace.version = 2;
        assert!(trace.validate().is_err());
    }
    #[test]
    fn capture_preserves_bytes_timing_and_refuses_missing_commands() {
        let mut recorder = Recorder::default();
        recorder.push(true, b"AT\r\n", false);
        recorder.push(false, b"OK", false);
        recorder.push(true, &[0, 255], false);
        let mut data = recorder.drain();
        data.frames[2].at_us = data.frames[0].at_us + 123000;
        data.frames[1].at_us = data.frames[0].at_us;
        let steps = data.script().unwrap();
        assert_eq!(steps[0].delay_ms, 123);
        assert_eq!(steps[1].send, "00 FF");
        data.dropped = 1;
        assert!(data.script().is_err());
        recorder.push(true, b"secret", true);
        let masked = recorder.drain();
        assert!(masked.frames[0].hex.is_empty() && masked.script().is_err());
        for _ in 0..8193 {
            recorder.push(false, b"a", false);
        }
        assert_eq!(recorder.drain().dropped, 1);
    }
}
