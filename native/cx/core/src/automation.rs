//! 桌面、CLI 共享测试计划和应答判定。每台设备使用单独的变量表和中止信号。
use crate::{
    err, lab,
    serial::{Codec, Params},
    session::{self, Link, Wait},
    wire,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;

fn regex(s: &str) -> Result<Regex> {
    if s.is_empty() || s.len() > 4096 {
        return Err("正则长度需在 1–4096 字节内".into());
    }
    regex::RegexBuilder::new(s)
        .size_limit(1024 * 1024)
        .build()
        .map_err(|_| "正则表达式无效或过于复杂".into())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Suite {
    name: String,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    steps: Vec<Action>,
}
#[derive(Deserialize)]
// 外层也须拒绝未知键，防止 flatten 将拼写错误的应答条件当成无需等待的写入。
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Action {
    capture: Option<Capture>,
    when: Option<Condition>,
    #[serde(default)]
    retries: u8,
    retry_ms: Option<u64>,
    #[serde(default)]
    continue_on_error: bool,
    #[serde(flatten)]
    step: lab::Step,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Capture {
    key: String,
    pattern: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    key: String,
    equals: String,
}
type Vars = std::collections::BTreeMap<String, String>;
fn packet(step: &lab::Step, vars: &Vars, p: &Params) -> Result<lab::Prepared> {
    let pairs = vars
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>();
    Ok(lab::prepare(vec![step.clone()], &pairs, p, "crlf")?.remove(0))
}
fn safe(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_alphanumeric() || "-._".contains(c))
}
impl Suite {
    pub fn check(&self, p: &Params, sn: &str, fw: &str) -> Result<()> {
        if self.name.trim().is_empty()
            || self.name.len() > 128
            || self.cases.is_empty()
            || self.cases.iter().map(|c| c.steps.len()).sum::<usize>() > 256
            || (!sn.is_empty() && !safe(sn))
            || (!fw.is_empty() && !safe(fw))
        {
            return Err("套件需名称及 1–256 步，SN 和固件仅支持字母数字、点、横线和下划线".into());
        }
        let mut vars = Vars::new();
        if !sn.is_empty() {
            vars.insert("SN".into(), sn.into());
        }
        if !fw.is_empty() {
            vars.insert("FW".into(), fw.into());
        }
        for case in &self.cases {
            if case.name.trim().is_empty() || case.name.len() > 128 || case.steps.is_empty() {
                return Err("请填写用例名和步骤".into());
            }
            for a in &case.steps {
                let step = &a.step;
                if a.retries > 5
                    || a.retry_ms.unwrap_or(0) > 60000
                    || a.when.as_ref().is_some_and(|c| !vars.contains_key(&c.key))
                {
                    return Err("重试最多 5 次，间隔 0–60000 ms，条件需引用先前变量".into());
                }
                if let Some(s) = &step.expect_regex {
                    regex(s)?;
                }
                packet(step, &vars, p)?;
                if let Some(c) = &a.capture {
                    if matches!(c.key.as_str(), "SN" | "FW")
                        || !safe(&c.key)
                        || regex(&c.pattern)?.captures_len() < 2
                        || (step.expect.is_none() && step.expect_regex.is_none())
                        || vars.insert(c.key.clone(), "00".into()).is_some()
                    {
                        return Err("提取需应答条件、独立变量名和一个正则捕获组".into());
                    }
                }
            }
        }
        Ok(())
    }
    pub fn run(
        &self,
        link: &mut impl Link,
        p: &Params,
        sn: &str,
        fw: &str,
        stop: &AtomicBool,
    ) -> Result<Value> {
        self.check(p, sn, fw)?;
        let mut vars = Vars::from([("SN".into(), sn.into()), ("FW".into(), fw.into())]);
        let mut records = Vec::new();
        let mut failed = false;
        let start = Instant::now();
        'cases: for case in &self.cases {
            for (i, a) in case.steps.iter().enumerate() {
                if stop.load(Ordering::Relaxed) {
                    break 'cases;
                }
                let mut row = json!({"case":case.name,"step":i+1,"status":"skipped","attempts":0});
                if a.when
                    .as_ref()
                    .is_some_and(|c| vars.get(&c.key) != Some(&c.equals))
                {
                    records.push(row);
                    continue;
                }
                let begin = Instant::now();
                let mut status = "invalid";
                for n in 0..=a.retries {
                    if n > 0 {
                        pause(a.retry_ms.unwrap_or(200), stop)
                    }
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let Ok(frame) = packet(&a.step, &vars, p) else {
                        break;
                    };
                    row["attempts"] = json!(n + 1);
                    status = attempt(link, frame, p, stop, a.capture.as_ref(), &mut vars)?;
                    // 写失败的实际发送量可能未知。只允许重试明确的断言失败、提取失败和超时。
                    if !matches!(status, "failed" | "timeout" | "capture") {
                        break;
                    }
                }
                row["status"] = json!(status);
                row["elapsedMs"] = json!(begin.elapsed().as_millis());
                records.push(row);
                if status != "passed" {
                    failed = true;
                    if !a.continue_on_error || !matches!(status, "failed" | "timeout" | "capture") {
                        break 'cases;
                    }
                }
                pause(a.step.delay_ms, stop);
            }
        }
        let status = if stop.load(Ordering::Relaxed) {
            "STOP"
        } else if failed || !records.iter().any(|r| r["status"] == "passed") {
            "FAIL"
        } else {
            "PASS"
        };
        Ok(
            json!({"name":self.name,"sn":sn,"firmware":fw,"status":status,"at":chrono::Utc::now().timestamp_millis(),"elapsedMs":start.elapsed().as_millis(),"records":records}),
        )
    }
}
pub fn pause(ms: u64, stop: &AtomicBool) {
    let begin = Instant::now();
    let d = Duration::from_millis(ms);
    while !stop.load(Ordering::Relaxed) && begin.elapsed() < d {
        std::thread::sleep(d.saturating_sub(begin.elapsed()).min(crate::WAIT));
    }
}
fn attempt(
    link: &mut impl Link,
    frame: lab::Prepared,
    p: &Params,
    stop: &AtomicBool,
    capture: Option<&Capture>,
    vars: &mut Vars,
) -> Result<&'static str> {
    let step = frame.step;
    let re = step.expect_regex.as_deref().map(regex).transpose()?;
    let mut codec = Codec::new(p)?;
    let mut partial = String::new();
    let mut matched = String::new();
    let mut cr = false;
    let mut check = |bytes: &[u8]| {
        for c in String::from_utf8_lossy(codec.display(bytes)).chars() {
            let skip = cr && c == '\n';
            cr = c == '\r';
            if skip {
                continue;
            }
            if !matches!(c, '\r' | '\n') {
                partial.push(c);
                continue;
            }
            if step.fail_on.contains(&partial) {
                return Some(false);
            }
            if step.expect.as_ref() == Some(&partial)
                || re.as_ref().is_some_and(|r| r.is_match(&partial))
            {
                matched = std::mem::take(&mut partial);
                return Some(true);
            }
            partial.clear();
        }
        None
    };
    let wait = if step.expect.is_some() || step.expect_regex.is_some() {
        Wait::Lines(&mut check)
    } else {
        Wait::Written
    };
    let reply = session::transact(
        link,
        &frame.bytes,
        Duration::from_millis(frame.timeout_ms),
        stop,
        wait,
    );
    match reply.map(|r| r.status) {
        Ok(0) => {}
        Ok(5) => return Ok("timeout"),
        Ok(7) => return Ok("failed"),
        Ok(130) => return Ok("cancelled"),
        _ => return Ok("io"),
    }
    if let Some(c) = capture {
        let Some(value) = regex(&c.pattern)?
            .captures(&matched)
            .and_then(|v| v.get(1))
            .map(|s| s.as_str())
            .filter(|s| safe(s))
        else {
            return Ok("capture");
        };
        vars.insert(c.key.clone(), value.to_owned());
    }
    Ok("passed")
}

// 只落盘结构化判定。固件、SN 和用例名由操作者填写，原始应答与命令永不保存。
pub fn save_report(root: &Path, report: &Value) -> Result<()> {
    let dir = root.join("suite-reports");
    std::fs::create_dir_all(&dir).map_err(err)?;
    // 并行产测时查询历史不能读到刚写了一半的 JSON。临时文件不参与枚举，完整后原子发布。
    let mut file = tempfile::Builder::new()
        .prefix("run-")
        .tempfile_in(dir)
        .map_err(err)?;
    serde_json::to_writer(&mut file, report).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    let path = file.path().with_extension("json");
    file.persist_noclobber(path).map_err(err)?;
    Ok(())
}
pub fn history(root: &Path) -> Result<Vec<Value>> {
    let dir = root.join("suite-reports");
    if !dir.try_exists().map_err(err)? {
        return Ok(vec![]);
    }
    let mut paths = vec![];
    for entry in std::fs::read_dir(dir).map_err(err)? {
        let e = entry.map_err(err)?;
        let name = e.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("run-")
            && name.ends_with(".json")
            && e.file_type().map_err(err)?.is_file()
        {
            paths.push((
                e.metadata().map_err(err)?.modified().map_err(err)?,
                e.path(),
            ));
        }
    }
    paths.sort_unstable_by(|a, b| b.cmp(a));
    let mut rows = Vec::new();
    for (_, path) in paths.into_iter().take(100) {
        let file = std::fs::File::open(path).map_err(err)?;
        let value: Value =
            serde_json::from_reader(std::io::Read::take(file, 512 * 1024)).map_err(err)?;
        rows.push(value);
    }
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    #[serde(rename = "match")]
    pattern: String,
    kind: Option<String>,
    send: String,
    #[serde(default)]
    priority: i16,
    #[serde(default)]
    hex: bool,
    eol: Option<String>,
    delay: u64,
    count: u32,
}
enum Pattern {
    Literal(String),
    Regex(Regex),
    Hex(Vec<u8>),
}
struct Reply {
    pattern: Pattern,
    priority: i16,
    data: Vec<u8>,
    delay: u64,
    remaining: u32,
}
pub struct Responder {
    rules: Vec<Reply>,
    codec: Codec,
    raw: Vec<u8>,
    keep: usize,
    line: Vec<u8>,
}
impl Responder {
    pub fn new(rules: Vec<Rule>, p: &Params) -> Result<Self> {
        if !(1..=16).contains(&rules.len()) {
            return Err("支持 1–16 条应答规则".into());
        }
        let mut result = Self {
            rules: vec![],
            codec: Codec::new(p)?,
            raw: vec![],
            keep: 0,
            line: vec![],
        };
        for r in rules {
            if !(1..=1000).contains(&r.count)
                || !(100..=60000).contains(&r.delay)
                || r.pattern.trim().is_empty()
                || r.pattern.len() > 512
            {
                return Err("匹配内容需 1–512 字节，次数 1–1000，延迟 100–60000 ms".into());
            }
            let pattern = match r.kind.as_deref().unwrap_or("text") {
                "text" => Pattern::Literal(r.pattern),
                "regex" => Pattern::Regex(regex(&r.pattern)?),
                "hex" => {
                    let raw = wire::parse_hex(&r.pattern)?;
                    result.keep = result.keep.max(raw.len() - 1);
                    Pattern::Hex(raw)
                }
                _ => return Err("应答类型需 text、regex 或 hex".into()),
            };
            let data = wire::frame(
                p,
                &r.send,
                r.hex,
                r.eol
                    .as_deref()
                    .unwrap_or(if r.hex { "none" } else { "crlf" }),
                None,
            )?;
            result.rules.push(Reply {
                pattern,
                priority: r.priority,
                data,
                delay: r.delay,
                remaining: r.count,
            });
        }
        Ok(result)
    }
    // 每批新字节只选一条最高优先级规则，同优先级按配置顺序。旧前缀仅供跨块匹配。
    fn accept(&mut self, chunk: &[u8]) -> Result<Option<usize>> {
        let old = self.raw.len();
        self.raw.extend_from_slice(chunk);
        let mut lines = vec![];
        if self
            .rules
            .iter()
            .any(|r| r.remaining > 0 && !matches!(r.pattern, Pattern::Hex(_)))
        {
            for &b in self.codec.display(chunk) {
                if matches!(b, 10 | 13) {
                    if !self.line.is_empty() {
                        lines.push(String::from_utf8_lossy(&self.line).into_owned());
                        self.line.clear()
                    }
                } else if self.line.len() >= 4096 {
                    return Err("应答行超过 4096 字节".into());
                } else {
                    self.line.push(b)
                }
            }
        }
        let mut hit: Option<usize> = None;
        for (i, r) in self.rules.iter().enumerate() {
            if r.remaining == 0 || hit.is_some_and(|j| self.rules[j].priority >= r.priority) {
                continue;
            }
            if match &r.pattern {
                Pattern::Literal(s) => lines.iter().any(|l| l.contains(s)),
                Pattern::Regex(re) => lines.iter().any(|l| re.is_match(l)),
                Pattern::Hex(data) => self.raw[old.saturating_sub(data.len() - 1)..]
                    .windows(data.len())
                    .any(|w| w == data),
            } {
                hit = Some(i)
            }
        }
        self.raw.drain(..self.raw.len().saturating_sub(self.keep));
        if let Some(i) = hit {
            self.rules[i].remaining -= 1
        }
        Ok(hit)
    }
    pub fn run(
        &mut self,
        link: &mut impl Link,
        stop: &AtomicBool,
        duration: Option<Duration>,
    ) -> Result<Value> {
        let mut sent = 0;
        let mut buf = [0; 4096];
        let begin = Instant::now();
        let active =
            || !stop.load(Ordering::Relaxed) && duration.is_none_or(|d| begin.elapsed() < d);
        while active() && self.rules.iter().any(|r| r.remaining > 0) {
            let n = crate::transfer::read(link, &mut buf)?;
            if n == 0 {
                continue;
            }
            // 驱动可能一次返回多条完整命令。文本模式逐行判定，纯 HEX 模式保留整批字节和跨批前缀。
            let text = self
                .rules
                .iter()
                .any(|r| r.remaining > 0 && !matches!(r.pattern, Pattern::Hex(_)));
            for part in buf[..n].split_inclusive(|b| text && matches!(*b, 10 | 13)) {
                if !active() {
                    break;
                }
                let Some(i) = self.accept(part)? else {
                    continue;
                };
                let r = &self.rules[i];
                let delay = Duration::from_millis(r.delay);
                pause(
                    duration
                        .map_or(delay, |d| delay.min(d.saturating_sub(begin.elapsed())))
                        .as_millis() as u64,
                    stop,
                );
                if !active() {
                    break;
                }
                crate::transfer::send(link, &r.data, stop)?;
                sent += 1;
            }
        }
        Ok(json!({"sent":sent}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Fake {
        writes: Vec<Vec<u8>>,
        responses: std::collections::VecDeque<&'static str>,
    }
    impl std::io::Read for Fake {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
            let r = self.responses.pop_front().unwrap_or("").as_bytes();
            b[..r.len()].copy_from_slice(r);
            Ok(r.len())
        }
    }
    impl Link for Fake {
        fn pending(&self) -> std::io::Result<u32> {
            Ok(0)
        }
        fn send_part(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.writes.push(b.to_vec());
            Ok(b.len())
        }
    }
    #[test]
    fn suite_retries_captures_skips_and_persists_no_replies() {
        let suite:Suite=serde_json::from_value(json!({"name":"test","cases":[{"name":"first","steps":[
            {"send":"AT","expectRegex":"^FW=","failOn":["ERR"],"retries":1,"retryMs":0,"capture":{"key":"v","pattern":"FW=(.+)"}},
            {"send":"SKIP","when":{"key":"v","equals":"v2"}},
            {"send":"\u{24}{v}","when":{"key":"v","equals":"v1"}}
        ]}]})).unwrap();
        let mut fake = Fake {
            responses: ["ERR\r\n", "FW=v", "1\r\n"].into(),
            ..Default::default()
        };
        let p = Params::default();
        let report = suite
            .run(&mut fake, &p, "SN1", "fw1", &AtomicBool::new(false))
            .unwrap();
        assert_eq!(fake.writes, [b"AT\r\n", b"AT\r\n", b"v1\r\n"]);
        assert_eq!(report["status"], "PASS");
        assert_eq!(report["records"][0]["attempts"], 2);
        assert_eq!(report["records"][1]["status"], "skipped");
        let dir = tempfile::tempdir().unwrap();
        save_report(dir.path(), &report).unwrap();
        let reports = history(dir.path()).unwrap();
        assert_eq!(reports[0], report);
        assert!(!json!(reports).to_string().contains("FW="));
    }
    #[test]
    fn suite_rejects_unknown_step_fields_and_reserved_captures() {
        let plan = |step: Value| {
            serde_json::from_value::<Suite>(
                json!({"name":"bench","cases":[{"name":"case","steps":[step]}]}),
            )
        };
        assert!(plan(json!({"send":"AT","expetc":"OK"})).is_err());
        let s = plan(json!({"send":"AT","expect":"OK","capture":{"key":"SN","pattern":"(OK)"}}))
            .unwrap();
        assert!(s.check(&Params::default(), "", "").is_err());
    }
    #[test]
    fn preflight_or_disconnect_never_repeats_side_effects() {
        let mut fake = Fake::default();
        let run = |steps: Value, fake: &mut Fake| {
            let s: Suite = serde_json::from_value(
                json!({"name":"test","cases":[{"name":"test","steps":steps}]}),
            )
            .unwrap();
            s.run(fake, &Params::default(), "", "", &AtomicBool::new(false))
        };
        assert!(run(
            json!([{"send":"AT"},{"send":"X","expectRegex":"("}]),
            &mut fake
        )
        .is_err());
        assert!(fake.writes.is_empty());
        let r = run(
            json!([{"send":"A","expect":"OK","retries":3},{"send":"NEXT"}]),
            &mut fake,
        )
        .unwrap();
        assert_eq!(r["status"], "FAIL");
        assert_eq!(fake.writes.len(), 1);
    }
    #[test]
    fn responder_processes_each_complete_line_in_a_shared_read() {
        let mut fake = Fake {
            responses: ["O", "K\r\nOK\n"].into(),
            ..Default::default()
        };
        let mut rules = Responder::new(
            serde_json::from_value(json!([{"match":"OK","send":"YES","count":2,"delay":100}]))
                .unwrap(),
            &Params::default(),
        )
        .unwrap();
        let result = rules.run(&mut fake, &AtomicBool::new(false), None).unwrap();
        assert_eq!(result["sent"], 2);
        assert_eq!(fake.writes, [b"YES\r\n", b"YES\r\n"]);
    }
    #[test]
    fn reply_priority_handles_split_hex_and_depleted_rules() {
        let rules = serde_json::from_value(json!([
          {"match":"OK","send":"AT","count":1,"delay":100},
          {"kind":"regex","match":"^OK$","priority":5,"send":"A","count":1,"delay":100},
          {"kind":"hex","match":"ff 01","priority":7,"send":"0A","hex":true,"count":1,"delay":100}
        ]))
        .unwrap();
        let mut rules = Responder::new(rules, &Params::default()).unwrap();
        assert_eq!(rules.accept(b"OK\r\n").unwrap(), Some(1));
        assert_eq!(rules.accept(b"OK\r\n").unwrap(), Some(0));
        assert_eq!(rules.accept(&[255]).unwrap(), None);
        assert_eq!(rules.accept(&[1]).unwrap(), Some(2));
        assert_eq!(rules.accept(b"OK\r\n").unwrap(), None);
        let mut rules = Responder::new(
            serde_json::from_value(json!([{"match":"A","send":"AT","count":1,"delay":100}]))
                .unwrap(),
            &Params::default(),
        )
        .unwrap();
        assert!(rules.accept(&[65; 4100]).is_err());
    }
}
