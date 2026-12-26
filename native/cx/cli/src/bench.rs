//! 本机模拟器、时长约束和抓包适配。只有 capture --script 会主动发出待录制的操作。
use crate::{args::PortArgs, device, events, invalid, network, output, script, signals, stopped};
use anyhow::Result;
use scx_core::{
    bench::{Recorder, Recording, Simulator},
    session::Link,
    storage,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
#[derive(Default)]
pub enum Mode {
    #[default]
    Normal,
    Capture(PathBuf),
    Stress(Stress),
}
pub struct Stress {
    pub duration: Duration,
    pub interval: Duration,
    pub report_every: Duration,
    pub keep_going: bool,
}
impl Stress {
    pub fn new(
        duration: Duration,
        interval: Duration,
        report_every: Duration,
        keep_going: bool,
    ) -> Result<Self> {
        if !(100..=604800000).contains(&duration.as_millis())
            || !(100..=600000).contains(&interval.as_millis())
            || report_every < Duration::from_secs(1)
        {
            return Err(invalid(
                "时长 100 ms 至 7 天，轮间隔 100–600000 ms，报告周期至少 1 秒",
            ));
        }
        Ok(Self {
            duration,
            interval,
            report_every,
            keep_going,
        })
    }
}
#[derive(Default)]
pub struct Metrics {
    total: u64,
    success: u64,
    timeout: u64,
    disconnected: u64,
    cancelled: u64,
    elapsed: u128,
    histogram: BTreeMap<u64, u64>,
}
impl Metrics {
    pub fn add(&mut self, status: u8, reason: &'static str, ms: u64) {
        if status == 130 {
            self.cancelled += 1;
            return;
        }
        self.total += 1;
        if status == 0 {
            self.success += 1;
        }
        self.timeout += u64::from(reason == "timeout");
        self.disconnected += u64::from(reason == "disconnected");
        self.elapsed += u128::from(ms);
        *self.histogram.entry(ms).or_default() += 1;
    }
    pub fn summary(&self) -> Value {
        let n = self.total.max(1) as f64;
        let rate = |v: u64| (v as f64 * 10000.0 / n).round() / 100.0;
        let mut rank = (self.total as u128 * 95).div_ceil(100);
        let p95 = self
            .histogram
            .iter()
            .find_map(|(&ms, &freq)| {
                rank = rank.saturating_sub(freq.into());
                (rank == 0).then_some(ms)
            })
            .unwrap_or(0);
        json!({"completed":self.success,"total":self.total,"successRate":rate(self.success),"timeout":self.timeout,
            "timeoutRate":rate(self.timeout),"cancelled":self.cancelled,"disconnected":self.disconnected,
            "elapsedMs":self.elapsed,"averageMs":(self.elapsed as f64/n).round() as u64,
            "maxMs":self.histogram.keys().next_back().copied().unwrap_or(0),"p95Ms":p95})
    }
}
pub fn mock(file: PathBuf, port: u16, json: bool) -> Result<()> {
    let rules = serde_json::from_slice(&storage::bounded(File::open(file)?).map_err(invalid)?)
        .map_err(invalid)?;
    signals()?;
    let server = Simulator::start(rules, port).map_err(invalid)?;
    let target = format!("tcp://127.0.0.1:{}", server.port);
    output(json, json!({"target":target,"port":server.port}), target)?;
    io::stdout().flush()?;
    while !stopped() {
        device::delay(Duration::from_millis(100));
    }
    Ok(())
}
fn new_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.write(true).create_new(true).open(path)
}
pub fn replay(file: PathBuf, script: Option<PathBuf>, speed: u16, json: bool) -> Result<()> {
    let mut bytes = vec![];
    File::open(file)?
        .take(32 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err(invalid("抓包文件超过 32 MiB"));
    }
    let data: Recording = serde_json::from_slice(&bytes).map_err(invalid)?;
    data.validate().map_err(invalid)?;
    if let Some(path) = script {
        let steps = data.script().map_err(invalid)?;
        let mut out = new_file(&path)?;
        serde_json::to_writer_pretty(&mut out, &steps)?;
        out.sync_all()?;
        return output(
            json,
            json!({"steps":steps.len()}),
            format!("已生成 {} 步", steps.len()),
        );
    }
    signals()?;
    let mut last = None;
    for frame in &data.frames {
        let gap = frame.at_us - last.unwrap_or(frame.at_us);
        device::delay(Duration::from_micros(gap / u64::from(speed)));
        if stopped() {
            break;
        }
        let direction = if frame.tx { "TX" } else { "RX" };
        let hex = if frame.masked { "***" } else { &frame.hex };
        let mut value = serde_json::to_value(frame)?;
        value["gapUs"] = json!(gap);
        if events::enabled() {
            events::emit("item", value, 0, "")?;
        } else {
            output(json, value, format!("+{gap} us\t{direction}\t{hex}"))?;
        }
        last = Some(frame.at_us);
    }
    if data.dropped > 0 {
        eprintln!("cx: 抓包已丢弃 {} 条", data.dropped)
    }
    if events::enabled() {
        events::emit(
            "summary",
            json!({"dropped":data.dropped,"frames":data.frames.len()}),
            0,
            "",
        )?;
    }
    Ok(())
}
pub fn check_target(port: &PortArgs) -> Result<()> {
    if port.target.to_ascii_lowercase().starts_with("telnet://") {
        return Err(invalid("抓包不支持 Telnet"));
    }
    Ok(())
}
// 按底层实际读写记录，即使只写出一部分也只登记已确认的字节。脱机导出不访问端口。
pub struct Tap<'a, T> {
    link: &'a mut T,
    recorder: Recorder,
}
impl<T: Link> Read for Tap<'_, T> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.link.read(buf)?;
        self.recorder.push(false, &buf[..n], false);
        Ok(n)
    }
}
impl<T: Link> Link for Tap<'_, T> {
    fn send_part(&mut self, data: &[u8]) -> io::Result<usize> {
        let n = self.link.send_part(data)?;
        self.recorder.push(true, &data[..n], false);
        Ok(n)
    }
    fn pending(&self) -> io::Result<u32> {
        self.link.pending()
    }
    fn uncertain(&self) -> bool {
        self.link.uncertain()
    }
}
pub fn record<T: Link>(
    link: &mut T,
    path: &Path,
    run: impl FnOnce(&mut Tap<'_, T>) -> Result<u8>,
) -> Result<u8> {
    let mut file = new_file(path)?;
    let mut tap = Tap {
        link,
        recorder: Recorder::default(),
    };
    let result = run(&mut tap);
    // 驱动中断时保留已经完成的收发块，写盘错误仍传给调用方。
    let trace = tap.recorder.drain();
    serde_json::to_writer(&mut file, &trace)?;
    file.sync_all()?;
    if trace.dropped != 0 {
        eprintln!("cx: 丢弃 {} 条，文件只保留抓包尾部", trace.dropped)
    }
    result
}
pub fn listen(
    root: Option<PathBuf>,
    port: PortArgs,
    path: PathBuf,
    duration: Option<Duration>,
    json: bool,
) -> Result<u8> {
    let target = script::target(root, &port, false)?;
    signals()?;
    let read = |input: &mut dyn Read| -> Result<u8> {
        let started = Instant::now();
        let mut buf = [0; 65536];
        let mut received = 0u64;
        while !stopped() && duration.is_none_or(|d| started.elapsed() < d) {
            match input.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => received += n as u64,
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::TimedOut
                            | io::ErrorKind::WouldBlock
                            | io::ErrorKind::Interrupted
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e.into()),
            }
        }
        output(
            json,
            json!({"received":received}),
            format!("接收 {received} B"),
        )?;
        Ok(0)
    };
    if target.source == "network" {
        record(&mut network::Network::connect(&target)?, &path, |input| {
            read(input)
        })
    } else {
        record(&mut target.open()?, &path, |input| read(input))
    }
}
#[test]
fn cancelled_steps_are_not_failures() {
    let mut m = Metrics::default();
    m.add(0, "matched", 11);
    m.add(130, "cancelled", 100);
    let row = m.summary();
    assert_eq!(row["successRate"], 100.0);
    assert_eq!(row["cancelled"], 1);
    assert_eq!(row["maxMs"], 11);
    assert_eq!(row["p95Ms"], 11);
}
