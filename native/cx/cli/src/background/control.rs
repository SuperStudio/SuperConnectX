//! 会话列表、控制与日志跟随等客户端命令。
use super::{
    ipc::call,
    runtime::{channel, runtime},
};
use crate::{output, signals, stopped};
use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    thread,
    time::Duration,
};

pub fn list(root: Option<PathBuf>, json: bool) -> Result<()> {
    let dir = runtime(root, false)?;
    let mut rows = vec![];
    if dir.try_exists()? {
        for e in fs::read_dir(&dir)? {
            let id = e?.file_name().to_string_lossy().into_owned();
            if let Ok(v) = channel(&dir, &id).and_then(|mut s| call(&mut s, json!("info"))) {
                rows.push(v);
            }
        }
    }
    output(json, json!(rows), serde_json::to_string_pretty(&rows)?)
}
pub fn control(root: Option<PathBuf>, id: &str, cmd: Value, json: bool) -> Result<()> {
    let mut stream = channel(&runtime(root, false)?, id)?;
    let value = call(&mut stream, cmd)?;
    output(json, value.clone(), value)
}
pub fn logs(root: Option<PathBuf>, id: &str, tail: usize, follow: bool, json: bool) -> Result<()> {
    let mut stream = channel(&runtime(root, false)?, id)?;
    signals()?;
    let end = call(&mut stream, json!("info"))?["next"].as_u64().unwrap();
    let mut pos = if tail == 0 { end } else { 0 };
    let mut first = true;
    loop {
        let mut value = call(&mut stream, json!({"offset":pos}))?;
        pos = value["next"].as_u64().unwrap();
        let mut bytes = STANDARD.decode(value["base64"].as_str().unwrap())?;
        if first && tail > 0 {
            let begin = bytes
                .split_inclusive(|b| *b == b'\n')
                .count()
                .saturating_sub(tail);
            let skip = bytes
                .split_inclusive(|b| *b == b'\n')
                .take(begin)
                .map(|s| s.len())
                .sum::<usize>();
            bytes.drain(..skip);
            value["base64"] = json!(STANDARD.encode(&bytes));
        }
        if !bytes.is_empty() || !follow {
            if crate::events::enabled() {
                crate::events::emit(if follow { "item" } else { "result" }, value, 0, "")?;
            } else if json {
                output(true, value, "")?;
            } else {
                if value["lost"] != 0 {
                    eprintln!("遗漏 {} 字节", value["lost"]);
                }
                io::stdout().write_all(&bytes)?;
                io::stdout().flush()?;
            }
        }
        first = false;
        if !follow || stopped() {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    if follow && crate::events::enabled() {
        crate::events::emit("summary", json!({"next":pos}), 0, "")?;
    }
    Ok(())
}
