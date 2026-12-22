//! MCP 日志规则分析。
use super::Result;
use crate::err;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
pub struct Rule {
    id: String,
    summary: String,
    pattern: String,
    level: String,
}

pub(super) async fn run(lines: Vec<String>, rules: Vec<Rule>) -> Result<(Vec<Value>, bool)> {
    if rules.len() > 200
        || lines.len() > 10000
        || lines.iter().map(String::len).sum::<usize>() > 1024 * 1024
    {
        return Err("模板或日志超出限制".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        let mut remaining = 1024 * 1024;
        for r in rules {
            // 限制单条正则的编译规模，避免恶意或过于复杂的模板占用过多内存/CPU。
            let re = regex::RegexBuilder::new(&r.pattern)
                .size_limit(1024 * 1024)
                .build()
                .map_err(err)?;
            for (i, line) in lines.iter().enumerate().filter(|(_, s)| re.is_match(s)) {
                // 按行与摘要估算输出预算；预算耗尽或达到 2000 条时截断并标记 hasMore。
                let size = line.len() + r.summary.len() + r.id.len() + 128;
                if size > remaining || out.len() >= 2000 {
                    return Ok((out, true));
                }
                remaining -= size;
                out.push(json!({"eventId":r.id,"level":r.level,"summary":r.summary,"lineNumber":i+1,"text":line}));
            }
        }
        Ok((out, false))
    })
    .await
    .map_err(err)?
}
