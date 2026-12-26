//! 日志仪表盘。每个来源只展示最近一段计时的读数，避免设备重启后沿用旧状态。
use crate::log_template::{compile, label, Fields};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::sync::LazyLock;

#[derive(Deserialize, Default, PartialEq, Eq, Copy, Clone)]
#[serde(rename_all = "lowercase")]
enum Kind {
    #[default]
    Number,
    State,
    Text,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Spec {
    name: String,
    pattern: String,
    #[serde(default, rename = "type")]
    kind: Kind,
    #[serde(default)]
    modules: Vec<String>,
    #[serde(default)]
    levels: Vec<String>,
    unit: Option<String>,
    scale: Option<f64>,
    offset: Option<f64>,
    low: Option<f64>,
    high: Option<f64>,
    chart: Option<bool>,
    #[serde(default)]
    states: BTreeMap<String, String>,
    #[serde(default)]
    warn_states: Vec<String>,
}

pub(crate) struct Metric {
    spec: Spec,
    pattern: Regex,
}

pub(crate) fn compile_metrics(specs: Vec<Spec>) -> Result<Vec<Metric>, String> {
    if specs.len() > 24 {
        return Err("metrics 最多 24 项".into());
    }
    let mut metrics: Vec<Metric> = vec![];
    for (i, s) in specs.into_iter().enumerate() {
        let field = format!("metrics[{i}]");
        if !label(&s.name)
            || metrics.iter().any(|m| m.spec.name == s.name)
            || s.modules.len() + s.levels.len() > 64
            || s.modules.iter().chain(&s.levels).any(|k| !label(k))
            || s.unit.as_deref().is_some_and(|u| !label(u))
        {
            return Err(format!("{field} 名称重复或字段无效"));
        }
        let numeric = s.unit.is_some()
            || s.low.is_some()
            || s.high.is_some()
            || s.scale.is_some()
            || s.offset.is_some()
            || s.chart == Some(true);
        if (numeric && s.kind != Kind::Number)
            || s.low.zip(s.high).is_some_and(|(l, h)| l >= h)
            || s.scale == Some(0.0)
            || [s.low, s.high, s.scale, s.offset]
                .into_iter()
                .flatten()
                .any(|v| !v.is_finite())
        {
            return Err(format!("{field} 数值单位、换算或上下限无效"));
        }
        if (s.kind == Kind::State) == s.states.is_empty()
            || s.states.len() > 64
            || s.states.iter().any(|(k, v)| !label(k) || !label(v))
            || s.warn_states.iter().any(|k| !s.states.contains_key(k))
        {
            return Err(format!("{field} 状态映射或告警状态无效"));
        }
        let pattern = compile(&s.pattern, &field, &["value"])?;
        if !pattern.capture_names().flatten().any(|k| k == "value") {
            return Err(format!("{field} 需 value 命名组"));
        }
        metrics.push(Metric { spec: s, pattern });
    }
    Ok(metrics)
}

#[derive(Default)]
struct Reading {
    count: usize,
    alerts: usize,
    invalid: usize,
    value: Value,
    status: Option<&'static str>,
    line: Option<usize>,
    ms: Option<i64>,
    min: Option<f64>,
    max: Option<f64>,
    series: VecDeque<f64>,
}

impl Reading {
    fn update(&mut self, metric: &Metric, f: &Fields, message: &str, line: usize) {
        let s = &metric.spec;
        if (!s.modules.is_empty() && !f.module.as_ref().is_some_and(|v| s.modules.contains(v)))
            || (!s.levels.is_empty() && !f.level.as_ref().is_some_and(|v| s.levels.contains(v)))
        {
            return;
        }
        let Some(c) = metric.pattern.captures(message) else {
            return;
        };
        self.line = Some(line);
        self.ms = f.ms;
        let raw = c.name("value").map(|m| m.as_str().trim()).unwrap_or("");
        // 一行中每个指标最多采一次。坏值不占曲线采样点，也不把上次正常值当成新读数。
        let sample = if !label(raw) || raw.contains(['*', '�']) {
            None
        } else {
            self.convert(s, raw)
        };
        if let Some((value, status)) = sample {
            self.count += 1;
            self.alerts += usize::from(status != "normal");
            self.value = value;
            self.status = Some(status);
        } else {
            self.invalid += 1;
            self.value = Value::Null;
            self.status = Some("invalid");
        }
    }

    fn convert(&mut self, s: &Spec, raw: &str) -> Option<(Value, &'static str)> {
        match s.kind {
            Kind::State => {
                let label = s.states.get(raw)?;
                let warn = s.warn_states.iter().any(|v| v == raw);
                Some((json!(label), if warn { "warning" } else { "normal" }))
            }
            Kind::Text => {
                // 文本只允许版本号、原因码等短标记，防止宽泛的表达式把整行正文带进仪表盘。
                raw.chars()
                    .all(|c| c.is_alphanumeric() || "._+-".contains(c))
                    .then(|| (json!(raw), "normal"))
            }
            Kind::Number => {
                let value =
                    raw.parse::<f64>().ok()? * s.scale.unwrap_or(1.0) + s.offset.unwrap_or(0.0);
                if !value.is_finite() {
                    return None;
                }
                self.min = Some(self.min.map_or(value, |n| n.min(value)));
                self.max = Some(self.max.map_or(value, |n| n.max(value)));
                if s.chart.unwrap_or(true) {
                    if self.series.len() == 120 {
                        self.series.pop_front();
                    }
                    self.series.push_back(value);
                }
                let status = if s.low.is_some_and(|n| value < n) {
                    "low"
                } else if s.high.is_some_and(|n| value > n) {
                    "high"
                } else {
                    "normal"
                };
                Some((json!(value), status))
            }
        }
    }

    fn report(self, s: &Spec, origin: i64) -> Value {
        json!({"name":s.name,"unit":s.unit,"value":self.value,"status":self.status.unwrap_or("missing"),
            "count":self.count,"alerts":self.alerts,"invalid":self.invalid,"line":self.line,"ms":self.ms.map(|t|t-origin),
            "min":self.min,"max":self.max,"low":s.low,"high":s.high,"series":self.series})
    }
}

// 同一模块的重复报错经常只改变地址、计数或时间。归一化只用于分组，输出仅给行号和次数。
static VARIABLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)0x[0-9a-f]+|[-+]?[0-9]+(?:\.[0-9]+)?").unwrap());
struct Group {
    first: usize,
    last: usize,
    count: usize,
}

#[derive(Default)]
pub(crate) struct Dashboard {
    readings: Vec<Reading>,
    groups: BTreeMap<(String, String, String, String), Group>,
    ungrouped: usize,
}

impl Dashboard {
    pub fn new(metrics: &[Metric]) -> Self {
        Self {
            readings: metrics.iter().map(|_| Reading::default()).collect(),
            ..Self::default()
        }
    }
    pub fn observe(&mut self, metrics: &[Metric], fields: &Fields, text: &str, line: usize) {
        let message = fields
            .message
            .as_ref()
            .map_or(text, |range| &text[range.clone()]);
        for (m, r) in metrics.iter().zip(&mut self.readings) {
            r.update(m, fields, message, line);
        }
        if fields.ignored || !matches!(fields.level.as_deref(), Some("ERROR" | "WARN" | "FATAL")) {
            return;
        }
        let normalized = VARIABLE.replace_all(message, "#");
        let key = (
            fields.level.clone().unwrap_or_default(),
            fields.module.clone().unwrap_or_default(),
            fields
                .hit
                .as_ref()
                .map(|h| h.kind.clone())
                .unwrap_or_default(),
            normalized.chars().take(256).collect(),
        );
        if let Some(group) = self.groups.get_mut(&key) {
            group.last = line;
            group.count += 1;
        } else if self.groups.len() < 256 {
            self.groups.insert(
                key,
                Group {
                    first: line,
                    last: line,
                    count: 1,
                },
            );
        } else {
            self.ungrouped += 1;
        }
    }

    pub fn report(self, metrics: &[Metric], source: usize, segment: usize, origin: i64) -> Value {
        let readings: Vec<_> = self
            .readings
            .into_iter()
            .zip(metrics)
            .map(|(r, m)| r.report(&m.spec, origin))
            .collect();
        let mut groups: Vec<_> = self.groups.into_iter().collect();
        groups.sort_by_key(|(_, g)| (std::cmp::Reverse(g.count), g.first));
        let groups:Vec<_>=groups.into_iter().map(|((level,module,kind,_),g)|
            json!({"level":level,"module":module,"kind":kind,"firstLine":g.first,"lastLine":g.last,"count":g.count})
        ).collect();
        json!({"source":source,"segment":segment,"metrics":readings,"groups":groups,"ungrouped":self.ungrouped})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        diagnostics::{dashboard, summarize},
        log_template::{Template, EXAMPLE},
    };

    fn run(log: &str) -> Value {
        let t = Template::parse(EXAMPLE).unwrap();
        dashboard(&[log.into()], &t).unwrap()
    }

    #[test]
    fn old_measurements_never_cross_a_segment_or_file() {
        let t = Template::parse(EXAMPLE).unwrap();
        let files = [
            "2000 INFO [x] temp=90\n1 INFO [x] mode=1".into(),
            "2 INFO [x] temp=0".into(),
        ];
        let data = dashboard(&files, &t).unwrap();
        let boards = data["dashboard"].as_array().unwrap();
        assert_eq!(boards.len(), 3);
        assert_eq!(boards[0]["segment"], 1);
        assert_eq!(boards[0]["metrics"][0]["status"], "missing");
        assert_eq!(boards[1]["metrics"][0]["value"], 90.0);
        assert_eq!(boards[2]["source"], 1);
        assert_eq!(boards[2]["metrics"][0]["status"], "low");
        assert!(summarize(&files, "", &t)
            .unwrap()
            .get("dashboard")
            .is_none());
        let many = run(&"2000 INFO [x] temp=20\n1 INFO [x] temp=21\n".repeat(12));
        assert_eq!(many["dashboard"].as_array().unwrap().len(), 8);
        assert_eq!(many["dashboard"][0]["segment"], 12);
        assert_eq!(many["omittedSegments"], 5);
    }

    #[test]
    fn bounds_states_units_and_redaction_are_independent_of_event_limits() {
        let data=run("5 INFO [a] temp=5 mode=2 pressurePa=1200 version=v1.2\n6 INFO [a] temp=80\n7 INFO [a] temp=81\n8 INFO [a] temp=NaN mode=8\n9 INFO [a] Authorization: version=private");
        let m = &data["dashboard"][0]["metrics"];
        assert_eq!(m[0]["alerts"], 1);
        assert_eq!(m[0]["count"], 3);
        assert_eq!(m[0]["invalid"], 1);
        assert!(m[0]["value"].is_null());
        assert_eq!(m[0]["status"], "invalid");
        assert_eq!(m[1]["alerts"], 1);
        assert_eq!(m[1]["invalid"], 1);
        assert_eq!(m[2]["value"], 1.2);
        assert_eq!(m[3]["value"], "v1.2");
        assert!(!data.to_string().contains("private"));
    }

    #[test]
    fn readings_and_error_groups_are_bounded() {
        let log = (0..505)
            .map(|i| format!("{i} ERROR [x] temp={i} detail=opaque\n"))
            .collect::<String>();
        let data = run(&log);
        let d = &data["dashboard"][0];
        assert_eq!(d["groups"][0]["count"], 505);
        assert_eq!(d["groups"][0]["lastLine"], 505);
        assert!(!data.to_string().contains("opaque"));
        assert_eq!(d["metrics"][0]["series"].as_array().unwrap().len(), 120);
        assert_eq!(d["metrics"][0]["series"][0], 385.0);
        assert_eq!(d["metrics"][0]["min"], 0.0);
        assert_eq!(d["metrics"][0]["max"], 504.0);
    }

    #[test]
    fn metric_filters_and_invalid_configs_fail_closed() {
        let mut example: Value = serde_json::from_str(EXAMPLE).unwrap();
        example["metrics"] = json!([{"name":"value","pattern":"x=(?P<value>.+)","modules":["ok"],"levels":["INFO"],"offset":-1.0,"chart":false}]);
        let t = Template::parse(&example.to_string()).unwrap();
        let data = dashboard(&["1 I [ok] x=1\n2 E [ok] x=2\n3 I [no] x=3".into()], &t).unwrap();
        assert_eq!(data["dashboard"][0]["metrics"][0]["value"], 0.0);
        assert_eq!(data["dashboard"][0]["metrics"][0]["series"], json!([]));
        for bad in [
            json!({"name":"x","pattern":"x=(.*)"}),
            json!({"name":"x","pattern":"(?P<value>.)","send":"BAD"}),
            json!({"name":"x","pattern":"(?P<value>.)","high":1,"low":2}),
            json!({"name":"x","pattern":"(?P<value>.)","type":"state","states":{"1":"yes"},"warnStates":["2"]}),
            json!({"name":"x","pattern":"(?P<value>.)","type":"text","unit":"s"}),
        ] {
            example["metrics"] = json!([bad]);
            assert!(Template::parse(&example.to_string()).is_err());
        }
        example.as_object_mut().unwrap().remove("metrics");
        let old = Template::parse(&example.to_string()).unwrap();
        assert!(dashboard(&["x=1".into()], &old).is_err());
        assert!(summarize(&["x=1".into()], "", &old).is_ok());
    }
}
