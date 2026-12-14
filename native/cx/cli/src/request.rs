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
            let summary = json!({
                "requestedTarget":self.requested,"resolvedTarget":(!unknown).then_some(&target.port.path),
                "resolutionSource":target.source,"onlineChecked":false,
                "warning":unknown.then_some("目标未解析，仅预演编码"),
                "settings":target.prefs,"encoding":target.prefs.params.encoding,
                "count":self.count,"totalFrames":frames,"totalBytes":bytes
            });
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
            return self.transfer(&target, &mut link, &conditions);
        }
        let mut port = target.open()?;
        self.transfer(&target, &mut port, &conditions)
    }
    pub fn connected(self, target: Target, port: &mut impl session::Link) -> Result<u8> {
        let c = Conditions::new(&self.request, &target)?;
        self.transfer(&target, port, &c)
    }
    fn transfer(
        &self,
        target: &Target,
        port: &mut impl session::Link,
        c: &Conditions<'_>,
    ) -> Result<u8> {
        let multi = self.group || self.count > 1;
        signals()?;
        let mut delay = Duration::ZERO;
        let mut completed = 0u64;
        for iteration in 1..=self.count {
            for (i, step) in self.steps.iter().enumerate() {
                let custom = step
                    .condition
                    .as_ref()
                    .map(|r| Conditions::new(r, target))
                    .transpose()?;
                let c = custom.as_ref().unwrap_or(c);
                crate::device::delay(delay);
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
                    if events::enabled() && multi {
                        events::emit(
                            "summary",
                            json!({"completed":completed,"iteration":iteration,"step":i+1,"writeState":state,"reason":r.reason}),
                            r.status,
                            r.reason,
                        )?;
                    }
                    if !events::enabled() {
                        eprintln!("cx: {} 第 {} 轮第 {} 步", r.reason, iteration, i + 1);
                    }
                    return Ok(r.status);
                }
                completed += 1;
                delay = step.delay;
            }
        }
        if multi && events::enabled() {
            events::emit("summary", json!({"completed":completed}), 0, "")?;
        }
        Ok(0)
    }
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
