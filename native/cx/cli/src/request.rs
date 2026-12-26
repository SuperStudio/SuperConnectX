//! 编码、校验和应答条件都在打开端口之前确定。预演与执行共用同一轮帧。
use crate::{args::Request, device::Target, events, invalid, output, problem, signals, STOP};
use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use scx_core::{
    serial::{Codec, Params},
    session::{self, Wait},
    wire,
};
use serde_json::{json, Value};
use std::{
    io::{self, Write},
    time::{Duration, Instant},
};

use crate::bench::{Metrics, Mode, Stress};
pub struct Frame {
    pub condition: Option<Request>,
    pub bytes: Vec<u8>,
    pub delay: Duration,
    pub detail: Value,
}
impl Frame {
    pub fn new(
        mut bytes: Vec<u8>,
        delay: Duration,
        mode: &str,
        eol: &str,
        crc: Option<&str>,
        order: Option<&str>,
        preset: bool,
    ) -> Result<Self> {
        let modbus = crc.is_some_and(|s| {
            s.eq_ignore_ascii_case("modbus") || s.eq_ignore_ascii_case("CRC-16/MODBUS")
        });
        if order.is_some() && !modbus && (!preset || crc.is_some()) {
            return Err(invalid("--crc-order 仅支持 MODBUS"));
        }
        let endian =
            modbus.then(|| order.unwrap_or(if preset { "high-first" } else { "low-first" }));
        if endian == Some("high-first") {
            let n = bytes.len();
            bytes.swap(n - 2, n - 1);
        }
        Ok(Self {
            condition: None,
            bytes,
            delay,
            detail: json!({"mode":mode,"eol":eol,"crc":crc,"crcOrder":endian}),
        })
    }
}

struct Conditions<'a> {
    args: &'a Request,
    marker: Option<Vec<u8>>,
    regex: Option<regex::Regex>,
}
impl<'a> Conditions<'a> {
    fn new(args: &'a Request, target: &Target) -> Result<Self> {
        if !args.fail_on.is_empty() && args.expect.is_none() && args.expect_regex.is_none() {
            return Err(invalid("--fail-on 需要 --expect 或 --expect-regex"));
        }
        for text in args
            .expect
            .iter()
            .chain(&args.expect_regex)
            .chain(&args.fail_on)
        {
            if text.is_empty() || text.len() > 4096 || text.contains(['\r', '\n']) {
                return Err(invalid("应答条件需为非空单行，最多 4096 字节"));
            }
        }
        let regex = args
            .expect_regex
            .as_deref()
            .map(regex::Regex::new)
            .transpose()
            .map_err(|_| invalid("应答正则表达式无效"))?;
        Ok(Self {
            args,
            regex,
            marker: target.marker(args.until.as_deref())?,
        })
    }
    fn lines(&self) -> bool {
        self.args.expect.is_some() || self.regex.is_some()
    }
    fn check(&self, text: &str) -> Option<bool> {
        if self.args.fail_on.iter().any(|s| s == text) {
            Some(false)
        } else if self.args.expect.as_deref() == Some(text)
            || self.regex.as_ref().is_some_and(|r| r.is_match(text))
        {
            Some(true)
        } else {
            None
        }
    }
}
#[derive(Default)]
struct Lines {
    line: Vec<u8>,
    cr: bool,
    half: Option<u8>,
}
impl Lines {
    // 保留不完整的多字节字符。UTF-16 以码元为边界查找 CR/LF，其他支持的编码兼容 ASCII 行尾。
    fn push(&mut self, params: &Params, c: &Conditions<'_>, bytes: &[u8]) -> Option<bool> {
        for &byte in bytes {
            let code = match params.encoding.as_str() {
                "utf16le" | "utf16be" => {
                    let Some(first) = self.half.take() else {
                        self.half = Some(byte);
                        continue;
                    };
                    if params.encoding == "utf16le" {
                        u16::from_le_bytes([first, byte])
                    } else {
                        u16::from_be_bytes([first, byte])
                    }
                }
                _ => byte as u16,
            };
            let skip = self.cr && code == 10;
            self.cr = code == 13;
            if skip {
                continue;
            }
            if matches!(code, 10 | 13) {
                let text = params.decode_strict(&self.line);
                self.line.clear();
                if let Some(v) = text.as_deref().and_then(|s| c.check(s)) {
                    return Some(v);
                }
            } else {
                match params.encoding.as_str() {
                    "utf16le" => self.line.extend(code.to_le_bytes()),
                    "utf16be" => self.line.extend(code.to_be_bytes()),
                    _ => self.line.push(byte),
                }
            }
        }
        None
    }
}
pub struct Plan<'a> {
    pub requested: &'a str,
    pub steps: Vec<Frame>,
    pub count: u64,
    pub group: bool,
    pub raw: bool,
    pub json: bool,
    pub dry: bool,
    pub request: Request,
}
impl Plan<'_> {
    pub fn execute(self, target: Target) -> Result<u8> {
        self.execute_with(target, Mode::Normal)
    }
    pub fn execute_with(self, target: Target, mode: Mode) -> Result<u8> {
        let conditions = Conditions::new(&self.request, &target)?;
        // 在打开设备之前验证所有步骤，包括最后一条的正则表达式。
        for step in &self.steps {
            if let Some(condition) = &step.condition {
                Conditions::new(condition, &target)?;
            }
        }
        let total = |n: u64| {
            n.checked_mul(self.count)
                .ok_or_else(|| invalid("执行计划总量溢出"))
        };
        let frames = total(self.steps.len() as u64)?;
        let bytes = total(self.steps.iter().map(|s| s.bytes.len() as u64).sum())?;
        let multi = self.group || self.count > 1;
        let unknown = target.source == "unresolved";
        if unknown && self.request.strict_target {
            return Err(problem(3, "目标无法从本地配置解析"));
        }
        if self.dry {
            let mut summary = json!({
                "requestedTarget":self.requested,"resolvedTarget":(!unknown).then_some(&target.port.path),
                "resolutionSource":target.source,"onlineChecked":false,
                "warning":unknown.then_some("目标未解析，仅预演编码"),
                "settings":target.prefs,"encoding":target.prefs.params.encoding,
                "count":self.count,"totalFrames":frames,"totalBytes":bytes
            });
            if let Mode::Stress(job) = &mode {
                summary["durationMs"] = json!(job.duration.as_millis());
                summary["intervalMs"] = json!(job.interval.as_millis());
                summary["reportEveryMs"] = json!(job.report_every.as_millis());
                summary["continueOnError"] = json!(job.keep_going);
                summary["oneIterationOnly"] = json!(true);
            }
            for (i, step) in self.steps.iter().enumerate() {
                let hex = wire::hex(&step.bytes);
                let mut v = summary.clone();
                v.as_object_mut()
                    .unwrap()
                    .extend(step.detail.clone().as_object().unwrap().clone());
                v["step"] = json!(i + 1);
                v["hex"] = json!(hex);
                v["bytes"] = json!(step.bytes.len());
                v["delay"] = json!(step.delay.as_millis() as u64);
                if events::enabled() {
                    events::emit(if multi { "item" } else { "result" }, v, 0, "")?;
                } else {
                    output(self.json, v, hex)?;
                }
            }
            if multi && events::enabled() {
                events::emit("summary", summary, 0, "")?;
            }
            if !self.json && unknown {
                eprintln!("目标未解析，仅预演编码");
            }
            return Ok(0);
        }
        if target.source == "network" {
            let mut link = crate::network::Network::connect(&target)?;
            return self.run_mode(&target, &mut link, &conditions, mode);
        }
        let mut port = target.open()?;
        self.run_mode(&target, &mut port, &conditions, mode)
    }
    fn run_mode(
        &self,
        target: &Target,
        port: &mut impl session::Link,
        c: &Conditions<'_>,
        mode: Mode,
    ) -> Result<u8> {
        match mode {
            Mode::Normal => self.transfer(target, port, c, None),
            Mode::Capture(path) => {
                crate::bench::record(port, &path, |tap| self.transfer(target, tap, c, None))
            }
            Mode::Stress(job) => self.transfer(target, port, c, Some(&job)),
        }
    }
    pub fn connected(self, target: Target, port: &mut impl session::Link) -> Result<u8> {
        let c = Conditions::new(&self.request, &target)?;
        self.transfer(&target, port, &c, None)
    }
    fn transfer(
        &self,
        target: &Target,
        port: &mut impl session::Link,
        c: &Conditions<'_>,
        stress: Option<&Stress>,
    ) -> Result<u8> {
        let multi = self.group || self.count > 1;
        signals()?;
        let mut delay = Duration::ZERO;
        let mut metrics = Metrics::default();
        // 继续运行后最后一条可能已经通过。退出码与写入状态必须都指向同一个失败步骤，
        // 否则自动化调用方会把实际已写入的命令误判为可安全重发。
        let mut failure = None;
        let started = Instant::now();
        let mut last_report = started;
        // 单调时钟约束下一次下发。到达期限只结束循环，不把主动结束伪装成设备超时。
        let limit = if stress.is_some() {
            u64::MAX
        } else {
            self.count
        };
        'rounds: for iteration in 1..=limit {
            for (i, step) in self.steps.iter().enumerate() {
                let custom = step
                    .condition
                    .as_ref()
                    .map(|r| Conditions::new(r, target))
                    .transpose()?;
                let c = custom.as_ref().unwrap_or(c);
                if let Some(job) = stress {
                    if i == 0 && iteration > 1 {
                        delay = delay.max(job.interval);
                    }
                    crate::device::delay(delay.min(job.duration.saturating_sub(started.elapsed())));
                    if crate::stopped() {
                        metrics.add(130, "cancelled", 0);
                        failure = Some((130, "cancelled", iteration, i + 1, "none"));
                        break 'rounds;
                    }
                    if started.elapsed() >= job.duration {
                        break 'rounds;
                    }
                } else {
                    crate::device::delay(delay);
                }
                let mut lines = Lines::default();
                let mut check = |chunk: &[u8]| lines.push(&target.prefs.params, c, chunk);
                let wait = if c.lines() {
                    Wait::Lines(&mut check)
                } else if let Some(marker) = &c.marker {
                    Wait::Bytes(marker)
                } else if self.group || self.request.no_wait {
                    Wait::Written
                } else {
                    Wait::Idle
                };
                let start = Instant::now();
                let r = if step.bytes.is_empty() {
                    session::listen(port, c.args.timeout, &STOP, wait)?
                } else {
                    session::transact(port, &step.bytes, c.args.timeout, &STOP, wait)?
                };
                let elapsed = start.elapsed().as_millis() as u64;
                metrics.add(r.status, r.reason, elapsed);
                let state = if port.uncertain() {
                    "unknown"
                } else if r.sent == 0 {
                    "none"
                } else if r.sent == step.bytes.len() {
                    "complete"
                } else {
                    "partial"
                };
                if events::enabled() {
                    let text = target.prefs.params.decode_strict(&r.data).filter(|s| {
                        !s.chars()
                            .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
                    });
                    let value = json!({
                        "target":target.port.path, "iteration":iteration, "step":i+1,
                        "sent":(!port.uncertain()).then_some(r.sent), "received":r.data.len(),
                        "reason":r.reason, "writeState":state, "elapsedMs":elapsed,
                        "expectationMet":c.lines().then_some(r.status==0),
                        "base64":STANDARD.encode(&r.data), "text":text
                    });
                    events::emit(
                        if multi { "item" } else { "result" },
                        value,
                        r.status,
                        r.reason,
                    )?;
                } else if self.json {
                    output(
                        true,
                        json!({"target":target.port.path,"sent":(!port.uncertain()).then_some(r.sent),"received":r.data.len(),"base64":STANDARD.encode(&r.data),"reason":r.reason}),
                        "",
                    )?;
                } else {
                    let mut codec = Codec::new(&target.prefs.params).map_err(invalid)?;
                    codec.set_hex(false);
                    let mut out = io::stdout().lock();
                    out.write_all(if self.raw {
                        &r.data
                    } else {
                        codec.display(&r.data)
                    })?;
                    out.flush()?;
                }
                if r.status != 0 {
                    failure = Some((r.status, r.reason, iteration, i + 1, state));
                }
                if let Some(job) = stress {
                    if last_report.elapsed() >= job.report_every {
                        let mut snapshot = metrics.summary();
                        snapshot["wallMs"] = json!(started.elapsed().as_millis());
                        if events::enabled() {
                            events::emit("progress", snapshot, 0, "")?;
                        } else {
                            eprintln!("cx: {snapshot}");
                        }
                        last_report = Instant::now();
                    }
                    if job.keep_going && matches!(r.status, 5 | 7) {
                        delay = step.delay;
                        continue;
                    }
                }
                if r.status != 0 {
                    break 'rounds;
                }

                delay = step.delay;
            }
        }
        let mut report = metrics.summary();
        if stress.is_some() {
            report["wallMs"] = json!(started.elapsed().as_millis());
        }
        let (code, reason) = if let Some((code, reason, iteration, step, state)) = failure {
            report["iteration"] = json!(iteration);
            report["step"] = json!(step);
            report["writeState"] = json!(state);
            report["reason"] = json!(reason);
            if !events::enabled() {
                eprintln!("cx: {reason} 第 {iteration} 轮第 {step} 步");
            }
            (code, reason)
        } else {
            (0, "")
        };
        if multi && events::enabled() {
            events::emit("summary", report, code, reason)?;
        } else if stress.is_some() {
            output(self.json, report.clone(), report)?;
        }
        Ok(code)
    }
}

#[test]
fn plan_metrics_measure_only_attempted_steps() {
    let mut metrics = Metrics::default();
    metrics.add(0, "matched", 30);
    metrics.add(0, "written", 20);
    metrics.add(5, "timeout", 51);
    let stopped = metrics.summary();
    assert_eq!(stopped["total"], 3);
    assert_eq!(stopped["successRate"], 66.67);
    assert_eq!(stopped["timeoutRate"], 33.33);
    assert_eq!(stopped["averageMs"], 34);
    metrics.add(1, "disconnected", 1);
    assert_eq!(metrics.summary()["disconnected"], 1);
}
#[test]
fn exact_lines_split_characters_and_failure_order() {
    let args = Request {
        expect: Some("成功".into()),
        fail_on: vec!["ERROR".into()],
        ..Default::default()
    };
    let c = Conditions {
        args: &args,
        regex: None,
        marker: None,
    };
    for name in ["utf8", "gbk", "utf16le", "utf16be"] {
        let params = Params {
            encoding: name.into(),
            ..Default::default()
        };
        let frame = Codec::new(&params)
            .unwrap()
            .encode("NOT 成功\r\n成功\nERROR\r")
            .unwrap();
        let mut lines = Lines::default();
        let hits: Vec<_> = frame
            .chunks(1)
            .filter_map(|chunk| lines.push(&params, &c, chunk))
            .collect();
        assert_eq!(hits, [true, false]);
    }
}
