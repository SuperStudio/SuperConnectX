//! 读取 commands.json 中的串口命令组，并在打开设备前校验整组帧。
use super::{paths::paths, target::Target};
use crate::{
    args::{PortArgs, Request},
    invalid, output,
    request::{Frame, Plan},
};
use anyhow::Result;
use scx_core::{commands::Book, storage, wire};
use serde_json::{json, Value};
use std::{
    fs::File,
    path::{Path, PathBuf},
    time::Duration,
};

fn book(dir: &Path) -> Result<Book> {
    let path = dir.join("commands.json");
    if !path.try_exists()? {
        return Ok(Book::default());
    }
    let b: Book = serde_json::from_slice(&storage::bounded(File::open(path)?).map_err(invalid)?)?;
    b.validate().map_err(invalid)?;
    Ok(b)
}
pub fn commands(
    root: Option<PathBuf>,
    json: bool,
    action: &str,
    name: Option<String>,
) -> Result<()> {
    let b = book(&paths(root)?.0)?;
    if action == "find" {
        let term = name
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| invalid("用法 cx cmd find <名称>"))?
            .to_lowercase();
        let mut hits = Vec::new();
        for g in &b.groups {
            let mut rows: Vec<_> = b
                .commands
                .iter()
                .filter(|row| row.group_id == g.group_id)
                .collect();
            rows.sort_by_key(|row| row.seq_num);
            for row in rows {
                if g.name.to_lowercase().contains(&term) || row.name.to_lowercase().contains(&term)
                {
                    hits.push(json!({"protocol":g.connection_type,"group":g.name,"name":row.name,"id":row.id}));
                }
            }
        }
        return output(json, json!(hits), serde_json::to_string_pretty(&hits)?);
    }
    if (action == "show") != name.is_some() {
        return Err(invalid("用法 cx cmd ls 或 cx cmd show <组名>"));
    }
    if let Some(name) = name {
        let rows: Vec<_> = b
            .serial_group(&name)
            .map_err(super::missing)?
            .iter()
            .enumerate()
            .map(|(i, p)| {
                json!({
                    "step": i + 1, "name": p.name, "delay": p.delay.max(100),
                    "hexMode": p.hex_mode.unwrap_or(false), "appendNewline": p.append_newline, "appendCrc": p.append_crc
                })
            })
            .collect();
        return output(json, json!(rows), serde_json::to_string_pretty(&rows)?);
    }
    let groups: Vec<Value> = b
        .groups
        .iter()
        .filter(|g| g.connection_type == "com")
        .map(|g| {
            let names = b
                .serial_group(&g.name)
                .unwrap_or_default()
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>();
            json!({"name": g.name, "commands": names})
        })
        .collect();
    if json {
        output(true, json!(groups), "")?
    } else {
        for g in groups {
            println!("{}\t{}", g["name"], g["commands"])
        }
    }
    Ok(())
}
pub fn group(
    root: Option<PathBuf>,
    args: PortArgs,
    name: String,
    count: u64,
    dry: bool,
    request: Request,
    json: bool,
) -> Result<u8> {
    let target = Target::resolve(root, &args, dry)?;
    let steps = preset_frames(&target, &name, request.crc_order.as_deref())?;
    Plan {
        requested: &args.target,
        steps,
        count,
        group: true,
        raw: false,
        json,
        dry,
        request,
    }
    .execute(target)
}
pub(super) fn preset_frames(
    target: &Target,
    name: &str,
    order: Option<&str>,
) -> Result<Vec<Frame>> {
    let b = book(&target.dir)?;
    // 在打开设备前校验整组，防止中途才发现下一帧无法编码。
    let steps = b
        .serial_group(name)
        .map_err(super::missing)?
        .into_iter()
        .map(|p| {
            let binary = p.hex_mode.unwrap_or(false);
            let newline = p
                .append_newline
                .unwrap_or(!binary && target.prefs.auto_newline);
            let eol = if newline {
                &target.prefs.line_ending
            } else {
                "none"
            };
            let crc = (binary && p.append_crc == Some(true)).then_some({
                match target.prefs.crc_method.as_deref() {
                    Some("BCC(异或校验)") => "bcc",
                    Some("LRC(纵向冗余校验)" | "累加和校验( 0x100 - Sum 的差值)") => {
                        "lrc"
                    }
                    Some("累加和校验") => "sum8",
                    None | Some("crc16modbus") => "CRC-16/MODBUS",
                    Some(method) => method,
                }
            });
            let bytes =
                wire::frame(&target.prefs.params, &p.command, binary, eol, crc).map_err(invalid)?;
            Frame::new(
                bytes,
                Duration::from_millis(p.delay.max(100).into()),
                if binary { "hex" } else { "text" },
                eol,
                crc,
                order,
                true,
            )
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(steps)
}
