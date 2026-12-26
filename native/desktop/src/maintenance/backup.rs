//! 备份快照列表、周期计算与快照生成/UI 白名单校验。
use super::config::{read, CONFIG};
use super::Result;
use crate::err;
use chrono::{Days, Local, NaiveDate};
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    path::Path,
};

pub(super) fn list(dir: &Path) -> Result<Vec<Value>> {
    let root = dir.join("backups");
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut items = vec![];
    for entry in fs::read_dir(root).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        if !entry.file_type().map_err(err)?.is_file()
            || path.extension().is_none_or(|s| s != "json")
        {
            continue;
        }
        let Some(date) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%d_%H-%M-%S-%f").is_ok() {
            items.push(json!({"date":date,"size":entry.metadata().map_err(err)?.len()}))
        }
    }
    items.sort_by(|a, b| b["date"].as_str().cmp(&a["date"].as_str()));
    Ok(items)
}

pub(super) fn next_date(dir: &Path, interval: u64) -> Result<NaiveDate> {
    let items = list(dir)?;
    let today = Local::now().date_naive();
    let Some(date) = items.first().and_then(|v| v["date"].as_str()) else {
        return Ok(today);
    };
    let last = NaiveDate::parse_from_str(&date[..10], "%Y-%m-%d").map_err(err)?;
    Ok(last
        .checked_add_days(Days::new(interval))
        .ok_or("备份日期无效")?
        .max(today))
}

// 每个配置文件仍受原有 2 MiB 上限约束。集合还包含 WebView 的快捷键和发送历史。
const SNAPSHOT_LIMIT: u64 = 16 * 1024 * 1024;

pub(super) fn read_snapshot(path: &Path) -> Result<Value> {
    use std::io::Read;
    let meta = path.symlink_metadata().map_err(err)?;
    if !meta.is_file() || meta.len() > SNAPSHOT_LIMIT {
        return Err("备份文件无效或过大".into());
    }
    serde_json::from_reader(File::open(path).map_err(err)?.take(SNAPSHOT_LIMIT)).map_err(err)
}

// 离线模板与 workspaceState 使用同一组公开字段。层级、叶子类型都要检查，避免把认证对象塞进备注或数组。
fn public_layout(value: &Value) -> bool {
    fn allowed(value: &Value, names: &[&str], nested: &[&str]) -> bool {
        value.as_object().is_some_and(|obj| {
            obj.iter().all(|(k, v)| {
                nested.contains(&k.as_str())
                    || (names.contains(&k.as_str()) && !v.is_object() && !v.is_array())
            })
        })
    }
    if !allowed(value, &["name"], &["layout"]) || !value["name"].is_string() {
        return false;
    }
    let layout = &value["layout"];
    if !allowed(
        layout,
        &["selected", "previous", "pinned", "direction", "ratio"],
        &["tabs", "secondary"],
    ) {
        return false;
    }
    if let Some(indexes) = layout.get("secondary") {
        if !indexes
            .as_array()
            .is_some_and(|v| v.iter().all(Value::is_u64))
        {
            return false;
        }
    }
    layout["tabs"].as_array().is_some_and(|tabs| {
        tabs.len() <= 64
            && tabs.iter().all(|tab| {
                if !allowed(
                    tab,
                    &[
                        "label",
                        "fixed",
                        "nickname",
                        "color",
                        "commandGroup",
                        "tool",
                        "protocol",
                        "returnTo",
                        "history",
                        "fontSize",
                        "fontFamily",
                        "interactive",
                        "numbered",
                        "bottomHeight",
                        "wrap",
                    ],
                    &["endpoint"],
                ) {
                    return false;
                }
                if let Some(endpoint) = tab.get("endpoint") {
                    allowed(
                        endpoint,
                        &[
                            "kind",
                            "name",
                            "baud",
                            "dataBits",
                            "stopBits",
                            "parity",
                            "flowControl",
                            "dtr",
                            "rts",
                            "readTimeout",
                            "writeTimeout",
                            "packetTimeout",
                            "encoding",
                            "hexDisplayMode",
                            "host",
                            "port",
                            "user",
                            "useKey",
                        ],
                        &[],
                    )
                } else {
                    tab["tool"].is_string()
                }
            })
    })
}
pub(super) fn check_ui(value: &Value) -> Result<()> {
    if value.is_null() {
        return Ok(());
    }
    for (key, rows) in value.as_object().ok_or("无效的界面配置")? {
        if key == "scx.logFilter" {
            if !rows.as_object().is_some_and(|fields| {
                fields.iter().all(|(name, value)| match name.as_str() {
                    "pattern" => value.as_str().is_some_and(|p| p.len() <= 8192),
                    "panelWidth" => value.is_number(),
                    _ => false,
                })
            }) {
                return Err("日志筛选配置无效".into());
            }
            continue;
        }
        if key == "scx.serial" {
            let ports = rows.as_object().ok_or("无效的串口界面偏好")?;
            for (port, row) in ports {
                if port.is_empty()
                    || port.len() > 512
                    || port.chars().any(char::is_control)
                    || !row.as_object().is_some_and(|p| {
                        p.iter().all(|(key, value)| {
                            !matches!(
                                key.as_str(),
                                "__proto__"
                                    | "constructor"
                                    | "prototype"
                                    | "password"
                                    | "token"
                                    | "privateKey"
                                    | "passphrase"
                            ) && !value.is_array()
                                && !value.is_object()
                        })
                    })
                {
                    return Err("串口界面偏好格式无效".into());
                }
            }
            continue;
        }
        let items = rows.as_array().ok_or("无效的历史记录")?;
        let valid = match key.as_str() {
            "scx.workspaces.v1" => items.iter().all(public_layout),
            "scx.frequent.v1" => {
                items.is_empty()
                    || (items.len() == 3
                        && items.iter().all(|list| {
                            list.as_array().is_some_and(|v| {
                                v.iter().all(|s| {
                                    s.as_str().is_some_and(|key| {
                                        key.starts_with("profile:") || key.starts_with("port:")
                                    })
                                })
                            })
                        }))
            }
            "scx.stars.loop" | "scx.stars.tcp" | "scx.stars.udp" | "scx.stars.serial" => {
                items.len() <= 1000 && items.iter().all(|v| v.as_u64().is_some_and(|i| i < 1000))
            }
            "scx.shortcuts" => items.iter().all(|row| {
                row["action"].is_string()
                    && row["keys"]
                        .as_array()
                        .is_some_and(|keys| keys.iter().all(Value::is_string))
            }),
            "scx.sent.loop" | "scx.sent.tcp" | "scx.sent.udp" | "scx.sent.serial" => {
                items.len() <= 1000 && items.iter().all(Value::is_string)
            }
            _ => false,
        };
        if !valid {
            return Err("无效的快捷键或历史记录".into());
        }
    }
    Ok(())
}

pub(super) fn snapshot(dir: &Path, ui: &Value, defaults: &Value) -> Result<String> {
    // 首次备份时尚未写入的配置也必须可恢复，不能让后来导入的数据残留。
    let mut data = json!({"profiles.json":[],"commands.json":{"groups":[],"commands":[]},"serial-preferences.json":{"version":1,"ports":{}}});
    if !defaults.is_null() {
        data["settings.json"] = defaults.clone();
    }
    for file in CONFIG {
        let path = dir.join(file);
        if path.exists() {
            let mut value = read(&path)?;
            if file == "profiles.json" {
                for profile in value.as_array_mut().ok_or("连接格式无效")? {
                    if let Some(endpoint) = profile["endpoint"].as_object_mut() {
                        for key in [
                            "password",
                            "passphrase",
                            "privateKey",
                            "privateKeyPath",
                            "token",
                        ] {
                            if endpoint.contains_key(key) {
                                endpoint.insert(key.into(), json!(""));
                            }
                        }
                    }
                }
            }
            data[file] = value;
        }
    }
    check_ui(ui)?;
    if !ui.is_null() {
        data["ui"] = ui.clone();
    }
    let date = Local::now().format("%Y-%m-%d_%H-%M-%S-%f").to_string();
    let root = dir.join("backups");
    fs::create_dir_all(&root).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(&root).map_err(err)?;
    serde_json::to_writer(&mut temp, &data).map_err(err)?;
    if temp.as_file().metadata().map_err(err)?.len() > SNAPSHOT_LIMIT {
        return Err("备份超过 16 MiB".into());
    }
    temp.as_file().sync_all().map_err(err)?;
    temp.persist_noclobber(root.join(format!("{date}.json")))
        .map_err(err)?;
    Ok(date)
}
