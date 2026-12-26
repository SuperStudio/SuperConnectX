//! 只读日志模板。编译后只持有匹配器和规则，业务定义不进入配置或诊断包。
use crate::{
    diagnostics::timestamp,
    log_dashboard::{compile_metrics, Metric, Spec},
};
use regex::{Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const EXAMPLE: &str = include_str!("log-template.json");
pub const MAX_BYTES: usize = 64 * 1024;
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    version: u32,
    name: Option<String>,
    formats: Vec<FormatSpec>,
    #[serde(default)]
    levels: BTreeMap<String, String>,
    #[serde(default)]
    rules: Vec<RuleSpec>,
    #[serde(default)]
    timings: Vec<Timing>,
    #[serde(default)]
    metrics: Vec<Spec>,
    rollback_ms: Option<i64>,
    #[serde(default)]
    use_builtin: bool,
    #[serde(default)]
    redact: Vec<String>,
}

#[derive(Deserialize, Default, Copy, Clone)]
#[serde(rename_all = "lowercase")]
enum Unit {
    #[default]
    Ms,
    Us,
    S,
    Clock,
}

#[derive(Clone, Copy, PartialEq, Default)]
pub(crate) enum TimeBase {
    Uptime,
    #[default]
    Clock,
    DateTime,
}

impl TimeBase {
    pub fn clock(raw: &str) -> Self {
        if raw.as_bytes().get(4) == Some(&b'-') {
            Self::DateTime
        } else {
            Self::Clock
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FormatSpec {
    pattern: String,
    #[serde(default)]
    unit: Unit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleSpec {
    name: String,
    pattern: Option<String>,
    #[serde(default)]
    levels: Vec<String>,
    #[serde(default)]
    modules: Vec<String>,
    #[serde(default)]
    ignore: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Timing {
    name: String,
    start: String,
    end: String,
    limit_ms: Option<i64>,
}

pub struct Template {
    formats: Vec<(Regex, Unit)>,
    levels: BTreeMap<String, String>,
    rules: Vec<(RuleSpec, Option<Regex>)>,
    timings: Vec<Timing>,
    pub(crate) metrics: Vec<Metric>,
    pub(crate) rollback_ms: i64,
    use_builtin: bool,
    redact: Vec<Regex>,
}

pub(crate) fn label(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 64 && !s.chars().any(char::is_control)
}

pub(crate) fn compile(pattern: &str, field: &str, groups: &[&str]) -> Result<Regex> {
    if pattern.trim().is_empty() || pattern.len() > 2048 {
        return Err(format!("{field} 正则长度须为 1–2048 字节"));
    }
    let re = RegexBuilder::new(pattern)
        .size_limit(512 * 1024)
        .dfa_size_limit(256 * 1024)
        .build()
        .map_err(|_| format!("{field} 正则无效或过于复杂"))?;
    if re.capture_names().flatten().any(|s| !groups.contains(&s)) {
        return Err(format!("{field} 含不支持的命名组"));
    }
    Ok(re)
}

impl Template {
    pub fn parse(raw: &str) -> Result<Self> {
        if raw.len() > MAX_BYTES {
            return Err("日志模板超过 64 KiB".into());
        }
        // 正则和模板可能含私有标记。失败只返回字段位置，避免把输入原文带到日志或错误报告。
        let doc: Document =
            serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|e| {
                format!(
                    "日志模板 JSON 或字段无效，行 {} 列 {}",
                    e.line(),
                    e.column()
                )
            })?;
        if doc.version != 1 || doc.name.as_deref().is_some_and(|s| !label(s)) {
            return Err("日志模板需 version 1，名称须为 1–64 字节".into());
        }
        let rollback_ms = doc.rollback_ms.unwrap_or(1000);
        if !(1..=8).contains(&doc.formats.len())
            || doc.rules.len() > 32
            || doc.timings.len() > 16
            || doc.redact.len() > 8
            || doc.levels.len() > 32
            || !(1..=86_400_000).contains(&rollback_ms)
        {
            return Err("格式 1–8，规则最多 32，耗时最多 16，脱敏最多 8，级别最多 32，rollbackMs 1–86400000".into());
        }
        if doc.levels.iter().any(|(a, b)| !label(a) || !label(b)) {
            return Err("levels 的键和值须为 1–64 字节".into());
        }
        let mut formats = vec![];
        for (i, f) in doc.formats.into_iter().enumerate() {
            let re = compile(
                &f.pattern,
                &format!("formats[{i}]"),
                &["time", "level", "module", "message"],
            )?;
            if re.capture_names().flatten().next().is_none() {
                return Err(format!(
                    "formats[{i}] 需 time、level、module 或 message 命名组"
                ));
            }
            formats.push((re, f.unit));
        }
        let mut rules = vec![];
        let mut names = HashMap::new();
        for (i, r) in doc.rules.into_iter().enumerate() {
            if !label(&r.name)
                || names.contains_key(&r.name)
                || (r.pattern.is_none() && r.modules.is_empty() && r.levels.is_empty())
                || r.modules.iter().chain(&r.levels).any(|s| !label(s))
                || r.modules.len() + r.levels.len() > 64
            {
                return Err(format!("rules[{i}] 需要唯一名称和有效条件"));
            }
            let re = r
                .pattern
                .as_ref()
                .map(|p| compile(p, &format!("rules[{i}]"), &["id"]))
                .transpose()?;
            names.insert(
                r.name.clone(),
                (!r.ignore).then(|| {
                    re.as_ref()
                        .is_some_and(|p| p.capture_names().flatten().any(|x| x == "id"))
                }),
            );
            rules.push((r, re));
        }
        let (mut labels, mut starts, mut ends) = (HashSet::new(), HashSet::new(), HashSet::new());
        for (i, t) in doc.timings.iter().enumerate() {
            let keyed = names.get(&t.start).copied().flatten();
            if !label(&t.name)
                || !labels.insert(&t.name)
                || !starts.insert(&t.start)
                || !ends.insert(&t.end)
                || t.start == t.end
                || keyed.is_none()
                || keyed != names.get(&t.end).copied().flatten()
                || t.limit_ms.is_some_and(|ms| ms <= 0)
            {
                return Err(format!(
                    "timings[{i}] 需要唯一的名称、有效的起止规则、相同的 id 配置及正耗时上限"
                ));
            }
        }
        let redact = doc
            .redact
            .iter()
            .enumerate()
            .map(|(i, p)| compile(p, &format!("redact[{i}]"), &[]))
            .collect::<Result<_>>()?;
        Ok(Self {
            metrics: compile_metrics(doc.metrics)?,
            formats,
            levels: doc.levels,
            rules,
            timings: doc.timings,
            rollback_ms,
            use_builtin: doc.use_builtin,
            redact,
        })
    }

    pub fn has_metrics(&self) -> bool {
        !self.metrics.is_empty()
    }
    pub fn check(&self) -> Value {
        json!({"valid":true,"metrics":self.metrics.len(),"formats":self.formats.len(),"rules":self.rules.len(),"timings":self.timings.len()})
    }

    pub(crate) fn mask(&self, mut line: String) -> String {
        // 不展开替换变量。每个命中区间只写一个掩码，避免连续应用时成倍膨胀。
        for re in &self.redact {
            let mut masked = String::new();
            let mut at = 0;
            for m in re.find_iter(&line).filter(|m| !m.is_empty()) {
                masked.push_str(&line[at..m.start()]);
                masked.push('*');
                at = m.end();
            }
            if at != 0 {
                masked.push_str(&line[at..]);
                line = masked;
            }
        }
        line
    }

    pub(crate) fn classify(&self, line: &str, mut fields: Fields) -> Fields {
        let mut message = line;
        for (re, unit) in &self.formats {
            let Some(c) = re.captures(line) else { continue };
            fields.matched = true;
            let part = |key| c.name(key).map(|m| m.as_str());
            if let Some(raw) = part("time") {
                fields.base = if matches!(unit, Unit::Clock) {
                    TimeBase::clock(raw)
                } else {
                    TimeBase::Uptime
                };
                fields.ms = match unit {
                    Unit::Clock => timestamp(raw),
                    Unit::Ms => raw.parse::<i64>().ok(),
                    Unit::Us => raw.parse::<u64>().ok().map(|n| (n / 1000) as i64),
                    Unit::S => raw.parse::<i64>().ok().and_then(|n| n.checked_mul(1000)),
                }
                .filter(|&ms| (0..=9_007_199_254_740_991).contains(&ms));
            }
            if let Some(l) = part("level").map(str::trim).filter(|s| label(s)) {
                fields.level = Some(self.levels.get(l).map_or(l, String::as_str).to_owned());
            }
            fields.module = part("module")
                .map(str::trim)
                .filter(|s| label(s))
                .map(str::to_owned);
            fields.message = c.name("message").map(|m| m.range());
            message = part("message").unwrap_or(line);
            break;
        }
        if !self.use_builtin {
            fields.hit = None;
        }
        // 顺序决定优先级。忽略规则同样终止查找，避免已排除的状态行再次命中通用关键词。
        for (rule, re) in &self.rules {
            if (!rule.levels.is_empty()
                && !fields
                    .level
                    .as_ref()
                    .is_some_and(|s| rule.levels.contains(s)))
                || (!rule.modules.is_empty()
                    && !fields
                        .module
                        .as_ref()
                        .is_some_and(|s| rule.modules.contains(s)))
            {
                continue;
            }
            let mut key = Some(String::new());
            if let Some(re) = re {
                let Some(c) = re.captures(message) else {
                    continue;
                };
                if re.capture_names().flatten().any(|s| s == "id") {
                    key = c
                        .name("id")
                        .map(|m| m.as_str())
                        .filter(|s| label(s) && !s.contains('*'))
                        .map(str::to_owned);
                }
            }
            fields.ignored = rule.ignore;
            fields.hit = (!rule.ignore).then(|| Hit {
                kind: rule.name.clone(),
                key,
            });
            break;
        }
        fields
    }
}

pub(crate) struct Hit {
    pub kind: String,
    pub key: Option<String>,
}

#[derive(Default)]
pub(crate) struct Fields {
    pub ms: Option<i64>,
    pub base: TimeBase,
    pub level: Option<String>,
    pub module: Option<String>,
    pub matched: bool,
    pub ignored: bool,
    pub message: Option<std::ops::Range<usize>>,
    pub hit: Option<Hit>,
}

impl Fields {
    pub fn decorate(&self, row: &mut Value, segment: usize) {
        row["segment"] = json!(segment);
        if let Some(level) = &self.level {
            row["level"] = json!(level);
        }
        if let Some(module) = &self.module {
            row["module"] = json!(module);
        }
    }
}

#[derive(Default)]
struct Interval {
    // 按任务 ID 隔离并发请求。相同 ID 重复开始时保留歧义，不能把后到的结束算给任意一次。
    pending: HashMap<String, Option<(i64, usize)>>,
    ok: usize,
    slow: usize,
    unknown: usize,
    min_ms: Option<i64>,
    max_ms: Option<i64>,
}

#[derive(Default)]
pub(crate) struct Stats {
    matched: usize,
    timed: usize,
    resets: usize,
    counts: BTreeMap<String, usize>,
    intervals: Vec<Interval>,
}

impl Stats {
    pub fn new(template: Option<&Template>) -> Self {
        Self {
            intervals: template
                .into_iter()
                .flat_map(|t| &t.timings)
                .map(|_| Interval::default())
                .collect(),
            ..Self::default()
        }
    }
    pub fn boundary(&mut self, reset: bool) {
        self.resets += usize::from(reset);
        for d in &mut self.intervals {
            d.unknown += d.pending.len();
            d.pending.clear();
        }
    }
    pub fn observe(&mut self, t: &Template, f: &Fields, line: usize) -> Option<Value> {
        self.matched += usize::from(f.matched);
        self.timed += usize::from(f.ms.is_some());
        let hit = f.hit.as_ref()?;
        *self.counts.entry(hit.kind.clone()).or_default() += 1;
        let mut result = None;
        for (rule, d) in t.timings.iter().zip(&mut self.intervals) {
            if hit.kind == rule.start {
                if let Some(key) = &hit.key {
                    if d.pending
                        .insert(key.clone(), f.ms.map(|ms| (ms, line)))
                        .is_some()
                    {
                        d.unknown += 1;
                        d.pending.insert(key.clone(), None);
                    }
                } else {
                    d.unknown += 1;
                }
            }
            if hit.kind != rule.end {
                continue;
            }
            // 同一文件、同一计时段、相同 ID → 时间完整且不倒退 → 才能作出耗时判断。
            let start = hit
                .key
                .as_ref()
                .and_then(|key| d.pending.remove(key))
                .flatten();
            let Some(((from, start_line), to)) = start.zip(f.ms).filter(|((a, _), b)| b >= a)
            else {
                d.unknown += 1;
                result = Some(json!({"name":rule.name,"status":"unknown"}));
                continue;
            };
            let elapsed = to - from;
            d.min_ms = Some(d.min_ms.map_or(elapsed, |n| n.min(elapsed)));
            d.max_ms = Some(d.max_ms.map_or(elapsed, |n| n.max(elapsed)));
            let status = if rule.limit_ms.is_some_and(|limit| elapsed > limit) {
                d.slow += 1;
                "slow"
            } else {
                d.ok += 1;
                "ok"
            };
            result = Some(
                json!({"name":rule.name,"startLine":start_line,"elapsedMs":elapsed,"status":status}),
            );
        }
        result
    }
    pub fn summary(&self, t: &Template) -> Value {
        let timings:Vec<_>=t.timings.iter().zip(&self.intervals).map(|(rule,d)|{
            let mut item=json!({"name":rule.name,"ok":d.ok,"slow":d.slow,"unknown":d.unknown+d.pending.len()});
            if let (Some(min),Some(max))=(d.min_ms,d.max_ms) {
                item["minMs"]=json!(min);
                item["maxMs"]=json!(max);
            }
            item
        }).collect();
        json!({"matched":self.matched,"timed":self.timed,"resets":self.resets,"counts":self.counts,"timings":timings})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::analyze_with;

    fn analyze(template: &Template, files: &[&str]) -> Value {
        let files = files.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        analyze_with(&files, "", 2, Some(template)).unwrap()
    }

    #[test]
    fn concurrent_jobs_threshold_and_masking() {
        let template = Template::parse(EXAMPLE).unwrap();
        let data=analyze(&template,&["10 I [pump] begin job=7 ticket=private\n20 I [pump] begin job=8\n270 I [pump] done job=8\n271 I [pump] done job=7\n280 E [fan] blocked token=secret"]);
        assert_eq!(data["analysis"]["matched"], 5);
        let events = &data["events"];
        assert_eq!(
            events[2]["timing"],
            json!({"name":"job","status":"ok","startLine":2,"elapsedMs":250})
        );
        assert_eq!(events[3]["timing"]["elapsedMs"], 261);
        assert_eq!(events[3]["timing"]["status"], "slow");
        assert_eq!(data["analysis"]["timings"][0]["minMs"], 250);
        assert_eq!(data["analysis"]["timings"][0]["maxMs"], 261);
        assert_eq!(events[4]["kind"], "alert");
        assert_eq!(events[4]["level"], "ERROR");
        assert_eq!(events[4]["module"], "fan");
        assert!(!data.to_string().contains("private") && !data.to_string().contains("secret"));
    }

    #[test]
    fn disjoint_sources_resets_and_ambiguous_pairs_stay_unknown() {
        let t = Template::parse(EXAMPLE).unwrap();
        let reset = "2000 I [a] begin job=1\n5 I [a] done job=1\n8 I [a] begin job=2";
        let data=analyze(&t,&[reset,"18 I [b] done job=2\n22 I [b] begin job=3\n23 I [b] begin job=3\n40 I [b] done job=3\n44 I [b] begin job=4\n43 I [b] done job=4"]);
        assert_eq!(data["analysis"]["resets"], 1);
        assert_eq!(
            data["analysis"]["timings"][0],
            json!({"name":"job","ok":0,"slow":0,"unknown":7})
        );
        let start = data["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["source"] == 0 && e["line"] == 1)
            .unwrap();
        assert_eq!(start["context"].as_array().unwrap().len(), 1);
        assert!(!data.to_string().contains("elapsedMs"));
        assert!(analyze_with(&[reset.into()], "job=2", 0, Some(&t)).is_err());
    }

    #[test]
    fn formats_masks_and_first_rule_win_even_at_midnight() {
        let template = Template::parse(
            &json!({
                "version":1,
                "formats":[
                    {"pattern":r"^T=(?P<time>[0-9]+) (?P<module>\w+) (?P<message>.*)","unit":"us"},
                    {"pattern":r"^S=(?P<time>[0-9]+)","unit":"s"},
                    {"pattern":r"^\[(?P<time>[0-9:.]+)\]","unit":"clock"}
                ],
                "redact":["hide-me"],
                "useBuiltin":true,
                "rules":[{"name":"noise","modules":["idle"],"pattern":"^error=0","ignore":true},
                {"name":"fault","pattern":"error"}]
            })
            .to_string(),
        )
        .unwrap();
        let files = ["T=8000 idle error=0\nT=9500 fan error=2\nS=2 hide-me\nuntimed".into()];
        let data = analyze_with(&files, "error=0", 1, Some(&template)).unwrap();
        assert_eq!(data["events"].as_array().unwrap().len(), 1);
        assert_eq!(data["events"][0]["kind"], "fault");
        assert_eq!(data["events"][0]["ms"], 1);
        assert_eq!(data["timeline"][2]["ms"], 1992);
        assert!(data["timeline"][3]["ms"].is_null());
        assert!(!data.to_string().contains("hide-me"));
        let clock = analyze(&template, &["[23:59:59.999] ok\n[00:00:00.003] panic"]);
        assert_eq!(clock["events"][0]["ms"], 86_400_003);
        assert_eq!(clock["analysis"]["resets"], 0);
    }

    #[test]
    fn invalid_template_never_echoes_private_input() {
        let sample: Value = serde_json::from_str(EXAMPLE).unwrap();
        for (field, value) in [
            ("version", json!(2)),
            ("send", json!("PRIVATE")),
            ("formats", json!([])),
            ("formats", json!([{"pattern":"(?P<other>PRIVATE)"}])),
            ("redact", json!(["(PRIVATE"])),
            ("rollbackMs", json!(0)),
            (
                "rules",
                json!([{"name":"PRIVATE","pattern":"a","exec":"PRIVATE"}]),
            ),
            (
                "timings",
                json!([{"name":"PRIVATE","start":"missing","end":"done"}]),
            ),
            (
                "rules",
                json!([{"name":"begin","pattern":r"(?P<id>\w+)"},{"name":"done","pattern":"b"}]),
            ),
        ] {
            let mut bad = sample.clone();
            bad[field] = value;
            let error = Template::parse(&bad.to_string()).err().unwrap();
            assert!(!error.contains("PRIVATE"));
        }
        assert!(Template::parse(&" ".repeat(MAX_BYTES + 1)).is_err());
    }

    #[test]
    fn different_clock_domains_never_form_a_duration() {
        let mut sample: Value = serde_json::from_str(EXAMPLE).unwrap();
        sample["formats"].as_array_mut().unwrap().push(json!({
            "pattern":r"^(?P<time>[0-9:]+) (?P<message>.*)$","unit":"clock"
        }));
        let t = Template::parse(&sample.to_string()).unwrap();
        let data = analyze(&t, &["12 I [a] begin job=1\n10:20:30 done job=1"]);
        assert_eq!(data["analysis"]["resets"], 1);
        assert_eq!(data["events"][1]["timing"]["status"], "unknown");
        assert!(!data.to_string().contains("elapsedMs"));
    }

    #[test]
    fn truncating_context_keeps_full_counts_and_final_timing() {
        let t = Template::parse(EXAMPLE).unwrap();
        let log = "1 E [a] stopped\n".repeat(501) + "10 I [a] begin job=1\n14 I [a] done job=1";
        let data = analyze(&t, &[&log]);
        assert_eq!(data["hasMore"], true);
        assert_eq!(data["events"].as_array().unwrap().len(), 500);
        assert_eq!(data["analysis"]["counts"]["alert"], 501);
        assert_eq!(data["analysis"]["timings"][0]["ok"], 1);
        assert_eq!(data["timeline"][502]["timing"]["elapsedMs"], 4);
    }
}
