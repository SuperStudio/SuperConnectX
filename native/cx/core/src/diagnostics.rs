//! 仅处理显式提供的日志。时间轴以各文件同一个标记为相对零点。
use crate::lab::{log_line_count, log_lines, split_time};
use crate::log_dashboard::Dashboard;
use crate::log_template::{Fields, Hit, Stats, Template, TimeBase};
use serde_json::{json, Value};

use chrono::{NaiveDateTime, NaiveTime, Timelike};
use regex::Regex;
use std::{io::Write, path::Path, sync::LazyLock};

// HTTP 头可用空格、逗号和分号串联多段凭据。先整行遮盖头值，再逐个处理 JSON / 键值字段。
static PRIVATE_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(\b(?:(?:proxy-)?authorization|(?:set-)?cookie)[ \t]*[:=][ \t]*)[^\r\n]*")
        .unwrap()
});
static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(\b(?:authorization|api[_-]?key|(?:(?:access|refresh|auth|id)[_-]?)?token|password|passwd|(?:client[_-]?)?secret|account|user(?:name)?|serial(?:[_-]?number)?|sn|device[_-]?id|imei|mac|cookie)\b["']?\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)"#).unwrap()
});
static IDENTIFIER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:[a-z0-9_.+-]+@[\w.-]+|(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}|(?:bearer|basic)\s+[\w./+=-]+)\b").unwrap()
});
static INCIDENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:crash(?:ed)?|panic|assert(?:ion)?|watchdog|wdt|reboot|reset|fatal|error)\b|重启|断言|崩溃|看门狗").unwrap()
});

pub fn redact(s: &str) -> String {
    let line = PRIVATE_HEADER.replace_all(s, "$1***");
    let fields = PRIVATE.replace_all(&line, "$1***");
    IDENTIFIER.replace_all(&fields, "***").into_owned()
}
pub(crate) fn timestamp(clock: &str) -> Option<i64> {
    if clock.as_bytes().get(4) == Some(&b'-') {
        let dt = NaiveDateTime::parse_from_str(&clock.replace('T', " "), "%F %T%.f").ok()?;
        return Some(dt.and_utc().timestamp_millis());
    }
    let t = NaiveTime::parse_from_str(clock, "%T%.f").ok()?;
    Some(i64::from(t.num_seconds_from_midnight()) * 1000 + i64::from(t.nanosecond() / 1_000_000))
}
pub fn analyze(files: &[String], anchor: &str, context: usize) -> Result<Value, String> {
    analyze_with(files, anchor, context, None)
}

pub fn analyze_with(
    files: &[String],
    anchor: &str,
    context: usize,
    template: Option<&Template>,
) -> Result<Value, String> {
    analyze_mode(files, anchor, context, template, Mode::Full)
}

pub fn summarize(files: &[String], anchor: &str, template: &Template) -> Result<Value, String> {
    analyze_mode(files, anchor, 0, Some(template), Mode::Summary)
}

pub fn dashboard(files: &[String], template: &Template) -> Result<Value, String> {
    if !template.has_metrics() {
        return Err("请在日志模板中配置 metrics 指标".into());
    }
    analyze_mode(files, "", 0, Some(template), Mode::Dashboard)
}

enum Mode {
    Full,
    Summary,
    Dashboard,
}

fn analyze_mode(
    files: &[String],
    anchor: &str,
    context: usize,
    template: Option<&Template>,
    mode: Mode,
) -> Result<Value, String> {
    if !(1..=32).contains(&files.len())
        || files.iter().map(String::len).sum::<usize>() > 8 * 1024 * 1024
        || context > 100
        || anchor.len() > 256
    {
        return Err("需 1–32 份日志，总计不超过 8 MiB / 10 万行，上下文 0–100 行".into());
    }
    let lines = log_line_count(files)?;
    let mut timeline = Vec::new();
    let mut events = Vec::new();
    let mut offsets = Vec::new();
    let mut more = false;
    let mut budget = 4 * 1024 * 1024usize;
    let mut stats = Stats::new(template);
    let mut dashboards = vec![];
    let mut omitted_segments = 0;
    let metrics = template
        .filter(|t| t.has_metrics() && !matches!(mode, Mode::Summary))
        .map(|t| t.metrics.as_slice());
    for (source, file) in files.iter().enumerate() {
        let mut board = metrics.map(Dashboard::new);
        let mut older = std::collections::VecDeque::new();
        let (mut day, mut prev, mut origin) = (0, None, None);
        let mut previous_base = None;
        let mut segment = 0;
        let mut rows = Vec::new();
        stats.boundary(false);
        for (index, line) in log_lines(file).enumerate() {
            let (clock, body) = split_time(line);
            // 所有捕获都在脱敏之后进行，不能从原文再提取字段写回导出文件。
            let mut text = redact(line);
            if let Some(t) = template {
                text = t.mask(text);
            }
            let mut fields = Fields {
                ms: timestamp(clock),
                base: TimeBase::clock(clock),
                hit: INCIDENT.find(&text).map(|m| Hit {
                    kind: m.as_str().to_lowercase(),
                    key: None,
                }),
                ..Fields::default()
            };
            if let Some(t) = template {
                fields = t.classify(&text, fields);
            }
            if let Some(ms) = fields.ms.as_mut() {
                // 设备启动计时、日内时刻和带日期的时刻没有共同零点，向前跳变也必须切断耗时计算。
                let changed =
                    template.is_some() && previous_base.is_some_and(|base| base != fields.base);
                if changed {
                    day = 0;
                    prev = None;
                }
                if fields.base == TimeBase::Clock {
                    // 只有时分秒的设备日志跨午夜后日期回绕。轻微乱序不计作新的一天。
                    if prev.is_some_and(|old| old - (*ms + day) > 43_200_000) {
                        day += 86_400_000
                    }
                    *ms += day;
                }
                if changed
                    || template.is_some_and(|t| prev.is_some_and(|old| old - *ms > t.rollback_ms))
                {
                    segment += 1;
                    stats.boundary(true);
                    // 每个来源独立保留最近八段。窗口始终以新段开头，不将旧读数填充到新段。
                    if let Some(metrics) = metrics {
                        if let Some(old) = board.replace(Dashboard::new(metrics)) {
                            older.push_front(old);
                            if older.len() > 7 {
                                older.pop_back();
                                omitted_segments += 1;
                            }
                        }
                    }
                }
                prev = Some(*ms);
                previous_base = Some(fields.base);
            }
            if !anchor.is_empty() && body.contains(anchor) {
                if origin.is_some() || fields.ms.is_none() {
                    return Err(format!("第 {} 份日志的锚点重复或缺少时间", source + 1));
                }
                origin = fields.ms;
            }
            let timing = template.and_then(|t| stats.observe(t, &fields, index + 1));
            if let (Some(metrics), Some(board)) = (metrics, &mut board) {
                board.observe(metrics, &fields, &text, index + 1);
            }
            // 仅汇总时不缓存脱敏正文或构建上下文，避免自动化调用意外取得原始业务信息。
            if matches!(mode, Mode::Full) {
                rows.push((fields, text, index + 1, segment, timing));
            }
        }
        if !anchor.is_empty() && origin.is_none() {
            return Err(format!("第 {} 份日志未找到锚点", source + 1));
        }
        if origin.is_some() && segment != 0 {
            return Err(format!(
                "第 {} 份日志有多段计时，请按段拆分后对齐",
                source + 1
            ));
        }
        offsets.push(origin);
        if let (Some(metrics), Some(board)) = (metrics, board) {
            dashboards.push(board.report(metrics, source, segment, origin.unwrap_or(0)));
            for (i, previous) in older.into_iter().enumerate() {
                dashboards.push(previous.report(metrics, source, segment - 1 - i, 0));
            }
        }
        for (i, (fields, text, line, part, timing)) in rows.iter().enumerate() {
            let ms = fields.ms.map(|t| t - origin.unwrap_or(0));
            let mut row = json!({"source":source,"line":line,"text":text,"ms":ms});
            if template.is_some() {
                fields.decorate(&mut row, *part);
                if let Some(hit) = &fields.hit {
                    row["kind"] = json!(hit.kind);
                }
                if let Some(timing) = timing {
                    row["timing"] = timing.clone();
                }
            }
            if let Some(hit) = &fields.hit {
                // 限制详情数量，不截断全量时间线和统计。上下文不能跨文件或跨设备重启。
                let around = &rows[i.saturating_sub(context)..rows.len().min(i + context + 1)];
                let visible = || around.iter().filter(|r| r.3 == *part);
                let len = visible().map(|r| r.1.len() + 32).sum::<usize>();
                if events.len() >= 500 || len > budget {
                    more = true;
                } else {
                    budget -= len;
                    let mut event = row.clone();
                    event["kind"] = json!(hit.kind);
                    event["context"] =
                        Value::Array(visible().map(|r| json!({"line":r.2,"text":r.1})).collect());
                    events.push(event);
                }
            }
            timeline.push(row);
        }
    }
    for list in [&mut timeline, &mut events] {
        list.sort_by_key(|r| {
            (
                r["segment"].as_u64().unwrap_or(0),
                r["ms"].as_i64().unwrap_or(i64::MAX),
            )
        });
    }
    let mut report = if !matches!(mode, Mode::Full) {
        json!({"lines":lines})
    } else {
        json!({"timeline":timeline,"events":events,"anchors":offsets,"hasMore":more})
    };
    if let Some(t) = template {
        report["analysis"] = stats.summary(t);
    }
    if !dashboards.is_empty() {
        report["dashboard"] = Value::Array(dashboards);
        report["omittedSegments"] = json!(omitted_segments);
    }
    Ok(report)
}

// 仅写入结构化摘要和脱敏文本。抓包只允许方向、时间、长度，原始字节可能恢复敏感字段。
pub fn archive(path: &Path, data: &Value, summary: &Value) -> Result<(), String> {
    // 同目录临时文件只在 ZIP 完整落盘后发布。取消或空间不足不会留下半份诊断包，也不能覆盖同名文件。
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(crate::err)?;
    let mut zip = zip::ZipWriter::new(file.as_file_mut());
    let mut metadata = json!({"platform":std::env::consts::OS,"arch":std::env::consts::ARCH,"anchors":data["anchors"],"hasMore":data["hasMore"],"summary":summary});
    if let Some(stats) = data.get("analysis") {
        metadata["analysis"] = stats.clone();
    }
    for (name, value) in [
        ("environment.json", &metadata),
        ("timeline.json", &data["timeline"]),
        ("events.json", &data["events"]),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .map_err(crate::err)?;
        serde_json::to_writer(&mut zip, value).map_err(crate::err)?;
    }
    zip.flush().map_err(crate::err)?;
    zip.finish()
        .map_err(crate::err)?
        .sync_all()
        .map_err(crate::err)?;
    file.persist_noclobber(path).map_err(crate::err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn anchors_cross_midnight_and_redact_incidents_before_export() {
        let files = vec![
            "23:59:59.999 SYNC\n00:00:00.001 assert SN=ABC123\n00:00:00.002 OK".to_string(),
            "10:00:00 SYNC\n10:00:00.001 watchdog token=abcdef".to_string(),
        ];
        let data = analyze(&files, "SYNC", 1).unwrap();
        assert_eq!(data["timeline"][2]["source"], 1);
        assert_eq!(data["timeline"][3]["ms"], 2);
        assert_eq!(data["events"][1]["context"].as_array().unwrap().len(), 3);
        let raw = data.to_string();
        assert!(!raw.contains("ABC123") && !raw.contains("abcdef"));
        assert!(analyze(&files, "missing", 1).is_err());
        assert!(analyze(&["bad SYNC".into()], "SYNC", 1).is_err());
        assert!(analyze(&["10:00:00 SYNC\n10:00:01 SYNC".into()], "SYNC", 1).is_err());
    }
    #[test]
    fn archive_has_no_raw_secrets_and_preserves_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.zip");
        let data = analyze(
            &["Crash Authorization: Bearer abc.def\naccount=test@domain.local\n\
               12:00:01 Cookie: sid=session-id; other=second-cookie\n\
               12:00:02 Authorization: Digest username=\"test\", response=\"response-hash\"\n\
               12:00:03 {\"refresh_token\":\"refresh-value\",\"client_secret\":\"client-value\",\"code\":401}".into()],
            "",
            4,
        )
        .unwrap();
        archive(&path, &data, &json!({"baud":115200})).unwrap();
        assert!(archive(&path, &json!({}), &json!({})).is_err());
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        for entry in ["events.json", "timeline.json"] {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut zip.by_name(entry).unwrap(), &mut text).unwrap();
            assert!(text.contains("Crash") && text.contains("401"));
            for key in [
                "abc.def",
                "test@",
                "session-id",
                "second-cookie",
                "response-hash",
                "refresh-value",
                "client-value",
            ] {
                assert!(!text.contains(key), "{entry} 未清除 {key}");
            }
        }
    }
}
