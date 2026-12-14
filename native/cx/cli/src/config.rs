//! 整条替换需要明确确认。先读完标准输入，再加锁、重读并原子提交，避免锁内等人输入。
use crate::{device, invalid, output, problem};
use anyhow::Result;
use scx_core::{
    commands::{Book, Preset},
    serial::Params,
    storage, wire,
};
use serde_json::{json, Value};
use std::{
    fs::File,
    path::{Path, PathBuf},
};

fn label(text: &str, max: usize) -> bool {
    !text.trim().is_empty()
        && text.trim() == text
        && text.len() <= max
        && !text.chars().any(char::is_control)
}
fn check(action: &str, exists: bool) -> Result<()> {
    if action == "create" && exists {
        return Err(problem(4, "同名记录已存在"));
    }
    if action != "create" && !exists {
        return Err(problem(3, "未找到记录"));
    }
    Ok(())
}
fn profile(dir: &Path, action: &str, name: &str, mut input: Value) -> Result<()> {
    let path = dir.join("profiles.json");
    let mut rows: Vec<Value> = if path.try_exists()? {
        serde_json::from_slice(&storage::bounded(File::open(&path)?).map_err(invalid)?)?
    } else {
        vec![]
    };
    if rows
        .iter()
        .any(|v| !v["label"].is_string() || !v["endpoint"]["kind"].is_string())
    {
        return Err(invalid("连接库格式异常"));
    }
    let mut matching = rows.iter().enumerate().filter(|(_, v)| v["label"] == name);
    let found = matching.next().map(|(i, _)| i);
    if matching.next().is_some() || found.is_some_and(|i| rows[i]["endpoint"]["kind"] != "serial") {
        return Err(invalid("重名或非串口连接"));
    }
    check(action, found.is_some())?;
    if action == "delete" {
        rows.remove(found.unwrap());
    } else {
        let path = input["name"]
            .as_str()
            .filter(|s| label(s, 512))
            .ok_or_else(|| invalid("请提供串口 name"))?
            .to_string();
        let baud = input["baud"]
            .as_u64()
            .filter(|n| (1..=u32::MAX as u64).contains(n))
            .ok_or_else(|| invalid("请提供有效 baud"))?;
        let params: Params =
            serde_json::from_value(input.clone()).map_err(|_| invalid("串口参数类型错误"))?;
        let mut endpoint = serde_json::to_value(&params)?;
        input.as_object_mut().unwrap().remove("name");
        input.as_object_mut().unwrap().remove("baud");
        if !params.valid()
            || input
                .as_object()
                .unwrap()
                .keys()
                .any(|k| endpoint.get(k).is_none())
        {
            return Err(invalid("无效参数或未知字段"));
        }
        endpoint["kind"] = json!("serial");
        endpoint["name"] = json!(path);
        endpoint["baud"] = json!(baud);
        if let Some(i) = found {
            rows[i]["endpoint"] = endpoint;
        } else {
            let mut id = 1u64;
            let ids = rows
                .iter()
                .filter_map(|r| r["id"].as_u64())
                .collect::<std::collections::HashSet<_>>();
            while ids.contains(&id) {
                id += 1;
            }
            rows.push(json!({"id":id,"label":name,"endpoint":endpoint}));
        }
    }
    storage::save(&path, &rows).map_err(invalid)
}
fn group(dir: &Path, action: &str, name: &str, input: Value) -> Result<()> {
    let path = dir.join("commands.json");
    // 校验时使用共享模型，写入时只改目标组。保留其他组的扩展字段和未填写的默认值。
    let mut raw: Value = if path.try_exists()? {
        serde_json::from_slice(&storage::bounded(File::open(&path)?).map_err(invalid)?)?
    } else {
        json!({"groups":[],"commands":[]})
    };
    let book: Book = serde_json::from_value(raw.clone())?;
    book.validate().map_err(invalid)?;
    let found = book
        .groups
        .iter()
        .find(|g| g.name == name && g.connection_type == "com")
        .map(|g| g.group_id);
    check(action, found.is_some())?;
    let next = |n: u32| n.checked_add(1).ok_or_else(|| invalid("编号已满"));
    let group_id = if let Some(id) = found {
        id
    } else {
        let id = next(book.groups.iter().map(|g| g.group_id).max().unwrap_or(0))?;
        raw["groups"]
            .as_array_mut()
            .unwrap()
            .push(json!({"groupId":id,"name":name,"connectionType":"com"}));
        id
    };
    let mut id = book.commands.iter().map(|p| p.id).max().unwrap_or(0);
    raw["commands"]
        .as_array_mut()
        .unwrap()
        .retain(|c| c["groupId"] != group_id);
    if action == "delete" {
        raw["groups"]
            .as_array_mut()
            .unwrap()
            .retain(|g| g["groupId"] != group_id);
    } else {
        let commands = input
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| invalid("请输入非空预设数组"))?;
        for (seq, row) in commands.iter().enumerate() {
            let mut row = row.clone();
            let item = row
                .as_object_mut()
                .ok_or_else(|| invalid("预设必须是对象"))?;
            if item.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "name" | "command" | "hexMode" | "appendNewline" | "appendCrc" | "delay"
                )
            }) {
                return Err(invalid("预设包含未知字段"));
            }
            id = next(id)?;
            row["groupId"] = json!(group_id);
            row["id"] = json!(id);
            row["seqNum"] = json!(seq + 1);
            let p: Preset = serde_json::from_value(row).map_err(|_| invalid("预设字段无效"))?;
            if !label(&p.name, 128)
                || p.command.trim().is_empty()
                || p.hex_mode == Some(true) && wire::parse_hex(&p.command).is_err()
            {
                return Err(invalid("预设名称、正文或 HEX 无效"));
            }
            raw["commands"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::to_value(p)?)
        }
    }
    serde_json::from_value::<Book>(raw.clone())?
        .validate()
        .map_err(invalid)?;
    storage::save(&path, &raw).map_err(invalid)
}
pub fn run(
    root: Option<PathBuf>,
    kind: String,
    action: String,
    name: String,
    yes: bool,
    json: bool,
) -> Result<()> {
    if !label(&name, 128) {
        return Err(invalid("名称无效"));
    }
    if action != "create" && !yes {
        return Err(invalid("替换或删除需明确指定 --yes"));
    }
    let input = if action == "delete" {
        Value::Null
    } else {
        let bytes = storage::bounded(std::io::stdin()).map_err(invalid)?;
        serde_json::from_slice(&bytes).map_err(|_| invalid("请输入有效 JSON"))?
    };
    let dir = device::paths(root)?.0;
    let _lock = storage::lock(&dir, "library.lock").map_err(invalid)?;
    if kind == "profile" {
        profile(&dir, &action, &name, input)?
    } else {
        group(&dir, &action, &name, input)?
    }
    output(
        json,
        json!({"kind":kind,"action":action,"name":name}),
        "已更新",
    )
}
