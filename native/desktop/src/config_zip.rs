//! 与 1.x 共用五种 ZIP 条目。只按固定名称读取，不把压缩包内的路径解压到磁盘。
use crate::{
    commands::ImportBook,
    err,
    profiles::{self, bounded, save},
};
use scx_core::{commands::Book, preferences};
use serde_json::{json, Value};
use std::{fs::File, path::Path};
type Result<T> = std::result::Result<T, String>;
const KEYS: [&str; 5] = [
    "settings",
    "commandGroups",
    "commands",
    "connections",
    "comPorts",
];

fn book(dir: &Path) -> Result<Book> {
    let path = dir.join("commands.json");
    if !path.try_exists().map_err(err)? {
        return Ok(Book::default());
    }
    let data: Book =
        serde_json::from_slice(&bounded(File::open(path).map_err(err)?)?).map_err(err)?;
    data.validate()?;
    Ok(data)
}

fn connections(dir: &Path) -> Result<Value> {
    let mut rows = vec![];
    for profile in profiles::load(&dir.join("profiles.json"))? {
        let mut p = serde_json::to_value(profile).map_err(err)?;
        let mut e = p["endpoint"].take();
        let kind = e["kind"].take();
        let mut row = match kind.as_str() {
            Some("serial") => {
                e["comName"] = e["name"].take();
                e["baudRate"] = e["baud"].take();
                for k in ["kind", "baud"] {
                    e.as_object_mut().unwrap().remove(k);
                }
                e
            }
            Some("ftp") => {
                json!({"host":e["host"],"port":e["port"],"username":e["user"],"ftpMode":e["ftpMode"],"ftpPermissions":e["permissions"]})
            }
            Some("ssh") => {
                json!({"host":e["host"],"port":e["port"],"username":e["user"],"authMethod":if e["useKey"]==true{"key"}else{"password"}})
            }
            Some("loop") => json!({}),
            _ => json!({"host":e["host"],"port":e["port"],"encoding":e["encoding"]}),
        };
        row["connectionType"] = if kind == "serial" { json!("com") } else { kind };
        row["name"] = p["label"].take();
        row["id"] = p["id"].take();
        rows.push(row);
    }
    Ok(Value::Array(rows))
}

pub fn write(dir: &Path, path: &Path, keys: &[String], settings: &Value) -> Result<()> {
    if keys.is_empty() || keys.iter().any(|k| !KEYS.contains(&k.as_str())) {
        return Err("请选择配置类型".into());
    }
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("目录无效")?).map_err(err)?;
    let mut archive = zip::ZipWriter::new(file.as_file_mut());
    let timestamp = chrono::Utc::now().to_rfc3339();
    for key in KEYS.iter().copied().filter(|k| keys.iter().any(|s| s == k)) {
        let payload = match key {
            "commands" => json!(book(dir)?.commands),
            "commandGroups" => json!(book(dir)?.groups),
            "connections" => connections(dir)?,
            "comPorts" => {
                let mut ports = json!(preferences::load(dir)?);
                for port in ports.as_object_mut().unwrap().values_mut() {
                    port["baudRate"] = port.as_object_mut().unwrap().remove("baud").unwrap();
                }
                json!({"ports":ports,"baudRates":settings["supportedBaudRates"]})
            }
            _ => {
                let mut value = settings.clone();
                // 不向另一台机器传播本机路径和清理策略。
                if let Some(map) = value.as_object_mut() {
                    for key in [
                        "baudRatesMigrated",
                        "logPath",
                        "maxLogAgeDays",
                        "maxLogCount",
                    ] {
                        map.remove(key);
                    }
                }
                value
            }
        };
        archive
            .start_file(
                format!("{key}.json"),
                zip::write::SimpleFileOptions::default(),
            )
            .map_err(err)?;
        let body = json!({"type":key,"exportTime":timestamp,"data":payload});
        let bytes = serde_json::to_vec(&body).map_err(err)?;
        if bytes.len() as u64 > profiles::LIMIT {
            return Err("单项配置超过 2 MiB".into());
        }
        std::io::Write::write_all(&mut archive, &bytes).map_err(err)?;
    }
    archive.finish().map_err(err)?.sync_all().map_err(err)?;
    file.persist_noclobber(path).map_err(err)?;
    Ok(())
}

pub fn merge(dir: &Path, path: &Path, keys: &[String], settings: Value) -> Result<Value> {
    let file = File::open(path).map_err(err)?;
    if file.metadata().map_err(err)?.len() > 64 * 1024 * 1024 {
        return Err("导入包超过 64 MiB".into());
    }
    let mut archive = zip::ZipArchive::new(file).map_err(err)?;
    let mut input = json!({});
    for key in KEYS.iter().copied().filter(|k| keys.iter().any(|s| s == k)) {
        let entry = match archive.by_name(&format!("{key}.json")) {
            Ok(entry) => entry,
            Err(zip::result::ZipError::FileNotFound) => continue,
            Err(e) => return Err(err(e)),
        };
        let mut value: Value = serde_json::from_slice(&bounded(entry)?).map_err(err)?;
        if value["type"] != key || value["data"].is_null() {
            return Err(format!("{key} 格式错误"));
        }
        input[key] = value["data"].take();
    }
    merge_input(dir, input, settings)
}

pub(crate) fn merge_input(dir: &Path, mut input: Value, mut settings: Value) -> Result<Value> {
    let mut out = json!({});
    if let Some(legacy) = input.get_mut("settings") {
        let map = legacy.as_object_mut().ok_or("全局设置格式无效")?;
        for key in ["logPath", "maxLogAgeDays", "maxLogCount"] {
            map.remove(key);
        }
        settings
            .as_object_mut()
            .ok_or("本机设置无效")?
            .remove("baudRatesMigrated");
        settings = crate::settings::inherit(settings, &json!({}), legacy);
        if let Some(limit) = legacy.get("terminalHistoryLines") {
            settings["terminalHistoryLines"] = limit.clone();
        }
        out["settings.json"] = settings.clone();
    }
    let temp = tempfile::tempdir_in(dir).map_err(err)?;
    if let Some(serial) = input.get("comPorts") {
        let mut incoming = serial["ports"].clone();
        for v in incoming
            .as_object_mut()
            .ok_or("串口偏好格式无效")?
            .values_mut()
        {
            if let Some(baud) = v.get("baudRate") {
                v["baud"] = baud.clone();
            }
        }
        let mut ports = preferences::load(dir)?;
        ports.extend(preferences::merge(
            temp.path(),
            serde_json::from_value(incoming).map_err(err)?,
            false,
        )?);
        out["serial-preferences.json"] = json!({"version":1,"ports":ports});
        if let Some(rates) = serial.get("baudRates") {
            settings["supportedBaudRates"] = rates.clone();
            settings["baudRatesMigrated"] = json!(true);
            out["settings.json"] = settings;
        }
    }
    if let Some(rows) = input.get("connections") {
        let staged = temp.path().join("profiles.json");
        save(&staged, &profiles::load(&dir.join("profiles.json"))?)?;
        profiles::update_locked(
            &staged,
            profiles::Change::Import,
            serde_json::from_value(rows.clone()).map_err(err)?,
        )?;
        out["profiles.json"] = json!(profiles::load(&staged)?);
    }
    if input.get("commands").is_some() || input.get("commandGroups").is_some() {
        let mut commands = book(dir)?;
        let groups = input.get("commandGroups").ok_or("请同时导入命令组")?;
        let rows = input.get("commands").cloned().unwrap_or_else(|| json!([]));
        commands.merge_rows(
            serde_json::from_value(groups.clone()).map_err(err)?,
            serde_json::from_value(rows).map_err(err)?,
        )?;
        commands.validate()?;
        out["commands.json"] = json!(commands);
    }
    if out == json!({}) {
        return Err("未找到所选配置".into());
    }
    Ok(out)
}

#[test]
fn zip_roundtrip_preserves_explicit_false_and_omitted_flags() {
    let src = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let path = src.path().join("demo.zip");
    let keys = KEYS.map(String::from);
    let settings = json!({"supportedBaudRates":[9600],"logPath":"/private"});
    save(&src.path().join("commands.json"),&json!({"groups":[{"groupId":1,"name":"G","connectionType":"com"}],"commands":[{"id":1,"groupId":1,"command":"1A","name":"binary","hexMode":true,"appendNewline":false,"appendCrc":true},{"id":2,"groupId":1,"command":"AT","name":"text"}]})).unwrap();
    save(&src.path().join("profiles.json"),&json!([{"label":"example","endpoint":{"kind":"ssh","host":"localhost","port":22,"user":"name","pin":"local-pin"}}])).unwrap();
    let mut ports = preferences::Rows::new();
    ports.insert("COM1".into(), preferences::SerialPreferences::default());
    preferences::merge(src.path(), ports, false).unwrap();
    write(src.path(), &path, &keys, &settings).unwrap();
    assert!(write(src.path(), &path, &keys, &settings).is_err());
    let result = merge(dest.path(), &path, &keys, json!({})).unwrap();
    let commands = &result["commands.json"]["commands"];
    assert_eq!(commands[0]["appendNewline"], false);
    assert_eq!(commands[0]["hexMode"], true);
    assert_eq!(commands[0]["appendCrc"], true);
    assert!(commands[1].get("hexMode").is_none());
    assert_eq!(
        result["serial-preferences.json"]["ports"]["COM1"]["baud"],
        9600
    );
    assert_eq!(result["profiles.json"][0]["endpoint"]["user"], "name");
    assert!(!result.to_string().contains("local-pin"));
    assert!(result["settings.json"].get("logPath").is_none());
}
